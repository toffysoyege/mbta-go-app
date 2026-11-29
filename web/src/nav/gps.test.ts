import { describe, expect, it } from 'vitest';
import type { PlanLeg, PlanPlace } from '../api';
import {
  addReading,
  checkLoss,
  distanceM,
  distanceToPathM,
  GPS_RULES,
  inVehicle,
  latestPosition,
  startGps,
  walkingHint,
  type GpsState,
  type Reading,
} from './gps';
import { navReducer, selectRoute, type NavItinerary } from './machine';

// Park Street, and points north of it by metres.
const PARK = { lon: -71.0624, lat: 42.3564 };
const north = (m: number) => ({ lon: PARK.lon, lat: PARK.lat + m / 111_195 });
const east = (m: number) => ({
  lon: PARK.lon + m / (111_195 * Math.cos((PARK.lat * Math.PI) / 180)),
  lat: PARK.lat,
});
const at = (p: { lon: number; lat: number }, s: number, accuracy_m = 10): Reading => ({
  ...p,
  accuracy_m,
  at_ms: s * 1000,
});
const feed = (s: GpsState, ...readings: Reading[]) =>
  readings.reduce((acc, r) => addReading(acc, r).state, s);

describe('distances', () => {
  it('measures metres at city scale', () => {
    expect(distanceM(PARK, north(100))).toBeCloseTo(100, 0);
    expect(distanceM(PARK, east(100))).toBeCloseTo(100, 0);
  });
  it('measures distance to a path, including off its ends', () => {
    const path: [number, number][] = [
      [north(0).lon, north(0).lat],
      [north(200).lon, north(200).lat],
    ];
    expect(distanceToPathM(east(30), path)).toBeCloseTo(30, 0);
    expect(distanceToPathM(north(250), path)).toBeCloseTo(50, 0);
  });
});

describe('addReading', () => {
  it('processes at most one reading every 5 s', () => {
    const s = feed(startGps(0), at(PARK, 0));
    expect(addReading(s, at(PARK, 4.9)).outcome).toBe('too_soon');
    expect(addReading(s, at(PARK, 5)).outcome).toBe('accepted');
  });

  it('never uses a reading worse than 50 m for prompts; shows it up to 100 m', () => {
    const s = startGps(0);
    const mid = addReading(s, at(PARK, 0, 80));
    expect(mid.outcome).toBe('shown_only');
    expect(mid.state.accepted).toHaveLength(0);
    expect(mid.state.shown?.accuracy_m).toBe(80);
    const bad = addReading(s, at(PARK, 0, 150));
    expect(bad.outcome).toBe('inaccurate');
    expect(bad.state.shown).toBeNull();
    expect(addReading(s, at(PARK, 0, 50)).outcome).toBe('accepted');
  });

  it('discards drift: a jump implying more than 150 km/h', () => {
    const s = feed(startGps(0), at(PARK, 0));
    // 300 m in 5 s is 216 km/h.
    expect(addReading(s, at(north(300), 5)).outcome).toBe('drift');
    // 150 m in 5 s is 108 km/h: kept (a vehicle, not drift).
    expect(addReading(s, at(north(150), 5)).outcome).toBe('accepted');
  });
});

describe('signal loss and recovery', () => {
  it('is lost after 30 s without an accepted reading, then needs two in a row', () => {
    let s = feed(startGps(0), at(PARK, 0));
    expect(checkLoss(s, 30_000).lost).toBe(false);
    s = checkLoss(s, 30_001);
    expect(s.lost).toBe(true);
    expect(latestPosition(s)).toBeNull();
    s = feed(s, at(PARK, 31));
    expect(s.lost).toBe(true);
    // A bad reading in between restarts the count.
    s = feed(s, at(PARK, 36, 90));
    s = feed(s, at(PARK, 41));
    expect(s.lost).toBe(true);
    s = feed(s, at(PARK, 46));
    expect(s.lost).toBe(false);
    expect(latestPosition(s)).toEqual(PARK);
  });

  it('is lost 30 s after starting with no reading at all (location denied)', () => {
    expect(checkLoss(startGps(0), 30_001).lost).toBe(true);
  });
});

describe('inVehicle', () => {
  it('needs speed over 15 km/h sustained across the 15 s window', () => {
    // 30 m every 5 s is 21.6 km/h.
    const fast = feed(
      startGps(0),
      at(north(0), 0),
      at(north(30), 5),
      at(north(60), 10),
      at(north(90), 15),
    );
    expect(inVehicle(fast)).toBe(true);
    // Walking pace, 7 m every 5 s, about 5 km/h.
    const walking = feed(
      startGps(0),
      at(north(0), 0),
      at(north(7), 5),
      at(north(14), 10),
      at(north(21), 15),
    );
    expect(inVehicle(walking)).toBe(false);
    // Fast but not yet 15 s of readings.
    expect(inVehicle(feed(startGps(0), at(north(0), 0), at(north(30), 5), at(north(60), 10)))).toBe(
      false,
    );
  });
});

const place = (
  name: string,
  p: { lon: number; lat: number },
  stop_id: string | null = null,
): PlanPlace => ({
  name,
  ...p,
  stop_id,
  parent_station: null,
  platform_code: null,
});
// Walk 300 m north to the stop, ride, then walk 200 m east to the destination.
const stopAt = north(300);
const dest = { lon: stopAt.lon + 200 / 82_000, lat: stopAt.lat };
const itinerary: NavItinerary = {
  itinerary_id: 'it',
  legs: [
    {
      transit: false,
      trip_id: null,
      geometry: null,
      from: place('Start', PARK),
      to: place('Stop', stopAt, 's'),
    } as PlanLeg,
    {
      transit: true,
      trip_id: 'T',
      from: place('Stop', stopAt, 's'),
      to: place('Exit', stopAt, 'e'),
    } as PlanLeg,
    {
      transit: false,
      trip_id: null,
      geometry: null,
      from: place('Exit', stopAt),
      to: place('Dest', dest),
    } as PlanLeg,
  ],
};
const walking = navReducer(selectRoute(itinerary), { type: 'start' });

describe('walkingHint', () => {
  it('suggests "I\'m here" only after 3 readings over 15 s inside the stop area', () => {
    const two = feed(startGps(0), at(north(295), 0), at(north(298), 5));
    expect(walkingHint(two, walking, null)).toBeNull();
    const three = feed(two, at(north(300), 10));
    // Three readings, but only 10 s.
    expect(walkingHint(three, walking, null)).toBeNull();
    expect(walkingHint(feed(three, at(north(301), 15)), walking, null)).toBe('at_stop');
  });

  it('never prompts from readings worse than 50 m', () => {
    const s = feed(
      startGps(0),
      at(stopAt, 0, 60),
      at(stopAt, 5, 60),
      at(stopAt, 10, 60),
      at(stopAt, 15, 60),
    );
    expect(walkingHint(s, walking, null)).toBeNull();
  });

  it('prompts off-route when the window is far from the walking path', () => {
    const off = feed(
      startGps(0),
      at(east(120), 0),
      at(east(125), 5),
      at(east(130), 10),
      at(east(132), 15),
    );
    expect(walkingHint(off, walking, null)).toBe('off_route');
    const on = feed(
      startGps(0),
      at(north(100), 0),
      at(north(105), 5),
      at(north(110), 10),
      at(north(115), 15),
    );
    expect(walkingHint(on, walking, null)).toBeNull();
  });

  it('suggests Arrived near the destination on the last walk', () => {
    const last = [{ type: 'im_here' }, { type: 'im_on' }, { type: 'got_off' }] as const;
    const s = last.reduce(navReducer, walking);
    expect(s.status).toBe('walking_to_destination');
    const near = feed(startGps(0), at(dest, 0), at(dest, 5), at(dest, 10), at(dest, 15));
    expect(walkingHint(near, s, dest)).toBe('at_destination');
  });

  it('is silent while riding, while lost, and in a vehicle', () => {
    const atStop = feed(startGps(0), at(stopAt, 0), at(stopAt, 5), at(stopAt, 10), at(stopAt, 15));
    const riding = navReducer(navReducer(walking, { type: 'im_here' }), { type: 'im_on' });
    expect(walkingHint(atStop, riding, null)).toBeNull();
    expect(walkingHint({ ...atStop, lost: true }, walking, null)).toBeNull();
    const fast = feed(
      startGps(0),
      at(north(0), 0),
      at(north(30), 5),
      at(north(60), 10),
      at(north(90), 15),
    );
    expect(walkingHint(fast, walking, null)).toBeNull();
  });

  it('keeps its values in one place', () => {
    expect(GPS_RULES).toMatchObject({
      promptAccuracyM: 50,
      minIntervalMs: 5000,
      windowReadings: 3,
      windowMs: 15000,
      lossMs: 30000,
      recoveryReadings: 2,
      driftKmh: 150,
      vehicleKmh: 15,
    });
  });
});
