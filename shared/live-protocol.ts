// The live WebSocket protocol (PLAN 3.6, SPEC 12), shared by the API server
// and the web client. Pure types and constants: no Node or DOM APIs here.
//
// 1. Client subscribes: map bounds, routes, trip_id.
// 2. Server sends a snapshot from Redis with as_of.
// 3. Then deltas: upsert or remove, each with the source time.
// 4. The client ignores deltas that are not newer (dedup).
// 5. Heartbeat every 15 s; a client that hears nothing for 30 s reconnects.
// 6. Reconnect backoff 1, 2, 4, 8, 16 s, then every 30 s, with jitter.
// 7. Every reconnect gets a fresh snapshot.

export const LIVE_PATH = '/api/live';
export const HEARTBEAT_MS = 15_000;
export const SILENCE_RECONNECT_MS = 30_000;
/** At most one update per vehicle per client in this window. */
export const MIN_UPDATE_INTERVAL_MS = 2_000;

/** A vehicle as the client sees it. Times are ISO 8601. */
export interface LiveVehicle {
  vehicle_id: string;
  route_id: string | null;
  trip_id: string | null;
  stop_id: string | null;
  label: string | null;
  direction_id: 0 | 1 | null;
  current_status: 'INCOMING_AT' | 'STOPPED_AT' | 'IN_TRANSIT_TO' | null;
  current_stop_sequence: number | null;
  bearing: number | null;
  speed: number | null;
  lon: number;
  lat: number;
  /** The MBTA's updated_at for this position. */
  updated_at: string;
  /** When our server received it. */
  received_at: string;
}

export interface SubscribeMessage {
  type: 'subscribe';
  /** [minLon, minLat, maxLon, maxLat] of the visible map. */
  bounds?: [number, number, number, number];
  /** Routes the client wants wherever they are (for example the rider's route). */
  routes?: string[];
  /** The rider's own trip, sent wherever it is. */
  trip_id?: string;
}

export type ClientMessage = SubscribeMessage;

export type ServerMessage =
  | { type: 'snapshot'; as_of: string | null; vehicles: LiveVehicle[] }
  | { type: 'upsert'; vehicle: LiveVehicle }
  | { type: 'remove'; vehicle_id: string }
  /**
   * at: the server's clock. as_of: when the server last received any vehicle
   * change. store: whether the server can read Redis (PLAN 6.1c); when "down",
   * clients fall back to GET /api/vehicles every 15 s and show
   * "Live map updates delayed".
   */
  | { type: 'heartbeat'; at: string; as_of: string | null; store?: 'ok' | 'down' }
  | { type: 'error'; error: string };

/**
 * Freshness (SPEC-DETAILED "Freshness labels", an OK-to-use Decision): a
 * vehicle position is live for 60 s by the feed's own timestamp, then shown
 * faded as "Last seen ...", and hidden after 5 min.
 */
export const VEHICLE_LIVE_S = 60;
export const VEHICLE_HIDDEN_S = 300;
/**
 * The live feed counts as down once the server has received nothing for this
 * long, or the socket has been down this long; the map then shows
 * "Live times unavailable, showing schedules." Well inside the 2 minutes the
 * MVP checklist allows.
 */
export const FEED_DOWN_S = 90;

/** With Redis down, clients poll the PostgreSQL copy this often (SPEC-DETAILED failure table). */
export const FALLBACK_POLL_MS = 15_000;
/** Where they poll. */
export const FALLBACK_PATH = '/api/vehicles';

/** Reconnect delay for attempt n (0-based), in ms, with ±20% jitter. */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const steps = [1, 2, 4, 8, 16];
  const base = steps[attempt] ?? 30;
  return Math.round(base * 1000 * (0.8 + 0.4 * random()));
}
