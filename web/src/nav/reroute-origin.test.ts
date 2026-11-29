import { describe, expect, it } from 'vitest';
import type { LiveVehicle } from '../../../shared/live-protocol';
import type { PlanLeg, PlanPlace, PlanResponse, RankedOption } from '../api';
import {
  navReducer,
  selectRoute,
  type NavEvent,
  type NavItinerary,
  type NavState,
} from './machine';
import { chooseReroute, nextStop, rerouteRequest, type TripStop } from './reroute-origin';

const stop = (id: string, seq: number, parent: string | null = null): TripStop => ({
  stop_id: id,
  stop_name: id.toUpperCase(),
  stop_parent_station: parent,
  stop_sequence: seq,
  stop_lat: 42.3 + seq / 100,
  stop_lon: -71.1,
});
// Red northbound: Park, Charles, Kendall, Central, Harvard, Porter.
const stops = [
  stop('park', 1, 'place-pktrm'),
  stop('charles', 2),
  stop('kendall', 3),
  stop('central', 4),
  stop('harvard', 5, 'place-harsq'),
  stop('porter', 6),
];
const vehicle = (stop_id: string, status: LiveVehicle['current_status']): LiveVehicle => ({
  vehicle_id: 'R-1',
  route_id: 'Red',
  trip_id: 'T-red',
  stop_id,
  label: null,
  direction_id: 1,
  current_status: status,
  current_stop_sequence: null,
  bearing: null,
  speed: null,
  lon: 0,
  lat: 0,
  updated_at: '2026-11-30T15:00:00Z',
  received_at: '2026-11-30T15:00:01Z',
});

describe('nextStop', () => {
  it('is the stop after the one the vehicle is stopped at', () => {
    expect(nextStop(stops, vehicle('harvard', 'STOPPED_AT'), 5, 'harvard')?.stop_id).toBe('porter');
  });
  it('is the stop the vehicle is heading for when it is moving', () => {
    expect(nextStop(stops, vehicle('porter', 'IN_TRANSIT_TO'), 5, 'harvard')?.stop_id).toBe(
      'porter',
    );
    expect(nextStop(stops, vehicle('porter', 'INCOMING_AT'), 5, 'harvard')?.stop_id).toBe('porter');
  });
  it('matches a vehicle reported at the parent station', () => {
    expect(nextStop(stops, vehicle('place-harsq', 'STOPPED_AT'), 5, null)?.stop_id).toBe('porter');
  });
  it('without a live position, takes the stop after the planned exit', () => {
    expect(nextStop(stops, null, null, 'harvard')?.stop_id).toBe('porter');
    expect(nextStop(stops, vehicle('park', 'STOPPED_AT'), 90, 'harvard')?.stop_id).toBe('porter');
  });
  it('has no answer past the last stop, or when nothing matches', () => {
    expect(nextStop(stops, vehicle('porter', 'STOPPED_AT'), 5, 'porter')).toBeNull();
    expect(nextStop(stops, null, null, 'elsewhere')).toBeNull();
  });
});

const place = (name: string, stop_id: string | null): PlanPlace => ({
  name,
  lon: -71.06,
  lat: 42.35,
  stop_id,
  parent_station: null,
  platform_code: null,
});
const walk = {
  transit: false,
  trip_id: null,
  from: place('Home', null),
  to: place('Park Street', 'park'),
} as PlanLeg;
const red = {
  transit: true,
  trip_id: 'T-red',
  from: place('Park Street', 'park'),
  to: place('Harvard', 'harvard'),
  start_scheduled: '2026-11-30T15:05:00.000Z',
  start_estimated: null,
} as PlanLeg;
const trip: NavItinerary = { itinerary_id: 'it', legs: [walk, red, walk] };
const at = (...events: NavEvent[]): NavState => events.reduce(navReducer, selectRoute(trip));
const now = Date.parse('2026-11-30T15:00:00Z');
const ctx = { stops, vehicle: null, vehicleAgeS: null, position: null };

describe('rerouteRequest', () => {
  it("riding: from the vehicle's next stop, now", () => {
    const s = at({ type: 'start' }, { type: 'im_here' }, { type: 'im_on' }, { type: 'missed_it' });
    const r = rerouteRequest(s, now, {
      ...ctx,
      vehicle: vehicle('harvard', 'STOPPED_AT'),
      vehicleAgeS: 3,
    });
    expect(r).toEqual({
      ok: true,
      request: {
        origin: expect.objectContaining({ name: 'PORTER', stop_id: 'porter' }),
        depart_at: '2026-11-30T15:00:00.000Z',
        skip_trip_id: null,
      },
    });
  });

  it('riding with no stop list: says it cannot find the next stop', () => {
    const s = at({ type: 'start' }, { type: 'im_here' }, { type: 'im_on' }, { type: 'missed_it' });
    expect(rerouteRequest(s, now, { ...ctx, stops: null })).toEqual({
      ok: false,
      reason: "Can't find your vehicle's next stop",
    });
  });

  it('Next one: from the stop, after the skipped departure, skipping that trip', () => {
    const s = at({ type: 'start' }, { type: 'im_here' }, { type: 'next_one' });
    expect(rerouteRequest(s, now, ctx)).toEqual({
      ok: true,
      request: {
        origin: red.from,
        depart_at: '2026-11-30T15:06:00.000Z',
        skip_trip_id: 'T-red',
      },
    });
    // Already past that time: now.
    const later = Date.parse('2026-11-30T15:10:00Z');
    expect(rerouteRequest(s, later, ctx)).toMatchObject({
      request: { depart_at: '2026-11-30T15:10:00.000Z' },
    });
  });

  it('walking: from the accepted GPS position, else the last confirmed place', () => {
    const s = at({ type: 'start' }, { type: 'reroute_request' });
    expect(rerouteRequest(s, now, ctx)).toMatchObject({ ok: true, request: { origin: walk.from } });
    expect(rerouteRequest(s, now, { ...ctx, position: { lon: -71.07, lat: 42.36 } })).toMatchObject(
      {
        ok: true,
        request: { origin: { name: 'Your location', lon: -71.07, lat: 42.36, stop_id: null } },
      },
    );
  });

  it('answers nothing without a reroute', () => {
    expect(rerouteRequest(at({ type: 'start' }), now, ctx)).toMatchObject({ ok: false });
  });
});

describe('chooseReroute', () => {
  const option = (id: string, trip: string | null) =>
    ({ itinerary: { itinerary_id: id, legs: [{ trip_id: trip }] } }) as unknown as RankedOption;
  const plan = {
    options: [option('a', 'T-red'), option('b', 'T-red-2'), option('c', null)],
    orders: { fastest: ['a', 'b', 'c'] },
  } as unknown as PlanResponse;

  it('takes the fastest option that does not ride the skipped trip', () => {
    expect(chooseReroute(plan, null)?.itinerary.itinerary_id).toBe('a');
    expect(chooseReroute(plan, 'T-red')?.itinerary.itinerary_id).toBe('b');
    expect(
      chooseReroute(
        {
          ...plan,
          options: [option('a', 'T-red')],
          orders: { fastest: ['a'] },
        } as unknown as PlanResponse,
        'T-red',
      ),
    ).toBeNull();
  });
});
