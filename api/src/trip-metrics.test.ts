// PLAN 6.3: trip_metrics holds no coordinates, takes only its closed list of
// fields, drops metrics while PostgreSQL is down, and keeps rows 90 days.

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';
import {
  bostonDayHour,
  pruneTripMetrics,
  storeTripMetric,
  type TripMetric,
} from './trip-metrics.js';

const metric: TripMetric = {
  preference: 'fastest',
  modes: ['walk', 'subway'],
  option_count: 5,
  rank_chosen: 1,
  duration_bucket: '15_30',
  reroute_count: 1,
  final_state: 'arrived',
};

describe('bostonDayHour', () => {
  it('uses Boston time, across midnight UTC and daylight saving', () => {
    expect(bostonDayHour(new Date('2026-11-28T03:30:00Z'))).toEqual({
      day: '2026-11-27',
      hour: 22,
    });
    expect(bostonDayHour(new Date('2026-07-01T04:10:00Z'))).toEqual({ day: '2026-07-01', hour: 0 });
  });
});

describe('trip_metrics (6.3)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const count = async () =>
    (await db.client.query<{ n: number }>('SELECT count(*)::int AS n FROM public.trip_metrics'))
      .rows[0]?.n;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    app = await buildApp({ tilesDir: await tempDir(), db: pool, geocode: null });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('has exactly the spec columns: nothing that could hold a place, text, or an id', async () => {
    const cols = await db.client.query<{
      column_name: string;
      data_type: string;
      udt_name: string;
    }>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'trip_metrics' ORDER BY ordinal_position`,
    );
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      'trip_metric_id',
      'trip_metric_day',
      'trip_metric_hour',
      'trip_metric_preference',
      'trip_metric_modes',
      'trip_metric_option_count',
      'trip_metric_rank_chosen',
      'trip_metric_duration_bucket',
      'trip_metric_reroute_count',
      'trip_metric_final_state',
    ]);
    expect(cols.rows.some((c) => /geo|point|json/i.test(c.udt_name))).toBe(false);
    expect(cols.rows.some((c) => /timestamp/.test(c.data_type))).toBe(false);
  });

  it('stores a finished trip with the day and hour set by the server', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/metrics/trip', payload: metric });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ stored: true });
    const rows = await db.client.query(
      `SELECT trip_metric_preference, trip_metric_modes, trip_metric_option_count,
              trip_metric_rank_chosen, trip_metric_duration_bucket, trip_metric_reroute_count,
              trip_metric_final_state, trip_metric_hour BETWEEN 0 AND 23 AS hour_ok,
              trip_metric_day IS NOT NULL AS day_ok
         FROM public.trip_metrics`,
    );
    expect(rows.rows).toEqual([
      {
        trip_metric_preference: 'fastest',
        trip_metric_modes: ['subway', 'walk'],
        trip_metric_option_count: 5,
        trip_metric_rank_chosen: 1,
        trip_metric_duration_bucket: '15_30',
        trip_metric_reroute_count: 1,
        trip_metric_final_state: 'arrived',
        hour_ok: true,
        day_ok: true,
      },
    ]);
  });

  it('refuses coordinates, text, ids, and anything outside the list', async () => {
    const before = await count();
    for (const payload of [
      { ...metric, from: { lon: -71.06, lat: 42.35 } },
      { ...metric, lat: 42.35, lon: -71.06 },
      { ...metric, address: '1 Beacon St' },
      { ...metric, session_id: 'abc' },
      { ...metric, day: '2026-11-28' },
      { ...metric, preference: 'scenic' },
      { ...metric, modes: ['subway', 'subway'] },
      { ...metric, modes: ['ferry'] },
      { ...metric, option_count: 1.5 },
      { ...metric, final_state: 'Harvard' },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/metrics/trip', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(await count()).toBe(before);
  });

  it('drops a metric while PostgreSQL is down, and does not store it later', async () => {
    const before = await count();
    const dead = new pg.Pool({ ...dbSettings(), database: db.name, max: 1 });
    await dead.end();
    const down = await buildApp({ tilesDir: await tempDir(), db: dead, geocode: null });
    try {
      const res = await down.inject({ method: 'POST', url: '/api/metrics/trip', payload: metric });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ stored: false });
    } finally {
      await down.close();
    }
    expect(await count()).toBe(before);
  });

  it('prunes rows older than 90 days and keeps the rest', async () => {
    await db.client.query('DELETE FROM public.trip_metrics');
    const now = new Date('2026-11-28T15:00:00Z');
    await storeTripMetric(pool, metric, new Date('2026-08-29T15:00:00Z')); // 91 days
    await storeTripMetric(pool, metric, new Date('2026-08-30T15:00:00Z')); // 90 days
    await storeTripMetric(pool, metric, now);
    expect(await pruneTripMetrics(pool, now)).toBe(1);
    expect(await count()).toBe(2);
  });
});
