// PLAN 4.6: five fixed test trips (docs/test-trips.md). Each runs through the
// real POST /api/plan (OTP, fares, ranking) at a fixed departure time, never
// "now": 10:00 Boston time on the next weekday (owner decision 2026-11-27). The
// date moves forward because OTP only plans inside the GTFS feed's dates. What we check per preference is the first option's route sequence
// (for example "Orange > Red"), because exact minutes change with schedules.
// Suspension alerts are left out here, so the expectations do not depend on
// today's service changes; the suspension rule has its own tests (4.4).

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { PlanItinerary } from './plan.js';
import { PREFERENCES, type Preference, type RankedOption, type Ranking } from './ranking.js';

export interface TestTrip {
  id: string;
  name: string;
  /** GTFS parent station ids; coordinates come from the active import. */
  from_stop_id: string;
  to_stop_id: string;
  /** Accepted route sequences for each preference's first option. */
  expected_first: Record<Preference, string[]>;
}

/** Route sequence of an itinerary: transit route ids in order, or "walk" when there are none. */
export function routeSequenceOf(it: PlanItinerary): string {
  const routes = it.legs.filter((l) => l.transit).map((l) => l.route_id ?? '?');
  return routes.length ? routes.join(' > ') : 'walk';
}

const all = (seqs: string[]): Record<Preference, string[]> =>
  Object.fromEntries(PREFERENCES.map((p) => [p, seqs])) as Record<Preference, string[]>;

export const TEST_TRIPS: TestTrip[] = [
  {
    id: 'park-harvard',
    name: 'Park Street to Harvard',
    from_stop_id: 'place-pktrm',
    to_stop_id: 'place-harsq',
    expected_first: {
      fastest: ['Red'],
      // Walk-only trips are left out of Cheapest when transit exists (owner
      // amendment 2026-11-27). Bus 1 at 07:45 and 10:00, bus 69 at 17:15.
      cheapest: ['1', '69'],
      least_walking: ['Red'],
      fewest_transfers: ['Red'],
      balanced: ['Red'],
    },
  },
  {
    id: 'forest-hills-kendall',
    name: 'Forest Hills to Kendall/MIT',
    from_stop_id: 'place-forhl',
    to_stop_id: 'place-knncl',
    expected_first: {
      fastest: ['Orange > Red'],
      // Bus 39 ($1.70); Orange > Red is one fare with the free subway transfer ($2.40, 4.3b).
      cheapest: ['39'],
      least_walking: ['Orange > Red'],
      // Bus 39 is one seat, so it beats the Orange-to-Red change.
      fewest_transfers: ['39'],
      balanced: ['Orange > Red'],
    },
  },
  {
    id: 'mfa-north-station',
    name: 'Museum of Fine Arts to North Station',
    from_stop_id: 'place-mfa',
    to_stop_id: 'place-north',
    expected_first: {
      // CT3 (route 708) to Ruggles then Orange is a few minutes faster at some times.
      fastest: ['Orange', '708 > Orange'],
      // Bus 43 at 10:00 and 17:15, bus 39 at 07:45.
      cheapest: ['43', '39'],
      // Green-E stops at the door; bus 39 to the D branch sometimes walks less.
      least_walking: ['Green-E', '39 > Green-D'],
      // Orange and Green-E both ride one seat; Orange is faster.
      fewest_transfers: ['Orange'],
      balanced: ['Orange'],
    },
  },
  {
    id: 'harvard-nubian',
    name: 'Harvard to Nubian',
    from_stop_id: 'place-harsq',
    to_stop_id: 'place-nubn',
    expected_first: {
      // Red to Downtown Crossing, then SL5 (route 749).
      fastest: ['Red > 749'],
      // Bus 1 at 07:45 and 10:00, bus 47 at 17:15.
      cheapest: ['1', '47'],
      least_walking: ['1'],
      // Bus 1 is one seat; in the evening a Red ride with a long walk ties and is faster.
      fewest_transfers: ['1', 'Red'],
      balanced: ['1', 'Red > 749'],
    },
  },
  {
    id: 'south-station-airport',
    name: 'South Station to Airport',
    from_stop_id: 'place-sstat',
    to_stop_id: 'place-aport',
    // SL3 (route 743) runs South Station to Airport station in one seat.
    expected_first: all(['743']),
  },
];

export interface TripResult {
  trip: TestTrip;
  option_count: number;
  first: Record<Preference, { sequence: string; option: RankedOption } | null>;
}

export async function stationPoint(
  db: pg.Pool | pg.Client,
  stopId: string,
): Promise<{ lon: number; lat: number }> {
  const r = await db.query<{ lon: number; lat: number }>(
    `SELECT ST_X(stop_geom::geometry) AS lon, ST_Y(stop_geom::geometry) AS lat
       FROM gtfs.stops WHERE stop_id = $1`,
    [stopId],
  );
  const p = r.rows[0];
  if (!p) throw new Error(`stop ${stopId} is not in the active GTFS import`);
  return { lon: Number(p.lon), lat: Number(p.lat) };
}

/** Plans one test trip through the app's POST /api/plan. */
export async function runTestTrip(
  app: FastifyInstance,
  db: pg.Pool | pg.Client,
  trip: TestTrip,
  departAt: string,
): Promise<TripResult> {
  const [from, to] = await Promise.all([
    stationPoint(db, trip.from_stop_id),
    stationPoint(db, trip.to_stop_id),
  ]);
  const res = await app.inject({
    method: 'POST',
    url: '/api/plan',
    payload: { from, to, depart_at: departAt },
  });
  if (res.statusCode !== 200) throw new Error(`${trip.id}: HTTP ${res.statusCode} ${res.body}`);
  const ranking = res.json<Ranking>();
  const byId = new Map(ranking.options.map((o) => [o.itinerary.itinerary_id, o]));
  const first = {} as TripResult['first'];
  for (const pref of PREFERENCES) {
    const option = byId.get(ranking.orders[pref][0] ?? '');
    first[pref] = option ? { sequence: routeSequenceOf(option.itinerary), option } : null;
  }
  return { trip, option_count: ranking.options.length, first };
}

/** Preferences whose first option is not one of the accepted sequences. */
export function mismatches(r: TripResult): Preference[] {
  return PREFERENCES.filter((p) => {
    const got = r.first[p]?.sequence;
    return got === undefined || !r.trip.expected_first[p].includes(got);
  });
}
