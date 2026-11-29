import { describe, expect, it } from 'vitest';
import type { LiveVehicle } from '../../../shared/live-protocol';
import { ageSeconds, feedDown, freshness, freshnessLabel } from './freshness';

const v = (updated: string) => ({ updated_at: updated }) as LiveVehicle;
const now = Date.parse('2026-11-27T10:10:00Z');

describe('vehicle freshness (SPEC-DETAILED: 60 s live, 5 min hidden)', () => {
  it('measures age from the feed time', () => {
    expect(ageSeconds(v('2026-11-27T10:09:48Z'), now)).toBe(12);
    // A position "from the future" (clock skew) is age 0, not negative.
    expect(ageSeconds(v('2026-11-27T10:10:05Z'), now)).toBe(0);
  });

  it('is live under 60 s, stale until 5 min, then hidden', () => {
    expect([0, 59, 60, 299, 300, 3600].map(freshness)).toEqual([
      'live',
      'live',
      'stale',
      'stale',
      'hidden',
      'hidden',
    ]);
  });

  it('labels live and stale positions', () => {
    expect(freshnessLabel(12)).toBe('Live, updated 12 s ago');
    expect(freshnessLabel(60)).toBe('Last seen 1 min ago');
    expect(freshnessLabel(150)).toBe('Last seen 2 min ago');
  });
});

describe('feedDown', () => {
  const base = {
    status: 'live' as const,
    statusSinceMs: now - 600_000,
    nowMs: now,
    serverNowMs: now,
  };

  it('is fine while the server keeps receiving', () => {
    expect(feedDown({ ...base, asOf: '2026-11-27T10:09:55Z' })).toBe(false);
  });

  it('is down once the server has received nothing for 90 s, or ever', () => {
    expect(feedDown({ ...base, asOf: '2026-11-27T10:08:31Z' })).toBe(false);
    expect(feedDown({ ...base, asOf: '2026-11-27T10:08:30Z' })).toBe(true);
    expect(feedDown({ ...base, asOf: null })).toBe(true);
  });

  it('gives a dropped socket 90 s to come back first', () => {
    const asOf = '2026-11-27T10:09:55Z';
    expect(feedDown({ ...base, asOf, status: 'reconnecting', statusSinceMs: now - 30_000 })).toBe(
      false,
    );
    expect(feedDown({ ...base, asOf, status: 'reconnecting', statusSinceMs: now - 90_000 })).toBe(
      true,
    );
  });
});
