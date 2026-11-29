// Minimal PMTiles v3 writer (PLAN item 2.1). The `pmtiles` npm package only
// reads archives, so this writes one: header, root directory, JSON metadata,
// leaf directories, then tile data in tile-ID order (clustered). Identical
// tile contents are stored once, and runs of identical consecutive tiles
// collapse into one directory entry. Spec:
// https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md

import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { Compression, TileType, type Entry } from 'pmtiles';

export const HEADER_BYTES = 127;
/** Header plus root directory must fit in the first 16 KiB of the archive. */
export const ROOT_LIMIT = 16_384;

export interface ArchiveTile {
  tileId: number;
  /** Tile bytes exactly as stored, already compressed with `tileCompression`. */
  data: Uint8Array;
}

export interface ArchiveOptions {
  tileCompression: Compression;
  tileType: TileType;
  minZoom: number;
  maxZoom: number;
  bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
  center: { lon: number; lat: number; zoom: number };
  metadata: Record<string, unknown>;
}

function writeVarint(out: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`bad varint ${value}`);
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

/** Serializes directory entries (sorted by tileId) and gzips the result. */
export function serializeDirectory(entries: Entry[]): Buffer {
  const out: number[] = [];
  writeVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    writeVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    if (prev !== undefined && e.offset === prev.offset + prev.length) writeVarint(out, 0);
    else writeVarint(out, e.offset + 1);
  });
  return gzipSync(Buffer.from(out));
}

/** Splits entries into a root directory and leaf directories when the root alone is too big. */
export function buildDirectories(
  entries: Entry[],
  rootLimit: number = ROOT_LIMIT - HEADER_BYTES,
): { root: Buffer; leaves: Buffer } {
  const root = serializeDirectory(entries);
  if (root.length <= rootLimit) return { root, leaves: Buffer.alloc(0) };

  for (let leafSize = 4096; ; leafSize *= 2) {
    const rootEntries: Entry[] = [];
    const leafParts: Buffer[] = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const leaf = serializeDirectory(chunk);
      const first = chunk[0];
      if (first === undefined) continue;
      rootEntries.push({ tileId: first.tileId, offset, length: leaf.length, runLength: 0 });
      leafParts.push(leaf);
      offset += leaf.length;
    }
    const twoLevelRoot = serializeDirectory(rootEntries);
    if (twoLevelRoot.length <= rootLimit)
      return { root: twoLevelRoot, leaves: Buffer.concat(leafParts) };
    if (leafSize > entries.length) throw new Error('directory too large for two levels');
  }
}

function setUint64(view: DataView, pos: number, value: number): void {
  view.setUint32(pos, value % 2 ** 32, true);
  view.setUint32(pos + 4, Math.floor(value / 2 ** 32), true);
}

const e7 = (deg: number) => Math.round(deg * 1e7);

/** Writes a PMTiles v3 archive. Tiles may come in any order; tileIds must be unique. */
export async function writePmtiles(
  path: string,
  tiles: ArchiveTile[],
  opts: ArchiveOptions,
): Promise<{ addressedTiles: number; tileContents: number; bytes: number }> {
  const sorted = [...tiles].sort((a, b) => a.tileId - b.tileId);
  const entries: Entry[] = [];
  const contents: Uint8Array[] = [];
  const byHash = new Map<string, { offset: number; length: number }>();
  let dataLength = 0;

  for (const [i, tile] of sorted.entries()) {
    if (i > 0 && sorted[i - 1]?.tileId === tile.tileId) {
      throw new Error(`duplicate tileId ${tile.tileId}`);
    }
    const hash = createHash('sha256').update(tile.data).digest('hex');
    let stored = byHash.get(hash);
    if (stored === undefined) {
      stored = { offset: dataLength, length: tile.data.length };
      byHash.set(hash, stored);
      contents.push(tile.data);
      dataLength += tile.data.length;
    }
    const last = entries.at(-1);
    if (
      last !== undefined &&
      last.offset === stored.offset &&
      last.tileId + last.runLength === tile.tileId
    ) {
      last.runLength += 1;
    } else {
      entries.push({
        tileId: tile.tileId,
        offset: stored.offset,
        length: stored.length,
        runLength: 1,
      });
    }
  }

  const { root, leaves } = buildDirectories(entries);
  const metadata = gzipSync(Buffer.from(JSON.stringify(opts.metadata)));
  const rootOffset = HEADER_BYTES;
  const metadataOffset = rootOffset + root.length;
  const leafOffset = metadataOffset + metadata.length;
  const tileDataOffset = leafOffset + leaves.length;

  const header = Buffer.alloc(HEADER_BYTES);
  header.write('PMTiles', 0, 'ascii');
  const v = new DataView(header.buffer, header.byteOffset, header.byteLength);
  v.setUint8(7, 3);
  setUint64(v, 8, rootOffset);
  setUint64(v, 16, root.length);
  setUint64(v, 24, metadataOffset);
  setUint64(v, 32, metadata.length);
  setUint64(v, 40, leafOffset);
  setUint64(v, 48, leaves.length);
  setUint64(v, 56, tileDataOffset);
  setUint64(v, 64, dataLength);
  setUint64(v, 72, sorted.length);
  setUint64(v, 80, entries.length);
  setUint64(v, 88, contents.length);
  v.setUint8(96, 1); // clustered: tile data is in tile-ID order
  v.setUint8(97, Compression.Gzip);
  v.setUint8(98, opts.tileCompression);
  v.setUint8(99, opts.tileType);
  v.setUint8(100, opts.minZoom);
  v.setUint8(101, opts.maxZoom);
  v.setInt32(102, e7(opts.bounds.minLon), true);
  v.setInt32(106, e7(opts.bounds.minLat), true);
  v.setInt32(110, e7(opts.bounds.maxLon), true);
  v.setInt32(114, e7(opts.bounds.maxLat), true);
  v.setUint8(118, opts.center.zoom);
  v.setInt32(119, e7(opts.center.lon), true);
  v.setInt32(123, e7(opts.center.lat), true);

  const fh = await open(path, 'w');
  try {
    for (const part of [header, root, metadata, leaves, ...contents]) await fh.write(part);
  } finally {
    await fh.close();
  }
  return {
    addressedTiles: sorted.length,
    tileContents: contents.length,
    bytes: tileDataOffset + dataLength,
  };
}
