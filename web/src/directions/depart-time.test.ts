import { describe, expect, it } from 'vitest';
import { bostonInputToIso, bostonInputValue, bostonOffsetMinutes } from './depart-time';

describe('Leave at, in Boston time (PLAN 6.6)', () => {
  it("knows Boston's offset in winter and summer", () => {
    expect(bostonOffsetMinutes(new Date('2026-12-01T15:00:00Z'))).toBe(-300);
    expect(bostonOffsetMinutes(new Date('2026-07-01T15:00:00Z'))).toBe(-240);
  });

  it('sends a picked time as Boston local time with that day’s offset', () => {
    expect(bostonInputToIso('2026-12-01T08:30')).toBe('2026-12-01T08:30:00-05:00');
    expect(bostonInputToIso('2026-07-01T17:05')).toBe('2026-07-01T17:05:00-04:00');
    // The instant is right: 08:30 in Boston in December is 13:30 UTC.
    expect(new Date(bostonInputToIso('2026-12-01T08:30') ?? '').toISOString()).toBe(
      '2026-12-01T13:30:00.000Z',
    );
  });

  it('handles the days the clocks change', () => {
    // 2026-03-08: clocks spring forward at 02:00. 01:30 is still EST, 03:30 EDT.
    expect(bostonInputToIso('2026-03-08T01:30')).toBe('2026-03-08T01:30:00-05:00');
    expect(bostonInputToIso('2026-03-08T03:30')).toBe('2026-03-08T03:30:00-04:00');
    // 2026-11-01: clocks fall back at 02:00. 03:00 is EST.
    expect(bostonInputToIso('2026-11-01T03:00')).toBe('2026-11-01T03:00:00-05:00');
  });

  it('shows an instant as its Boston date and time in the picker', () => {
    expect(bostonInputValue(new Date('2026-12-01T13:30:00Z'))).toBe('2026-12-01T08:30');
    expect(bostonInputValue(new Date('2026-07-01T21:05:00Z'))).toBe('2026-07-01T17:05');
    // Round trip.
    expect(bostonInputToIso(bostonInputValue(new Date('2026-12-01T13:30:00Z')))).toBe(
      '2026-12-01T08:30:00-05:00',
    );
  });

  it('rejects empty and malformed values', () => {
    expect(bostonInputToIso('')).toBeNull();
    expect(bostonInputToIso('2026-13-01T08:30')).toBeNull();
    expect(bostonInputToIso('tomorrow')).toBeNull();
  });
});
