// Bluebikes storage: PostgreSQL rows only on change, and the latest status in
// Redis under a per-run key prefix (removed afterwards).

import { randomBytes } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { redisUrl, type RedisClient } from '../vehicles/redis-store.js';
import type { BikeStation, BikeStatus } from './gbfs.js';
import { bikeKeys, insertChangedStatus, readLatest, upsertStations, writeLatest } from './store.js';

const stations: BikeStation[] = [
  { station_id: 'A', name: 'Park St at Tremont', lat: 42.3564, lon: -71.0624, capacity: 15 },
  { station_id: 'B', name: 'Kendall T', lat: 42.3625, lon: -71.0862, capacity: 19 },
];
const status = (id: string, bikes: number, at: string | null): BikeStatus => ({
  station_id: id,
  bikes,
  ebikes: 0,
  docks: 10,
  is_installed: true,
  is_renting: true,
  is_returning: true,
  last_reported: at,
});

describe('Bluebikes storage', () => {
  let db: TestDatabase;
  let redis: RedisClient;
  const keys = bikeKeys(`test:${randomBytes(4).toString('hex')}:`);

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    redis = createClient({ url: redisUrl() });
    await redis.connect();
  });
  afterAll(async () => {
    await redis?.del([keys.status, keys.checkedAt, keys.version]);
    await redis?.quit();
    await db?.drop();
  });

  it('upserts stations and adds status rows only when values change', async () => {
    const now = new Date('2026-11-28T22:00:00Z');
    expect(await upsertStations(db.client, stations, '2026-11-28T21:59:00Z', now)).toBe(2);
    expect(await upsertStations(db.client, stations, '2026-11-28T21:59:00Z', now)).toBe(2);
    const last = new Map<string, BikeStatus>();
    const t1 = '2026-11-28T21:59:30.000Z';
    expect(
      await insertChangedStatus(db.client, [status('A', 4, t1), status('B', 2, t1)], last, now),
    ).toBe(2);
    // Same values, a newer report time: nothing new to store.
    const t2 = '2026-11-28T22:00:30.000Z';
    expect(
      await insertChangedStatus(db.client, [status('A', 4, t2), status('B', 2, t2)], last, now),
    ).toBe(0);
    // One station changes; one without a real report time or not yet known is skipped.
    expect(
      await insertChangedStatus(
        db.client,
        [status('A', 3, t2), status('B', 5, null), status('Z', 1, t2)],
        last,
        now,
      ),
    ).toBe(1);
    const rows = await db.client.query<{ id: string; bikes: number }>(
      `SELECT bike_station_id AS id, bs_status_bikes_available AS bikes
         FROM bike_station_status ORDER BY bike_station_id, bs_status_last_reported`,
    );
    expect(rows.rows).toEqual([
      { id: 'A', bikes: 4 },
      { id: 'A', bikes: 3 },
      { id: 'B', bikes: 2 },
    ]);
  });

  it('keeps the latest status per station in Redis with the station and the check time', async () => {
    const now = new Date('2026-11-28T22:01:00Z');
    const byId = new Map(stations.map((s) => [s.station_id, s]));
    await writeLatest(redis, [status('A', 3, '2026-11-28T22:00:30.000Z')], byId, '2.3', now, keys);
    const latest = await readLatest(redis, keys);
    expect(latest.checkedAt).toBe(now.toISOString());
    expect(latest.statuses.get('A')).toMatchObject({
      bikes: 3,
      name: 'Park St at Tremont',
      lat: 42.3564,
      received_at: now.toISOString(),
    });
    // A later check replaces the whole set: B is gone, not left stale.
    await writeLatest(redis, [status('B', 1, null)], byId, '2.3', now, keys);
    const again = await readLatest(redis, keys);
    expect([...again.statuses.keys()]).toEqual(['B']);
  });
});
