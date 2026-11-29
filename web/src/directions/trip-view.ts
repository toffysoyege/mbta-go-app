// How a planned trip reads on screen (PLAN 4.5, SPEC-DETAILED "Frontend
// requirements"). Pure functions, so the wording is tested.

import type { PlanLeg, RankedOption } from '../api';
import { minutesBetween } from '../format';
import { markerColors } from '../theme';

/** "Red Line", "Route 1", "Green Line C", "Bluebikes", or "Walk". */
export function legName(l: PlanLeg): string {
  if (l.rented_bike) return 'Bluebikes';
  if (!l.transit) return 'Walk';
  if (l.route_id?.startsWith('Green-'))
    return `Green Line ${l.route_short_name ?? l.route_id.slice(6)}`;
  if (l.mode === 'BUS') return `Route ${l.route_short_name ?? l.route_id ?? '?'}`;
  return l.route_long_name ?? l.route_short_name ?? l.route_id ?? 'Transit';
}

/** "Red Line toward Alewife", or "Bluebikes to Kendall T". */
export function legTitle(l: PlanLeg): string {
  if (l.rented_bike) return l.to.name ? `Bluebikes to ${l.to.name}` : 'Bluebikes';
  return l.transit && l.headsign ? `${legName(l)} toward ${l.headsign}` : legName(l);
}

export function legColor(l: PlanLeg): string | null {
  if (l.rented_bike) return markerColors.bluebikes;
  return l.transit && l.route_color ? `#${l.route_color}` : null;
}

/** "4 bikes (1 e-bike) at pickup · 8 docks at drop-off", from our server's check. */
export function bikeCounts(l: PlanLeg): string | null {
  const b = l.bike;
  if (!l.rented_bike || !b) return null;
  const n = (v: number | null, one: string, many: string) =>
    v === null ? `${many} unknown` : `${v} ${v === 1 ? one : many}`;
  const e = b.pickup_ebikes ? ` (${n(b.pickup_ebikes, 'e-bike', 'e-bikes')})` : '';
  return `${n(b.pickup_bikes, 'bike', 'bikes')}${e} at pickup · ${n(b.dropoff_docks, 'dock', 'docks')} at drop-off`;
}

/** "Scheduled" unless OTP had a realtime time for the leg. */
export function timeLabel(l: PlanLeg): string {
  return l.time_source === 'live' ? 'Live' : 'Scheduled';
}

/** Departure time to show: the live estimate when there is one. */
export const legStart = (l: PlanLeg) => l.start_estimated ?? l.start_scheduled;
export const legEnd = (l: PlanLeg) => l.end_estimated ?? l.end_scheduled;

export interface Transfer {
  at: string;
  walk_m: number;
  /** Minutes between arriving on one vehicle and leaving on the next. */
  minutes_available: number;
  tight: boolean;
}

/** Changes between vehicles: where, the walk between them, and the time available. */
export function transfers(legs: PlanLeg[]): Transfer[] {
  const out: Transfer[] = [];
  let lastRide: PlanLeg | null = null;
  let walked = 0;
  for (const l of legs) {
    if (!l.transit) {
      if (lastRide) walked += l.distance_m;
      continue;
    }
    if (lastRide) {
      const available = minutesBetween(legEnd(lastRide), legStart(l));
      out.push({
        at: lastRide.to.name ?? 'the next stop',
        walk_m: walked,
        minutes_available: available,
        // SPEC-DETAILED: warn when the change is under 3 minutes.
        tight: available < 3,
      });
    }
    lastRide = l;
    walked = 0;
  }
  return out;
}

const DIRECTIONS: Record<string, string> = {
  DEPART: 'Head out',
  LEFT: 'Turn left',
  RIGHT: 'Turn right',
  SLIGHTLY_LEFT: 'Bear left',
  SLIGHTLY_RIGHT: 'Bear right',
  HARD_LEFT: 'Turn sharp left',
  HARD_RIGHT: 'Turn sharp right',
  CONTINUE: 'Continue',
  UTURN_LEFT: 'Make a U-turn',
  UTURN_RIGHT: 'Make a U-turn',
  ELEVATOR: 'Take the elevator',
  FOLLOW_SIGNS: 'Follow signs',
  ENTER_STATION: 'Enter the station',
  EXIT_STATION: 'Leave the station',
};

/** One walking step from OTP: "Turn right onto Main Street, 130 m". */
export function stepText(s: {
  direction: string;
  street: string | null;
  distance_m: number;
}): string {
  const verb = DIRECTIONS[s.direction] ?? 'Continue';
  const where = s.street
    ? s.direction === 'FOLLOW_SIGNS'
      ? ` for ${s.street}`
      : ` onto ${s.street}`
    : '';
  return `${verb}${where}, ${s.distance_m} m`;
}

/** "4 stops", or null when OTP did not say. */
export function stopsText(l: PlanLeg): string | null {
  if (l.stops_count === null) return null;
  return `${l.stops_count} stop${l.stops_count === 1 ? '' : 's'}`;
}

/** OTP 2.10 routing error codes, in the rider's words (SPEC-DETAILED "No routes found"). */
const NO_ROUTE_REASONS: Record<string, string> = {
  NO_TRANSIT_CONNECTION: 'No transit connects these places at this time.',
  NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW: 'No transit leaves soon enough for this trip.',
  OUTSIDE_SERVICE_PERIOD: 'This time is outside the schedule we have.',
  OUTSIDE_BOUNDS: 'One of these places is outside the area we cover.',
  LOCATION_NOT_FOUND: 'One of these places cannot be reached on foot from a street.',
  NO_STOPS_IN_RANGE: 'There are no stops near one of these places.',
  WALKING_BETTER_THAN_TRANSIT: 'Walking is better than transit for this trip.',
};

/**
 * Why no trip was found, from OTP's routing errors, or a plain fallback.
 * The suggestion is "change the time"; "allow bikes" waits for the Bluebikes
 * gates (Phase 7), so it is not offered.
 */
export function noRoutesText(routingErrors: string[]): { reason: string; suggestion: string } {
  const known = routingErrors.map((c) => NO_ROUTE_REASONS[c]).filter((r): r is string => !!r);
  return {
    reason: known[0] ?? 'No trips found for this time.',
    suggestion: 'Try another departure time.',
  };
}

/** "Scheduled", or "Live" when every transit leg had a realtime time. */
export function statusLabel(o: RankedOption): string {
  return o.factors.confidence === 'live' ? 'Live' : 'Scheduled';
}
