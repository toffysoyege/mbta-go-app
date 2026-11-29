// PLAN 5.4a: rerouting in the navigation state machine.

import { describe, expect, it } from 'vitest';
import type { PlanLeg, PlanPlace } from '../api';
import {
  navReducer,
  selectRoute,
  type NavEvent,
  type NavItinerary,
  type NavState,
} from './machine';
import { promptFor } from './prompts';

const place = (name: string, stop_id: string | null = null): PlanPlace => ({
  name,
  lon: -71.1,
  lat: 42.37,
  stop_id,
  parent_station: null,
  platform_code: null,
});
const walk = (to: string, m = 300): PlanLeg =>
  ({
    transit: false,
    trip_id: null,
    from: place('here'),
    to: place(to),
    distance_m: m,
    start_scheduled: '2026-11-30T15:00:00Z',
  }) as PlanLeg;
const ride = (route: string, trip: string, from: string, to: string): PlanLeg =>
  ({
    transit: true,
    route_id: route,
    trip_id: trip,
    from: place(from, `${from}-p`),
    to: place(to, `${to}-p`),
    distance_m: 5000,
    start_scheduled: '2026-11-30T15:05:00Z',
    end_scheduled: '2026-11-30T15:15:00Z',
    start_estimated: null,
    end_estimated: null,
    stops_count: 4,
  }) as PlanLeg;

// Forest Hills to Kendall: walk, Orange, transfer walk, Red, walk.
const trip: NavItinerary = {
  itinerary_id: 'old',
  legs: [
    walk('Forest Hills'),
    ride('Orange', 'T-orange', 'Forest Hills', 'Downtown Crossing'),
    walk('Downtown Crossing Red'),
    ride('Red', 'T-red', 'Downtown Crossing', 'Kendall/MIT'),
    walk('MIT'),
  ],
};
const run = (s: NavState, ...events: NavEvent[]) => events.reduce(navReducer, s);
const start = () => navReducer(selectRoute(trip), { type: 'start' });
const waiting = () => run(start(), { type: 'im_here' });
const ridingOrange = () => run(waiting(), { type: 'im_on' });
const transfer = () => run(ridingOrange(), { type: 'got_off' });
const waitingRed = () => run(transfer(), { type: 'im_here' });
const ridingRed = () => run(waitingRed(), { type: 'im_on' });

const done = (legs: PlanLeg[], origin = place('Central', 'Central-p')): NavEvent => ({
  type: 'reroute_done',
  itinerary: { itinerary_id: 'new', legs },
  origin,
});

describe('starting a reroute', () => {
  it("I missed it while riding plans from the vehicle's next stop", () => {
    const s = navReducer(ridingRed(), { type: 'missed_it' });
    expect(s.status).toBe('rerouting');
    expect(s.reroute).toEqual({ kind: 'riding', from: 'riding', skip_trip_id: null, error: null });
    expect(promptFor(s, null)).toMatchObject({
      title: 'Finding a new route…',
      detail: "From your vehicle's next stop",
      actions: [],
    });
  });

  it('Next one and I missed it while waiting plan from the stop, skipping that trip', () => {
    expect(navReducer(waiting(), { type: 'next_one' }).reroute).toMatchObject({
      kind: 'next_one',
      skip_trip_id: 'T-orange',
    });
    expect(navReducer(waiting(), { type: 'missed_it' }).reroute).toMatchObject({
      kind: 'waiting',
      skip_trip_id: 'T-orange',
    });
  });

  it('at a transfer, a missed vehicle is a missed transfer, by tap or by vehicle data', () => {
    expect(navReducer(waitingRed(), { type: 'next_one' }).reroute?.kind).toBe('missed_transfer');
    const s = navReducer(waitingRed(), { type: 'vehicle_departed', trip_id: 'T-red' });
    expect(s.reroute).toMatchObject({
      kind: 'missed_transfer',
      from: 'waiting',
      skip_trip_id: 'T-red',
    });
    // Another trip leaving, or the first wait of the trip, changes nothing.
    const w = waitingRed();
    expect(navReducer(w, { type: 'vehicle_departed', trip_id: 'T-other' })).toBe(w);
    const first = waiting();
    expect(navReducer(first, { type: 'vehicle_departed', trip_id: 'T-orange' })).toBe(first);
  });

  it('a reroute request while walking plans from where the rider is', () => {
    expect(navReducer(start(), { type: 'reroute_request' }).reroute?.kind).toBe('walking');
    expect(navReducer(transfer(), { type: 'reroute_request' }).reroute?.from).toBe('transfer');
  });

  it('does not start from states without a leg in progress', () => {
    const selected = selectRoute(trip);
    for (const type of ['missed_it', 'next_one', 'reroute_request'] as const) {
      expect(navReducer(selected, { type })).toBe(selected);
    }
    expect(navReducer(start(), { type: 'missed_it' }).status).toBe('walking_to_stop');
  });
});

describe('returning from a reroute', () => {
  it('staying on board is part of the new plan: Riding, same trip_id and vehicle_id', () => {
    const boarded = run(
      waitingRed(),
      { type: 'vehicle_at_stop', trip_id: 'T-red', vehicle_id: 'R-1' },
      { type: 'im_on' },
    );
    const missed = navReducer(boarded, { type: 'missed_it' });
    // OTP: a few steps onto the platform, then the same trip, then a walk.
    const back = navReducer(
      missed,
      done([walk('platform', 20), ride('Red', 'T-red', 'Central', 'Kendall/MIT'), walk('MIT')]),
    );
    expect(back.status).toBe('riding');
    expect(back.record).toEqual({
      itinerary_id: 'new',
      leg_index: 0,
      trip_id: 'T-red',
      vehicle_id: 'R-1',
    });
    expect(back.itinerary?.legs).toHaveLength(2);
    // The ride starts where the rider boarded, not at the reroute origin.
    expect(back.itinerary?.legs[0]?.from.name).toBe('Downtown Crossing');
    expect(back.reroute).toBeNull();
    expect(back.reroute_count).toBe(1);
  });

  it('a new vehicle needed from riding: ride on to the next stop, get off, then the new plan', () => {
    const missed = navReducer(ridingRed(), { type: 'missed_it' });
    const back = navReducer(
      missed,
      done([ride('Red', 'T-red-back', 'Central', 'Kendall/MIT'), walk('MIT')]),
    );
    expect(back.status).toBe('riding');
    expect(back.record).toMatchObject({ leg_index: 0, trip_id: 'T-red' });
    expect(back.itinerary?.legs[0]).toMatchObject({ trip_id: 'T-red', to: { name: 'Central' } });
    const off = navReducer(back, { type: 'got_off' });
    expect(off.status).toBe('waiting');
    expect(off.record).toMatchObject({ leg_index: 1, trip_id: 'T-red-back', vehicle_id: null });
  });

  it('a long walk before the same trip is not staying on board', () => {
    const missed = navReducer(ridingRed(), { type: 'missed_it' });
    const back = navReducer(
      missed,
      done([walk('far', 400), ride('Red', 'T-red', 'Elsewhere', 'Kendall/MIT')]),
    );
    expect(back.itinerary?.legs).toHaveLength(3);
    expect(back.itinerary?.legs[0]?.to.name).toBe('Central');
  });

  it('a missed transfer returns to Waiting with a new vehicle', () => {
    const missed = navReducer(waitingRed(), { type: 'vehicle_departed', trip_id: 'T-red' });
    const back = navReducer(
      missed,
      done([ride('Red', 'T-red-next', 'Downtown Crossing', 'Kendall/MIT'), walk('MIT')]),
    );
    expect(back.status).toBe('waiting');
    expect(back.record).toEqual({
      itinerary_id: 'new',
      leg_index: 0,
      trip_id: 'T-red-next',
      vehicle_id: null,
    });
  });

  it("from a stop, OTP's few platform steps are not a walk: back to Waiting", () => {
    const missed = navReducer(waitingRed(), { type: 'next_one' });
    const back = navReducer(
      missed,
      done([walk('platform', 15), ride('Red', 'T-red-next', 'Downtown Crossing', 'Kendall/MIT')]),
    );
    expect(back.status).toBe('waiting');
    expect(back.itinerary?.legs).toHaveLength(1);
    // A longer walk inside the same station (to another platform) is still not another stop.
    const station = (stop_id: string): PlanPlace => ({
      ...place('Downtown Crossing', stop_id),
      parent_station: 'place-dwnxg',
    });
    const inStation = navReducer(missed, {
      type: 'reroute_done',
      itinerary: {
        itinerary_id: 'new',
        legs: [
          walk('Downtown Crossing', 180),
          { ...ride('Red', 'T-red-next', 'x', 'Kendall/MIT'), from: station('70077') },
        ],
      },
      origin: station('70078'),
    });
    expect(inStation.status).toBe('waiting');
    // A long walk to a different station stays a walk.
    const away = navReducer(
      missed,
      done([walk('Park Street', 400), ride('Red', 'T-red-next', 'Park Street', 'Kendall/MIT')]),
    );
    expect(away.status).toBe('walking_to_stop');
    // While walking, the same short walk is kept: the rider is not at a stop.
    const lost = navReducer(start(), { type: 'reroute_request' });
    const walked = navReducer(lost, done([walk('stop', 15), ride('39', 'T-39', 'a', 'b')]));
    expect(walked.status).toBe('walking_to_stop');
  });

  it('waiting can return to walking to another stop, and walking to walking', () => {
    const missed = navReducer(waiting(), { type: 'next_one' });
    expect(
      navReducer(missed, done([walk('Green Street'), ride('39', 'T-39', 'Green St', 'Back Bay')]))
        .status,
    ).toBe('walking_to_stop');
    const lost = navReducer(start(), { type: 'reroute_request' });
    expect(navReducer(lost, done([walk('destination')])).status).toBe('walking_to_destination');
  });
});

describe('when rerouting fails', () => {
  it('keeps the current leg, says so, and Try again starts again', () => {
    const missed = navReducer(waitingRed(), { type: 'next_one' });
    const failed = navReducer(missed, {
      type: 'reroute_failed',
      message: "Can't reroute right now",
    });
    expect(failed.status).toBe('waiting');
    expect(failed.record).toEqual(waitingRed().record);
    const p = promptFor(failed, null);
    expect(p?.detail).toBe("Can't reroute right now. You keep your current route.");
    expect(p?.actions.map((a) => a.label)).toContain('Try again');
    const again = navReducer(failed, { type: 'try_again' });
    expect(again.status).toBe('rerouting');
    expect(again.reroute).toMatchObject({ kind: 'missed_transfer', error: null });
    // Moving on clears the failed reroute.
    expect(navReducer(failed, { type: 'im_on' }).status).toBe('riding');
  });

  it('Try again does nothing without a failed reroute', () => {
    const w = waitingRed();
    expect(navReducer(w, { type: 'try_again' })).toBe(w);
  });
});

describe('Pause and End while rerouting', () => {
  it('Pause drops the reroute and Resume returns to the leg; End cancels', () => {
    const missed = navReducer(ridingRed(), { type: 'missed_it' });
    const paused = navReducer(missed, { type: 'pause' });
    expect(paused).toMatchObject({ status: 'paused', paused_from: 'riding', reroute: null });
    expect(navReducer(paused, { type: 'resume' }).status).toBe('riding');
    expect(navReducer(missed, { type: 'end' }).status).toBe('cancelled');
    // Taps for the old leg do nothing mid-reroute.
    expect(navReducer(missed, { type: 'got_off' })).toBe(missed);
  });
});
