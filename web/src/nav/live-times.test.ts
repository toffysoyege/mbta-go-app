import { describe, expect, it } from 'vitest';
import type { PlanLeg, PlanPlace } from '../api';
import {
  arrivalEstimate,
  countdownText,
  freshnessText,
  isFresh,
  legLiveTimes,
  shownTime,
  timeNote,
  transferAtRisk,
  type PredictionsAnswer,
} from './live-times';

const T = (hhmmss: string) => `2026-11-30T${hhmmss}.000Z`;
const place = (stop_id: string | null): PlanPlace => ({
  name: stop_id,
  lon: 0,
  lat: 0,
  stop_id,
  parent_station: null,
  platform_code: null,
});
const ride = (from: string, to: string, start: string, end: string): PlanLeg =>
  ({
    transit: true,
    trip_id: 'T1',
    from: place(from),
    to: place(to),
    start_scheduled: T(start),
    end_scheduled: T(end),
    start_estimated: null,
    end_estimated: null,
    duration_s: 0,
  }) as PlanLeg;
const walk = (seconds: number): PlanLeg =>
  ({
    transit: false,
    from: place(null),
    to: place(null),
    start_scheduled: T('15:00:00'),
    end_scheduled: T('15:00:00'),
    start_estimated: null,
    end_estimated: null,
    duration_s: seconds,
  }) as PlanLeg;

const answer = (
  preds: { stop_id: string; dep?: string | null; arr?: string | null; rel?: string | null }[],
  sourceAge = 20,
): PredictionsAnswer => ({
  trip_id: 'T1',
  as_of: T('15:00:00'),
  status: 'ok',
  source_time: new Date(Date.parse(T('15:00:00')) - sourceAge * 1000).toISOString(),
  received_at: T('14:59:59'),
  predictions: preds.map((p, i) => ({
    stop_id: p.stop_id,
    stop_sequence: i + 1,
    arrival_time: p.arr === undefined ? (p.dep ?? null) : p.arr,
    departure_time: p.dep === undefined ? null : p.dep,
    status: null,
    schedule_relationship: p.rel ?? null,
    vehicle_id: 'R-1',
  })),
});

describe('freshness', () => {
  it('is live under 90 s from the source time, on the server clock', () => {
    expect(isFresh(answer([], 89))).toBe(true);
    expect(isFresh(answer([], 90))).toBe(false);
    expect(freshnessText(answer([], 20))).toBe('Live, updated 20 s ago');
    expect(freshnessText(answer([], 120))).toBeNull();
  });

  it('is never live without a source time, while pending, or with no answer', () => {
    expect(isFresh({ ...answer([]), source_time: null })).toBe(false);
    expect(isFresh({ ...answer([]), status: 'pending', predictions: null })).toBe(false);
    expect(isFresh(null)).toBe(false);
  });
});

describe('shownTime: V3 overrides OTP by 2 minutes or more', () => {
  const otp = T('15:05:00');
  it('keeps OTP within 2 minutes, noting V3 agrees', () => {
    const t = shownTime(otp, 'a', 'departure', answer([{ stop_id: 'a', dep: T('15:06:59') }]));
    expect(t).toMatchObject({ time: otp, source: 'schedule', delay_min: 2 });
    expect(timeNote(t)).toBe('On time (live)');
  });

  it('shows V3 at exactly 2 minutes late, and when early', () => {
    const late = shownTime(otp, 'a', 'departure', answer([{ stop_id: 'a', dep: T('15:07:00') }]));
    expect(late).toMatchObject({ time: T('15:07:00'), source: 'live', delay_min: 2 });
    expect(timeNote(late)).toBe('Live, 2 min late');
    const early = shownTime(otp, 'a', 'departure', answer([{ stop_id: 'a', dep: T('15:02:00') }]));
    expect(timeNote(early)).toBe('Live, 3 min early');
  });

  it('uses departure where you board and arrival where you get off', () => {
    const a = answer([{ stop_id: 'a', arr: T('15:04:00'), dep: T('15:09:00') }]);
    expect(shownTime(otp, 'a', 'departure', a).time).toBe(T('15:09:00'));
    expect(shownTime(otp, 'a', 'arrival', a).time).toBe(otp);
  });

  it('falls back to the schedule when old, missing the stop, or with no V3 time', () => {
    const old = answer([{ stop_id: 'a', dep: T('15:20:00') }], 200);
    for (const a of [
      old,
      answer([{ stop_id: 'b', dep: T('15:20:00') }]),
      answer([{ stop_id: 'a', dep: null, arr: null }]),
      null,
    ]) {
      const t = shownTime(otp, 'a', 'departure', a);
      expect(t).toEqual({ time: otp, source: 'schedule', delay_min: null, cancelled: false });
      expect(timeNote(t)).toBe('Scheduled');
    }
  });

  it('flags a skipped or cancelled stop', () => {
    const t = shownTime(otp, 'a', 'departure', answer([{ stop_id: 'a', rel: 'SKIPPED' }]));
    expect(t.cancelled).toBe(true);
    expect(timeNote(t)).toBe('Cancelled at this stop');
  });
});

describe('legLiveTimes and the countdown', () => {
  it('gives board and exit times', () => {
    const l = ride('a', 'b', '15:05:00', '15:15:00');
    const r = legLiveTimes(
      l,
      answer([
        { stop_id: 'a', dep: T('15:09:00') },
        { stop_id: 'b', arr: T('15:19:00') },
      ]),
    );
    expect(r.depart.time).toBe(T('15:09:00'));
    expect(r.arrive.time).toBe(T('15:19:00'));
  });

  it('counts down in minutes', () => {
    const now = Date.parse(T('15:00:00'));
    expect(countdownText(T('15:04:10'), now)).toBe('Departs in 4 min');
    expect(countdownText(T('15:00:20'), now)).toBe('Departing now');
    expect(countdownText(T('14:58:00'), now)).toBe('Departed');
  });
});

describe('transfers and arrival', () => {
  // Orange a→b, 3 min walk, Red c→d leaving 15:20.
  const legs = [
    ride('a', 'b', '15:00:00', '15:12:00'),
    walk(180),
    ride('c', 'd', '15:20:00', '15:30:00'),
    walk(120),
  ];

  it('flags a change the live arrival plus the walk can no longer make', () => {
    expect(transferAtRisk(legs, 0, answer([{ stop_id: 'b', arr: T('15:16:00') }]))).toBe(false);
    expect(transferAtRisk(legs, 0, answer([{ stop_id: 'b', arr: T('15:18:00') }]))).toBe(true);
    // No live time means no claim either way.
    expect(transferAtRisk(legs, 0, null)).toBe(false);
    expect(transferAtRisk(legs, 2, answer([{ stop_id: 'd', arr: T('15:40:00') }]))).toBe(false);
  });

  it("moves the arrival by the last ride's live delay, and only by that ride", () => {
    const last = arrivalEstimate(legs, 2, answer([{ stop_id: 'd', arr: T('15:35:00') }]));
    // Last walk ends at 15:00 in this fixture; shifted by +5 min.
    expect(last).toMatchObject({ time: T('15:05:00'), source: 'live', delay_min: 5 });
    const first = arrivalEstimate(legs, 0, answer([{ stop_id: 'b', arr: T('15:18:00') }]));
    expect(first.source).toBe('schedule');
    expect(arrivalEstimate(legs, 1, null).source).toBe('schedule');
  });
});
