import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveVehicle, ServerMessage } from '../../../shared/live-protocol';
import { reconnectDelayMs } from '../../../shared/live-protocol';
import { LiveClient, type SocketLike } from './client';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }
  // Test helpers: what the server would do.
  accept() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(msg: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const v = (id: string, updated: string, lon = -71.06): LiveVehicle => ({
  vehicle_id: id,
  route_id: 'Red',
  trip_id: 'T1',
  stop_id: null,
  label: null,
  direction_id: 0,
  current_status: 'IN_TRANSIT_TO',
  current_stop_sequence: null,
  bearing: null,
  speed: null,
  lon,
  lat: 42.35,
  updated_at: updated,
  received_at: updated,
});

describe('LiveClient', () => {
  let sockets: FakeSocket[];
  let client: LiveClient;
  const statuses: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    statuses.length = 0;
    client = new LiveClient({
      url: 'ws://x/api/live',
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onStatus: (s) => statuses.push(s),
      random: () => 0.5,
    });
  });

  afterEach(() => {
    client.stop();
    vi.useRealTimers();
  });

  it('subscribes on open, takes the snapshot, and ignores deltas that are not newer', () => {
    client.subscribe({ bounds: [-71.1, 42.3, -71.0, 42.4] });
    client.start();
    sockets[0]?.accept();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toEqual({
      type: 'subscribe',
      bounds: [-71.1, 42.3, -71.0, 42.4],
    });
    sockets[0]?.push({
      type: 'snapshot',
      as_of: '2026-11-27T10:00:01Z',
      vehicles: [v('a', '2026-11-27T10:00:00Z')],
    });
    expect(client.status).toBe('live');
    expect(client.asOf).toBe('2026-11-27T10:00:01Z');

    sockets[0]?.push({ type: 'upsert', vehicle: v('a', '2026-11-27T09:59:00Z', -70) });
    sockets[0]?.push({ type: 'upsert', vehicle: v('a', '2026-11-27T10:00:00Z', -70) });
    expect(client.vehicles.get('a')?.lon).toBe(-71.06);
    sockets[0]?.push({ type: 'upsert', vehicle: v('a', '2026-11-27T10:00:10Z', -70) });
    expect(client.vehicles.get('a')?.lon).toBe(-70);
    sockets[0]?.push({ type: 'remove', vehicle_id: 'a' });
    expect(client.vehicles.size).toBe(0);
  });

  it('sends a new subscription straight away when the map moves', () => {
    client.start();
    sockets[0]?.accept();
    client.subscribe({ bounds: [0, 0, 1, 1], trip_id: 'T9' });
    expect(JSON.parse(sockets[0]?.sent.at(-1) ?? '{}')).toEqual({
      type: 'subscribe',
      bounds: [0, 0, 1, 1],
      trip_id: 'T9',
    });
  });

  it('reconnects with 1, 2, 4 s backoff and starts over from a fresh snapshot', () => {
    client.start();
    sockets[0]?.accept();
    sockets[0]?.push({
      type: 'snapshot',
      as_of: null,
      vehicles: [v('old', '2026-11-27T10:00:00Z')],
    });
    sockets[0]?.close();
    expect(client.status).toBe('reconnecting');

    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]?.close(); // fails before opening
    vi.advanceTimersByTime(2000);
    expect(sockets).toHaveLength(3);
    sockets[2]?.close();
    vi.advanceTimersByTime(3999);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(4);

    sockets[3]?.accept();
    expect(JSON.parse(sockets[3]?.sent[0] ?? '{}').type).toBe('subscribe');
    sockets[3]?.push({
      type: 'snapshot',
      as_of: null,
      vehicles: [v('new', '2026-11-27T10:05:00Z')],
    });
    expect([...client.vehicles.keys()]).toEqual(['new']);
    expect(client.status).toBe('live');

    // A working connection resets the backoff to 1 s.
    sockets[3]?.close();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(5);
  });

  it('reconnects when the server goes silent for 30 s, but not while heartbeats arrive', () => {
    client.start();
    sockets[0]?.accept();
    sockets[0]?.push({ type: 'snapshot', as_of: null, vehicles: [] });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(15_000);
      sockets[0]?.push({ type: 'heartbeat', at: new Date().toISOString(), as_of: null });
    }
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(30_000);
    expect(sockets[0]?.readyState).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
  });

  it('notes Redis down from a heartbeat or snapshot error, keeps as_of, and re-snapshots when it is back', () => {
    client.start();
    sockets[0]?.accept();
    sockets[0]?.push({ type: 'snapshot', as_of: '2026-11-27T10:00:00Z', vehicles: [] });
    expect(client.storeDown).toBe(false);
    const sentBefore = sockets[0]?.sent.length ?? 0;

    sockets[0]?.push({
      type: 'heartbeat',
      at: new Date().toISOString(),
      as_of: null,
      store: 'down',
    });
    expect(client.storeDown).toBe(true);
    expect(client.asOf).toBe('2026-11-27T10:00:00Z');

    sockets[0]?.push({
      type: 'heartbeat',
      at: new Date().toISOString(),
      as_of: '2026-11-27T10:05:00Z',
      store: 'ok',
    });
    expect(client.storeDown).toBe(false);
    expect(client.asOf).toBe('2026-11-27T10:05:00Z');
    // A fresh subscribe, so the server sends a fresh snapshot.
    expect(sockets[0]?.sent.length).toBe(sentBefore + 1);
    expect(JSON.parse(sockets[0]?.sent.at(-1) ?? '{}')).toMatchObject({ type: 'subscribe' });

    sockets[0]?.push({ type: 'error', error: 'live data unavailable' });
    expect(client.storeDown).toBe(true);
  });

  it('stops for good when told to', () => {
    client.start();
    sockets[0]?.accept();
    client.stop();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(statuses.at(-1)).toBe('stopped');
  });
});

describe('reconnectDelayMs', () => {
  it('follows SPEC 12: 1, 2, 4, 8, 16 s, then every 30 s, with jitter', () => {
    expect([0, 1, 2, 3, 4, 5, 8].map((n) => reconnectDelayMs(n, () => 0.5))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(reconnectDelayMs(0, () => 0)).toBe(800);
    expect(reconnectDelayMs(0, () => 1)).toBe(1200);
  });
});
