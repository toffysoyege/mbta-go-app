import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { minimalFeed, tempDir, writeGtfsZip } from '../../workers/src/gtfs/fixtures.js';
import { importGtfs } from '../../workers/src/gtfs/import.js';
import { buildApp } from './app.js';

describe('static GTFS endpoints (2.3)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    app = await buildApp({ tilesDir: await tempDir(), db: pool });
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  const get = async (url: string) => {
    const res = await app.inject({ url });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  };

  it('answers with empty lists and no feed version before any import', async () => {
    expect(await get('/api/routes')).toEqual({
      status: 200,
      body: { feed_version: null, routes: [] },
    });
  });

  describe('after an import', () => {
    beforeAll(async () => {
      await importGtfs(db.client, await writeGtfsZip(minimalFeed));
    });

    it('lists routes with the feed version, filtered by type', async () => {
      const all = await get('/api/routes');
      expect(all.body).toEqual({
        feed_version: 'Test v1',
        routes: [
          {
            route_id: 'Red',
            route_short_name: null,
            route_long_name: 'Red Line',
            route_type: 1,
            route_color: 'DA291C',
            route_text_color: 'FFFFFF',
            route_sort_order: 10010,
          },
        ],
      });
      expect((await get('/api/routes?type=3')).body['routes']).toEqual([]);
      expect((await get('/api/routes?type=0,1')).body['routes']).toHaveLength(1);
    });

    it("returns each route pattern's shape as a GeoJSON line", async () => {
      const { status, body } = await get('/api/shapes?route_id=Red');
      expect(status).toBe(200);
      expect(body).toMatchObject({
        feed_version: 'Test v1',
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'Red-1-0',
            geometry: {
              type: 'LineString',
              coordinates: [
                [-71.118956, 42.373362],
                [-71.0624, 42.35639],
              ],
            },
            properties: {
              route_pattern_id: 'Red-1-0',
              route_id: 'Red',
              route_pattern_direction_id: 0,
              route_pattern_name: 'Alewife - Ashmont',
              route_pattern_canonical: true,
              shape_id: 'S1',
            },
          },
        ],
      });
    });

    it('404s an unknown route and 400s a missing route_id', async () => {
      expect((await get('/api/shapes?route_id=Nope')).status).toBe(404);
      const bad = await get('/api/shapes');
      expect(bad.status).toBe(400);
      expect(bad.body['issues']).toEqual([expect.objectContaining({ path: 'route_id' })]);
    });

    it('returns stops as GeoJSON, filtered by bbox, location type, and route', async () => {
      const stations = await get('/api/stops?location_type=1');
      const features = stations.body['features'] as { id: string; geometry: unknown }[];
      expect(features.map((f) => f.id)).toEqual(['place-harsq', 'place-pktrm']);
      expect(features[1]?.geometry).toEqual({ type: 'Point', coordinates: [-71.0624, 42.35639] });

      // A box around Harvard only.
      const box = await get('/api/stops?bbox=-71.13,42.37,-71.11,42.38');
      expect((box.body['features'] as { id: string }[]).map((f) => f.id)).toEqual([
        '70068',
        'place-harsq',
      ]);

      const red = await get('/api/stops?route_id=Red');
      expect((red.body['features'] as { id: string }[]).map((f) => f.id)).toEqual([
        '70068',
        '70075',
        'place-harsq',
        'place-pktrm',
      ]);
      expect(red.body['truncated']).toBe(false);
    });

    it('says when the stop list was cut at the limit', async () => {
      const { body } = await get('/api/stops?limit=1');
      expect(body['features']).toHaveLength(1);
      expect(body['truncated']).toBe(true);
    });

    it('rejects a malformed bbox and unknown parameters', async () => {
      expect((await get('/api/stops?bbox=1,2,3')).status).toBe(400);
      expect((await get('/api/stops?bbox=-70,42,-71,43')).status).toBe(400);
      expect((await get('/api/stops?location_type=x')).status).toBe(400);
      expect((await get('/api/stops?limit=999999')).status).toBe(400);
      expect((await get('/api/routes?colour=red')).status).toBe(400);
    });

    it('describes a station with its platforms and the lines that serve it', async () => {
      const { status, body } = await get('/api/stops/place-pktrm');
      expect(status).toBe(200);
      expect(body).toMatchObject({
        feed_version: 'Test v1',
        stop: { stop_id: 'place-pktrm', stop_name: 'Park Street', stop_location_type: 1 },
        children: [{ stop_id: '70075', stop_name: 'Park Street' }],
        routes: [{ route_id: 'Red', route_color: 'DA291C' }],
      });
      const stop = body['stop'] as { stop_lat: number; stop_lon: number };
      expect(stop.stop_lat).toBeCloseTo(42.35639, 5);
      expect(stop.stop_lon).toBeCloseTo(-71.0624, 5);
      expect((await get('/api/stops/nope')).status).toBe(404);
    });

    it("lists a trip's stops in order from its route pattern (5.4b)", async () => {
      const { status, body } = await get('/api/trips/T1/stops');
      expect(status).toBe(200);
      expect(body).toMatchObject({
        feed_version: 'Test v1',
        trip_id: 'T1',
        stops: [
          { stop_id: '70068', stop_sequence: 1 },
          {
            stop_id: '70075',
            stop_name: 'Park Street',
            stop_parent_station: 'place-pktrm',
            stop_sequence: 2,
          },
        ],
      });
      const park = (body['stops'] as { stop_lat: number; stop_lon: number }[])[1];
      expect(park?.stop_lat).toBeCloseTo(42.35639, 5);
      expect(park?.stop_lon).toBeCloseTo(-71.0624, 5);
    });

    it('404s a trip not in the schedule and 400s an id that is not a trip id', async () => {
      expect((await get('/api/trips/ADDED-1585111412/stops')).status).toBe(404);
      expect((await get('/api/trips/a%2Cb/stops')).status).toBe(400);
    });
  });
});
