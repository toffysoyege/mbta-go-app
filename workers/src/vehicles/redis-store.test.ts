// PLAN 3.4 against the real Redis 7 from docker compose (make test starts it).
// Each test run uses its own key prefix and removes its keys afterwards.

import { randomBytes } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vehicle } from './normalize.js';
import { redisUrl, RedisVehicleStore, type ChangeSignal, type RedisClient } from './redis-store.js';

const vehicle = (id: string, updatedAt: string, extra: Partial<Vehicle> = {}): Vehicle => ({
  vehicleId: id,
  routeId: 'Red',
  tripId: 'T1',
  stopId: null,
  label: null,
  directionId: 0,
  currentStatus: 'IN_TRANSIT_TO',
  currentStopSequence: null,
  bearing: null,
  speed: null,
  lon: -71.06,
  lat: 42.35,
  updatedAt: new Date(updatedAt).toISOString(),
  receivedAt: new Date(Date.parse(updatedAt) + 2000).toISOString(),
  ...extra,
});

describe('RedisVehicleStore', () => {
  let redis: RedisClient;
  let sub: RedisClient;
  let store: RedisVehicleStore;
  const prefix = `test:${randomBytes(4).toString('hex')}:`;
  const signals: ChangeSignal[] = [];

  beforeAll(async () => {
    redis = createClient({ url: redisUrl() });
    sub = redis.duplicate();
    await Promise.all([redis.connect(), sub.connect()]);
    store = new RedisVehicleStore(redis, prefix);
    await store.subscribe(sub, (s) => signals.push(s));
  });

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length) await redis.del(keys);
    await Promise.all([sub.quit(), redis.quit()]);
  });

  const waitForSignals = async (n: number) => {
    for (let i = 0; i < 50 && signals.length < n; i++) await new Promise((r) => setTimeout(r, 20));
    return signals.splice(0);
  };

  it('replaces everything on reset and signals it without data', async () => {
    await store.apply({ type: 'upsert', vehicle: vehicle('stale', '2026-11-27T09:00:00Z') });
    await store.apply({
      type: 'reset',
      vehicles: [vehicle('a', '2026-11-27T10:00:00Z'), vehicle('b', '2026-11-27T10:00:01Z')],
    });
    const snap = await store.snapshot();
    expect(snap.vehicles.map((v) => v.vehicleId).sort()).toEqual(['a', 'b']);
    expect(snap.asOf).toBe('2026-11-27T10:00:03.000Z');
    const got = await waitForSignals(2);
    expect(got.map((s) => s.type)).toEqual(['upsert', 'reset']);
    expect(got[1]).toEqual({ seq: 2, type: 'reset' });
    expect(JSON.stringify(got)).not.toMatch(/lat|lon|-71/);
  });

  it('upserts only newer updates, and signals only what it applied', async () => {
    expect(
      await store.apply({
        type: 'upsert',
        vehicle: vehicle('a', '2026-11-27T10:00:30Z', { bearing: 90 }),
      }),
    ).toBe(true);
    // Older and equal updates are ignored, even if they arrive later.
    expect(
      await store.apply({
        type: 'upsert',
        vehicle: vehicle('a', '2026-11-27T10:00:10Z', { bearing: 0 }),
      }),
    ).toBe(false);
    expect(
      await store.apply({
        type: 'upsert',
        vehicle: vehicle('a', '2026-11-27T10:00:30Z', { bearing: 1 }),
      }),
    ).toBe(false);
    expect((await store.get(['a']))[0]?.bearing).toBe(90);
    const got = await waitForSignals(1);
    expect(got).toEqual([{ seq: 3, type: 'upsert', ids: ['a'] }]);
  });

  it('removes a vehicle and signals it; removing a missing one does nothing', async () => {
    expect(await store.apply({ type: 'remove', vehicleId: 'b' })).toBe(true);
    expect(await store.apply({ type: 'remove', vehicleId: 'b' })).toBe(false);
    expect(await store.get(['a', 'b'])).toHaveLength(1);
    const got = await waitForSignals(1);
    expect(got).toEqual([{ seq: 4, type: 'remove', ids: ['b'] }]);
    expect((await store.snapshot()).seq).toBe(4);
  });
});
