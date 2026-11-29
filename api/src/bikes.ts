// Bluebikes legs (PLAN Phase 7). OTP proposes bike-share legs from its own copy
// of the GBFS feed; before an itinerary is shown, every rented-bike leg is
// checked against our latest station status (SPEC 12: "If OTP's bike leg fails
// our status, drop it"):
//   - the pickup station is installed, renting, and has at least one bike;
//   - the drop-off station is installed, returning, and has at least one dock;
//   - unknown values fail: a missing count is never "available";
//   - after 15 minutes without a successful feed check, every bike option is
//     dropped and the rider sees "Bike options unavailable right now"
//     (SPEC-DETAILED freshness and failure tables).

import type { PlanItinerary, PlanLeg } from './plan.js';
import type { StoredBikeStatus } from '../../workers/src/bikes/store.js';

export const BIKE_STALE_MS = 15 * 60_000;
export const BIKES_UNAVAILABLE = 'Bike options unavailable right now';
/** OTP's rental station ids are the GBFS station_id behind this network prefix. */
export const BIKE_NETWORK_PREFIX = 'bluebikes:';

export const stationIdOf = (otpId: string | null | undefined) =>
  otpId
    ? otpId.startsWith(BIKE_NETWORK_PREFIX)
      ? otpId.slice(BIKE_NETWORK_PREFIX.length)
      : otpId
    : null;

export type BikesStatus = 'ok' | 'stale' | 'unknown';

export interface LatestBikes {
  statuses: Map<string, StoredBikeStatus>;
  checkedAt: string | null;
}

/** Whether our copy of the feed is fresh enough to show bike options at all. */
export function bikesFreshness(latest: LatestBikes | null, now: Date): BikesStatus {
  if (!latest?.checkedAt) return 'unknown';
  const age = now.getTime() - Date.parse(latest.checkedAt);
  return Number.isFinite(age) && age <= BIKE_STALE_MS ? 'ok' : 'stale';
}

export type BikeLegProblem =
  | 'no_pickup_status'
  | 'no_bikes'
  | 'not_renting'
  | 'no_dropoff_status'
  | 'no_docks'
  | 'not_returning';

/** Why a rented-bike leg fails our status, or null when it passes. */
export function bikeLegProblem(
  leg: PlanLeg,
  statuses: Map<string, StoredBikeStatus>,
): BikeLegProblem | null {
  const pickup = leg.from.bike_station_id ? statuses.get(leg.from.bike_station_id) : undefined;
  if (!pickup) return 'no_pickup_status';
  if (pickup.is_installed !== true || pickup.is_renting !== true) return 'not_renting';
  if (pickup.bikes === null || pickup.bikes < 1) return 'no_bikes';
  const drop = leg.to.bike_station_id ? statuses.get(leg.to.bike_station_id) : undefined;
  if (!drop) return 'no_dropoff_status';
  if (drop.is_installed !== true || drop.is_returning !== true) return 'not_returning';
  if (drop.docks === null || drop.docks < 1) return 'no_docks';
  return null;
}

export const usesBikes = (it: PlanItinerary) => it.legs.some((l) => l.rented_bike);

/**
 * Keeps itineraries whose bike legs pass our status, and fills each bike leg
 * with the counts the rider sees. With a stale or missing feed, drops every
 * itinerary that uses a bike.
 */
export function checkBikeItineraries(
  itineraries: PlanItinerary[],
  latest: LatestBikes | null,
  now: Date,
): { itineraries: PlanItinerary[]; status: BikesStatus; dropped: number } {
  const status = bikesFreshness(latest, now);
  const kept: PlanItinerary[] = [];
  let dropped = 0;
  for (const it of itineraries) {
    if (!usesBikes(it)) {
      kept.push(it);
      continue;
    }
    if (status !== 'ok' || !latest) {
      dropped++;
      continue;
    }
    if (it.legs.some((l) => l.rented_bike && bikeLegProblem(l, latest.statuses) !== null)) {
      dropped++;
      continue;
    }
    kept.push({
      ...it,
      legs: it.legs.map((l) => {
        if (!l.rented_bike) return l;
        const p = l.from.bike_station_id ? latest.statuses.get(l.from.bike_station_id) : undefined;
        const d = l.to.bike_station_id ? latest.statuses.get(l.to.bike_station_id) : undefined;
        return {
          ...l,
          bike: {
            pickup_bikes: p?.bikes ?? null,
            pickup_ebikes: p?.ebikes ?? null,
            dropoff_docks: d?.docks ?? null,
            checked_at: latest.checkedAt,
          },
        };
      }),
    });
  }
  return { itineraries: kept, status, dropped };
}
