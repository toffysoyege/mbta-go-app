import { describe, expect, it } from 'vitest';
import type { LiveVehicle } from '../../../shared/live-protocol';
import type { PlanLeg, PlanPlace } from '../api';
import { navReducer, selectRoute, type NavItinerary } from './machine';
import { boardingEvent, followedTripId, vehicleUnavailable } from './vehicle-match';

const place = (stop_id: string | null, parent: string | null = null): PlanPlace => ({
  name: null,
  lon: 0,
  lat: 0,
  stop_id,
  parent_station: parent,
  platform_code: null,
});
const walk = { transit: false, trip_id: null, from: place(null), to: place(null) } as PlanLeg;
const red = {
  transit: true,
  trip_id: 'T-red',
  from: place('70075', 'place-pktrm'),
  to: place('70068'),
} as PlanLeg;
const trip: NavItinerary = { itinerary_id: 'it', legs: [walk, red, walk] };
const walking = navReducer(selectRoute(trip), { type: 'start' });
const waiting = navReducer(walking, { type: 'im_here' });

const vehicle = (over: Partial<LiveVehicle> = {}): LiveVehicle => ({
  vehicle_id: 'R-1',
  route_id: 'Red',
  trip_id: 'T-red',
  stop_id: '70075',
  label: null,
  direction_id: 1,
  current_status: 'STOPPED_AT',
  current_stop_sequence: 70,
  bearing: null,
  speed: null,
  lon: 0,
  lat: 0,
  updated_at: '2026-11-30T15:00:00Z',
  received_at: '2026-11-30T15:00:01Z',
  ...over,
});

describe('followedTripId', () => {
  it('follows the next ride while walking, the current ride after, and nothing when paused', () => {
    expect(followedTripId(walking)).toBe('T-red');
    expect(followedTripId(waiting)).toBe('T-red');
    expect(followedTripId(navReducer(waiting, { type: 'pause' }))).toBeNull();
    const last = navReducer(navReducer(waiting, { type: 'im_on' }), { type: 'got_off' });
    expect(followedTripId(last)).toBeNull();
  });
});

describe('boardingEvent', () => {
  it('fires for the planned trip stopped at the boarding platform or its station', () => {
    expect(boardingEvent(waiting, vehicle(), 10)).toEqual({
      type: 'vehicle_at_stop',
      trip_id: 'T-red',
      vehicle_id: 'R-1',
    });
    expect(boardingEvent(waiting, vehicle({ stop_id: 'place-pktrm' }), 10)).not.toBeNull();
  });

  it('never fires for another trip, another stop, a moving vehicle, or an old position', () => {
    expect(boardingEvent(waiting, vehicle({ trip_id: 'T-other' }), 10)).toBeNull();
    expect(boardingEvent(waiting, vehicle({ trip_id: null }), 10)).toBeNull();
    expect(boardingEvent(waiting, vehicle({ stop_id: '70073' }), 10)).toBeNull();
    expect(boardingEvent(waiting, vehicle({ current_status: 'INCOMING_AT' }), 10)).toBeNull();
    expect(boardingEvent(waiting, vehicle(), 60)).toBeNull();
    expect(boardingEvent(waiting, vehicle(), null)).toBeNull();
    expect(boardingEvent(waiting, null, null)).toBeNull();
  });

  it('only fires while waiting', () => {
    expect(boardingEvent(walking, vehicle(), 10)).toBeNull();
    expect(boardingEvent(navReducer(waiting, { type: 'im_on' }), vehicle(), 10)).toBeNull();
  });
});

describe('vehicleUnavailable', () => {
  it('says so while following a ride with no live position, and not while walking', () => {
    expect(vehicleUnavailable(waiting, null, null)).toBe(true);
    expect(vehicleUnavailable(waiting, vehicle(), 61)).toBe(true);
    expect(vehicleUnavailable(waiting, vehicle(), 5)).toBe(false);
    expect(vehicleUnavailable(walking, null, null)).toBe(false);
  });
});
