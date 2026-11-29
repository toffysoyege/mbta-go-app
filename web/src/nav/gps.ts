// GPS rules (PLAN 5.5, SPEC-DETAILED "GPS rules"). In the MVP, GPS only sets
// a start point, prompts arrival at a stop or the destination while walking,
// and prompts off-route while walking. It never decides boarding and is not
// used while riding. Every value is a Decision, kept here in one place.
// Positions stay in browser memory only.

import type { LonLat, PlanLeg } from '../api';
import { decodePolyline } from '../map/polyline';
import type { NavState } from './machine';

export const GPS_RULES = {
  /** Readings worse than this never drive a prompt. */
  promptAccuracyM: 50,
  /** Up to this, the reading is shown as a circle; worse is not shown. */
  showAccuracyM: 100,
  /** Process at most one reading this often. */
  minIntervalMs: 5_000,
  /** Consistency window: this many accepted readings... */
  windowReadings: 3,
  /** ...spanning at least this long. */
  windowMs: 15_000,
  /** Discard a reading implying more than this speed from the previous one. */
  driftKmh: 150,
  /** Sustained faster than this over the window: in a vehicle, no walking prompts. */
  vehicleKmh: 15,
  /** No accepted reading for this long: "Location unavailable", prompts pause. */
  lossMs: 30_000,
  /** Accepted readings in a row that restore prompts after a loss. */
  recoveryReadings: 2,
  /**
   * Inside this distance of a stop or the destination counts as there.
   * Not in SPEC-DETAILED; approved by the owner on 2026-11-27 as a tunable
   * starting value (docs/PLAN.md, Decisions).
   */
  arrivalM: 50,
  /**
   * This far from the walking path counts as off-route. Not in SPEC-DETAILED;
   * approved by the owner on 2026-11-27 as a tunable starting value.
   */
  offRouteM: 75,
} as const;

export interface Reading extends LonLat {
  accuracy_m: number;
  at_ms: number;
}

export interface GpsState {
  started_ms: number;
  last_processed_ms: number | null;
  /** Recent accepted readings, oldest first. */
  accepted: Reading[];
  /** The latest reading good enough to show (up to 100 m), for the blue circle. */
  shown: Reading | null;
  lost: boolean;
  /** Accepted readings in a row since a loss. */
  recovery: number;
}

export function startGps(nowMs: number): GpsState {
  return {
    started_ms: nowMs,
    last_processed_ms: null,
    accepted: [],
    shown: null,
    lost: false,
    recovery: 0,
  };
}

/** Metres between two points (equirectangular; fine at city scale). */
export function distanceM(a: LonLat, b: LonLat): number {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  const y = (b.lat - a.lat) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

const KEEP = 10;

export type ReadingOutcome = 'accepted' | 'too_soon' | 'inaccurate' | 'drift' | 'shown_only';

/** One reading from the browser's position watch. */
export function addReading(s: GpsState, r: Reading): { state: GpsState; outcome: ReadingOutcome } {
  if (s.last_processed_ms !== null && r.at_ms - s.last_processed_ms < GPS_RULES.minIntervalMs) {
    return { state: s, outcome: 'too_soon' };
  }
  const processed = { ...s, last_processed_ms: r.at_ms };
  if (r.accuracy_m > GPS_RULES.showAccuracyM) {
    return { state: { ...processed, recovery: 0 }, outcome: 'inaccurate' };
  }
  if (r.accuracy_m > GPS_RULES.promptAccuracyM) {
    // Shown as a circle, but never used for prompts.
    return { state: { ...processed, shown: r, recovery: 0 }, outcome: 'shown_only' };
  }
  const prev = s.accepted[s.accepted.length - 1];
  if (prev) {
    const hours = (r.at_ms - prev.at_ms) / 3_600_000;
    const kmh = hours > 0 ? distanceM(prev, r) / 1000 / hours : Infinity;
    if (kmh > GPS_RULES.driftKmh) return { state: { ...processed, recovery: 0 }, outcome: 'drift' };
  }
  const recovery = s.lost ? s.recovery + 1 : 0;
  const recovered = s.lost && recovery >= GPS_RULES.recoveryReadings;
  return {
    state: {
      ...processed,
      shown: r,
      accepted: [...s.accepted, r].slice(-KEEP),
      lost: s.lost && !recovered,
      recovery: recovered ? 0 : recovery,
    },
    outcome: 'accepted',
  };
}

/** Marks the signal lost after 30 s without an accepted reading (call on a timer). */
export function checkLoss(s: GpsState, nowMs: number): GpsState {
  const last = s.accepted[s.accepted.length - 1]?.at_ms ?? s.started_ms;
  if (!s.lost && nowMs - last > GPS_RULES.lossMs) return { ...s, lost: true, recovery: 0 };
  return s;
}

/** The latest accepted reading, for a reroute while walking; null when lost. */
export function latestPosition(s: GpsState): LonLat | null {
  if (s.lost) return null;
  const r = s.accepted[s.accepted.length - 1];
  return r ? { lon: r.lon, lat: r.lat } : null;
}

/**
 * The consistency window: the accepted readings back to 15 s before the
 * newest, at least 3 of them. null until the readings span 15 s.
 */
function windowReadings(s: GpsState): Reading[] | null {
  const last = s.accepted[s.accepted.length - 1];
  if (!last) return null;
  for (let i = s.accepted.length - 1; i >= 0; i--) {
    const r = s.accepted[i];
    if (r && last.at_ms - r.at_ms >= GPS_RULES.windowMs) {
      const w = s.accepted.slice(i);
      return w.length >= GPS_RULES.windowReadings ? w : null;
    }
  }
  return null;
}

/** Sustained speed over the window above 15 km/h: in a vehicle. */
export function inVehicle(s: GpsState): boolean {
  const w = windowReadings(s);
  if (!w) return false;
  for (let i = 1; i < w.length; i++) {
    const a = w[i - 1];
    const b = w[i];
    if (!a || !b) return false;
    const kmh = distanceM(a, b) / 1000 / ((b.at_ms - a.at_ms) / 3_600_000);
    if (kmh <= GPS_RULES.vehicleKmh) return false;
  }
  return true;
}

/** Metres from a point to a path of [lon, lat] points. */
export function distanceToPathM(p: LonLat, path: [number, number][]): number {
  if (path.length === 0) return Infinity;
  if (path.length === 1) {
    const only = path[0];
    return only ? distanceM(p, { lon: only[0], lat: only[1] }) : Infinity;
  }
  // Project onto a local plane in metres around p.
  const k = Math.PI / 180;
  const mx = Math.cos(p.lat * k) * k * 6_371_000;
  const my = k * 6_371_000;
  const xy = ([lon, lat]: [number, number]) => [(lon - p.lon) * mx, (lat - p.lat) * my] as const;
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (!a || !b) continue;
    const [ax, ay] = xy(a);
    const [bx, by] = xy(b);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export type GpsHint = 'at_stop' | 'at_destination' | 'off_route';

/**
 * A prompt suggestion while walking, or null. Never a transition: the rider
 * still taps "I'm here", "Arrived", or "Reroute".
 */
export function walkingHint(
  s: GpsState,
  nav: NavState,
  destination: LonLat | null,
): GpsHint | null {
  if (s.lost || inVehicle(s)) return null;
  const walking =
    nav.status === 'walking_to_stop' ||
    nav.status === 'transfer' ||
    nav.status === 'walking_to_destination';
  if (!walking) return null;
  const leg: PlanLeg | undefined = nav.itinerary?.legs[nav.record.leg_index];
  const w = windowReadings(s);
  if (!leg || !w) return null;
  const target = nav.status === 'walking_to_destination' ? (destination ?? leg.to) : leg.to;
  if (w.every((r) => distanceM(r, target) <= GPS_RULES.arrivalM)) {
    return nav.status === 'walking_to_destination' ? 'at_destination' : 'at_stop';
  }
  const path = leg.geometry
    ? decodePolyline(leg.geometry)
    : ([
        [leg.from.lon, leg.from.lat],
        [leg.to.lon, leg.to.lat],
      ] as [number, number][]);
  if (w.every((r) => distanceToPathM(r, path) > GPS_RULES.offRouteM)) return 'off_route';
  return null;
}
