// Bluebikes legs are checked against our own station status before they are
// shown (PLAN Phase 7 gates 3 to 5; SPEC 12; SPEC-DETAILED failure table).

import { describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import type { StoredBikeStatus } from '../../workers/src/bikes/store.js';
import { buildApp } from './app.js';
import {
  BIKE_STALE_MS,
  BIKES_UNAVAILABLE,
  bikeLegProblem,
  checkBikeItineraries,
  stationIdOf,
  type LatestBikes,
} from './bikes.js';
import { priceTrip, type FareRules } from './fares.js';
import type { PlanItinerary, PlanLeg } from './plan.js';

const now = new Date('2026-11-30T15:00:00Z');
const place = (bike: string | null) => ({
  name: bike,
  lon: -71.06,
  lat: 42.35,
  stop_id: null,
  parent_station: null,
  platform_code: null,
  bike_station_id: bike,
});
const leg = (over: Partial<PlanLeg>): PlanLeg => ({
  mode: 'WALK',
  transit: false,
  route_id: null,
  route_short_name: null,
  route_long_name: null,
  route_color: null,
  trip_id: null,
  headsign: null,
  from: place(null),
  to: place(null),
  start_scheduled: '2026-11-30T10:00:00-05:00',
  end_scheduled: '2026-11-30T10:20:00-05:00',
  start_estimated: null,
  end_estimated: null,
  time_source: 'scheduled',
  distance_m: 3000,
  duration_s: 1200,
  geometry: null,
  stops_count: null,
  steps: [],
  rented_bike: false,
  ...over,
});
const bikeLeg = (from: string, to: string) =>
  leg({ mode: 'BICYCLE', rented_bike: true, from: place(from), to: place(to) });
const itinerary = (id: string, legs: PlanLeg[]): PlanItinerary => ({
  itinerary_id: id,
  start: '2026-11-30T10:00:00-05:00',
  end: '2026-11-30T10:30:00-05:00',
  duration_s: 1800,
  transfers: 0,
  walk_distance_m: 300,
  walk_time_s: 240,
  wait_s: 0,
  legs,
  found_by: ['bike_direct'],
});
const station = (id: string, over: Partial<StoredBikeStatus> = {}): StoredBikeStatus => ({
  station_id: id,
  bikes: 5,
  ebikes: 1,
  docks: 8,
  is_installed: true,
  is_renting: true,
  is_returning: true,
  last_reported: '2026-11-30T14:59:00Z',
  name: id,
  lat: 42.35,
  lon: -71.06,
  received_at: '2026-11-30T14:59:30Z',
  ...over,
});
const latest = (stations: StoredBikeStatus[], checkedAt = '2026-11-30T14:59:30Z'): LatestBikes => ({
  statuses: new Map(stations.map((s) => [s.station_id, s])),
  checkedAt,
});

describe('checking bike legs against our status', () => {
  const ok = latest([
    station('OK'),
    station('EMPTY', { bikes: 0 }),
    station('FULL', { docks: 0 }),
    station('NORENT', { is_renting: false }),
    station('NORETURN', { is_returning: false }),
    station('UNINSTALLED', { is_installed: false }),
    station('UNKNOWN', { bikes: null, docks: null }),
  ]);

  it('reads OTP station ids as GBFS station ids', () => {
    expect(stationIdOf('bluebikes:f83497b9-0de8')).toBe('f83497b9-0de8');
    expect(stationIdOf(null)).toBeNull();
  });

  it('never picks up at a station with no bikes, or drops off where there is no dock (gate 3)', () => {
    expect(bikeLegProblem(bikeLeg('OK', 'OK'), ok.statuses)).toBeNull();
    expect(bikeLegProblem(bikeLeg('EMPTY', 'OK'), ok.statuses)).toBe('no_bikes');
    expect(bikeLegProblem(bikeLeg('OK', 'FULL'), ok.statuses)).toBe('no_docks');
  });

  it('never uses a station that is not renting or not returning for that action (gate 4)', () => {
    expect(bikeLegProblem(bikeLeg('NORENT', 'OK'), ok.statuses)).toBe('not_renting');
    expect(bikeLegProblem(bikeLeg('OK', 'NORETURN'), ok.statuses)).toBe('not_returning');
    expect(bikeLegProblem(bikeLeg('UNINSTALLED', 'OK'), ok.statuses)).toBe('not_renting');
    // A station that only rents is fine as a pickup.
    expect(bikeLegProblem(bikeLeg('NORETURN', 'OK'), ok.statuses)).toBeNull();
  });

  it('treats unknown counts and unknown stations as unavailable, never as available', () => {
    expect(bikeLegProblem(bikeLeg('UNKNOWN', 'OK'), ok.statuses)).toBe('no_bikes');
    expect(bikeLegProblem(bikeLeg('OK', 'UNKNOWN'), ok.statuses)).toBe('no_docks');
    expect(bikeLegProblem(bikeLeg('NOPE', 'OK'), ok.statuses)).toBe('no_pickup_status');
    expect(bikeLegProblem(bikeLeg('OK', 'NOPE'), ok.statuses)).toBe('no_dropoff_status');
  });

  it('drops failing bike itineraries, keeps the rest, and fills the counts the rider sees', () => {
    const walk = itinerary('walk', [leg({})]);
    const good = itinerary('good', [leg({}), bikeLeg('OK', 'OK'), leg({})]);
    const bad = itinerary('bad', [bikeLeg('EMPTY', 'OK')]);
    const out = checkBikeItineraries([walk, good, bad], ok, now);
    expect(out.status).toBe('ok');
    expect(out.dropped).toBe(1);
    expect(out.itineraries.map((i) => i.itinerary_id)).toEqual(['walk', 'good']);
    expect(out.itineraries[1]?.legs[1]?.bike).toEqual({
      pickup_bikes: 5,
      pickup_ebikes: 1,
      dropoff_docks: 8,
      checked_at: '2026-11-30T14:59:30Z',
    });
  });

  it('removes every bike option after 15 minutes without a feed check, even if OTP proposes them (gate 5)', () => {
    const good = itinerary('good', [bikeLeg('OK', 'OK')]);
    const walk = itinerary('walk', [leg({})]);
    const fresh = new Date(now.getTime() - BIKE_STALE_MS).toISOString();
    expect(
      checkBikeItineraries([good], latest([station('OK')], fresh), now).itineraries,
    ).toHaveLength(1);
    const old = new Date(now.getTime() - BIKE_STALE_MS - 1000).toISOString();
    const stale = checkBikeItineraries([good, walk], latest([station('OK')], old), now);
    expect(stale.status).toBe('stale');
    expect(stale.itineraries.map((i) => i.itinerary_id)).toEqual(['walk']);
    const none = checkBikeItineraries([good, walk], null, now);
    expect(none.status).toBe('unknown');
    expect(none.itineraries.map((i) => i.itinerary_id)).toEqual(['walk']);
  });
});

describe('Bluebikes fares', () => {
  const rules: FareRules = {
    products: [
      {
        fare_product_id: 'bluebikes_single_ride',
        fare_product_name: 'Bluebikes single ride',
        fare_product_mode: 'bluebikes',
        fare_product_category: 'adult',
        fare_product_period: '30_minutes',
        price_cents: 300,
        fare_product_valid_from: null,
        fare_product_valid_to: null,
        fare_product_source_url: 'https://www.mbta.com/fares',
        fare_product_verified_at: '2026-11-27',
      },
    ],
    coverage: new Map(),
    transfers: [],
  };
  const adult = { category: 'adult', pass: null };
  const ride = (duration_s: number) => ({
    transit: true,
    route_id: null,
    fare_class: 'Bluebikes',
    start: '2026-11-30T10:00:00-05:00',
    duration_s,
  });

  it('prices a ride up to 30 minutes at the verified $3.00, and a longer one as unknown', () => {
    expect(priceTrip([ride(1200)], rules, adult, '2026-11-30T10:00:00-05:00')).toMatchObject({
      status: 'verified',
      amount_cents: 300,
      label: '$3.00',
    });
    expect(priceTrip([ride(2400)], rules, adult, '2026-11-30T10:00:00-05:00')).toMatchObject({
      status: 'unknown',
      label: 'Fare unknown',
    });
  });
});

describe('POST /api/plan with Bluebikes', () => {
  const good = itinerary('good', [leg({}), bikeLeg('OK', 'OK'), leg({})]);
  const bad = itinerary('bad', [bikeLeg('EMPTY', 'OK')]);
  const walk = itinerary('walk', [leg({})]);
  const app = async (enabled: boolean, checkedAt: string, asked: { bikes?: boolean }[]) =>
    buildApp({
      tilesDir: await tempDir(),
      plan: async (req) => {
        asked.push({ ...(req.bikes ? { bikes: true } : {}) });
        return { itineraries: [walk, good, bad], routing_errors: [] };
      },
      bikes: {
        enabled,
        latest: async () => latest([station('OK'), station('EMPTY', { bikes: 0 })], checkedAt),
      },
    });
  const body = (bikes: boolean) => ({
    from: { lon: -71.06, lat: 42.35 },
    to: { lon: -71.09, lat: 42.36 },
    depart_at: '2026-11-30T10:00:00-05:00',
    bikes,
  });
  const fresh = new Date(Date.now() - 60_000).toISOString();

  it('asks OTP for bikes only when the rider asks and the gates allow it, and checks every bike leg', async () => {
    const asked: { bikes?: boolean }[] = [];
    const a = await app(true, fresh, asked);
    const res = await a.inject({ method: 'POST', url: '/api/plan', payload: body(true) });
    expect(res.statusCode).toBe(200);
    const json = res.json<{
      bikes: { status: string };
      options: { itinerary: { itinerary_id: string } }[];
    }>();
    expect(asked).toEqual([{ bikes: true }]);
    expect(json.bikes).toEqual({ status: 'ok', message: null });
    expect(json.options.map((o) => o.itinerary.itinerary_id).sort()).toEqual(['good', 'walk']);
    expect((await a.inject({ url: '/api/config' })).json()).toEqual({ bikes_enabled: true });
  });

  it('ignores the toggle while the gates are closed', async () => {
    const asked: { bikes?: boolean }[] = [];
    const a = await app(false, fresh, asked);
    const res = await a.inject({ method: 'POST', url: '/api/plan', payload: body(true) });
    expect(asked).toEqual([{}]);
    expect(res.json<{ bikes: { status: string } }>().bikes.status).toBe('off');
    expect((await a.inject({ url: '/api/config' })).json()).toEqual({ bikes_enabled: false });
  });

  it('says bike options are unavailable when our feed copy is stale', async () => {
    const old = new Date(Date.now() - BIKE_STALE_MS - 60_000).toISOString();
    const a = await app(true, old, []);
    const json = (await a.inject({ method: 'POST', url: '/api/plan', payload: body(true) })).json<{
      bikes: { status: string; message: string | null };
      options: { itinerary: { itinerary_id: string } }[];
    }>();
    expect(json.bikes).toEqual({ status: 'stale', message: BIKES_UNAVAILABLE });
    expect(json.options.map((o) => o.itinerary.itinerary_id)).toEqual(['walk']);
  });
});
