import { join } from 'node:path';
import { Compression, PMTiles, TileType, tileIdToZxy, zxyToTileId } from 'pmtiles';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../gtfs/fixtures.js';
import { HARVARD, PARK_STREET } from '../otp/check.js';
import { MBTA_BBOX } from '../otp/clip.js';
import { extractPmtiles, lonLatToTile, mergeRanges, tileIdsInBBox } from './extract.js';
import { NodeFileSource } from './node-source.js';
import { buildDirectories, writePmtiles, type ArchiveOptions } from './pmtiles-writer.js';

const sources: NodeFileSource[] = [];
const openArchive = (path: string) => {
  const s = new NodeFileSource(path);
  sources.push(s);
  return { source: s, archive: new PMTiles(s) };
};
afterEach(async () => {
  await Promise.all(sources.splice(0).map((s) => s.close()));
});

const options = (over: Partial<ArchiveOptions> = {}): ArchiveOptions => ({
  tileCompression: Compression.None,
  tileType: TileType.Mvt,
  minZoom: 0,
  maxZoom: 6,
  bounds: { minLon: -180, minLat: -85, maxLon: 180, maxLat: 85 },
  center: { lon: 0, lat: 0, zoom: 0 },
  metadata: { name: 'test', vector_layers: [] },
  ...over,
});

const text = (s: string) => new TextEncoder().encode(s);
const decode = (b: ArrayBuffer | undefined) => (b ? new TextDecoder().decode(b) : undefined);

/** Every tile at zooms 0..maxZoom, each holding its own "z/x/y" (sea tiles share "sea"). */
function worldTiles(maxZoom: number) {
  const tiles = [];
  for (let z = 0; z <= maxZoom; z++) {
    for (let x = 0; x < 2 ** z; x++) {
      for (let y = 0; y < 2 ** z; y++) {
        const label = z >= 3 && x % 2 === 0 ? 'sea' : `${z}/${x}/${y}`;
        tiles.push({ tileId: zxyToTileId(z, x, y), data: text(label) });
      }
    }
  }
  return tiles;
}

describe('writePmtiles', () => {
  it('writes an archive the pmtiles library reads back, with shared contents stored once', async () => {
    const path = join(await tempDir(), 'world.pmtiles');
    const tiles = worldTiles(4);
    const result = await writePmtiles(path, tiles, options({ maxZoom: 4 }));
    expect(result.addressedTiles).toBe(tiles.length);
    expect(result.tileContents).toBeLessThan(tiles.length);

    const { archive } = openArchive(path);
    const header = await archive.getHeader();
    expect(header).toMatchObject({ specVersion: 3, minZoom: 0, maxZoom: 4, clustered: true });
    expect(header.numAddressedTiles).toBe(tiles.length);
    expect(decode((await archive.getZxy(0, 0, 0))?.data)).toBe('0/0/0');
    expect(decode((await archive.getZxy(4, 3, 9))?.data)).toBe('4/3/9');
    expect(decode((await archive.getZxy(4, 2, 9))?.data)).toBe('sea');
    expect(await archive.getMetadata()).toEqual({ name: 'test', vector_layers: [] });
  });

  it('uses leaf directories when the root would be too big, and still finds every tile', async () => {
    const path = join(await tempDir(), 'big.pmtiles');
    // 30,000 distinct tiles from z8 into z9 with irregular gaps and sizes make a root
    // directory far over 16 KiB even after gzip.
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647; // Park–Miller, exact in doubles
      return 1 + (seed % n);
    };
    let id = zxyToTileId(8, 0, 0);
    const tiles = Array.from({ length: 30_000 }, () => {
      id += 1 + rand(3);
      return { tileId: id, data: text(`t${id}`.padEnd(rand(300), '.')) };
    });
    await writePmtiles(path, tiles, options({ minZoom: 8, maxZoom: 9 }));
    const { archive } = openArchive(path);
    const header = await archive.getHeader();
    expect(header.leafDirectoryLength).toBeGreaterThan(0);
    for (const t of [tiles[0], tiles[12_345], tiles.at(-1)]) {
      const [z, x, y] = tileIdToZxy(t?.tileId ?? 0);
      expect(decode((await archive.getZxy(z, x, y))?.data)).toBe(decode(t?.data.slice().buffer));
    }
    // A tile ID between two stored ones is missing, not some neighbour.
    const [z, x, y] = tileIdToZxy((tiles[100]?.tileId ?? 0) + 1);
    expect(await archive.getZxy(z, x, y)).toBeUndefined();
  });

  it('refuses duplicate tile IDs', async () => {
    const path = join(await tempDir(), 'dup.pmtiles');
    const t = { tileId: 5, data: text('x') };
    await expect(writePmtiles(path, [t, t], options())).rejects.toThrow(/duplicate tileId 5/);
  });

  it('keeps a small directory in the root only', () => {
    const { leaves } = buildDirectories([{ tileId: 0, offset: 0, length: 1, runLength: 1 }]);
    expect(leaves.length).toBe(0);
  });
});

describe('tile math', () => {
  it('puts Park Street in the expected z15 tile', () => {
    // 42.3564, -71.0624 is tile 15/9915/12120 (worked out by hand from the Web Mercator formula).
    expect(lonLatToTile(PARK_STREET.longitude, PARK_STREET.latitude, 15)).toEqual({
      x: 9915,
      y: 12120,
    });
  });

  it('lists each zoom level of the MBTA box, including Park Street and Harvard', () => {
    const ids = new Set(tileIdsInBBox(MBTA_BBOX, 0, 15));
    for (const p of [PARK_STREET, HARVARD]) {
      const { x, y } = lonLatToTile(p.longitude, p.latitude, 15);
      expect(ids.has(zxyToTileId(15, x, y))).toBe(true);
    }
    expect(ids.has(zxyToTileId(0, 0, 0))).toBe(true);
    expect(ids.size).toBeLessThan(10_000);
  });

  it('merges close byte ranges and splits far ones', () => {
    const ranges = mergeRanges(
      [
        { tileId: 1, offset: 0, length: 10 },
        { tileId: 2, offset: 15, length: 10 },
        { tileId: 3, offset: 1000, length: 10 },
      ],
      10,
      1_000_000,
    );
    expect(ranges.map((r) => [r.offset, r.length, r.tiles.length])).toEqual([
      [0, 25, 2],
      [1000, 10, 1],
    ]);
  });
});

describe('extractPmtiles', () => {
  it('copies only the tiles touching the box, byte for byte, and records its bounds', async () => {
    const dir = await tempDir();
    const src = join(dir, 'world.pmtiles');
    await writePmtiles(src, worldTiles(6), options());
    const out = join(dir, 'boston.pmtiles');

    const { source } = openArchive(src);
    const result = await extractPmtiles(source, out, {
      bbox: MBTA_BBOX,
      maxGap: 64,
      extraMetadata: { live_t_map_source: 'test' },
    });
    expect(result.tiles).toBe(tileIdsInBBox(MBTA_BBOX, 0, 6).length);

    const { archive } = openArchive(out);
    const header = await archive.getHeader();
    expect(header.minLon).toBeCloseTo(MBTA_BBOX.minLon, 6);
    expect(header.maxLat).toBeCloseTo(MBTA_BBOX.maxLat, 6);
    const park = lonLatToTile(PARK_STREET.longitude, PARK_STREET.latitude, 6);
    const label = park.x % 2 === 0 ? 'sea' : `6/${park.x}/${park.y}`;
    expect(decode((await archive.getZxy(6, park.x, park.y))?.data)).toBe(label);
    // Tokyo is outside the box.
    const tokyo = lonLatToTile(139.69, 35.69, 6);
    expect(await archive.getZxy(6, tokyo.x, tokyo.y)).toBeUndefined();
    expect(await archive.getMetadata()).toMatchObject({ name: 'test', live_t_map_source: 'test' });
  });
});
