// Extracts the tiles covering a bounding box from a PMTiles archive (local or
// over HTTP range requests) into a new local archive (PLAN item 2.1). Tile
// bytes are copied unchanged, so the tile compression stays the same.

import { gunzipSync } from 'node:zlib';
import {
  Compression,
  findTile,
  SharedPromiseCache,
  zxyToTileId,
  type Entry,
  type Header,
  type Source,
} from 'pmtiles';
import type { BBox } from '../otp/clip.js';
import { writePmtiles, type ArchiveTile } from './pmtiles-writer.js';

/** Web Mercator tile column and row for a point at zoom z. */
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  const clamp = (v: number) => Math.min(n - 1, Math.max(0, v));
  return { x: clamp(x), y: clamp(y) };
}

/** Every tile ID that touches the box, for zooms minZoom..maxZoom, in ascending order. */
export function tileIdsInBBox(b: BBox, minZoom: number, maxZoom: number): number[] {
  const ids: number[] = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const nw = lonLatToTile(b.minLon, b.maxLat, z);
    const se = lonLatToTile(b.maxLon, b.minLat, z);
    for (let x = nw.x; x <= se.x; x++) {
      for (let y = nw.y; y <= se.y; y++) ids.push(zxyToTileId(z, x, y));
    }
  }
  return ids.sort((a, b) => a - b);
}

interface Located {
  tileId: number;
  offset: number;
  length: number;
}

/** A byte range in the source covering one or more tiles. */
export interface Range {
  offset: number;
  length: number;
  tiles: Located[];
}

/** Groups tiles into ranges, merging neighbours closer than maxGap bytes, up to maxRange each. */
export function mergeRanges(tiles: Located[], maxGap: number, maxRange: number): Range[] {
  const byOffset = [...tiles].sort((a, b) => a.offset - b.offset);
  const ranges: Range[] = [];
  for (const t of byOffset) {
    const cur = ranges.at(-1);
    const end = cur ? cur.offset + cur.length : 0;
    if (cur && t.offset - end <= maxGap && t.offset + t.length - cur.offset <= maxRange) {
      cur.length = Math.max(end, t.offset + t.length) - cur.offset;
      cur.tiles.push(t);
    } else {
      ranges.push({ offset: t.offset, length: t.length, tiles: [t] });
    }
  }
  return ranges;
}

export interface ExtractOptions {
  bbox: BBox;
  minZoom?: number;
  maxZoom?: number;
  /** Merge source byte ranges closer than this (default 256 KiB). */
  maxGap?: number;
  /** Largest single range request (default 32 MiB). */
  maxRange?: number;
  /** Extra fields written into the output metadata. */
  extraMetadata?: Record<string, unknown>;
  onProgress?: (done: number, total: number) => void;
}

export async function extractPmtiles(
  source: Source,
  outPath: string,
  opts: ExtractOptions,
): Promise<{ tiles: number; requests: number; bytes: number }> {
  const cache = new SharedPromiseCache();
  const header = await cache.getHeader(source);
  const minZoom = Math.max(opts.minZoom ?? header.minZoom, header.minZoom);
  const maxZoom = Math.min(opts.maxZoom ?? header.maxZoom, header.maxZoom);

  // Find each wanted tile's bytes in the source, following leaf directories.
  const located: Located[] = [];
  for (const tileId of tileIdsInBBox(opts.bbox, minZoom, maxZoom)) {
    let dirOffset = header.rootDirectoryOffset;
    let dirLength = header.rootDirectoryLength;
    for (let depth = 0; depth <= 3; depth++) {
      const dir: Entry[] = await cache.getDirectory(source, dirOffset, dirLength, header);
      const entry = findTile(dir, tileId);
      if (entry === null) break;
      if (entry.runLength > 0) {
        located.push({
          tileId,
          offset: header.tileDataOffset + entry.offset,
          length: entry.length,
        });
        break;
      }
      dirOffset = header.leafDirectoryOffset + entry.offset;
      dirLength = entry.length;
    }
  }

  const ranges = mergeRanges(located, opts.maxGap ?? 256 * 1024, opts.maxRange ?? 32 * 1024 * 1024);
  const tiles: ArchiveTile[] = [];
  let done = 0;
  for (const range of ranges) {
    const res = await source.getBytes(range.offset, range.length, undefined, header.etag);
    const bytes = new Uint8Array(res.data);
    if (bytes.length < range.length) throw new Error('source returned a short range');
    for (const t of range.tiles) {
      const start = t.offset - range.offset;
      tiles.push({ tileId: t.tileId, data: bytes.slice(start, start + t.length) });
    }
    done += range.tiles.length;
    opts.onProgress?.(done, located.length);
  }

  const sourceMetadata = (await getMetadata(source, header)) ?? {};
  const b = opts.bbox;
  const written = await writePmtiles(outPath, tiles, {
    tileCompression: header.tileCompression,
    tileType: header.tileType,
    minZoom,
    maxZoom,
    bounds: b,
    center: {
      lon: (b.minLon + b.maxLon) / 2,
      lat: (b.minLat + b.maxLat) / 2,
      zoom: Math.min(Math.max(minZoom, 12), maxZoom),
    },
    metadata: { ...sourceMetadata, ...opts.extraMetadata },
  });
  return { tiles: written.addressedTiles, requests: ranges.length, bytes: written.bytes };
}

async function getMetadata(
  source: Source,
  header: Header,
): Promise<Record<string, unknown> | null> {
  if (header.jsonMetadataLength === 0) return null;
  const res = await source.getBytes(header.jsonMetadataOffset, header.jsonMetadataLength);
  let raw = Buffer.from(res.data);
  if (header.internalCompression === Compression.Gzip) raw = gunzipSync(raw);
  return JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
}
