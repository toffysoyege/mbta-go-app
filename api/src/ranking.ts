// Ranking (PLAN 4.4, SPEC 6, SPEC-DETAILED "Route ranking and preferences").
// OTP builds the itineraries; this only removes ones that fail hard rules and
// orders the rest for each of the five preferences. Every option carries its
// measured factors and a one-line reason, so the interface never recalculates.
// Data confidence is a label, never part of a score, and unknown values are
// never treated as zero.

import type { TripFare } from './fares.js';
import type { PlanItinerary } from './plan.js';

/** Balanced-score weights: an OK-to-use Decision in docs/PLAN.md, tuned later on real trips. */
export const BALANCED_WEIGHTS = {
  /** A transfer counts as this many minutes. */
  transferMinutes: 6,
  /** Extra weight per walking minute (0.5 = each walking minute counts 1.5 times). */
  walkMinuteFactor: 0.5,
  /** Walking speed for the walk term, metres per minute. */
  walkMetresPerMinute: 80,
  /** Every this many cents counts as one minute. */
  centsPerMinute: 25,
} as const;

export const PREFERENCES = [
  'fastest',
  'cheapest',
  'least_walking',
  'fewest_transfers',
  'balanced',
] as const;
export type Preference = (typeof PREFERENCES)[number];

export interface ActiveAlert {
  alert_id: string;
  effect: string | null;
  header: string | null;
  active_periods: { start: string | null; end: string | null }[];
  informed_entities: Record<string, string | number>[];
}

export type Confidence = 'live' | 'scheduled';

export interface Factors {
  time_min: number;
  transfers: number;
  walk_m: number;
  /** Minutes from leaving until the first vehicle; null for a walk-only trip. */
  first_wait_min: number | null;
  fare: TripFare;
  /** 'live' only when every transit leg has a realtime time; otherwise 'scheduled'. */
  confidence: Confidence;
  /** null when the cost is unknown: Balanced never guesses it. */
  balanced_score: number | null;
}

export interface RankedOption {
  itinerary: PlanItinerary;
  factors: Factors;
  /** One-line reason for each preference, e.g. "Fastest: 21 min". */
  reasons: Record<Preference, string>;
}

export interface Ranking {
  options: RankedOption[];
  /** Itinerary ids in order for each preference; unknown-cost options come last for cheapest and balanced. */
  orders: Record<Preference, string[]>;
  /** Removed by a hard rule, shown under "Not available right now" with the alert. */
  not_available: { itinerary: PlanItinerary; reason: string; alert_id: string }[];
}

const minutes = (s: number) => Math.round(s / 60);

export function balancedScore(f: Omit<Factors, 'balanced_score'>): number | null {
  if (f.fare.amount_cents === null) return null;
  const w = BALANCED_WEIGHTS;
  const walkMin = f.walk_m / w.walkMetresPerMinute;
  return (
    f.time_min +
    w.transferMinutes * f.transfers +
    w.walkMinuteFactor * walkMin +
    f.fare.amount_cents / w.centsPerMinute
  );
}

export function factorsOf(it: PlanItinerary, fare: TripFare): Factors {
  const transit = it.legs.filter((l) => l.transit);
  const firstTransit = transit[0];
  const base = {
    time_min: minutes(it.duration_s),
    transfers: it.transfers,
    walk_m: it.walk_distance_m,
    first_wait_min: firstTransit
      ? minutes((Date.parse(firstTransit.start_scheduled) - Date.parse(it.start)) / 1000)
      : null,
    fare,
    confidence: (transit.length > 0 && transit.every((l) => l.time_source === 'live')
      ? 'live'
      : 'scheduled') as Confidence,
  };
  return { ...base, balanced_score: balancedScore(base) };
}

/** The suspension alert that removes this itinerary, if any (hard rule). */
export function blockingAlert(it: PlanItinerary, alerts: ActiveAlert[]): ActiveAlert | null {
  for (const leg of it.legs.filter((l) => l.transit)) {
    const at = Date.parse(leg.start_scheduled);
    const stops = new Set(
      [leg.from.stop_id, leg.from.parent_station, leg.to.stop_id, leg.to.parent_station].filter(
        (s): s is string => s !== null,
      ),
    );
    for (const a of alerts) {
      if (a.effect !== 'SUSPENSION') continue;
      const active =
        a.active_periods.length === 0 ||
        a.active_periods.some(
          (p) =>
            (p.start === null || Date.parse(p.start) <= at) &&
            (p.end === null || Date.parse(p.end) >= at),
        );
      if (!active) continue;
      const hit = a.informed_entities.some((e) => {
        const route = e['route'];
        const stop = e['stop'];
        if (stop !== undefined) {
          return stops.has(String(stop)) && (route === undefined || route === leg.route_id);
        }
        return route !== undefined && route === leg.route_id;
      });
      if (hit) return a;
    }
  }
  return null;
}

const byNumber = (get: (o: RankedOption) => number) => (a: RankedOption, b: RankedOption) =>
  get(a) - get(b);
const thenTime =
  (cmp: (a: RankedOption, b: RankedOption) => number) => (a: RankedOption, b: RankedOption) =>
    cmp(a, b) ||
    a.factors.time_min - b.factors.time_min ||
    a.itinerary.itinerary_id.localeCompare(b.itinerary.itinerary_id);

/** A trip with no transit leg: walking only. */
export const isWalkOnly = (o: RankedOption): boolean => !o.itinerary.legs.some((l) => l.transit);

function order(options: RankedOption[], pref: Preference): RankedOption[] {
  const known = (o: RankedOption) => o.factors.fare.amount_cents !== null;
  const sorted = (list: RankedOption[], cmp: (a: RankedOption, b: RankedOption) => number) =>
    [...list].sort(cmp);
  switch (pref) {
    case 'fastest':
      return sorted(
        options,
        (a, b) =>
          a.factors.time_min - b.factors.time_min ||
          a.factors.transfers - b.factors.transfers ||
          a.itinerary.itinerary_id.localeCompare(b.itinerary.itinerary_id),
      );
    case 'least_walking':
      return sorted(options, thenTime(byNumber((o) => o.factors.walk_m)));
    case 'fewest_transfers':
      return sorted(options, thenTime(byNumber((o) => o.factors.transfers)));
    case 'cheapest':
    case 'balanced': {
      // Unknown cost: never ranked as cheap; listed after known-cost options, by time.
      const get =
        pref === 'cheapest'
          ? (o: RankedOption) => o.factors.fare.amount_cents ?? 0
          : (o: RankedOption) => o.factors.balanced_score ?? 0;
      // Owner amendment 2026-11-27: when any transit option exists, walk-only
      // options are left out of the Cheapest ranking and listed last, by time.
      const excluded =
        pref === 'cheapest' && options.some((o) => !isWalkOnly(o))
          ? options.filter(isWalkOnly)
          : [];
      const ranked = options.filter((o) => !excluded.includes(o));
      return [
        ...sorted(ranked.filter(known), thenTime(byNumber(get))),
        ...sorted(
          ranked.filter((o) => !known(o)),
          thenTime(() => 0),
        ),
        ...sorted(
          excluded,
          thenTime(() => 0),
        ),
      ];
    }
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function reason(o: RankedOption, pref: Preference, top: RankedOption | undefined): string {
  const f = o.factors;
  const isTop = top?.itinerary.itinerary_id === o.itinerary.itinerary_id;
  switch (pref) {
    case 'fastest': {
      if (isTop || !top) return `Fastest: ${f.time_min} min`;
      const d = f.time_min - top.factors.time_min;
      return d > 0 ? `${f.time_min} min, ${d} min slower` : `${f.time_min} min`;
    }
    case 'cheapest':
      if (f.fare.amount_cents === null) return 'Fare unknown';
      return isTop
        ? `Cheapest: ${f.fare.status === 'covered' ? f.fare.label.replace(/^C/, 'c') : f.fare.label}`
        : f.fare.label;
    case 'least_walking':
      return `${isTop ? 'Least walking: ' : ''}${f.walk_m} m walking`;
    case 'fewest_transfers': {
      const t = f.transfers === 0 ? 'no transfers' : plural(f.transfers, 'transfer', 'transfers');
      return isTop ? `Fewest transfers: ${t}` : t.charAt(0).toUpperCase() + t.slice(1);
    }
    case 'balanced':
      if (f.balanced_score === null) return 'Fare unknown, not scored';
      return isTop
        ? `Balanced: best mix of time, transfers, walking, and cost (${f.time_min} min)`
        : `${f.time_min} min, ${plural(f.transfers, 'transfer', 'transfers')}, ${f.walk_m} m walking`;
  }
}

export function rank(
  itineraries: PlanItinerary[],
  fares: Map<string, TripFare>,
  alerts: ActiveAlert[],
): Ranking {
  const notAvailable: Ranking['not_available'] = [];
  const kept: RankedOption[] = [];
  for (const it of itineraries) {
    const blocked = blockingAlert(it, alerts);
    if (blocked) {
      notAvailable.push({
        itinerary: it,
        reason: blocked.header ?? 'Service suspended',
        alert_id: blocked.alert_id,
      });
      continue;
    }
    const fare = fares.get(it.itinerary_id) ?? {
      status: 'unknown' as const,
      amount_cents: null,
      label: 'Fare unknown',
      legs: [],
      notes: [],
    };
    kept.push({
      itinerary: it,
      factors: factorsOf(it, fare),
      reasons: {} as Record<Preference, string>,
    });
  }
  const orders = {} as Record<Preference, string[]>;
  for (const pref of PREFERENCES) {
    const ordered = order(kept, pref);
    orders[pref] = ordered.map((o) => o.itinerary.itinerary_id);
    const anyTransit = kept.some((o) => !isWalkOnly(o));
    const top =
      pref === 'cheapest' || pref === 'balanced'
        ? ordered.find(
            (o) =>
              o.factors.fare.amount_cents !== null &&
              !(pref === 'cheapest' && anyTransit && isWalkOnly(o)),
          )
        : ordered[0];
    for (const o of kept) o.reasons[pref] = reason(o, pref, top);
  }
  return { options: kept, orders, not_available: notAvailable };
}
