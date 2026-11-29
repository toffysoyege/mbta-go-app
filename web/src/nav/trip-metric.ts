// PLAN 6.3: one anonymous metric per finished trip (SPEC-DETAILED "Privacy").
// What the rider chose is noted at Start; when the trip ends (Arrived, then
// Done, or End trip) the browser sends the closed list of fields below to
// POST /api/metrics/trip. No coordinates, place names, typed text, times finer
// than the server's hour, or ids are ever part of it.

import type { PlanLeg, Preference } from '../api';
import type { NavState } from './machine';

export type MetricMode = 'subway' | 'light_rail' | 'bus' | 'walk';
export type DurationBucket = 'under_15' | '15_30' | '30_45' | '45_60' | '60_90' | 'over_90';

export interface TripStartInfo {
  preference: Preference;
  option_count: number;
  /** 1 for the first card. */
  rank_chosen: number | null;
}

export interface TripMetric extends TripStartInfo {
  modes: MetricMode[];
  duration_bucket: DurationBucket;
  reroute_count: number;
  final_state: 'arrived' | 'ended';
}

/** OTP's leg modes to the metric's fixed list; anything else is left out. */
const MODE_OF: Record<string, MetricMode> = {
  SUBWAY: 'subway',
  TRAM: 'light_rail',
  BUS: 'bus',
  WALK: 'walk',
};

export function metricModes(legs: Pick<PlanLeg, 'mode'>[]): MetricMode[] {
  const modes = new Set<MetricMode>();
  for (const l of legs) {
    const m = MODE_OF[l.mode];
    if (m) modes.add(m);
  }
  return [...modes].sort();
}

export function durationBucket(seconds: number): DurationBucket {
  const min = seconds / 60;
  if (min < 15) return 'under_15';
  if (min < 30) return '15_30';
  if (min < 45) return '30_45';
  if (min < 60) return '45_60';
  if (min < 90) return '60_90';
  return 'over_90';
}

export interface TripStart extends TripStartInfo {
  modes: MetricMode[];
  duration_bucket: DurationBucket;
}

/** What to remember at Start, from the chosen option. */
export function tripStart(
  info: TripStartInfo,
  itinerary: { duration_s: number; legs: Pick<PlanLeg, 'mode'>[] },
): TripStart {
  return {
    ...info,
    modes: metricModes(itinerary.legs),
    duration_bucket: durationBucket(itinerary.duration_s),
  };
}

/** The metric for a trip that just ended; `last` is its final navigation state. */
export function tripMetric(start: TripStart, last: NavState): TripMetric {
  return {
    preference: start.preference,
    modes: start.modes,
    option_count: Math.min(start.option_count, 50),
    rank_chosen: start.rank_chosen,
    duration_bucket: start.duration_bucket,
    reroute_count: Math.min(last.reroute_count, 100),
    final_state: last.status === 'arrived' ? 'arrived' : 'ended',
  };
}

/** Fire and forget: analytics never hold up the rider, and a failure is not retried. */
export function sendTripMetric(m: TripMetric): void {
  void fetch('/api/metrics/trip', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(m),
    keepalive: true,
  }).catch(() => undefined);
}
