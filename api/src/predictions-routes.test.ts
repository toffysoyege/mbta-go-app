import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { activeTrips, storePredictions } from '../../workers/src/predictions/predictions.js';
import { redisUrl, type RedisClient } from '../../workers/src/vehicles/redis-store.js';
import { buildApp } from './app.js';

const prefix = `test:predapi:${process.pid}:`;
const now = new Date('2026-11-30T15:00:00Z');
let redis: RedisClient;

beforeAll(async () => {
  redis = createClient({ url: redisUrl() });
  await redis.connect();
});
afterAll(async () => {
  const left = await redis.keys(`${prefix}*`);
  if (left.length) await redis.del(left);
  await redis.quit();
});

const app = async () =>
  buildApp({
    tilesDir: await tempDir(),
    predictions: { redis, keyPrefix: prefix, now: () => now },
    geocode: null,
  });

describe('GET /api/trips/:trip_id/predictions', () => {
  it('marks the trip active and says pending until the worker has polled it', async () => {
    const a = await app();
    const res = await a.inject({ method: 'GET', url: '/api/trips/77909965/predictions' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      trip_id: '77909965',
      as_of: now.toISOString(),
      status: 'pending',
      source_time: null,
      received_at: null,
      predictions: null,
    });
    expect(await activeTrips(redis, now, prefix)).toContain('77909965');
    await a.close();
  });

  it('answers with the stored predictions, the source time, and our received time', async () => {
    await storePredictions(
      redis,
      new Map([
        [
          'T-red',
          [
            {
              stop_id: '70075',
              stop_sequence: 70,
              arrival_time: '2026-11-30T15:04:00.000Z',
              departure_time: '2026-11-30T15:05:00.000Z',
              status: null,
              schedule_relationship: null,
              vehicle_id: 'R-1',
            },
          ],
        ],
      ]),
      '2026-11-30T14:59:40.000Z',
      new Date('2026-11-30T14:59:41Z'),
      prefix,
    );
    const a = await app();
    const res = await a.inject({ method: 'GET', url: '/api/trips/T-red/predictions' });
    expect(res.json()).toMatchObject({
      status: 'ok',
      source_time: '2026-11-30T14:59:40.000Z',
      received_at: '2026-11-30T14:59:41.000Z',
      predictions: [{ stop_id: '70075', departure_time: '2026-11-30T15:05:00.000Z' }],
    });
    await a.close();
  });

  it('refuses a trip id that is not a GTFS id', async () => {
    const a = await app();
    for (const bad of ['a%2Cb', 'a%20b', 'x'.repeat(129)]) {
      const res = await a.inject({ method: 'GET', url: `/api/trips/${bad}/predictions` });
      // 400 from our check; 414 when Fastify's own 100-character parameter limit refuses first.
      expect([400, 414]).toContain(res.statusCode);
    }
    await a.close();
  });

  it('says live times are unavailable when Redis is down', async () => {
    const down = createClient({ url: redisUrl() });
    await down.connect();
    await down.quit();
    const a = await buildApp({
      tilesDir: await tempDir(),
      predictions: { redis: down, keyPrefix: prefix },
      geocode: null,
    });
    const res = await a.inject({ method: 'GET', url: '/api/trips/T1/predictions' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'Live times unavailable, showing schedules.' });
    await a.close();
  });
});
