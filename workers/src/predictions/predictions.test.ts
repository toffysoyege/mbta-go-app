import { createClient } from 'redis';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { redisUrl, type RedisClient } from '../vehicles/redis-store.js';
import {
  activeTrips,
  markActive,
  MAX_TRIPS_PER_REQUEST,
  normalizePrediction,
  pollPredictions,
  predictionsUrls,
  readPredictions,
  storePredictions,
  TRIP_ID_PATTERN,
} from './predictions.js';

const v3 = (trip: string, stop: string, seq: number, departure: string | null) => ({
  id: `prediction-${trip}-${stop}-${seq}`,
  type: 'prediction',
  attributes: {
    arrival_time: departure,
    departure_time: departure,
    stop_sequence: seq,
    status: null,
    schedule_relationship: null,
  },
  relationships: {
    trip: { data: { id: trip, type: 'trip' } },
    stop: { data: { id: stop, type: 'stop' } },
    vehicle: { data: { id: 'R-5478', type: 'vehicle' } },
    route: { data: { id: 'Red', type: 'route' } },
  },
});

describe('predictionsUrls', () => {
  it('asks for every trip in one request, and batches long lists', () => {
    expect(predictionsUrls(['T1', 'T2'], 'http://v3')).toEqual([
      'http://v3/predictions?filter[trip]=T1,T2',
    ]);
    const many = Array.from({ length: MAX_TRIPS_PER_REQUEST + 1 }, (_, i) => `T${i}`);
    expect(predictionsUrls(many, 'http://v3')).toHaveLength(2);
  });

  it('accepts MBTA trip ids and refuses anything that could change the URL', () => {
    for (const ok of ['71234567', 'Base-772221-5208', 'CR-Weekday-Fall-26-509', 'a.b:c_d']) {
      expect(TRIP_ID_PATTERN.test(ok)).toBe(true);
    }
    for (const bad of ['', 'a,b', 'a&b', 'a b', '../x', 'x'.repeat(129)]) {
      expect(TRIP_ID_PATTERN.test(bad)).toBe(false);
    }
  });
});

describe('normalizePrediction', () => {
  it('keeps the trip, stop, sequence, times, and vehicle', () => {
    expect(normalizePrediction(v3('T1', '70075', 3, '2026-11-30T10:04:00-05:00'))).toEqual({
      trip_id: 'T1',
      stop_id: '70075',
      stop_sequence: 3,
      arrival_time: '2026-11-30T15:04:00.000Z',
      departure_time: '2026-11-30T15:04:00.000Z',
      status: null,
      schedule_relationship: null,
      vehicle_id: 'R-5478',
    });
  });

  it('keeps unknown times null, never zero, and drops a prediction with no trip', () => {
    const p = normalizePrediction({
      attributes: { stop_sequence: 'x' },
      relationships: { trip: { data: { id: 'T' } } },
    });
    expect(p).toMatchObject({
      arrival_time: null,
      departure_time: null,
      stop_sequence: null,
      stop_id: null,
      vehicle_id: null,
    });
    expect(normalizePrediction({ attributes: {} })).toBeNull();
  });
});

describe('pollPredictions', () => {
  it('sends the key, groups by trip in stop order, and takes Last-Modified as the source time', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response(
        JSON.stringify({
          data: [
            v3('T1', 'b', 5, '2026-11-30T15:10:00Z'),
            v3('T1', 'a', 2, '2026-11-30T15:05:00Z'),
          ],
        }),
        { headers: { 'last-modified': 'Mon, 30 Nov 2026 15:00:00 GMT' } },
      );
    }) as unknown as typeof fetch;
    const r = await pollPredictions({
      tripIds: ['T1', 'T2'],
      apiKey: 'k',
      base: 'http://v3',
      fetchFn,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('http://v3/predictions?filter[trip]=T1,T2');
    expect(seen[0]?.headers['x-api-key']).toBe('k');
    if (r.status !== 'ok') throw new Error(r.reason);
    expect(r.sourceTime).toBe('2026-11-30T15:00:00.000Z');
    expect(r.byTrip.get('T1')?.map((p) => p.stop_id)).toEqual(['a', 'b']);
    // A trip V3 has nothing for is known to be empty, not missing.
    expect(r.byTrip.get('T2')).toEqual([]);
  });

  it('reports HTTP errors, bad bodies, and network failures', async () => {
    const answer = (res: Response | Error) =>
      (async () => {
        if (res instanceof Error) throw res;
        return res;
      }) as unknown as typeof fetch;
    expect(
      await pollPredictions({ tripIds: ['T'], fetchFn: answer(new Response('', { status: 429 })) }),
    ).toEqual({
      status: 'error',
      reason: 'HTTP 429',
    });
    expect(
      await pollPredictions({ tripIds: ['T'], fetchFn: answer(new Response('{"errors":[]}')) }),
    ).toEqual({ status: 'error', reason: 'not JSON:API' });
    expect(
      await pollPredictions({ tripIds: ['T'], fetchFn: answer(new Error('offline')) }),
    ).toEqual({
      status: 'error',
      reason: 'offline',
    });
  });
});

describe('Redis active trips and stored predictions', () => {
  const prefix = `test:pred:${process.pid}:`;
  let redis: RedisClient;
  beforeEach(async () => {
    if (!redis) {
      redis = createClient({ url: redisUrl() });
      await redis.connect();
    }
    const left = await redis.keys(`${prefix}*`);
    if (left.length) await redis.del(left);
  });
  afterAll(async () => {
    const left = await redis.keys(`${prefix}*`);
    if (left.length) await redis.del(left);
    await redis.quit();
  });

  it('keeps a trip active for a minute after a rider last asked', async () => {
    const t0 = new Date('2026-11-30T15:00:00Z');
    await markActive(redis, 'T1', t0, prefix);
    await markActive(redis, 'T2', new Date(t0.getTime() + 30_000), prefix);
    expect((await activeTrips(redis, new Date(t0.getTime() + 45_000), prefix)).sort()).toEqual([
      'T1',
      'T2',
    ]);
    expect(await activeTrips(redis, new Date(t0.getTime() + 75_000), prefix)).toEqual(['T2']);
    expect(await activeTrips(redis, new Date(t0.getTime() + 120_000), prefix)).toEqual([]);
  });

  it('stores each trip with the source and received times, and expires it', async () => {
    const received = new Date('2026-11-30T15:00:05Z');
    await storePredictions(
      redis,
      new Map([
        [
          'T1',
          [
            {
              stop_id: 'a',
              stop_sequence: 1,
              arrival_time: null,
              departure_time: '2026-11-30T15:05:00.000Z',
              status: null,
              schedule_relationship: null,
              vehicle_id: null,
            },
          ],
        ],
        ['T2', []],
      ]),
      '2026-11-30T15:00:00.000Z',
      received,
      prefix,
    );
    expect(await readPredictions(redis, 'T1', prefix)).toMatchObject({
      trip_id: 'T1',
      source_time: '2026-11-30T15:00:00.000Z',
      received_at: '2026-11-30T15:00:05.000Z',
      predictions: [{ stop_id: 'a' }],
    });
    expect((await readPredictions(redis, 'T2', prefix))?.predictions).toEqual([]);
    expect(await readPredictions(redis, 'T3', prefix)).toBeNull();
    const ttl = await redis.ttl(`${prefix}predictions:trip:T1`);
    expect(ttl).toBeGreaterThan(200);
    expect(ttl).toBeLessThanOrEqual(300);
  });
});
