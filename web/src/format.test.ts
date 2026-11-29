import { describe, expect, it } from 'vitest';
import { distanceOrigin, formatClock, formatDistance, formatWalk, minutesBetween } from './format';

describe('formatDistance', () => {
  it('rounds metres and switches to kilometres', () => {
    expect(formatDistance(4)).toBe('10 m');
    expect(formatDistance(374)).toBe('370 m');
    expect(formatDistance(1234)).toBe('1.2 km');
    expect(formatDistance(23_169)).toBe('23 km');
  });
});

describe('formatWalk', () => {
  it("uses OTP's walk when it has one", () => {
    expect(formatWalk({ status: 'otp', duration_s: 289, distance_m: 370 }, 300)).toBe(
      '5 min walk · 370 m',
    );
    expect(formatWalk({ status: 'otp', duration_s: 20, distance_m: 25 }, 20)).toBe(
      '1 min walk · 30 m',
    );
  });

  it('says the walk is unknown instead of guessing a time', () => {
    expect(formatWalk({ status: 'unknown', reason: 'OTP is unreachable' }, 300)).toBe(
      'Walk time unknown · 300 m in a straight line',
    );
  });
});

describe('distanceOrigin', () => {
  it('names where distances are measured from', () => {
    expect(distanceOrigin('near')).toBe('from your location');
    expect(distanceOrigin('park_street')).toBe('from Park Street');
  });
});

describe('formatClock', () => {
  it('shows Boston time without AM/PM', () => {
    expect(formatClock('2026-11-30T13:41:00Z')).toBe('8:41');
    expect(formatClock('2026-11-30T10:05:00-05:00')).toBe('10:05');
  });
});

describe('minutesBetween', () => {
  it('rounds to whole minutes', () => {
    expect(minutesBetween('2026-11-30T10:00:00-05:00', '2026-11-30T10:02:40-05:00')).toBe(3);
  });
});
