import { describe, expect, it } from 'vitest';
import type { PlanLeg } from '../api';
import {
  ACTIVE_STATUSES,
  currentLeg,
  navReducer,
  selectRoute,
  statusForLeg,
  type NavEvent,
  type NavItinerary,
  type NavState,
} from './machine';

const walk = (): PlanLeg => ({ transit: false, trip_id: null, route_id: null }) as PlanLeg;
const ride = (route: string, trip: string): PlanLeg =>
  ({ transit: true, trip_id: trip, route_id: route }) as PlanLeg;

// Forest Hills to Kendall/MIT: walk, Orange, transfer walk, Red, walk.
const transferTrip: NavItinerary = {
  itinerary_id: 'it-1',
  legs: [walk(), ride('Orange', 'T-orange'), walk(), ride('Red', 'T-red'), walk()],
};
// Starts on board at the platform, ends on board: Red only.
const rideOnly: NavItinerary = { itinerary_id: 'it-2', legs: [ride('Red', 'T-red')] };
// Same-platform change: Red then Mattapan with no walk in between.
const sameStop: NavItinerary = {
  itinerary_id: 'it-3',
  legs: [ride('Red', 'T-red'), ride('Mattapan', 'T-mat'), walk()],
};

const run = (s: NavState, ...events: NavEvent[]) => events.reduce(navReducer, s);

describe('statusForLeg', () => {
  it('names walks by what comes before and after them', () => {
    expect(statusForLeg(transferTrip, 0)).toBe('walking_to_stop');
    expect(statusForLeg(transferTrip, 1)).toBe('waiting');
    expect(statusForLeg(transferTrip, 2)).toBe('transfer');
    expect(statusForLeg(transferTrip, 4)).toBe('walking_to_destination');
    expect(statusForLeg(transferTrip, 5)).toBe('arrived');
  });
});

describe('navReducer main path', () => {
  it('walks, waits, boards, rides, transfers, and arrives, keeping the trip record', () => {
    let s = selectRoute(transferTrip);
    expect(s.status).toBe('route_selected');

    s = navReducer(s, { type: 'start' });
    expect(s.status).toBe('walking_to_stop');
    expect(s.record).toEqual({
      itinerary_id: 'it-1',
      leg_index: 0,
      trip_id: null,
      vehicle_id: null,
    });

    s = navReducer(s, { type: 'im_here' });
    expect(s.status).toBe('waiting');
    expect(s.record).toMatchObject({ leg_index: 1, trip_id: 'T-orange', vehicle_id: null });
    expect(currentLeg(s)?.route_id).toBe('Orange');

    s = navReducer(s, { type: 'vehicle_at_stop', trip_id: 'T-orange', vehicle_id: 'O-1' });
    expect(s.status).toBe('boarding');
    expect(s.record.vehicle_id).toBe('O-1');

    s = navReducer(s, { type: 'im_on' });
    expect(s.status).toBe('riding');
    expect(s.record).toMatchObject({ trip_id: 'T-orange', vehicle_id: 'O-1' });

    s = navReducer(s, { type: 'got_off' });
    expect(s.status).toBe('transfer');
    expect(s.record).toMatchObject({ leg_index: 2, trip_id: null, vehicle_id: null });

    s = run(s, { type: 'im_here' }, { type: 'im_on' });
    expect(s.status).toBe('riding');
    expect(s.record).toMatchObject({ leg_index: 3, trip_id: 'T-red', vehicle_id: null });

    s = navReducer(s, { type: 'got_off' });
    expect(s.status).toBe('walking_to_destination');
    s = navReducer(s, { type: 'arrived' });
    expect(s.status).toBe('arrived');
    expect(currentLeg(s)).toBeNull();
  });

  it('starts at Waiting when the trip begins on a platform, and arrives on getting off', () => {
    const s = run(selectRoute(rideOnly), { type: 'start' });
    expect(s.status).toBe('waiting');
    expect(s.record.trip_id).toBe('T-red');
    expect(run(s, { type: 'im_on' }, { type: 'got_off' }).status).toBe('arrived');
  });

  it('goes from one ride straight to Waiting for the next at the same stop', () => {
    const s = run(selectRoute(sameStop), { type: 'start' }, { type: 'im_on' }, { type: 'got_off' });
    expect(s.status).toBe('waiting');
    expect(s.record).toMatchObject({ leg_index: 1, trip_id: 'T-mat', vehicle_id: null });
  });
});

describe('boarding rules', () => {
  const waiting = run(selectRoute(transferTrip), { type: 'start' }, { type: 'im_here' });

  it('ignores a vehicle that is not on the planned trip_id', () => {
    const s = navReducer(waiting, {
      type: 'vehicle_at_stop',
      trip_id: 'T-other',
      vehicle_id: 'O-9',
    });
    expect(s).toBe(waiting);
  });

  it('never rides because a vehicle arrived: only "I\'m on" boards', () => {
    const s = navReducer(waiting, {
      type: 'vehicle_at_stop',
      trip_id: 'T-orange',
      vehicle_id: 'O-1',
    });
    expect(s.status).toBe('boarding');
    expect(navReducer(s, { type: 'got_off' })).toBe(s);
    expect(navReducer(s, { type: 'vehicle_at_stop', trip_id: 'T-orange', vehicle_id: 'O-1' })).toBe(
      s,
    );
  });

  it('lets the rider tap "I\'m on" with no vehicle data, keeping vehicle_id unknown', () => {
    const s = navReducer(waiting, { type: 'im_on' });
    expect(s.status).toBe('riding');
    expect(s.record).toMatchObject({ trip_id: 'T-orange', vehicle_id: null });
  });
});

describe('events that do not apply', () => {
  it('returns the same state object', () => {
    const selected = selectRoute(transferTrip);
    for (const type of ['im_here', 'im_on', 'got_off', 'arrived', 'pause', 'resume'] as const) {
      expect(navReducer(selected, { type })).toBe(selected);
    }
    const walking = navReducer(selected, { type: 'start' });
    for (const type of ['start', 'im_on', 'got_off', 'arrived', 'resume'] as const) {
      expect(navReducer(walking, { type })).toBe(walking);
    }
  });
});

describe('Pause, Resume, and End trip', () => {
  // One way to reach each active state on the transfer trip.
  const reach: Record<(typeof ACTIVE_STATUSES)[number], NavEvent[]> = {
    walking_to_stop: [{ type: 'start' }],
    waiting: [{ type: 'start' }, { type: 'im_here' }],
    boarding: [
      { type: 'start' },
      { type: 'im_here' },
      { type: 'vehicle_at_stop', trip_id: 'T-orange', vehicle_id: 'O-1' },
    ],
    riding: [{ type: 'start' }, { type: 'im_here' }, { type: 'im_on' }],
    transfer: [{ type: 'start' }, { type: 'im_here' }, { type: 'im_on' }, { type: 'got_off' }],
    walking_to_destination: [
      { type: 'start' },
      { type: 'im_here' },
      { type: 'im_on' },
      { type: 'got_off' },
      { type: 'im_here' },
      { type: 'im_on' },
      { type: 'got_off' },
    ],
  };

  for (const status of ACTIVE_STATUSES) {
    it(`pauses and resumes ${status} with the record unchanged, and ends from it`, () => {
      const s = run(selectRoute(transferTrip), ...reach[status]);
      expect(s.status).toBe(status);

      const paused = navReducer(s, { type: 'pause' });
      expect(paused.status).toBe('paused');
      expect(paused.record).toEqual(s.record);
      // Nothing but Resume and End works while paused.
      for (const e of [
        { type: 'im_here' },
        { type: 'im_on' },
        { type: 'got_off' },
        { type: 'arrived' },
        { type: 'pause' },
        { type: 'vehicle_at_stop', trip_id: 'T-orange', vehicle_id: 'O-1' },
      ] as NavEvent[]) {
        expect(navReducer(paused, e)).toBe(paused);
      }

      const resumed = navReducer(paused, { type: 'resume' });
      expect(resumed.status).toBe(status);
      expect(resumed.record).toEqual(s.record);

      for (const from of [s, paused]) {
        const ended = navReducer(from, { type: 'end' });
        expect(ended.status).toBe('cancelled');
        expect(ended.itinerary).toBeNull();
        expect(navReducer(ended, { type: 'start' })).toBe(ended);
      }
    });
  }

  it('does nothing once arrived', () => {
    const arrived = run(
      selectRoute(rideOnly),
      { type: 'start' },
      { type: 'im_on' },
      { type: 'got_off' },
    );
    expect(arrived.status).toBe('arrived');
    expect(navReducer(arrived, { type: 'pause' })).toBe(arrived);
    expect(navReducer(arrived, { type: 'end' })).toBe(arrived);
  });
});
