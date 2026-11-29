// PLAN 3.6, server side, against the real Redis from docker compose.

import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerMessage } from '../../shared/live-protocol.js';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import type { Vehicle } from '../../workers/src/vehicles/normalize.js';
import {
  redisUrl,
  RedisVehicleStore,
  type RedisClient,
} from '../../workers/src/vehicles/redis-store.js';
import { buildApp } from './app.js';
import { wants } from './live.js';

const vehicle = (
  id: string,
  lon: number,
  lat: number,
  updatedAt: string,
  extra: Partial<Vehicle> = {},
): Vehicle => ({
  vehicleId: id,
  routeId: 'Red',
  tripId: `trip-${id}`,
  stopId: null,
  label: null,
  directionId: 0,
  currentStatus: 'IN_TRANSIT_TO',
  currentStopSequence: null,
  bearing: null,
  speed: null,
  lon,
  lat,
  updatedAt: new Date(updatedAt).toISOString(),
  receivedAt: new Date(Date.parse(updatedAt) + 1000).toISOString(),
  ...extra,
});

// A small view around Park Street.
const VIEW: [number, number, number, number] = [-71.07, 42.35, -71.05, 42.36];
const PARK = { lon: -71.0624, lat: 42.3564 };
const QUINCY = { lon: -71.0057, lat: 42.2513 }; // far outside VIEW

class Inbox {
  readonly messages: ServerMessage[] = [];
  /** Arrival time of every upsert, for the throttle test. */
  readonly upsertTimes: number[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const msg = JSON.parse(String(d)) as ServerMessage;
      if (msg.type === 'upsert') this.upsertTimes.push(Date.now());
      this.messages.push(msg);
    });
  }
  async next(type: ServerMessage['type'], timeoutMs = 3000): Promise<ServerMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = this.messages.findIndex((m) => m.type === type);
      if (i >= 0) return this.messages.splice(i, 1)[0] as ServerMessage;
      if (Date.now() > deadline) throw new Error(`no ${type} message`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  drain(type: ServerMessage['type']): ServerMessage[] {
    const out = this.messages.filter((m) => m.type === type);
    this.messages.splice(0, this.messages.length, ...this.messages.filter((m) => m.type !== type));
    return out;
  }
}

describe('wants', () => {
  it('matches the padded view, the routes, or the trip', () => {
    const v = vehicle('a', QUINCY.lon, QUINCY.lat, '2026-11-27T10:00:00Z');
    expect(wants({ type: 'subscribe', bounds: VIEW }, v)).toBe(false);
    expect(wants({ type: 'subscribe', bounds: VIEW, routes: ['Red'] }, v)).toBe(true);
    expect(wants({ type: 'subscribe', trip_id: 'trip-a' }, v)).toBe(true);
    // Just off screen (inside the 25% padding) is sent, so it is ready when the map pans.
    expect(
      wants(
        { type: 'subscribe', bounds: VIEW },
        vehicle('b', -71.072, 42.355, '2026-11-27T10:00:00Z'),
      ),
    ).toBe(true);
    expect(wants({ type: 'subscribe' }, v)).toBe(false);
  });
});

describe('the /api/live WebSocket', () => {
  let redis: RedisClient;
  let sub: RedisClient;
  let store: RedisVehicleStore;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let url: string;
  const prefix = `test:${randomBytes(4).toString('hex')}:`;
  const open: WebSocket[] = [];

  const connect = async (subscribe?: object) => {
    const ws = new WebSocket(url);
    open.push(ws);
    const inbox = new Inbox(ws);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    if (subscribe) ws.send(JSON.stringify({ type: 'subscribe', ...subscribe }));
    return inbox;
  };

  beforeAll(async () => {
    redis = createClient({ url: redisUrl() });
    sub = redis.duplicate();
    await Promise.all([redis.connect(), sub.connect()]);
    store = new RedisVehicleStore(redis, prefix);
    app = await buildApp({
      tilesDir: await tempDir(),
      live: { store, subscriber: sub, heartbeatMs: 150, minUpdateIntervalMs: 400 },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/live`;
  });

  beforeEach(async () => {
    await store.apply({
      type: 'reset',
      vehicles: [
        vehicle('park', PARK.lon, PARK.lat, '2026-11-27T10:00:00Z'),
        vehicle('quincy', QUINCY.lon, QUINCY.lat, '2026-11-27T10:00:00Z', { routeId: 'Red' }),
        vehicle('bus', QUINCY.lon, QUINCY.lat, '2026-11-27T10:00:00Z', { routeId: '230' }),
      ],
    });
  });

  afterAll(async () => {
    for (const ws of open) ws.terminate();
    await app?.close();
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length) await redis.del(keys);
    await Promise.all([sub.quit(), redis.quit()]);
  });

  it('sends a snapshot of only the subscribed area, with as_of', async () => {
    const inbox = await connect({ bounds: VIEW });
    const snap = await inbox.next('snapshot');
    expect(snap.type === 'snapshot' && snap.vehicles.map((v) => v.vehicle_id)).toEqual(['park']);
    expect(snap.type === 'snapshot' && snap.as_of).toBe('2026-11-27T10:00:01.000Z');
    expect(snap.type === 'snapshot' && snap.vehicles[0]).toMatchObject({
      updated_at: '2026-11-27T10:00:00.000Z',
      received_at: '2026-11-27T10:00:01.000Z',
      bearing: null,
    });
  });

  it('adds routes and the rider trip wherever they are, and re-snapshots on a new subscribe', async () => {
    const inbox = await connect({ bounds: VIEW, routes: ['Red'] });
    const snap = await inbox.next('snapshot');
    expect(snap.type === 'snapshot' && snap.vehicles.map((v) => v.vehicle_id).sort()).toEqual([
      'park',
      'quincy',
    ]);
    inbox.ws.send(JSON.stringify({ type: 'subscribe', trip_id: 'trip-bus' }));
    const again = await inbox.next('snapshot');
    expect(again.type === 'snapshot' && again.vehicles.map((v) => v.vehicle_id)).toEqual(['bus']);
  });

  it('streams deltas: at most one per vehicle per window, the latest winning', async () => {
    const inbox = await connect({ bounds: VIEW });
    await inbox.next('snapshot');
    for (const s of [5, 10, 15]) {
      await store.apply({
        type: 'upsert',
        vehicle: vehicle(
          'park',
          PARK.lon + s / 100_000,
          PARK.lat,
          `2026-11-27T10:00:${String(s).padStart(2, '0')}Z`,
        ),
      });
    }
    await new Promise((r) => setTimeout(r, 1000));
    const ups = inbox.drain('upsert');
    const times = inbox.upsertTimes;
    // Three updates inside one 400 ms window arrive as one message; on a busy
    // machine the writes can straddle two windows. Either way: never more
    // than one delivery per window, fewer messages than updates, and the
    // newest position always arrives last.
    expect(ups.length).toBeGreaterThan(0);
    expect(ups.length).toBeLessThan(3);
    for (let i = 1; i < times.length; i++) {
      expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(390);
    }
    const last = ups.at(-1);
    expect(last?.type === 'upsert' && last.vehicle.updated_at).toBe('2026-11-27T10:00:15.000Z');
  });

  it('never sends vehicles outside the area, and removes ones that leave it', async () => {
    const inbox = await connect({ bounds: VIEW });
    await inbox.next('snapshot');
    await store.apply({
      type: 'upsert',
      vehicle: vehicle('bus', QUINCY.lon, QUINCY.lat + 0.001, '2026-11-27T10:01:00Z', {
        routeId: '230',
      }),
    });
    await store.apply({
      type: 'upsert',
      vehicle: vehicle('park', QUINCY.lon, QUINCY.lat, '2026-11-27T10:01:00Z'),
    });
    const removed = await inbox.next('remove');
    expect(removed).toEqual({ type: 'remove', vehicle_id: 'park' });
    await new Promise((r) => setTimeout(r, 500));
    expect(inbox.drain('upsert')).toEqual([]);
  });

  it('passes on removes and sends a fresh snapshot after a reset', async () => {
    const inbox = await connect({ bounds: VIEW });
    await inbox.next('snapshot');
    await store.apply({ type: 'remove', vehicleId: 'park' });
    expect(await inbox.next('remove')).toEqual({ type: 'remove', vehicle_id: 'park' });
    await store.apply({
      type: 'reset',
      vehicles: [vehicle('new', PARK.lon, PARK.lat, '2026-11-27T11:00:00Z')],
    });
    const snap = await inbox.next('snapshot');
    expect(snap.type === 'snapshot' && snap.vehicles.map((v) => v.vehicle_id)).toEqual(['new']);
  });

  it('sends heartbeats', async () => {
    const inbox = await connect({ bounds: VIEW });
    const hb = await inbox.next('heartbeat');
    expect(hb.type === 'heartbeat' && Date.parse(hb.at)).toBeGreaterThan(0);
    // as_of: when the server last received a change, so clients can spot a dead feed.
    expect(hb.type === 'heartbeat' && hb.as_of).toBe('2026-11-27T10:00:01.000Z');
    expect(hb.type === 'heartbeat' && hb.store).toBe('ok');
  });

  it('says store "down" in heartbeats while Redis cannot be read (6.1c)', async () => {
    const inbox = await connect({ bounds: VIEW });
    const spy = vi.spyOn(store, 'asOf').mockRejectedValue(new Error('The client is closed'));
    try {
      let hb = await inbox.next('heartbeat');
      // One heartbeat may already have been in flight with the old answer.
      if (hb.type === 'heartbeat' && hb.store === 'ok') hb = await inbox.next('heartbeat');
      expect(hb).toMatchObject({ type: 'heartbeat', as_of: null, store: 'down' });
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects a malformed subscribe without closing', async () => {
    const inbox = await connect({ bounds: [10, 10, 0, 0] });
    expect(await inbox.next('error')).toEqual({
      type: 'error',
      error: 'invalid subscribe message',
    });
    inbox.ws.send('not json');
    expect(await inbox.next('error')).toMatchObject({ type: 'error' });
    expect(inbox.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('refuses upgrades on other paths', async () => {
    const ws = new WebSocket(url.replace('/api/live', '/api/other'));
    open.push(ws);
    const outcome = await new Promise((resolve) => {
      ws.once('open', () => resolve('open'));
      ws.once('error', () => resolve('error'));
      ws.once('unexpected-response', () => resolve('error'));
    });
    expect(outcome).toBe('error');
  });
});
