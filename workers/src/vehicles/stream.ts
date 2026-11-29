// The one server-side MBTA V3 vehicle stream (PLAN 3.2, SPEC 12). Riders never
// connect to the MBTA; this worker holds the only connection.
//
// Events: reset = replace all; add/update = upsert if newer; remove = delete.
// Non-revenue vehicles are dropped (and removed if we held them). On a drop
// or a silent stream it reconnects with backoff 1, 2, 4, 8, 16 s, then every
// 30 s, with jitter; every reconnect starts with a fresh reset from the MBTA.

import { normalizeVehicle, type V3Vehicle, type Vehicle } from './normalize.js';
import { parseSse } from './sse.js';
import type { VehicleChange, VehicleState } from './state.js';

export const V3_BASE = 'https://api-v3.mbta.com';

/** Light rail, subway, and bus (GTFS route_type 0, 1, 3). */
export const VEHICLE_ROUTE_TYPES = [0, 1, 3];

export function vehiclesUrl(base: string = V3_BASE, routeTypes: number[] = VEHICLE_ROUTE_TYPES) {
  return `${base}/vehicles?filter[route_type]=${routeTypes.join(',')}`;
}

const BACKOFF_S = [1, 2, 4, 8, 16];
const MAX_BACKOFF_S = 30;

/** Delay before reconnect attempt n (0-based), in ms, with ±20% jitter. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = BACKOFF_S[attempt] ?? MAX_BACKOFF_S;
  return Math.round(base * 1000 * (0.8 + 0.4 * random()));
}

export interface StreamStats {
  connects: number;
  events: number;
  applied: number;
  stale: number;
  nonRevenue: number;
  invalid: number;
}

export interface StreamOptions {
  url: string;
  apiKey?: string | undefined;
  state: VehicleState;
  onChange?: (change: VehicleChange) => void;
  /** Connection events for logs. Never carries positions. */
  onStatus?: (msg: string) => void;
  signal?: AbortSignal;
  /** Reconnect when nothing arrives for this long (default 60 s). */
  idleMs?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => Date;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

export class StreamHttpError extends Error {
  constructor(readonly status: number) {
    super(`V3 stream answered HTTP ${status}`);
  }
}

/** Applies one SSE event to the state. Exported for tests. */
export function applyEvent(
  event: string,
  data: string,
  opts: Pick<StreamOptions, 'state' | 'onChange'>,
  stats: StreamStats,
  receivedAt: Date,
): void {
  const { state, onChange } = opts;
  const emit = (c: VehicleChange | null) => {
    if (c) {
      stats.applied++;
      onChange?.(c);
    }
  };
  const take = (r: V3Vehicle): Vehicle | null => {
    const n = normalizeVehicle(r, receivedAt);
    if (n.kind === 'vehicle') return n.vehicle;
    if (n.kind === 'non_revenue') {
      stats.nonRevenue++;
      emit(state.remove(n.vehicleId));
    } else stats.invalid++;
    return null;
  };

  stats.events++;
  if (event === 'reset') {
    const list = JSON.parse(data) as V3Vehicle[];
    emit(state.reset(list.map(take).filter((v): v is Vehicle => v !== null)));
  } else if (event === 'add' || event === 'update') {
    const v = take(JSON.parse(data) as V3Vehicle);
    if (v) {
      const c = state.upsert(v);
      if (c) emit(c);
      else stats.stale++;
    }
  } else if (event === 'remove') {
    const r = JSON.parse(data) as { id?: unknown };
    if (typeof r.id === 'string') emit(state.remove(r.id));
  }
}

/** Runs until the signal aborts. Resolves with the final stats. */
export async function runVehicleStream(opts: StreamOptions): Promise<StreamStats> {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => new Date());
  const idleMs = opts.idleMs ?? 60_000;
  const status = opts.onStatus ?? (() => undefined);
  const stats: StreamStats = {
    connects: 0,
    events: 0,
    applied: 0,
    stale: 0,
    nonRevenue: 0,
    invalid: 0,
  };
  let attempt = 0;

  while (!opts.signal?.aborted) {
    const conn = new AbortController();
    const stop = () => conn.abort();
    opts.signal?.addEventListener('abort', stop);
    let idle: ReturnType<typeof setTimeout> | undefined;
    const touch = () => {
      clearTimeout(idle);
      idle = setTimeout(() => conn.abort(new Error('stream went silent')), idleMs);
    };
    try {
      const headers: Record<string, string> = { accept: 'text/event-stream' };
      if (opts.apiKey) headers['x-api-key'] = opts.apiKey;
      touch();
      const res = await fetchFn(opts.url, { headers, signal: conn.signal });
      if (!res.ok || !res.body) throw new StreamHttpError(res.status);
      stats.connects++;
      status(`connected (attempt ${attempt + 1})`);
      let gotData = false;
      for await (const ev of parseSse(res.body as unknown as AsyncIterable<Uint8Array>, touch)) {
        applyEvent(ev.event, ev.data, opts, stats, now());
        if (!gotData) {
          gotData = true;
          attempt = 0; // a working connection resets the backoff
        }
      }
      status('stream ended');
    } catch (err) {
      if (opts.signal?.aborted) break;
      const reason =
        conn.signal.aborted && conn.signal.reason instanceof Error
          ? conn.signal.reason.message
          : err instanceof Error
            ? err.message
            : String(err);
      status(`disconnected: ${reason}`);
    } finally {
      clearTimeout(idle);
      opts.signal?.removeEventListener('abort', stop);
    }
    if (opts.signal?.aborted) break;
    const wait = backoffMs(attempt, opts.random);
    attempt++;
    status(`reconnecting in ${(wait / 1000).toFixed(1)} s`);
    await sleep(wait, opts.signal);
  }
  return stats;
}
