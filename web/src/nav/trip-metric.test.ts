import { describe, expect, it } from 'vitest';
import type { NavState } from './machine';
import { durationBucket, metricModes, tripMetric, tripStart } from './trip-metric';

const last = (status: NavState['status'], reroute_count = 0) =>
  ({ status, reroute_count }) as NavState;

describe('trip metric (6.3)', () => {
  it('maps OTP modes to the fixed list, once each, sorted', () => {
    expect(
      metricModes([{ mode: 'WALK' }, { mode: 'SUBWAY' }, { mode: 'WALK' }, { mode: 'TRAM' }]),
    ).toEqual(['light_rail', 'subway', 'walk']);
    expect(metricModes([{ mode: 'BUS' }, { mode: 'FERRY' }])).toEqual(['bus']);
  });

  it('buckets the planned duration', () => {
    expect([0, 899, 900, 1799, 2700, 3599, 3600, 5399, 5400].map(durationBucket)).toEqual([
      'under_15',
      'under_15',
      '15_30',
      '15_30',
      '45_60',
      '45_60',
      '60_90',
      '60_90',
      'over_90',
    ]);
  });

  it('builds the metric from Start and the last state, with nothing else in it', () => {
    const start = tripStart(
      { preference: 'cheapest', option_count: 5, rank_chosen: 2 },
      { duration_s: 1500, legs: [{ mode: 'WALK' }, { mode: 'BUS' }] },
    );
    const arrived = tripMetric(start, last('arrived', 1));
    expect(arrived).toEqual({
      preference: 'cheapest',
      modes: ['bus', 'walk'],
      option_count: 5,
      rank_chosen: 2,
      duration_bucket: '15_30',
      reroute_count: 1,
      final_state: 'arrived',
    });
    expect(tripMetric(start, last('riding')).final_state).toBe('ended');
    expect(tripMetric(start, last('paused')).final_state).toBe('ended');
  });
});
