// GET /api/vehicles, the map's fallback with Redis down (PLAN 6.1c).

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import type { Vehicle } from '../../workers/src/vehicles/normalize.js';
import { flushCurrent } from '../../workers/src/vehicles/pg-writer.js';
import { buildApp } from './app.js';

const vehicle = (id: string, lon: number, lat: number, tripId: string): Vehicle => ({
  vehicleId: id,
  routeId: 'Red',
  tripId,
  stopId: '70075',
  label: id,
  directionId: 1,
  currentStatus: 'STOPPED_AT',
  currentStopSequence: 70,
  bearing: null,
  speed: null,
  lon,
  lat,
  updatedAt: '2026-11-27T20:00:00.000Z',
  receivedAt: '2026-11-27T20:00:02.000Z',
});

describe('GET /api/vehicles from PostgreSQL', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await flushCurrent(db.client, [
      vehicle('park', -71.0624, 42.3564, 'T-park'),
      vehicle('alewife', -71.1419, 42.3954, 'T-mine'),
    ]);
    pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    app = await buildApp({ tilesDir: await tempDir(), db: pool, geocode: null });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  const get = async (q: string) => {
    const res = await app.inject({ url: `/api/vehicles?${q}` });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  };
  const DOWNTOWN = 'bbox=-71.07,42.35,-71.05,42.36';

  it('lists the vehicles in view in the live socket shape, with the source and times', async () => {
    const { status, body } = await get(DOWNTOWN);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      source: 'postgres',
      as_of: '2026-11-27T20:00:02.000Z',
      at: expect.any(String),
      vehicles: [
        {
          vehicle_id: 'park',
          route_id: 'Red',
          trip_id: 'T-park',
          stop_id: '70075',
          current_status: 'STOPPED_AT',
          direction_id: 1,
          updated_at: '2026-11-27T20:00:00.000Z',
          received_at: '2026-11-27T20:00:02.000Z',
        },
      ],
    });
    const v = (body['vehicles'] as { lon: number; lat: number }[])[0];
    expect(v?.lon).toBeCloseTo(-71.0624, 4);
    expect(v?.lat).toBeCloseTo(42.3564, 4);
  });

  it("adds the rider's trip wherever it is", async () => {
    const { body } = await get(`${DOWNTOWN}&trip_id=T-mine`);
    const ids = (body['vehicles'] as { vehicle_id: string }[]).map((v) => v.vehicle_id).sort();
    expect(ids).toEqual(['alewife', 'park']);
  });

  it('refuses a bad bbox, a bad trip id, and unknown parameters', async () => {
    expect((await get('bbox=1,2,3')).status).toBe(400);
    expect((await get('bbox=-71,43,-72,42')).status).toBe(400);
    expect((await get(`${DOWNTOWN}&trip_id=a,b`)).status).toBe(400);
    expect((await get(`${DOWNTOWN}&x=1`)).status).toBe(400);
    expect((await get('')).status).toBe(400);
  });
});
