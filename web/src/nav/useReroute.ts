// Carries out a reroute (PLAN 5.4c). When the machine enters Rerouting, ask
// our API for a new plan from the right origin (5.4b) to the rider's
// destination, take the fastest option that avoids a skipped trip, and send
// the answer back. OTP builds the plan; this only chooses among its options.
// If planning fails, the rider keeps the current leg: "Can't reroute right now".

import { useEffect, useRef } from 'react';
import type { LiveVehicle } from '../../../shared/live-protocol';
import { getTripStops, planTrip, type LonLat, type Rider } from '../api';
import type { NavEvent, NavState } from './machine';
import { chooseReroute, rerouteRequest } from './reroute-origin';

export const CANT_REROUTE = "Can't reroute right now";

export function useReroute(opts: {
  nav: NavState | null;
  destination: LonLat | null;
  rider: () => Rider;
  vehicle: { vehicle: LiveVehicle | null; ageS: number | null };
  /** The latest accepted GPS position (PLAN 5.5), or null. */
  position: LonLat | null;
  dispatch: (e: NavEvent) => void;
}): void {
  const { nav, destination, dispatch } = opts;
  // Read the latest vehicle and position without restarting a reroute in flight.
  const live = useRef(opts);
  live.current = opts;
  const reroute = nav?.status === 'rerouting' ? nav.reroute : null;

  useEffect(() => {
    if (!nav || !reroute) return;
    if (!destination) {
      dispatch({ type: 'reroute_failed', message: CANT_REROUTE });
      return;
    }
    const abort = new AbortController();
    const fail = (message: string) => {
      if (!abort.signal.aborted) dispatch({ type: 'reroute_failed', message });
    };
    void (async () => {
      const tripId = nav.record.trip_id;
      const stops =
        reroute.kind === 'riding' && tripId
          ? await getTripStops(tripId, abort.signal).catch(() => null)
          : null;
      const { vehicle, position, rider } = live.current;
      const r = rerouteRequest(nav, Date.now(), {
        stops,
        vehicle: vehicle.vehicle,
        vehicleAgeS: vehicle.ageS,
        position,
      });
      if (!r.ok) return fail(r.reason);
      const plan = await planTrip(
        r.request.origin,
        destination,
        rider(),
        abort.signal,
        r.request.depart_at,
      );
      const choice = chooseReroute(plan, r.request.skip_trip_id);
      if (!choice) return fail('No route found from here');
      if (!abort.signal.aborted) {
        dispatch({ type: 'reroute_done', itinerary: choice.itinerary, origin: r.request.origin });
      }
    })().catch(() => fail(CANT_REROUTE));
    return () => abort.abort();
    // One run per reroute: the reroute object changes on every new start or Try again.
  }, [reroute]);
}
