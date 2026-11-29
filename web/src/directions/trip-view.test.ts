import { describe, expect, it } from 'vitest';
import type { PlanLeg } from '../api';
import {
  bikeCounts,
  legColor,
  legName,
  legTitle,
  noRoutesText,
  stepText,
  stopsText,
  timeLabel,
  transfers,
} from './trip-view';

describe('noRoutesText', () => {
  it("gives OTP's reason in plain words, with the change-the-time suggestion", () => {
    expect(noRoutesText(['NO_TRANSIT_CONNECTION'])).toEqual({
      reason: 'No transit connects these places at this time.',
      suggestion: 'Try another departure time.',
    });
    expect(noRoutesText(['SOMETHING_NEW', 'OUTSIDE_SERVICE_PERIOD']).reason).toBe(
      'This time is outside the schedule we have.',
    );
  });

  it('falls back to a plain sentence, and never suggests bikes before Phase 7', () => {
    const t = noRoutesText([]);
    expect(t.reason).toBe('No trips found for this time.');
    expect(JSON.stringify(t)).not.toMatch(/bike/i);
  });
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
  from: { name: 'A', lon: 0, lat: 0, stop_id: null, parent_station: null, platform_code: null },
  to: { name: 'B', lon: 0, lat: 0, stop_id: null, parent_station: null, platform_code: null },
  start_scheduled: '2026-11-30T10:00:00-05:00',
  end_scheduled: '2026-11-30T10:05:00-05:00',
  start_estimated: null,
  end_estimated: null,
  time_source: 'scheduled',
  distance_m: 100,
  duration_s: 60,
  geometry: null,
  stops_count: null,
  steps: [],
  ...over,
});

describe('legName and legTitle', () => {
  it('names lines the way riders do', () => {
    expect(legName(leg({}))).toBe('Walk');
    expect(
      legTitle(
        leg({
          transit: true,
          mode: 'SUBWAY',
          route_id: 'Red',
          route_long_name: 'Red Line',
          headsign: 'Ashmont',
        }),
      ),
    ).toBe('Red Line toward Ashmont');
    expect(
      legName(leg({ transit: true, mode: 'TRAM', route_id: 'Green-C', route_short_name: 'C' })),
    ).toBe('Green Line C');
    expect(legName(leg({ transit: true, mode: 'BUS', route_id: '1', route_short_name: '1' }))).toBe(
      'Route 1',
    );
  });

  it('labels times Scheduled unless they are live', () => {
    expect(timeLabel(leg({}))).toBe('Scheduled');
    expect(timeLabel(leg({ time_source: 'live' }))).toBe('Live');
  });
});

describe('Bluebikes legs (PLAN 7.1)', () => {
  const bike = leg({
    mode: 'BICYCLE',
    transit: false,
    rented_bike: true,
    to: { ...leg({}).to, name: 'Kendall T' },
    bike: {
      pickup_bikes: 4,
      pickup_ebikes: 1,
      dropoff_docks: 1,
      checked_at: '2026-11-30T15:00:00Z',
    },
  });

  it('names a bike leg Bluebikes, in the Bluebikes blue', () => {
    expect(legName(bike)).toBe('Bluebikes');
    expect(legTitle(bike)).toBe('Bluebikes to Kendall T');
    expect(legColor(bike)).toBe('#0EA5E9');
  });

  it("says the server's counts, and unknown when a count is missing", () => {
    expect(bikeCounts(bike)).toBe('4 bikes (1 e-bike) at pickup · 1 dock at drop-off');
    expect(
      bikeCounts({
        ...bike,
        bike: { pickup_bikes: 1, pickup_ebikes: 0, dropoff_docks: null, checked_at: null },
      }),
    ).toBe('1 bike at pickup · docks unknown at drop-off');
    expect(bikeCounts(leg({}))).toBeNull();
  });
});

describe('stepText and stopsText', () => {
  it('reads OTP walking steps and stop counts', () => {
    expect(stepText({ direction: 'RIGHT', street: 'Main Street', distance_m: 130 })).toBe(
      'Turn right onto Main Street, 130 m',
    );
    expect(stepText({ direction: 'FOLLOW_SIGNS', street: 'Busways', distance_m: 50 })).toBe(
      'Follow signs for Busways, 50 m',
    );
    expect(stepText({ direction: 'LEFT', street: null, distance_m: 20 })).toBe('Turn left, 20 m');
    expect(stopsText(leg({ stops_count: 4 }))).toBe('4 stops');
    expect(stopsText(leg({ stops_count: 1 }))).toBe('1 stop');
    expect(stopsText(leg({ stops_count: null }))).toBeNull();
  });
});

describe('transfers', () => {
  const ride = (to: string, start: string, end: string) =>
    leg({
      transit: true,
      mode: 'SUBWAY',
      to: { name: to, lon: 0, lat: 0, stop_id: null, parent_station: null, platform_code: null },
      start_scheduled: start,
      end_scheduled: end,
    });

  it('says where to change, how far to walk, and how long there is, warning under 3 min', () => {
    const legs = [
      leg({}),
      ride('Downtown Crossing', '2026-11-30T10:05:00-05:00', '2026-11-30T10:10:00-05:00'),
      leg({ distance_m: 120 }),
      ride('Ruggles', '2026-11-30T10:12:00-05:00', '2026-11-30T10:20:00-05:00'),
      ride('Nubian', '2026-11-30T10:26:00-05:00', '2026-11-30T10:35:00-05:00'),
    ];
    expect(transfers(legs)).toEqual([
      { at: 'Downtown Crossing', walk_m: 120, minutes_available: 2, tight: true },
      { at: 'Ruggles', walk_m: 0, minutes_available: 6, tight: false },
    ]);
  });
});
