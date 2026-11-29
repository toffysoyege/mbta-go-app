import { describe, expect, it } from 'vitest';
import { normalizeVehicle, type V3Vehicle } from './normalize.js';
import { parseSse } from './sse.js';
import { VehicleState } from './state.js';
import { backoffMs, runVehicleStream, vehiclesUrl } from './stream.js';

const enc = new TextEncoder();
async function* chunks(...parts: string[]) {
  for (const p of parts) yield enc.encode(p);
}
const collect = async <T>(it: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
};

const at = new Date('2026-11-27T15:00:05Z');
const v3 = (id: string, over: Record<string, unknown> = {}, rel: Record<string, string> = {}) =>
  ({
    type: 'vehicle',
    id,
    attributes: {
      latitude: 42.3564,
      longitude: -71.0624,
      bearing: 180,
      speed: 8.5,
      current_status: 'IN_TRANSIT_TO',
      current_stop_sequence: 50,
      direction_id: 0,
      label: '1850',
      revenue: 'REVENUE',
      updated_at: '2026-11-27T10:00:00-05:00',
      ...over,
    },
    relationships: Object.fromEntries(
      Object.entries({ route: 'Red', trip: 'T1', stop: '70075', ...rel }).map(([k, v]) => [
        k,
        { data: { id: v, type: k } },
      ]),
    ),
  }) satisfies V3Vehicle;

describe('parseSse', () => {
  it('splits events across chunk boundaries and skips comments', async () => {
    const events = await collect(
      parseSse(
        chunks(
          ': keep-alive\n\nevent: res',
          'et\ndata: [1,\ndata: 2]\n\nevent: update\r\ndata: {"a":1}\r\n\r\n',
          'data: no-event-name\n\n',
        ),
      ),
    );
    expect(events).toEqual([
      { event: 'reset', data: '[1,\n2]' },
      { event: 'update', data: '{"a":1}' },
      { event: 'message', data: 'no-event-name' },
    ]);
  });
});

describe('normalizeVehicle', () => {
  it('maps a V3 vehicle, keeping the feed time and our received time', () => {
    expect(normalizeVehicle(v3('y1'), at)).toEqual({
      kind: 'vehicle',
      vehicle: {
        vehicleId: 'y1',
        routeId: 'Red',
        tripId: 'T1',
        stopId: '70075',
        label: '1850',
        directionId: 0,
        currentStatus: 'IN_TRANSIT_TO',
        currentStopSequence: 50,
        bearing: 180,
        speed: 8.5,
        lon: -71.0624,
        lat: 42.3564,
        updatedAt: '2026-11-27T15:00:00.000Z',
        receivedAt: '2026-11-27T15:00:05.000Z',
      },
    });
  });

  it('keeps unknown bearing, speed, and status null instead of zero', () => {
    const n = normalizeVehicle(
      v3('y1', { bearing: null, speed: null, current_status: 'WEIRD', direction_id: null }),
      at,
    );
    expect(n.kind === 'vehicle' && n.vehicle).toMatchObject({
      bearing: null,
      speed: null,
      currentStatus: null,
      directionId: null,
    });
  });

  it('drops non-revenue vehicles and rejects ones with no position or time', () => {
    expect(normalizeVehicle(v3('y1', { revenue: 'NON_REVENUE' }), at)).toEqual({
      kind: 'non_revenue',
      vehicleId: 'y1',
    });
    expect(normalizeVehicle(v3('y1', { latitude: null }), at).kind).toBe('invalid');
    expect(normalizeVehicle(v3('y1', { updated_at: 'soon' }), at).kind).toBe('invalid');
    expect(normalizeVehicle({ type: 'stop', id: 'x' }, at).kind).toBe('invalid');
  });
});

describe('VehicleState', () => {
  const vehicle = (id: string, updated: string) => {
    const n = normalizeVehicle(v3(id, { updated_at: updated }), at);
    if (n.kind !== 'vehicle') throw new Error('bad fixture');
    return n.vehicle;
  };

  it('upserts only newer updates and ignores equal or older ones', () => {
    const s = new VehicleState();
    expect(s.upsert(vehicle('y1', '2026-11-27T10:00:00Z'))?.type).toBe('upsert');
    expect(s.upsert(vehicle('y1', '2026-11-27T09:59:59Z'))).toBeNull();
    expect(s.upsert(vehicle('y1', '2026-11-27T10:00:00Z'))).toBeNull();
    expect(s.upsert(vehicle('y1', '2026-11-27T10:00:10Z'))?.type).toBe('upsert');
    expect(s.get('y1')?.updatedAt).toBe('2026-11-27T10:00:10.000Z');
  });

  it('replaces everything on reset and deletes on remove', () => {
    const s = new VehicleState();
    s.upsert(vehicle('old', '2026-11-27T10:00:00Z'));
    s.reset([vehicle('a', '2026-11-27T10:00:00Z'), vehicle('b', '2026-11-27T10:00:00Z')]);
    expect(s.all().map((v) => v.vehicleId)).toEqual(['a', 'b']);
    expect(s.remove('a')).toEqual({ type: 'remove', vehicleId: 'a' });
    expect(s.remove('a')).toBeNull();
    expect(s.size).toBe(1);
  });
});

describe('backoffMs', () => {
  it('waits 1, 2, 4, 8, 16, then 30 s, with jitter of ±20%', () => {
    const mid = () => 0.5;
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n, mid))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(backoffMs(0, () => 0)).toBe(800);
    expect(backoffMs(5, () => 1)).toBe(36000);
  });
});

describe('vehiclesUrl', () => {
  it('asks for light rail, subway, and bus in one stream', () => {
    expect(vehiclesUrl()).toBe('https://api-v3.mbta.com/vehicles?filter[route_type]=0,1,3');
  });
});

describe('runVehicleStream', () => {
  const sse = (...events: [string, unknown][]) =>
    events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const streamResponse = (body: string, then?: () => void) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(enc.encode(body));
          c.close();
          then?.();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );

  it('applies reset, add, update, and remove, dropping stale and non-revenue updates', async () => {
    const state = new VehicleState();
    const abort = new AbortController();
    const seen: string[] = [];
    let sentKey: string | null = null;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sentKey = (init.headers as Record<string, string>)['x-api-key'] ?? null;
      return streamResponse(
        sse(
          ['reset', [v3('a'), v3('b'), v3('deadhead', { revenue: 'NON_REVENUE' })]],
          ['add', v3('c', {}, { route: '1' })],
          ['update', v3('a', { updated_at: '2026-11-27T10:00:30-05:00', bearing: 90 })],
          ['update', v3('a', { updated_at: '2026-11-27T09:00:00-05:00', bearing: 0 })],
          ['update', v3('b', { revenue: 'NON_REVENUE', updated_at: '2026-11-27T10:01:00-05:00' })],
          ['remove', { type: 'vehicle', id: 'c' }],
        ),
        () => abort.abort(),
      );
    }) as unknown as typeof fetch;

    const stats = await runVehicleStream({
      url: 'http://v3/vehicles',
      apiKey: 'test-key',
      state,
      fetchFn,
      signal: abort.signal,
      onChange: (c) => seen.push(c.type),
      sleep: async () => undefined,
    });
    expect(sentKey).toBe('test-key');
    expect(state.all().map((v) => [v.vehicleId, v.bearing])).toEqual([['a', 90]]);
    expect(seen).toEqual(['reset', 'upsert', 'upsert', 'remove', 'remove']);
    expect(stats).toMatchObject({ connects: 1, events: 6, stale: 1, nonRevenue: 2 });
  });

  it('reconnects with backoff after drops and errors, and each reconnect resets', async () => {
    const state = new VehicleState();
    const abort = new AbortController();
    const waits: number[] = [];
    let call = 0;
    const fetchFn = (async () => {
      call++;
      if (call === 1) throw new TypeError('fetch failed');
      if (call === 2) return new Response('nope', { status: 503 });
      if (call === 3) return streamResponse(sse(['reset', [v3('a'), v3('b')]]));
      // After a working connection the backoff starts over at 1 s.
      return streamResponse(sse(['reset', [v3('z')]]), () => abort.abort());
    }) as unknown as typeof fetch;
    const status: string[] = [];
    await runVehicleStream({
      url: 'http://v3/vehicles',
      state,
      fetchFn,
      signal: abort.signal,
      random: () => 0.5,
      sleep: async (ms) => {
        waits.push(ms);
      },
      onStatus: (m) => status.push(m),
    });
    expect(waits).toEqual([1000, 2000, 1000]);
    expect(state.all().map((v) => v.vehicleId)).toEqual(['z']);
    expect(status).toContain('disconnected: fetch failed');
    expect(status).toContain('disconnected: V3 stream answered HTTP 503');
  });

  it('reconnects when the stream goes silent', async () => {
    const abort = new AbortController();
    let call = 0;
    const fetchFn = (async (_u: string, init: RequestInit) => {
      call++;
      if (call === 2) abort.abort();
      // A stream that sends a reset and then nothing at all.
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(enc.encode(sse(['reset', [v3('a')]])));
            // Like a real fetch body: errors on abort, even one that already happened.
            if (init.signal?.aborted) c.error(new Error('aborted'));
            init.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
          },
        }),
      );
    }) as unknown as typeof fetch;
    const status: string[] = [];
    await runVehicleStream({
      url: 'http://v3/vehicles',
      state: new VehicleState(),
      fetchFn,
      signal: abort.signal,
      idleMs: 50,
      sleep: async () => undefined,
      onStatus: (m) => status.push(m),
    });
    expect(status).toContain('disconnected: stream went silent');
    expect(call).toBe(2);
  });
});
