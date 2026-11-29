// Typed calls to our own API. The web app never calls anyone else.

import { noteDataSource } from './data-source';

export const PLACE_CATEGORY_LABELS = {
  park: 'Parks',
  museum: 'Museums',
  attraction: 'Attractions',
  university: 'Universities',
  neighborhood: 'Neighborhoods',
  town: 'Towns',
  hospital: 'Hospitals',
  library: 'Libraries',
  venue: 'Venues',
  airport: 'Airports',
} as const;
export type PlaceCategory = keyof typeof PLACE_CATEGORY_LABELS;

/** Singular labels for cards and place pages. */
export const PLACE_CATEGORY_SINGULAR: Record<PlaceCategory | 'station', string> = {
  park: 'Park',
  museum: 'Museum',
  attraction: 'Attraction',
  university: 'University',
  neighborhood: 'Neighborhood',
  town: 'Town',
  hospital: 'Hospital',
  library: 'Library',
  venue: 'Venue',
  airport: 'Airport',
  station: 'Station',
};

export interface PlaceResult {
  kind: 'place' | 'station';
  id: string;
  name: string;
  category: PlaceCategory | 'station';
  lat: number;
  lon: number;
  distance_m: number;
}

export interface PlacesResponse {
  distance_from: 'near' | 'park_street';
  results: PlaceResult[];
}

export interface LonLat {
  lon: number;
  lat: number;
}

export type Walk =
  { status: 'otp'; duration_s: number; distance_m: number } | { status: 'unknown'; reason: string };

export interface PlacePage {
  feed_version: string | null;
  place: {
    place_id: string;
    place_name: string;
    place_category: PlaceCategory;
    place_source: string;
    place_source_updated_at: string | null;
    lon: number;
    lat: number;
  };
  nearest_station: {
    stop_id: string;
    stop_name: string;
    lon: number;
    lat: number;
    straight_line_m: number;
    routes: { route_id: string; route_long_name: string | null; route_color: string | null }[];
    walk: Walk;
  } | null;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, signal ? { signal } : {});
  noteDataSource(path, res);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function searchPlaces(
  opts: { q?: string; categories?: PlaceCategory[]; near?: LonLat | null; limit?: number },
  signal?: AbortSignal,
): Promise<PlacesResponse> {
  const params = new URLSearchParams();
  if (opts.q) params.set('q', opts.q);
  if (opts.categories?.length) params.set('category', opts.categories.join(','));
  if (opts.near) params.set('near', `${opts.near.lon},${opts.near.lat}`);
  params.set('limit', String(opts.limit ?? 100));
  return getJson(`/api/places?${params.toString()}`, signal);
}

export function getPlace(placeId: string, signal?: AbortSignal): Promise<PlacePage> {
  return getJson(`/api/places/${encodeURIComponent(placeId)}`, signal);
}

// ---- Trip planning (PLAN 4.5) ----

export type Preference = 'fastest' | 'cheapest' | 'least_walking' | 'fewest_transfers' | 'balanced';

export interface PlanPlace {
  name: string | null;
  lon: number;
  lat: number;
  stop_id: string | null;
  parent_station: string | null;
  platform_code: string | null;
  /** The Bluebikes station at this end of a bike leg (PLAN Phase 7). */
  bike_station_id?: string | null;
}

export interface PlanLeg {
  mode: string;
  transit: boolean;
  route_id: string | null;
  route_short_name: string | null;
  route_long_name: string | null;
  route_color: string | null;
  trip_id: string | null;
  headsign: string | null;
  from: PlanPlace;
  to: PlanPlace;
  start_scheduled: string;
  end_scheduled: string;
  start_estimated: string | null;
  end_estimated: string | null;
  time_source: 'live' | 'scheduled';
  distance_m: number;
  duration_s: number;
  geometry: string | null;
  stops_count: number | null;
  steps: { direction: string; street: string | null; distance_m: number }[];
  /** Ridden on a rented Bluebikes bike (PLAN 7.1). */
  rented_bike?: boolean;
  /** For a bike leg: the counts our server checked, and when. */
  bike?: {
    pickup_bikes: number | null;
    pickup_ebikes: number | null;
    dropoff_docks: number | null;
    checked_at: string | null;
  };
}

export interface TripFare {
  status: 'covered' | 'verified' | 'estimated' | 'unknown';
  amount_cents: number | null;
  label: string;
  /** Conditions behind the total, such as how to get a free transfer (PLAN 4.3b). */
  notes?: string[];
}

export interface RankedOption {
  itinerary: {
    itinerary_id: string;
    start: string;
    end: string;
    duration_s: number;
    transfers: number;
    walk_distance_m: number;
    legs: PlanLeg[];
  };
  factors: {
    time_min: number;
    transfers: number;
    walk_m: number;
    first_wait_min: number | null;
    fare: TripFare;
    confidence: 'live' | 'scheduled';
  };
  reasons: Record<Preference, string>;
}

export interface PlanResponse {
  depart_at: string;
  routing_errors: string[];
  fares_available: boolean;
  /** off: bikes not asked or not enabled; stale or unknown: no bike options, with a message. */
  bikes?: { status: 'off' | 'ok' | 'stale' | 'unknown'; message: string | null };
  options: RankedOption[];
  orders: Record<Preference, string[]>;
  not_available: { itinerary: RankedOption['itinerary']; reason: string; alert_id: string }[];
}

export interface Rider {
  category: 'adult' | 'reduced';
  pass: string | null;
}

/** Carries the API's own message, such as "Trip planning is temporarily unavailable". */
export class ApiError extends Error {}

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  noteDataSource(path, res);
  let json: { error?: string };
  try {
    json = (await res.json()) as { error?: string };
  } catch (err) {
    // A cancelled request stays cancelled: never hand back an empty answer
    // (an empty "plan" once crashed the Directions panel after End trip).
    if (signal?.aborted) throw err;
    if (!res.ok) throw new ApiError(`HTTP ${res.status}`);
    throw new ApiError('Unexpected answer from the server');
  }
  if (!res.ok) throw new ApiError(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

export function planTrip(
  from: LonLat,
  to: LonLat,
  rider: Rider,
  signal?: AbortSignal,
  departAt?: string,
  bikes = false,
): Promise<PlanResponse> {
  // Only the coordinates: names (which may be typed addresses) stay in the browser.
  const at = (p: LonLat) => ({ lon: p.lon, lat: p.lat });
  return postJson(
    '/api/plan',
    {
      from: at(from),
      to: at(to),
      rider,
      ...(departAt ? { depart_at: departAt } : {}),
      ...(bikes ? { bikes: true } : {}),
    },
    signal,
  );
}

/** What the interface may offer (PLAN 7.1: the Bluebikes toggle only once the gates pass). */
export async function getConfig(signal?: AbortSignal): Promise<{ bikes_enabled: boolean }> {
  const res = await fetch('/api/config', signal ? { signal } : {});
  if (!res.ok) return { bikes_enabled: false };
  return (await res.json()) as { bikes_enabled: boolean };
}

/** A trip's stops in order (PLAN 5.4b), or null when the schedule does not have the trip. */
export async function getTripStops(
  tripId: string,
  signal?: AbortSignal,
): Promise<import('./nav/reroute-origin').TripStop[] | null> {
  const res = await fetch(
    `/api/trips/${encodeURIComponent(tripId)}/stops`,
    signal ? { signal } : {},
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`);
  return ((await res.json()) as { stops: import('./nav/reroute-origin').TripStop[] }).stops;
}

export function geocodeAddress(
  address: string,
  signal?: AbortSignal,
): Promise<{ results: { name: string; lon: number; lat: number }[] }> {
  return postJson('/api/geocode', { address }, signal);
}
