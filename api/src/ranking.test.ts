import { describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';
import type { FareRules, TripFare } from './fares.js';
import type { PlanItinerary, PlanLeg } from './plan.js';
import { balancedScore, blockingAlert, rank, type ActiveAlert } from './ranking.js';

const leg = (over: Partial<PlanLeg>): PlanLeg => ({
  mode: 'WALK',
  transit: false,
  route_id: null,
  route_short_name: null,
  route_long_name: null,
  route_color: null,
  trip_id: null,
  headsign: null,
  from: {
    name: null,
    lon: -71.06,
    lat: 42.35,
    stop_id: null,
    parent_station: null,
    platform_code: null,
    bike_station_id: null,
  },
  to: {
    name: null,
    lon: -71.06,
    lat: 42.35,
    stop_id: null,
    parent_station: null,
    platform_code: null,
    bike_station_id: null,
  },
  start_scheduled: '2026-11-30T10:00:00-05:00',
  end_scheduled: '2026-11-30T10:05:00-05:00',
  start_estimated: null,
  end_estimated: null,
  time_source: 'scheduled',
  distance_m: 400,
  duration_s: 300,
  geometry: null,
  stops_count: null,
  steps: [],
  rented_bike: false,
  ...over,
});
const ride = (route: string, from: string, to: string, start = '2026-11-30T10:05:00-05:00') =>
  leg({
    mode: route === '1' ? 'BUS' : 'SUBWAY',
    transit: true,
    route_id: route,
    trip_id: `${route}-trip`,
    from: {
      name: from,
      lon: -71.06,
      lat: 42.35,
      stop_id: from,
      parent_station: `place-${from}`,
      platform_code: null,
      bike_station_id: null,
    },
    to: {
      name: to,
      lon: -71.1,
      lat: 42.37,
      stop_id: to,
      parent_station: `place-${to}`,
      platform_code: null,
      bike_station_id: null,
    },
    start_scheduled: start,
  });
const option = (
  id: string,
  min: number,
  transfers: number,
  walk: number,
  legs: PlanLeg[],
): PlanItinerary => ({
  itinerary_id: id,
  start: '2026-11-30T10:00:00-05:00',
  end: new Date(Date.parse('2026-11-30T15:00:00Z') + min * 60_000).toISOString(),
  duration_s: min * 60,
  transfers,
  walk_distance_m: walk,
  walk_time_s: Math.round((walk / 80) * 60),
  wait_s: 0,
  legs,
  found_by: ['default'],
});
const fare = (
  cents: number | null,
  status: TripFare['status'] = 'verified',
  label?: string,
): TripFare => ({
  status,
  amount_cents: cents,
  label: label ?? (cents === null ? 'Fare unknown' : `$${(cents / 100).toFixed(2)}`),
  legs: [],
  notes: [],
});

// fast: 20 min on Red, 1 transfer, $2.40   cheap: 30 min bus, $1.70
// walky: 25 min, no transfer, 900 m        unknown: 18 min, fare unknown
// walk: 50 min walk only, $0 known
const fast = option('fast', 20, 1, 500, [leg({}), ride('Red', 'a', 'b'), ride('Orange', 'b', 'c')]);
const cheap = option('cheap', 30, 0, 300, [leg({}), ride('1', 'x', 'y')]);
const walky = option('walky', 25, 0, 900, [leg({}), ride('Red', 'a', 'd')]);
const unknown = option('unknown', 18, 0, 200, [leg({}), ride('SL1', 'p', 'q')]);
const walkOnly = option('walk', 50, 0, 4000, [leg({ distance_m: 4000 })]);
const all = [fast, cheap, walky, unknown, walkOnly];
const fares = new Map<string, TripFare>([
  ['fast', fare(240)],
  ['cheap', fare(170)],
  ['walky', fare(240)],
  ['unknown', fare(null, 'unknown')],
  ['walk', fare(0, 'verified', 'No fare (walk only)')],
]);

describe('rank', () => {
  const r = rank(all, fares, []);

  it('orders every preference by its factor, then time', () => {
    expect(r.orders).toEqual({
      fastest: ['unknown', 'fast', 'walky', 'cheap', 'walk'],
      // Walk-only goes last: transit options exist (owner amendment 2026-11-27).
      cheapest: ['cheap', 'fast', 'walky', 'unknown', 'walk'],
      least_walking: ['unknown', 'cheap', 'fast', 'walky', 'walk'],
      fewest_transfers: ['unknown', 'walky', 'cheap', 'walk', 'fast'],
      // cheap 30 + 1.875 + 6.8 = 38.675 edges out fast 20 + 6 + 3.125 + 9.6 = 38.725.
      balanced: ['cheap', 'fast', 'walky', 'walk', 'unknown'],
    });
  });

  it('leaves walk-only out of Cheapest when transit exists, keeping it listed', () => {
    expect(r.orders.cheapest).toContain('walk');
    expect(r.orders.cheapest.at(-1)).toBe('walk');
    const reasons = (id: string) => r.options.find((o) => o.itinerary.itinerary_id === id)?.reasons;
    expect(reasons('walk')?.cheapest).toBe('No fare (walk only)');
    expect(reasons('cheap')?.cheapest).toBe('Cheapest: $1.70');
  });

  it('ranks walk-only options for Cheapest when they are the only options', () => {
    const long = option('long', 70, 0, 5600, [leg({ distance_m: 5600 })]);
    const only = rank(
      [long, walkOnly],
      new Map([
        ['walk', fare(0, 'verified', 'No fare (walk only)')],
        ['long', fare(0, 'verified', 'No fare (walk only)')],
      ]),
      [],
    );
    expect(only.orders.cheapest).toEqual(['walk', 'long']);
    expect(only.options.find((o) => o.itinerary.itinerary_id === 'walk')?.reasons.cheapest).toBe(
      'Cheapest: No fare (walk only)',
    );
  });

  it('never ranks an unknown fare as cheap or scores it as balanced', () => {
    expect(r.orders.cheapest.indexOf('unknown')).toBe(r.orders.cheapest.length - 2);
    expect(r.orders.balanced.at(-1)).toBe('unknown');
    const u = r.options.find((o) => o.itinerary.itinerary_id === 'unknown');
    expect(u?.factors.balanced_score).toBeNull();
    expect(u?.reasons.cheapest).toBe('Fare unknown');
    expect(u?.reasons.balanced).toBe('Fare unknown, not scored');
  });

  it('uses the balanced formula: time + 6 x transfers + 0.5 x walk minutes + cost / 0.25', () => {
    const f = r.options.find((o) => o.itinerary.itinerary_id === 'fast')?.factors;
    expect(f?.balanced_score).toBeCloseTo(20 + 6 + 0.5 * (500 / 80) + 240 / 25, 6);
    expect(
      balancedScore({
        time_min: 10,
        transfers: 0,
        walk_m: 0,
        first_wait_min: 0,
        fare: fare(null, 'unknown'),
        confidence: 'scheduled',
      }),
    ).toBeNull();
  });

  it('explains each option in one line', () => {
    const reasons = (id: string) => r.options.find((o) => o.itinerary.itinerary_id === id)?.reasons;
    expect(reasons('unknown')?.fastest).toBe('Fastest: 18 min');
    expect(reasons('fast')?.fastest).toBe('20 min, 2 min slower');
    expect(reasons('walk')?.cheapest).toBe('No fare (walk only)');
    expect(reasons('fast')?.cheapest).toBe('$2.40');
    expect(reasons('unknown')?.least_walking).toBe('Least walking: 200 m walking');
    expect(reasons('unknown')?.fewest_transfers).toBe('Fewest transfers: no transfers');
    expect(reasons('fast')?.fewest_transfers).toBe('1 transfer');
    expect(reasons('cheap')?.balanced).toMatch(/^Balanced: /);
    expect(reasons('fast')?.balanced).toBe('20 min, 1 transfer, 500 m walking');
  });

  it('says Cheapest: covered by your LinkPass for a pass holder', () => {
    const covered = rank(
      [fast],
      new Map([['fast', fare(0, 'covered', 'Covered by your LinkPass')]]),
      [],
    );
    expect(covered.options[0]?.reasons.cheapest).toBe('Cheapest: covered by your LinkPass');
  });

  it('labels times scheduled unless every transit leg is live, and measures the first wait', () => {
    const f = r.options.find((o) => o.itinerary.itinerary_id === 'fast')?.factors;
    expect(f?.confidence).toBe('scheduled');
    expect(f?.first_wait_min).toBe(5);
    expect(
      r.options.find((o) => o.itinerary.itinerary_id === 'walk')?.factors.first_wait_min,
    ).toBeNull();
  });
});

describe('hard rules', () => {
  const suspension = (over: Partial<ActiveAlert> = {}): ActiveAlert => ({
    alert_id: 'a1',
    effect: 'SUSPENSION',
    header: 'Red Line suspended between a and b',
    active_periods: [{ start: '2026-11-30T09:00:00-05:00', end: '2026-11-30T12:00:00-05:00' }],
    informed_entities: [{ route: 'Red' }],
    ...over,
  });

  it('removes an option on a suspended route and lists it with the alert', () => {
    const r = rank(all, fares, [suspension()]);
    expect(r.options.map((o) => o.itinerary.itinerary_id).sort()).toEqual([
      'cheap',
      'unknown',
      'walk',
    ]);
    expect(r.not_available.map((n) => [n.itinerary.itinerary_id, n.alert_id, n.reason])).toEqual([
      ['fast', 'a1', 'Red Line suspended between a and b'],
      ['walky', 'a1', 'Red Line suspended between a and b'],
    ]);
  });

  it('matches suspended stops, only while the alert is active, and ignores other effects', () => {
    const atStop = suspension({ informed_entities: [{ stop: 'place-x' }] });
    expect(blockingAlert(cheap, [atStop])?.alert_id).toBe('a1');
    const later = suspension({
      active_periods: [{ start: '2026-12-01T00:00:00-05:00', end: null }],
    });
    expect(blockingAlert(fast, [later])).toBeNull();
    expect(blockingAlert(fast, [suspension({ effect: 'DELAY' })])).toBeNull();
  });
});

describe('POST /api/plan with ranking', () => {
  it('prices with the rider pass and returns factors, orders, and reasons', async () => {
    const rules: FareRules = {
      products: [
        {
          fare_product_id: 'subway_one_way',
          fare_product_name: 'Subway one-way',
          fare_product_mode: 'rapid_transit',
          fare_product_category: 'adult',
          fare_product_period: 'one_way',
          price_cents: 240,
          fare_product_valid_from: null,
          fare_product_valid_to: null,
          fare_product_source_url: 'https://www.mbta.com/fares',
          fare_product_verified_at: '2026-11-27',
        },
        {
          fare_product_id: 'linkpass_monthly',
          fare_product_name: 'LinkPass',
          fare_product_mode: 'pass',
          fare_product_category: 'adult',
          fare_product_period: 'month',
          price_cents: 9000,
          fare_product_valid_from: null,
          fare_product_valid_to: null,
          fare_product_source_url: 'https://www.mbta.com/fares',
          fare_product_verified_at: '2026-11-27',
        },
      ],
      coverage: new Map([['linkpass_monthly', new Set(['rapid_transit', 'local_bus'])]]),
      transfers: [],
    };
    const bare = await buildApp({
      tilesDir: await tempDir(),
      plan: async () => ({ itineraries: [walky], routing_errors: [] }),
      planContext: {
        fareRules: async () => rules,
        fareClasses: async () => new Map([['Red', 'Rapid Transit']]),
        suspensions: async () => [],
      },
    });
    const post = (rider?: object) =>
      bare.inject({
        method: 'POST',
        url: '/api/plan',
        payload: {
          from: { lon: -71.0655, lat: 42.355 },
          to: { lon: -71.119, lat: 42.3734 },
          ...(rider ? { rider } : {}),
        },
      });

    const adultRes = (await post()).json<{
      options: { factors: { fare: TripFare }; reasons: Record<string, string> }[];
      fares_available: boolean;
    }>();
    expect(adultRes.fares_available).toBe(true);
    expect(adultRes.options[0]?.factors.fare).toMatchObject({
      status: 'verified',
      amount_cents: 240,
      label: '$2.40',
    });
    expect(adultRes.options[0]?.reasons['cheapest']).toBe('Cheapest: $2.40');

    const passRes = (await post({ category: 'adult', pass: 'linkpass_monthly' })).json<{
      options: { factors: { fare: TripFare } }[];
    }>();
    expect(passRes.options[0]?.factors.fare).toMatchObject({
      status: 'covered',
      amount_cents: 0,
      label: 'Covered by your LinkPass',
    });
    expect((await post({ category: 'student' })).statusCode).toBe(400);
    await bare.close();
  });
});
