// Where a reroute plans from (PLAN 5.4b, SPEC 7, SPEC-DETAILED "Rerouting
// while"), and which new option to take. Pure, so every rule is tested.
//
//   Walking          the latest accepted GPS position, else the last confirmed stop or place
//   Waiting          the stop the rider is waiting at
//   Riding           the vehicle's next stop, from the vehicle's current stop in the feed
//   Missed transfer  the transfer stop

import { VEHICLE_LIVE_S, type LiveVehicle } from '../../../shared/live-protocol';
import type { LonLat, PlanPlace, PlanResponse, RankedOption } from '../api';
import { currentLeg, type NavState } from './machine';

export interface TripStop {
  stop_id: string;
  stop_name: string;
  stop_parent_station: string | null;
  stop_sequence: number;
  stop_lat: number;
  stop_lon: number;
}

/** A skipped trip is planned from one minute after its departure, so OTP offers the next one. */
export const SKIP_DEPART_MS = 60_000;

const asPlace = (s: TripStop): PlanPlace => ({
  name: s.stop_name,
  lon: s.stop_lon,
  lat: s.stop_lat,
  stop_id: s.stop_id,
  parent_station: s.stop_parent_station,
  platform_code: null,
});

const matches = (s: TripStop, stopId: string | null) =>
  stopId !== null && (s.stop_id === stopId || s.stop_parent_station === stopId);

/**
 * The vehicle's next stop. Stopped at a stop: the one after it. On its way
 * to (or arriving at) a stop: that stop. With no live vehicle position, the
 * stop after the planned exit stop, which the rider has passed.
 */
export function nextStop(
  stops: TripStop[],
  vehicle: LiveVehicle | null,
  vehicleAgeS: number | null,
  exitStopId: string | null,
): TripStop | null {
  const live = vehicle && vehicleAgeS !== null && vehicleAgeS < VEHICLE_LIVE_S;
  if (live && vehicle.stop_id) {
    const at = stops.findIndex((s) => matches(s, vehicle.stop_id));
    if (at >= 0)
      return vehicle.current_status === 'STOPPED_AT'
        ? (stops[at + 1] ?? null)
        : (stops[at] ?? null);
  }
  const exit = stops.findIndex((s) => matches(s, exitStopId));
  return exit >= 0 ? (stops[exit + 1] ?? null) : null;
}

export interface RerouteRequest {
  origin: PlanPlace;
  /** ISO time to plan from; later than now when a trip is skipped. */
  depart_at: string;
  skip_trip_id: string | null;
}

export type OriginResult = { ok: true; request: RerouteRequest } | { ok: false; reason: string };

/**
 * The reroute request for the current state. `stops` are the riding trip's
 * stops (null when the schedule has none), `position` the latest accepted
 * GPS position (null when location is off or not accepted).
 */
export function rerouteRequest(
  state: NavState,
  nowMs: number,
  ctx: {
    stops: TripStop[] | null;
    vehicle: LiveVehicle | null;
    vehicleAgeS: number | null;
    position: LonLat | null;
  },
): OriginResult {
  const r = state.reroute;
  const leg = currentLeg(state);
  if (!r || !leg) return { ok: false, reason: 'Nothing to reroute' };
  const now = new Date(nowMs).toISOString();
  switch (r.kind) {
    case 'walking':
      return {
        ok: true,
        request: {
          origin: ctx.position
            ? {
                ...leg.from,
                name: 'Your location',
                stop_id: null,
                parent_station: null,
                ...ctx.position,
              }
            : leg.from,
          depart_at: now,
          skip_trip_id: null,
        },
      };
    case 'waiting':
    case 'next_one':
    case 'missed_transfer': {
      const skipFrom = Date.parse(leg.start_estimated ?? leg.start_scheduled) + SKIP_DEPART_MS;
      return {
        ok: true,
        request: {
          origin: leg.from,
          depart_at: new Date(Math.max(nowMs, r.skip_trip_id ? skipFrom : nowMs)).toISOString(),
          skip_trip_id: r.skip_trip_id,
        },
      };
    }
    case 'riding': {
      const next = ctx.stops
        ? nextStop(ctx.stops, ctx.vehicle, ctx.vehicleAgeS, leg.to.stop_id)
        : null;
      if (!next) return { ok: false, reason: "Can't find your vehicle's next stop" };
      return { ok: true, request: { origin: asPlace(next), depart_at: now, skip_trip_id: null } };
    }
  }
}

/** The new plan: the fastest option that does not use the skipped trip. */
export function chooseReroute(plan: PlanResponse, skipTripId: string | null): RankedOption | null {
  const byId = new Map(plan.options.map((o) => [o.itinerary.itinerary_id, o]));
  for (const id of plan.orders.fastest) {
    const o = byId.get(id);
    if (!o) continue;
    if (skipTripId && o.itinerary.legs.some((l) => l.trip_id === skipTripId)) continue;
    return o;
  }
  return null;
}
