import { describe, expect, it } from 'vitest';
import { countWithinOneCycle, locationsMatch, sampleIds } from './check.js';
import { metersApart } from './geo.js';

describe('Bluebikes gate decisions', () => {
  it('samples evenly and repeatably', () => {
    const ids = Array.from({ length: 100 }, (_, i) => `s${String(i).padStart(3, '0')}`);
    expect(sampleIds(ids, 10)).toEqual(sampleIds([...ids].reverse(), 10));
    expect(sampleIds(ids, 10)).toHaveLength(10);
    expect(sampleIds(['b', 'a'], 10)).toEqual(['a', 'b']);
  });

  it('matches station locations within 25 m, and fails a missing or moved station (gate 2)', () => {
    const ours = [{ id: 'A', lat: 42.3564, lon: -71.0624 }];
    expect(locationsMatch(ours, new Map([['A', { lat: 42.3565, lon: -71.0624 }]])).ok).toBe(true);
    // About 110 m north.
    expect(locationsMatch(ours, new Map([['A', { lat: 42.3574, lon: -71.0624 }]])).ok).toBe(false);
    expect(locationsMatch(ours, new Map()).missing).toEqual(['A']);
    expect(metersApart(42.3564, -71.0624, 42.3574, -71.0624)).toBeCloseTo(111, 0);
  });

  it('accepts OTP counts from the same or the next refresh cycle only (gate 6)', () => {
    expect(countWithinOneCycle(5, 5, 5, 5)).toBe(true);
    // Ours changed 5 -> 4 during the cycle; OTP still had 5, then caught up.
    expect(countWithinOneCycle(5, 4, 5, 4)).toBe(true);
    // OTP lagged a cycle, then caught up to our newer value.
    expect(countWithinOneCycle(5, 4, 6, 4)).toBe(true);
    // OTP disagrees with both of our values, before and after.
    expect(countWithinOneCycle(5, 4, 7, 7)).toBe(false);
    expect(countWithinOneCycle(null, null, 3, 3)).toBe(false);
  });
});
