import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { minimalFeed, tempDir, writeGtfsZip } from '../../workers/src/gtfs/fixtures.js';
import { importGtfs } from '../../workers/src/gtfs/import.js';
import { loadPlaces } from '../../workers/src/places/load.js';
import type { OsmFeature } from '../../workers/src/places/osm-places.js';
import { buildApp } from './app.js';
import type { Walk, WalkFn } from './otp-walk.js';
import { likeEscape } from './places-routes.js';

// Stub OTP: 1 m/s along the straight line, unless a test swaps it.
const metres = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) =>
  Math.hypot((a.lon - b.lon) * 82_000, (a.lat - b.lat) * 111_000);
const walkAtOneMetrePerSecond: WalkFn = async (a, b) => {
  const d = Math.round(metres(a, b));
  return { status: 'otp', duration_s: d, distance_m: d } satisfies Walk;
};
let walkImpl: WalkFn = walkAtOneMetrePerSecond;

const point = (lon: number, lat: number) => ({ type: 'Point', coordinates: [lon, lat] });
/** A square about `m` meters on a side, centred on lon/lat. */
const square = (lon: number, lat: number, m: number) => {
  const dLat = m / 2 / 111_320;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lon - dLon, lat - dLat],
        [lon + dLon, lat - dLat],
        [lon + dLon, lat + dLat],
        [lon - dLon, lat + dLat],
        [lon - dLon, lat - dLat],
      ],
    ],
  };
};

const features: OsmFeature[] = [
  {
    ref: 'way/1',
    name: 'Boston Common',
    category: 'park',
    geometry: square(-71.0655, 42.355, 400),
  },
  { ref: 'node/2', name: 'Boston Common', category: 'park', geometry: point(-71.066, 42.3552) }, // same park twice
  { ref: 'way/3', name: 'Tiny Tot Lot', category: 'park', geometry: square(-71.06, 42.36, 20) }, // too small
  {
    ref: 'way/4',
    name: 'Harvard University',
    category: 'university',
    geometry: square(-71.1167, 42.377, 300),
  },
  {
    ref: 'node/5',
    name: 'Harvard Square',
    category: 'attraction',
    geometry: point(-71.1189, 42.3734),
  },
  {
    ref: 'node/6',
    name: 'Museum of Fine Arts',
    category: 'museum',
    geometry: point(-71.0942, 42.3394),
  },
  {
    ref: 'node/7',
    name: 'Jamaica Plain',
    category: 'neighborhood',
    geometry: point(-71.1145, 42.3097),
  },
  { ref: 'node/8', name: '50% Off Books', category: 'venue', geometry: point(-71.06, 42.35) },
];

describe('likeEscape', () => {
  it('escapes LIKE wildcards', () => {
    expect(likeEscape('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});

describe('places (2.5)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await importGtfs(db.client, await writeGtfsZip(minimalFeed));
    pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    app = await buildApp({ tilesDir: await tempDir(), db: pool, walk: (a, b) => walkImpl(a, b) });
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  const search = async (qs: string) => {
    const res = await app.inject({ url: `/api/places?${qs}` });
    return {
      status: res.statusCode,
      body: res.json<{
        distance_from: string;
        results: { kind: string; id: string; name: string; category: string; distance_m: number }[];
      }>(),
    };
  };

  describe('loadPlaces', () => {
    it('loads named places once each, drops tiny parks, and records the source', async () => {
      const updatedAt = new Date('2026-11-26T21:21:01Z');
      const result = await loadPlaces(db.client, features, { name: 'openstreetmap', updatedAt });
      expect(result.byCategory).toEqual({
        attraction: 1,
        museum: 1,
        neighborhood: 1,
        park: 1,
        university: 1,
        venue: 1,
      });
      const rows = await db.client.query(
        `SELECT place_id, place_source_ref, place_source, place_source_updated_at
           FROM public.places WHERE place_name = 'Boston Common'`,
      );
      expect(rows.rows).toEqual([
        {
          place_id: 'osm-node-2',
          place_source_ref: 'node/2',
          place_source: 'openstreetmap',
          place_source_updated_at: updatedAt,
        },
      ]);
    });

    it('replaces the previous load, and keeps it when a load fails', async () => {
      await loadPlaces(db.client, features, { name: 'openstreetmap', updatedAt: null });
      const before = await db.client.query('SELECT count(*)::int AS n FROM public.places');
      const broken = [{ ...features[0], ref: 'way/99', geometry: { type: 'Nope' } } as OsmFeature];
      await expect(
        loadPlaces(db.client, broken, { name: 'openstreetmap', updatedAt: null }),
      ).rejects.toThrow();
      const after = await db.client.query('SELECT count(*)::int AS n FROM public.places');
      expect(after.rows[0]).toEqual(before.rows[0]);
      expect(before.rows[0]).toEqual({ n: 6 });
    });
  });

  describe('GET /api/places', () => {
    it('suggests stations and places by name, best match first', async () => {
      const { status, body } = await search('q=harv');
      expect(status).toBe(200);
      expect(body.results.map((r) => [r.kind, r.name])).toEqual([
        ['station', 'Harvard'],
        ['place', 'Harvard Square'],
        ['place', 'Harvard University'],
      ]);
    });

    it('matches words inside a name and close spellings', async () => {
      expect((await search('q=fine arts')).body.results.map((r) => r.name)).toEqual([
        'Museum of Fine Arts',
      ]);
      expect((await search('q=jamaca plain')).body.results.map((r) => r.name)).toEqual([
        'Jamaica Plain',
      ]);
    });

    it('treats typed wildcards literally', async () => {
      expect((await search('q=50%25')).body.results.map((r) => r.name)).toEqual(['50% Off Books']);
      expect((await search('q=%25')).body.results.map((r) => r.name)).toEqual(['50% Off Books']);
    });

    it('lists a category nearest first, from Park Street unless told otherwise', async () => {
      const fromPark = await search('category=park,museum,university');
      expect(fromPark.body.distance_from).toBe('park_street');
      expect(fromPark.body.results.map((r) => r.name)).toEqual([
        'Boston Common',
        'Museum of Fine Arts',
        'Harvard University',
      ]);
      const fromHarvard = await search('category=park,museum,university&near=-71.1189,42.3734');
      expect(fromHarvard.body.distance_from).toBe('near');
      expect(fromHarvard.body.results[0]?.name).toBe('Harvard University');
      expect(fromHarvard.body.results[0]?.distance_m).toBeLessThan(500);
    });

    it('rejects bad input', async () => {
      expect((await search('q=')).status).toBe(400);
      expect((await search(`q=${'x'.repeat(101)}`)).status).toBe(400);
      expect((await search('category=casino')).status).toBe(400);
      expect((await search('near=1000,0')).status).toBe(400);
      expect((await search('address=1 Main St')).status).toBe(400);
    });
  });

  describe('GET /api/places/:place_id (2.6)', () => {
    const page = async (id: string) => {
      const res = await app.inject({ url: `/api/places/${id}` });
      return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
    };
    const harvardSquare = async () =>
      (await search('q=harvard square')).body.results.find((r) => r.kind === 'place')?.id ?? '';

    it('shows the nearest station by OTP walk, with the lines there', async () => {
      walkImpl = walkAtOneMetrePerSecond;
      const { status, body } = await page(await harvardSquare());
      expect(status).toBe(200);
      expect(body['place']).toMatchObject({
        place_name: 'Harvard Square',
        place_category: 'attraction',
      });
      expect(body['nearest_station']).toMatchObject({
        stop_id: 'place-harsq',
        stop_name: 'Harvard',
        routes: [{ route_id: 'Red', route_long_name: 'Red Line', route_color: 'DA291C' }],
        walk: { status: 'otp' },
      });
    });

    it('picks the shortest walk, not the shortest straight line', async () => {
      // Pretend a river makes Harvard a long walk from Harvard Square.
      walkImpl = async (a, b) => {
        const d = Math.round(metres(a, b));
        const detour = Math.abs(b.lon - -71.118956) < 1e-4 ? 10_000 : 0;
        return { status: 'otp', duration_s: d + detour, distance_m: d + detour };
      };
      const { body } = await page(await harvardSquare());
      expect(body['nearest_station']).toMatchObject({ stop_id: 'place-pktrm' });
    });

    it('says the walk is unknown when OTP cannot answer, and keeps the straight-line distance', async () => {
      walkImpl = async () => ({ status: 'unknown', reason: 'OTP is unreachable' });
      const { body } = await page(await harvardSquare());
      const station = body['nearest_station'] as Record<string, unknown>;
      expect(station).toMatchObject({
        stop_id: 'place-harsq',
        walk: { status: 'unknown', reason: 'OTP is unreachable' },
      });
      expect(station['straight_line_m']).toBeGreaterThan(0);
      expect(station['straight_line_m']).toBeLessThan(300);
    });

    it('404s an unknown place', async () => {
      walkImpl = walkAtOneMetrePerSecond;
      expect((await page('osm-node-0')).status).toBe(404);
    });
  });
});
