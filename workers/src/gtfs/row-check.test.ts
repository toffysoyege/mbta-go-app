import { describe, expect, it } from 'vitest';
import { MAX_ROW_DROP, rowCountProblems } from './row-check.js';
import type { RowCounts } from './staging.js';

const counts = (n: number, overrides: Partial<RowCounts> = {}): RowCounts => ({
  routes: n,
  route_patterns: n,
  trips: n,
  stops: n,
  shapes: n,
  route_pattern_stops: n,
  ...overrides,
});

describe('rowCountProblems', () => {
  it('passes the first import, with no previous version', () => {
    expect(rowCountProblems(null, counts(5))).toEqual([]);
  });

  it('passes small drops, growth, and a drop of exactly the threshold', () => {
    expect(MAX_ROW_DROP).toBe(0.2);
    expect(rowCountProblems(counts(100), counts(100, { trips: 90, stops: 150 }))).toEqual([]);
    expect(rowCountProblems(counts(100), counts(100, { trips: 80 }))).toEqual([]);
  });

  it('fails a table that drops by more than the threshold', () => {
    expect(rowCountProblems(counts(100), counts(100, { trips: 79 }))).toEqual([
      'trips dropped 21% from 100 to 79',
    ]);
  });

  it('fails an empty table, even when the active one was empty too', () => {
    expect(rowCountProblems(counts(100), counts(100, { shapes: 0 }))).toEqual([
      'shapes is empty (the active import has 100)',
    ]);
    expect(rowCountProblems(counts(100, { shapes: 0 }), counts(100, { shapes: 0 }))).toEqual([
      'shapes is empty (the active import has 0)',
    ]);
  });

  it('honours a custom threshold', () => {
    expect(rowCountProblems(counts(100), counts(100, { routes: 95 }), 0.01)).toHaveLength(1);
  });
});
