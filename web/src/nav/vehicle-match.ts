// The rider's vehicle (PLAN 5.3c, SPEC 7). Only the vehicle on the planned
// trip_id counts, never one picked by GPS or by being nearby. It moves
// Waiting to Boarding when it is stopped at the boarding stop with a live
// position; boarding itself still needs the rider's "I'm on".

import type { LiveVehicle } from '../../../shared/live-protocol';
import { VEHICLE_LIVE_S } from '../../../shared/live-protocol';
import type { PlanLeg } from '../api';
import { currentLeg, type NavEvent, type NavState } from './machine';

/** The trip_id whose vehicle the map follows: this ride, or the next one while walking. */
export function followedTripId(state: NavState): string | null {
  if (state.status === 'paused' || state.status === 'arrived' || state.status === 'cancelled') {
    return null;
  }
  const legs = state.itinerary?.legs ?? [];
  const from = state.status === 'route_selected' ? 0 : state.record.leg_index;
  return legs.slice(from).find((l) => l.transit)?.trip_id ?? null;
}

const atStop = (vehicleStop: string | null, leg: PlanLeg) =>
  vehicleStop !== null &&
  (vehicleStop === leg.from.stop_id || vehicleStop === leg.from.parent_station);

/** The vehicle_at_stop event to send, or null. `ageS` is on the server's clock. */
export function boardingEvent(
  state: NavState,
  vehicle: LiveVehicle | null,
  ageS: number | null,
): NavEvent | null {
  if (state.status !== 'waiting' || !vehicle || ageS === null || ageS >= VEHICLE_LIVE_S) {
    return null;
  }
  const leg = currentLeg(state);
  if (!leg?.transit || !vehicle.trip_id || vehicle.trip_id !== state.record.trip_id) return null;
  if (vehicle.current_status !== 'STOPPED_AT' || !atStop(vehicle.stop_id, leg)) return null;
  return { type: 'vehicle_at_stop', trip_id: vehicle.trip_id, vehicle_id: vehicle.vehicle_id };
}

/** "Vehicle position unavailable" shows when following a trip with no live position. */
export function vehicleUnavailable(
  state: NavState,
  vehicle: LiveVehicle | null,
  ageS: number | null,
): boolean {
  const following = ['waiting', 'boarding', 'riding'].includes(state.status);
  return following && (!vehicle || ageS === null || ageS >= VEHICLE_LIVE_S);
}
