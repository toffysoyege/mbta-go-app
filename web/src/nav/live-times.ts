// Live times for the rider's trip after selection (PLAN 5.3, SPEC 12).
// OTP's times stand while planning; after selection, our V3 copy for the
// trip_id is checked against them. When V3 differs by 2 minutes or more, the
// V3 time is shown. A prediction is live only while younger than 90 s
// (SPEC-DETAILED freshness table), measured from the source's own time on
// the server's clock; otherwise the schedule shows, labelled Scheduled.

import type { PlanLeg } from '../api';

export const PREDICTION_LIVE_MS = 90_000;
/** SPEC 12: V3 overrides OTP when they differ by this much or more. */
export const OVERRIDE_MS = 120_000;
export const POLL_MS = 15_000;

export interface PredictionsAnswer {
  trip_id: string;
  as_of: string;
  status: 'ok' | 'pending';
  source_time: string | null;
  received_at: string | null;
  predictions:
    | {
        stop_id: string | null;
        stop_sequence: number | null;
        arrival_time: string | null;
        departure_time: string | null;
        status: string | null;
        schedule_relationship: string | null;
        vehicle_id: string | null;
      }[]
    | null;
}

export interface ShownTime {
  /** The time to show. */
  time: string;
  source: 'live' | 'schedule';
  /** V3 minus OTP in whole minutes, when V3 was fresh; null otherwise. */
  delay_min: number | null;
  /** The stop is skipped or the trip cancelled there, per V3. */
  cancelled: boolean;
}

const ms = (iso: string) => Date.parse(iso);

/** Age of the answer on the server's clock, or null when V3 gave no time. */
export function predictionAgeMs(a: PredictionsAnswer): number | null {
  if (a.status !== 'ok' || !a.source_time) return null;
  return Math.max(0, ms(a.as_of) - ms(a.source_time));
}

export function isFresh(a: PredictionsAnswer | null): a is PredictionsAnswer {
  if (!a) return false;
  const age = predictionAgeMs(a);
  return age !== null && age < PREDICTION_LIVE_MS;
}

/**
 * The time to show at one stop of the rider's trip. `otp` is OTP's time
 * (its own estimate if it had one, else the schedule); `kind` says which V3
 * time to compare: departure where the rider boards, arrival where they exit.
 */
export function shownTime(
  otp: string,
  stopId: string | null,
  kind: 'departure' | 'arrival',
  answer: PredictionsAnswer | null,
): ShownTime {
  const fallback: ShownTime = { time: otp, source: 'schedule', delay_min: null, cancelled: false };
  if (!isFresh(answer) || !stopId || !answer.predictions) return fallback;
  const p = answer.predictions.find((x) => x.stop_id === stopId);
  if (!p) return fallback;
  const cancelled =
    p.schedule_relationship === 'CANCELLED' || p.schedule_relationship === 'SKIPPED';
  if (cancelled) return { ...fallback, cancelled: true };
  const v3 =
    kind === 'departure'
      ? (p.departure_time ?? p.arrival_time)
      : (p.arrival_time ?? p.departure_time);
  if (!v3) return fallback;
  const diff = ms(v3) - ms(otp);
  const delay_min = Math.round(diff / 60_000);
  return Math.abs(diff) >= OVERRIDE_MS
    ? { time: v3, source: 'live', delay_min, cancelled: false }
    : { time: otp, source: 'schedule', delay_min, cancelled: false };
}

export const otpStart = (l: PlanLeg) => l.start_estimated ?? l.start_scheduled;
export const otpEnd = (l: PlanLeg) => l.end_estimated ?? l.end_scheduled;

/** Board and exit times for a transit leg. */
export function legLiveTimes(l: PlanLeg, answer: PredictionsAnswer | null) {
  return {
    depart: shownTime(otpStart(l), l.from.stop_id, 'departure', answer),
    arrive: shownTime(otpEnd(l), l.to.stop_id, 'arrival', answer),
  };
}

/** "Departs in 4 min", "Departing now", or "Departed". */
export function countdownText(departIso: string, nowMs: number): string {
  const min = Math.round((ms(departIso) - nowMs) / 60_000);
  if (min >= 1) return `Departs in ${min} min`;
  if (min > -1) return 'Departing now';
  return 'Departed';
}

/** "Live, 3 min late", "Live, 2 min early", "On time (live)", or "Scheduled". */
export function timeNote(t: ShownTime): string {
  if (t.cancelled) return 'Cancelled at this stop';
  if (t.delay_min === null) return 'Scheduled';
  if (t.source === 'live') {
    return t.delay_min > 0 ? `Live, ${t.delay_min} min late` : `Live, ${-t.delay_min} min early`;
  }
  return 'On time (live)';
}

/** "Live, updated 20 s ago" for the navigation view, or null when not live. */
export function freshnessText(a: PredictionsAnswer | null): string | null {
  if (!isFresh(a)) return null;
  const age = predictionAgeMs(a) ?? 0;
  return `Live, updated ${Math.round(age / 1000)} s ago`;
}

/**
 * Whether the rider can still make the next change: the live arrival of the
 * current ride, plus the walk to the next ride, against that ride's planned
 * departure. Only meaningful with a fresh V3 time; otherwise false.
 */
export function transferAtRisk(
  legs: PlanLeg[],
  legIndex: number,
  answer: PredictionsAnswer | null,
): boolean {
  const ride = legs[legIndex];
  if (!ride?.transit) return false;
  const arrive = shownTime(otpEnd(ride), ride.to.stop_id, 'arrival', answer);
  if (arrive.source !== 'live') return false;
  let walkMs = 0;
  for (const l of legs.slice(legIndex + 1)) {
    if (l.transit) return ms(arrive.time) + walkMs > ms(otpStart(l));
    walkMs += l.duration_s * 1000;
  }
  return false;
}

/** The trip's arrival, moved by the current ride's live delay when there is one. */
export function arrivalEstimate(
  legs: PlanLeg[],
  legIndex: number,
  answer: PredictionsAnswer | null,
): ShownTime {
  const last = legs[legs.length - 1];
  const end = last ? otpEnd(last) : new Date(0).toISOString();
  const ride = legs[legIndex];
  if (!ride?.transit) return { time: end, source: 'schedule', delay_min: null, cancelled: false };
  const arrive = shownTime(otpEnd(ride), ride.to.stop_id, 'arrival', answer);
  // Only a ride that ends the trip's rides can shift the arrival honestly; a
  // later ride keeps its own schedule.
  const laterRide = legs.slice(legIndex + 1).some((l) => l.transit);
  if (arrive.source !== 'live' || laterRide || arrive.delay_min === null) {
    return { time: end, source: 'schedule', delay_min: arrive.delay_min, cancelled: false };
  }
  return {
    time: new Date(ms(end) + (ms(arrive.time) - ms(otpEnd(ride)))).toISOString(),
    source: 'live',
    delay_min: arrive.delay_min,
    cancelled: false,
  };
}
