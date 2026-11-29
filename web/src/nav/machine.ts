// Navigation states (PLAN 5.1, SPEC 7, SPEC-DETAILED "Navigation states").
//
//   Route selected → Walking to stop → Waiting → Boarding → Riding
//   Riding → Transfer → Waiting (next platform)
//   Riding → Walking to destination → Arrived
//   Any active state → Paused / Cancelled
//
// A pure reducer: every transition comes from one event, and an event that
// does not apply in the current state returns the same state object
// unchanged. Boarding needs the rider's "I'm on"; GPS never sends an event
// here that completes a transition (PLAN 5.5 only prompts). The active trip
// record carries itinerary_id, leg_index, and for a transit leg the trip_id
// and the vehicle_id once a vehicle is matched by trip_id.

import type { PlanLeg, PlanPlace } from '../api';

export interface NavItinerary {
  itinerary_id: string;
  legs: PlanLeg[];
}

export type NavStatus =
  | 'route_selected'
  | 'walking_to_stop'
  | 'transfer'
  | 'waiting'
  | 'boarding'
  | 'riding'
  | 'walking_to_destination'
  /** Temporary (PLAN 5.4): returns to the state of the rider's new current leg. */
  | 'rerouting'
  | 'arrived'
  | 'paused'
  | 'cancelled';

/**
 * Why a reroute started, which decides where the new plan starts from
 * (SPEC-DETAILED "Rerouting while"): walking from the latest accepted
 * position or last confirmed stop or place; waiting (and Next one) from the
 * stop; riding from the vehicle's next stop; a missed transfer from the
 * transfer stop.
 */
export type RerouteKind = 'walking' | 'waiting' | 'next_one' | 'riding' | 'missed_transfer';

export interface Reroute {
  kind: RerouteKind;
  /** The state the rider keeps if the reroute fails ("Can't reroute right now"). */
  from: ActiveStatus;
  /** A trip the new plan must not use again: the one skipped or missed. */
  skip_trip_id: string | null;
  /** Set when planning failed; Try again starts the reroute again. */
  error: string | null;
}

/** States the rider can Pause or End from. */
export const ACTIVE_STATUSES = [
  'walking_to_stop',
  'transfer',
  'waiting',
  'boarding',
  'riding',
  'walking_to_destination',
] as const satisfies readonly NavStatus[];
export type ActiveStatus = (typeof ACTIVE_STATUSES)[number];

export interface TripRecord {
  itinerary_id: string;
  leg_index: number;
  /** The planned trip for the current transit leg; null on a walk. */
  trip_id: string | null;
  /** The vehicle matched by trip_id, once one is; null when unknown. */
  vehicle_id: string | null;
}

export interface NavState {
  status: NavStatus;
  /** null only once the trip is cancelled: End trip clears the plan. */
  itinerary: NavItinerary | null;
  record: TripRecord;
  /** While paused: the state Resume returns to. */
  paused_from: ActiveStatus | null;
  /** While rerouting, or after a reroute failed (until Try again or the next step). */
  reroute: Reroute | null;
  /** How many reroutes this trip has had (for trip_metrics, without coordinates). */
  reroute_count: number;
}

export type NavEvent =
  /** Rider taps Start. */
  | { type: 'start' }
  /** Rider taps "I'm here" at the stop. */
  | { type: 'im_here' }
  /** Vehicle data: a vehicle on the planned trip_id is at the boarding stop. */
  | { type: 'vehicle_at_stop'; trip_id: string; vehicle_id: string }
  /** Rider taps "I'm on". */
  | { type: 'im_on' }
  /** Rider taps "I got off". */
  | { type: 'got_off' }
  /** Rider taps "Arrived". */
  | { type: 'arrived' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'end' }
  /** Rider taps "I missed it": past the exit stop while riding, or missed the vehicle. */
  | { type: 'missed_it' }
  /** Rider taps "Next one": skip this vehicle. */
  | { type: 'next_one' }
  /** Vehicle data: the planned vehicle left a transfer stop before "I'm on". */
  | { type: 'vehicle_departed'; trip_id: string }
  /** Rider asks for a new route: after the off-route prompt, or a change at risk. */
  | { type: 'reroute_request' }
  /** OTP's new plan from the reroute origin; `origin` is that stop or place. */
  | { type: 'reroute_done'; itinerary: NavItinerary; origin: PlanPlace }
  | { type: 'reroute_failed'; message: string }
  | { type: 'try_again' };

/** Leading walks shorter than this are OTP stepping onto the platform, not a real walk. */
export const STAY_ON_BOARD_WALK_M = 100;

export function isActive(status: NavStatus): status is ActiveStatus {
  return (ACTIVE_STATUSES as readonly NavStatus[]).includes(status);
}

/** The state that matches leg `legIndex` of the itinerary. */
export function statusForLeg(itinerary: NavItinerary, legIndex: number): NavStatus {
  const leg = itinerary.legs[legIndex];
  if (!leg) return 'arrived';
  if (leg.transit) return 'waiting';
  const transitAfter = itinerary.legs.slice(legIndex + 1).some((l) => l.transit);
  if (!transitAfter) return 'walking_to_destination';
  const transitBefore = itinerary.legs.slice(0, legIndex).some((l) => l.transit);
  return transitBefore ? 'transfer' : 'walking_to_stop';
}

function atLeg(state: NavState, itinerary: NavItinerary, legIndex: number): NavState {
  const status = statusForLeg(itinerary, legIndex);
  const leg = itinerary.legs[legIndex];
  return {
    ...state,
    status,
    itinerary,
    paused_from: null,
    reroute: null,
    record: {
      itinerary_id: itinerary.itinerary_id,
      leg_index: Math.min(legIndex, itinerary.legs.length),
      trip_id: leg?.transit ? leg.trip_id : null,
      vehicle_id: null,
    },
  };
}

/** A chosen option, before the rider taps Start. */
export function selectRoute(itinerary: NavItinerary): NavState {
  return {
    status: 'route_selected',
    itinerary,
    paused_from: null,
    reroute: null,
    reroute_count: 0,
    record: { itinerary_id: itinerary.itinerary_id, leg_index: 0, trip_id: null, vehicle_id: null },
  };
}

export function navReducer(state: NavState, event: NavEvent): NavState {
  const it = state.itinerary;
  if (!it) return state;
  const i = state.record.leg_index;

  // Paused: prompts and position use stop; only Resume and End do anything.
  if (state.status === 'paused') {
    if (event.type === 'resume' && state.paused_from) {
      return { ...state, status: state.paused_from, paused_from: null };
    }
    if (event.type === 'end') return cancelled(state);
    return state;
  }

  // Rerouting is temporary: only its answer, Pause, and End apply.
  if (state.status === 'rerouting') {
    const r = state.reroute;
    if (!r) return state;
    switch (event.type) {
      case 'reroute_done':
        return rerouted(state, event.itinerary, event.origin);
      case 'reroute_failed':
        // The rider keeps the current leg and can Try again.
        return { ...state, status: r.from, reroute: { ...r, error: event.message } };
      case 'pause':
        // Pausing drops the reroute; Resume returns to the leg the rider was on.
        return { ...state, status: 'paused', paused_from: r.from, reroute: null };
      case 'end':
        return cancelled(state);
      default:
        return state;
    }
  }

  const transferBefore = it.legs.slice(0, i).some((l) => l.transit);
  const startReroute = (kind: RerouteKind, skip: string | null = null): NavState =>
    isActive(state.status)
      ? {
          ...state,
          status: 'rerouting',
          reroute: { kind, from: state.status, skip_trip_id: skip, error: null },
        }
      : state;

  switch (event.type) {
    case 'missed_it':
      if (state.status === 'riding') return startReroute('riding');
      if (state.status === 'waiting' || state.status === 'boarding') {
        return startReroute(transferBefore ? 'missed_transfer' : 'waiting', state.record.trip_id);
      }
      return state;
    case 'next_one':
      return state.status === 'waiting' || state.status === 'boarding'
        ? startReroute(transferBefore ? 'missed_transfer' : 'next_one', state.record.trip_id)
        : state;
    case 'vehicle_departed':
      // Only at a transfer, only the planned trip, and only before "I'm on".
      return state.status === 'waiting' && transferBefore && event.trip_id === state.record.trip_id
        ? startReroute('missed_transfer', event.trip_id)
        : state;
    case 'reroute_request':
      if (state.status === 'riding') return startReroute('riding');
      return state.status === 'walking_to_stop' ||
        state.status === 'transfer' ||
        state.status === 'walking_to_destination'
        ? startReroute('walking')
        : state;
    case 'try_again':
      return state.reroute?.error && state.status === state.reroute.from
        ? { ...state, status: 'rerouting', reroute: { ...state.reroute, error: null } }
        : state;
    case 'reroute_done':
    case 'reroute_failed':
      return state;
    case 'start':
      return state.status === 'route_selected' ? atLeg(state, it, 0) : state;
    case 'im_here':
      return state.status === 'walking_to_stop' || state.status === 'transfer'
        ? atLeg(state, it, i + 1)
        : state;
    case 'vehicle_at_stop':
      // Only the vehicle on the planned trip_id; never one picked by GPS.
      if (state.status !== 'waiting' || event.trip_id !== state.record.trip_id) return state;
      return {
        ...state,
        status: 'boarding',
        record: { ...state.record, vehicle_id: event.vehicle_id },
      };
    case 'im_on':
      // From Boarding, or straight from Waiting when there is no vehicle data
      // (feeds down, or no position): a trip must work by taps alone.
      return state.status === 'boarding' || state.status === 'waiting'
        ? { ...state, status: 'riding' }
        : state;
    case 'got_off':
      return state.status === 'riding' ? atLeg(state, it, i + 1) : state;
    case 'arrived':
      return state.status === 'walking_to_destination'
        ? { ...atLeg(state, it, it.legs.length), status: 'arrived' }
        : state;
    case 'pause':
      return isActive(state.status)
        ? { ...state, status: 'paused', paused_from: state.status }
        : state;
    case 'resume':
      return state;
    case 'end':
      return isActive(state.status) || state.status === 'route_selected' ? cancelled(state) : state;
  }
}

function cancelled(state: NavState): NavState {
  return { ...state, status: 'cancelled', itinerary: null, paused_from: null, reroute: null };
}

/**
 * The new plan joins the trip and the rider goes back to the state of the
 * new current leg (SPEC 7, SPEC-DETAILED "Rerouting while").
 *
 * While riding, the rider is still on the vehicle. If the new plan's first
 * ride is the same trip_id (after OTP's few steps onto the platform), they
 * stay on board: Riding, with the same trip_id and vehicle_id. Otherwise they
 * ride on to the origin (the vehicle's next stop) and get off there.
 */
/**
 * OTP plans from coordinates, so a plan from a stop often starts with a few
 * metres of walking onto the platform. From a stop, those are not a leg.
 */
export function dropPlatformSteps(legs: PlanLeg[], origin?: PlanPlace): PlanLeg[] {
  const firstRide = legs.findIndex((l) => l.transit);
  if (firstRide <= 0) return legs;
  const lead = legs.slice(0, firstRide);
  const ride = legs[firstRide];
  // Boarding in the origin's own station (another platform there) is not "another stop".
  const station = (p: PlanPlace | undefined) => p?.parent_station ?? p?.stop_id ?? null;
  const sameStation =
    origin !== undefined && station(origin) !== null && station(ride?.from) === station(origin);
  return sameStation || lead.every((l) => l.distance_m < STAY_ON_BOARD_WALK_M)
    ? legs.slice(firstRide)
    : legs;
}

function rerouted(state: NavState, rawPlan: NavItinerary, origin: PlanPlace): NavState {
  const r = state.reroute;
  // Every origin but walking is a stop.
  const plan =
    r?.kind === 'walking' ? rawPlan : { ...rawPlan, legs: dropPlatformSteps(rawPlan.legs, origin) };
  const current = currentLeg(state);
  const count = state.reroute_count + 1;
  if (r?.kind === 'riding' && current?.transit) {
    const firstRide = plan.legs.findIndex((l) => l.transit);
    const lead = firstRide >= 0 ? plan.legs.slice(0, firstRide) : [];
    const same = plan.legs[firstRide];
    if (
      same &&
      same.trip_id !== null &&
      same.trip_id === state.record.trip_id &&
      lead.every((l) => l.distance_m < STAY_ON_BOARD_WALK_M)
    ) {
      const stay: PlanLeg = {
        ...same,
        from: current.from,
        start_scheduled: current.start_scheduled,
        start_estimated: current.start_estimated,
        stops_count: null,
      };
      return riding(
        state,
        {
          itinerary_id: plan.itinerary_id,
          legs: [stay, ...plan.legs.slice(firstRide + 1)],
        },
        count,
      );
    }
    const rideOn: PlanLeg = {
      ...current,
      to: origin,
      end_scheduled: plan.legs[0]?.start_scheduled ?? current.end_scheduled,
      end_estimated: null,
      stops_count: null,
      geometry: null,
    };
    return riding(state, { itinerary_id: plan.itinerary_id, legs: [rideOn, ...plan.legs] }, count);
  }
  return { ...atLeg(state, plan, 0), reroute_count: count };
}

function riding(state: NavState, itinerary: NavItinerary, count: number): NavState {
  return {
    ...state,
    status: 'riding',
    itinerary,
    reroute: null,
    reroute_count: count,
    paused_from: null,
    // Same trip and vehicle: the rider has not left it.
    record: { ...state.record, itinerary_id: itinerary.itinerary_id, leg_index: 0 },
  };
}

/** The current leg, or null after the last one. */
export function currentLeg(state: NavState): PlanLeg | null {
  return state.itinerary?.legs[state.record.leg_index] ?? null;
}
