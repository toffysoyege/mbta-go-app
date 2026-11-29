import { describe, expect, it } from 'vitest';
import type { PlanLeg, PlanPlace } from '../api';
import { navReducer, selectRoute, type NavEvent, type NavItinerary } from './machine';
import { progress, promptFor } from './prompts';

const place = (name: string): PlanPlace => ({
  name,
  lon: -71.06,
  lat: 42.35,
  stop_id: null,
  parent_station: null,
  platform_code: null,
});
const walk = (to: string): PlanLeg =>
  ({ mode: 'WALK', transit: false, trip_id: null, route_id: null, to: place(to) }) as PlanLeg;
const red: PlanLeg = {
  mode: 'SUBWAY',
  transit: true,
  route_id: 'Red',
  route_short_name: null,
  route_long_name: 'Red Line',
  trip_id: 'T-red',
  headsign: 'Alewife',
  from: place('Park Street'),
  to: place('Harvard'),
  stops_count: 4,
} as PlanLeg;
const bus1: PlanLeg = {
  ...red,
  mode: 'BUS',
  route_id: '1',
  route_short_name: '1',
  route_long_name: 'Harvard Square - Nubian Station',
  trip_id: 'T-1',
  headsign: 'Nubian',
  from: place('Massachusetts Ave @ Holyoke St'),
  to: place('Nubian'),
  stops_count: 1,
};
const trip: NavItinerary = {
  itinerary_id: 'it',
  legs: [walk('Park Street'), red, walk('Massachusetts Ave @ Holyoke St'), bus1, walk('Nubian')],
};
const at = (...events: NavEvent[]) => events.reduce(navReducer, selectRoute(trip));
const labels = (s: ReturnType<typeof at>) => promptFor(s, 'Museum')?.actions.map((a) => a.label);

describe('promptFor', () => {
  it('words each state and offers only its taps', () => {
    expect(promptFor(at(), null)).toMatchObject({ title: 'Ready to go' });
    expect(labels(at())).toEqual(['Start walking']);

    const walking = at({ type: 'start' });
    expect(promptFor(walking, null)).toMatchObject({
      title: 'Walk to Park Street',
      detail: 'For the Red Line toward Alewife',
    });
    expect(labels(walking)).toEqual(["I'm here"]);

    const waiting = at({ type: 'start' }, { type: 'im_here' });
    expect(promptFor(waiting, null)).toMatchObject({
      title: 'Wait for the Red Line toward Alewife',
      detail: 'At Park Street',
    });
    expect(labels(waiting)).toEqual(["I'm on the train", 'Next one']);

    const boarding = navReducer(waiting, {
      type: 'vehicle_at_stop',
      trip_id: 'T-red',
      vehicle_id: 'R-1',
    });
    expect(promptFor(boarding, null)?.title).toBe(
      'Your Red Line train is at Park Street. Are you on it?',
    );

    const riding = navReducer(waiting, { type: 'im_on' });
    expect(promptFor(riding, null)).toMatchObject({
      title: 'Ride to Harvard',
      detail: 'Red Line toward Alewife · 4 stops',
    });
    expect(labels(riding)).toEqual(['I got off', 'I missed it']);

    const transfer = navReducer(riding, { type: 'got_off' });
    expect(promptFor(transfer, null)).toMatchObject({
      title: 'Change at Massachusetts Ave @ Holyoke St',
      detail: 'For the Route 1 toward Nubian',
    });

    const onBus = at(
      { type: 'start' },
      { type: 'im_here' },
      { type: 'im_on' },
      { type: 'got_off' },
      { type: 'im_here' },
    );
    expect(labels(onBus)).toEqual(["I'm on the bus", 'Next one']);
    expect(promptFor(navReducer(onBus, { type: 'im_on' }), null)?.detail).toBe(
      'Route 1 toward Nubian · 1 stop',
    );

    const last = at(
      { type: 'start' },
      { type: 'im_here' },
      { type: 'im_on' },
      { type: 'got_off' },
      { type: 'im_here' },
      { type: 'im_on' },
      { type: 'got_off' },
    );
    expect(promptFor(last, 'Museum')).toMatchObject({ title: 'Walk to Museum' });
    expect(labels(last)).toEqual(['Arrived']);
    expect(promptFor(navReducer(last, { type: 'arrived' }), null)).toMatchObject({
      title: 'You have arrived',
      actions: [],
    });

    const paused = navReducer(riding, { type: 'pause' });
    expect(promptFor(paused, null)?.title).toBe('Trip paused');
    expect(labels(paused)).toEqual(['Resume']);
    expect(promptFor(navReducer(riding, { type: 'end' }), null)).toBeNull();
  });

  it('says Start riding when the trip begins on board', () => {
    const s = selectRoute({ itinerary_id: 'x', legs: [red] });
    expect(labels(s)).toEqual(['Start riding']);
  });

  it('never offers a boarding tap from vehicle data alone', () => {
    // Every action is one the rider taps; none is a vehicle or GPS event.
    const all = [at(), at({ type: 'start' }), at({ type: 'start' }, { type: 'im_here' })];
    for (const s of all) {
      for (const a of promptFor(s, null)?.actions ?? []) {
        expect(a.event.type).not.toBe('vehicle_at_stop');
      }
    }
  });
});

describe('Bluebikes stretches (PLAN 7.1)', () => {
  const bike = (from: string, to: string): PlanLeg =>
    ({
      mode: 'BICYCLE',
      transit: false,
      rented_bike: true,
      trip_id: null,
      route_id: null,
      from: place(from),
      to: place(to),
    }) as PlanLeg;

  it('says Bike to the stop, with the pickup and the dock, before a ride', () => {
    const it: NavItinerary = {
      itinerary_id: 'bike-red',
      legs: [
        walk('Harvard Sq dock'),
        bike('Harvard Sq dock', 'Central Sq dock'),
        walk('Central'),
        red,
      ],
    };
    const walking = navReducer(selectRoute(it), { type: 'start' });
    expect(promptFor(walking, null)).toMatchObject({
      title: 'Bike to Park Street',
      detail:
        'Pick up a Bluebikes bike at Harvard Sq dock, dock it at Central Sq dock · For the Red Line toward Alewife',
    });
  });

  it('says Bike to the destination on a bike-only trip, and Walk when no bike is left', () => {
    const it: NavItinerary = {
      itinerary_id: 'bike',
      legs: [walk('A dock'), bike('A dock', 'B dock'), walk('Museum')],
    };
    const going = navReducer(selectRoute(it), { type: 'start' });
    expect(promptFor(going, 'Museum')).toMatchObject({
      title: 'Bike to Museum',
      detail: 'Pick up a Bluebikes bike at A dock, dock it at B dock',
    });
    // A plain walking trip still says Walk.
    const plain = navReducer(selectRoute({ itinerary_id: 'w', legs: [walk('Museum')] }), {
      type: 'start',
    });
    expect(promptFor(plain, 'Museum')?.title).toBe('Walk to Museum');
  });
});

describe('progress', () => {
  it('has one segment per leg: done, current, ahead', () => {
    const riding = at({ type: 'start' }, { type: 'im_here' }, { type: 'im_on' });
    expect(progress(riding)).toEqual(['done', 'current', 'ahead', 'ahead', 'ahead']);
    expect(progress(at())).toEqual(['current', 'ahead', 'ahead', 'ahead', 'ahead']);
  });
});
