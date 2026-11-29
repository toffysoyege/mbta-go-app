// Predictions for active trips only (PLAN 5.3, SPEC 12): every 15 s, one V3
// request for every trip_id a rider is following, never one per rider. The
// API marks a trip active each time a rider asks for it; the worker polls
// trips asked for in the last minute and keeps the answer in Redis with the
// source's time (V3 Last-Modified) and our received time.
//
// Keys, under a prefix (default "live:"):
//   predictions:active        sorted set: trip_id -> last asked (ms)
//   predictions:trip:<id>     JSON TripPredictions, expires after 5 min

import type { RedisClient } from '../vehicles/redis-store.js';

export const PREDICTIONS_INTERVAL_MS = 15_000;
/** A trip stays active this long after a rider last asked for it. */
export const ACTIVE_WINDOW_MS = 60_000;
/** Stored answers expire, so a stopped worker never leaves old times behind. */
export const STORE_TTL_S = 300;
/** Trip ids per V3 request, to keep URLs short. */
export const MAX_TRIPS_PER_REQUEST = 50;
export const V3_BASE = 'https://api-v3.mbta.com';

/** GTFS trip ids as MBTA writes them; anything else is refused. */
export const TRIP_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface Prediction {
  stop_id: string | null;
  stop_sequence: number | null;
  arrival_time: string | null;
  departure_time: string | null;
  /** V3 status text, such as "Approaching"; null when absent. */
  status: string | null;
  /** null, ADDED, CANCELLED, SKIPPED, or NO_DATA. */
  schedule_relationship: string | null;
  vehicle_id: string | null;
}

export interface TripPredictions {
  trip_id: string;
  predictions: Prediction[];
  /** V3's Last-Modified for the answer; null when it did not send one. */
  source_time: string | null;
  /** When our worker received it. */
  received_at: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const iso = (v: unknown): string | null => {
  const s = str(v);
  return s !== null && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};
const relId = (r: unknown): string | null => {
  const data = (r as { data?: { id?: unknown } } | undefined)?.data;
  return str(data?.id);
};

export const keys = (prefix: string) => ({
  active: `${prefix}predictions:active`,
  trip: (id: string) => `${prefix}predictions:trip:${id}`,
});

export function predictionsUrls(tripIds: string[], base: string = V3_BASE): string[] {
  const urls: string[] = [];
  for (let i = 0; i < tripIds.length; i += MAX_TRIPS_PER_REQUEST) {
    const batch = tripIds.slice(i, i + MAX_TRIPS_PER_REQUEST).map(encodeURIComponent);
    urls.push(`${base}/predictions?filter[trip]=${batch.join(',')}`);
  }
  return urls;
}

/** One V3 prediction resource (JSON:API) to ours, with its trip_id. Unknowns stay null. */
export function normalizePrediction(r: {
  attributes?: Record<string, unknown>;
  relationships?: Record<string, unknown>;
}): (Prediction & { trip_id: string }) | null {
  const rel = r.relationships ?? {};
  const tripId = relId(rel['trip']);
  if (tripId === null) return null;
  const a = r.attributes ?? {};
  const seq = a['stop_sequence'];
  return {
    trip_id: tripId,
    stop_id: relId(rel['stop']),
    stop_sequence: typeof seq === 'number' && Number.isInteger(seq) ? seq : null,
    arrival_time: iso(a['arrival_time']),
    departure_time: iso(a['departure_time']),
    status: str(a['status']),
    schedule_relationship: str(a['schedule_relationship']),
    vehicle_id: relId(rel['vehicle']),
  };
}

export type PollResult =
  | { status: 'ok'; byTrip: Map<string, Prediction[]>; sourceTime: string | null }
  | { status: 'error'; reason: string };

/** Asks V3 for the given trips (batched) and groups the answers by trip_id. */
export async function pollPredictions(opts: {
  tripIds: string[];
  apiKey?: string | undefined;
  base?: string;
  fetchFn?: typeof fetch;
}): Promise<PollResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const byTrip = new Map<string, Prediction[]>(opts.tripIds.map((t) => [t, []]));
  let sourceTime: string | null = null;
  for (const url of predictionsUrls(opts.tripIds, opts.base)) {
    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: {
          accept: 'application/vnd.api+json',
          ...(opts.apiKey ? { 'x-api-key': opts.apiKey } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      return { status: 'error', reason: err instanceof Error ? err.message : String(err) };
    }
    if (!res.ok) return { status: 'error', reason: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
    if (!body || !Array.isArray(body.data)) return { status: 'error', reason: 'not JSON:API' };
    const modified = iso(res.headers.get('last-modified'));
    // Several batches: the oldest Last-Modified is the honest one for all.
    if (modified && (sourceTime === null || modified < sourceTime)) sourceTime = modified;
    for (const item of body.data as Parameters<typeof normalizePrediction>[0][]) {
      const p = normalizePrediction(item);
      if (!p) continue;
      const { trip_id, ...rest } = p;
      byTrip.get(trip_id)?.push(rest);
    }
  }
  for (const list of byTrip.values()) {
    list.sort((a, b) => (a.stop_sequence ?? 0) - (b.stop_sequence ?? 0));
  }
  return { status: 'ok', byTrip, sourceTime };
}

/** Called by the API when a rider asks for a trip's predictions. */
export async function markActive(
  redis: RedisClient,
  tripId: string,
  now: Date,
  prefix = 'live:',
): Promise<void> {
  await redis.zAdd(keys(prefix).active, { score: now.getTime(), value: tripId });
}

/** Trips asked for within the active window; older ones are dropped. */
export async function activeTrips(
  redis: RedisClient,
  now: Date,
  prefix = 'live:',
  windowMs = ACTIVE_WINDOW_MS,
): Promise<string[]> {
  const k = keys(prefix).active;
  await redis.zRemRangeByScore(k, '-inf', now.getTime() - windowMs - 1);
  return redis.zRange(k, 0, -1);
}

export async function storePredictions(
  redis: RedisClient,
  byTrip: Map<string, Prediction[]>,
  sourceTime: string | null,
  receivedAt: Date,
  prefix = 'live:',
): Promise<void> {
  const k = keys(prefix);
  const multi = redis.multi();
  for (const [tripId, predictions] of byTrip) {
    const value: TripPredictions = {
      trip_id: tripId,
      predictions,
      source_time: sourceTime,
      received_at: receivedAt.toISOString(),
    };
    multi.set(k.trip(tripId), JSON.stringify(value), { EX: STORE_TTL_S });
  }
  await multi.exec();
}

export async function readPredictions(
  redis: RedisClient,
  tripId: string,
  prefix = 'live:',
): Promise<TripPredictions | null> {
  const raw = await redis.get(keys(prefix).trip(tripId));
  return raw ? (JSON.parse(raw) as TripPredictions) : null;
}
