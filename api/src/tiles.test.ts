import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Compression, PMTiles, TileType, zxyToTileId } from 'pmtiles';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { HARVARD, PARK_STREET } from '../../workers/src/otp/check.js';
import { lonLatToTile } from '../../workers/src/tiles/extract.js';
import { writePmtiles } from '../../workers/src/tiles/pmtiles-writer.js';
import { buildApp } from './app.js';

describe('GET /tiles/*.pmtiles', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let base: string;

  beforeAll(async () => {
    const dir = await tempDir();
    await writePmtiles(
      join(dir, 'boston.pmtiles'),
      [{ tileId: zxyToTileId(0, 0, 0), data: new TextEncoder().encode('world') }],
      {
        tileCompression: Compression.None,
        tileType: TileType.Mvt,
        minZoom: 0,
        maxZoom: 0,
        bounds: { minLon: -71.3, minLat: 42.1, maxLon: -70.8, maxLat: 42.6 },
        center: { lon: -71.06, lat: 42.36, zoom: 0 },
        metadata: {},
      },
    );
    await writeFile(join(dir, 'secret.txt'), 'nope');
    app = await buildApp({ tilesDir: dir });
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('answers a Range request with 206 and just those bytes', async () => {
    const res = await app.inject({
      url: '/tiles/boston.pmtiles',
      headers: { range: 'bytes=0-6' },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toMatch(/^bytes 0-6\//);
    expect(res.body).toBe('PMTiles');
  });

  it('serves an archive the pmtiles library can read over HTTP', async () => {
    const archive = new PMTiles(`${base}/tiles/boston.pmtiles`);
    expect((await archive.getHeader()).maxLon).toBeCloseTo(-70.8, 6);
    const tile = await archive.getZxy(0, 0, 0);
    expect(new TextDecoder().decode(tile?.data)).toBe('world');
  });

  it('serves nothing but .pmtiles files', async () => {
    expect((await app.inject({ url: '/tiles/secret.txt' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/tiles/' })).statusCode).toBe(404);
  });
});

// Done-when check for PLAN item 2.1, against the real extract from `make tiles`.
const realTiles = 'data/tiles/boston.pmtiles';
describe.skipIf(!existsSync(realTiles))(`the real Boston basemap (${realTiles})`, () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let archive: PMTiles;

  beforeAll(async () => {
    app = await buildApp({ tilesDir: 'data/tiles' });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    archive = new PMTiles(`http://127.0.0.1:${port}/tiles/boston.pmtiles`);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('is a vector basemap with OpenStreetMap attribution, zoom 0 to 15', async () => {
    const header = await archive.getHeader();
    expect(header).toMatchObject({ tileType: TileType.Mvt, minZoom: 0, maxZoom: 15 });
    const meta = (await archive.getMetadata()) as {
      attribution?: string;
      vector_layers?: { id: string }[];
    };
    expect(meta.attribution).toMatch(/OpenStreetMap/);
    const layers = (meta.vector_layers ?? []).map((l) => l.id);
    expect(layers).toEqual(expect.arrayContaining(['roads', 'water', 'earth']));
  });

  it('has street-level tiles at Park Street and Harvard', async () => {
    for (const p of [PARK_STREET, HARVARD]) {
      const { x, y } = lonLatToTile(p.longitude, p.latitude, 15);
      const tile = await archive.getZxy(15, x, y);
      expect(tile?.data.byteLength ?? 0).toBeGreaterThan(1000);
    }
  });
});
