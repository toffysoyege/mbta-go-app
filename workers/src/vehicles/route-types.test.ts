import { describe, expect, it } from 'vitest';
import { routeTypeCoverage } from './route-types.js';

const types = new Map([
  ['Green-B', 0],
  ['Red', 1],
  ['1', 3],
  ['CR-Fitchburg', 2],
]);

describe('routeTypeCoverage', () => {
  it('counts vehicles per asked-for route type', () => {
    const r = routeTypeCoverage(['Red', 'Red', 'Green-B', '1'], types, [0, 1, 3]);
    expect([...r.counts]).toEqual([
      [0, 1],
      [1, 2],
      [3, 1],
    ]);
    expect(r.missing).toEqual([]);
    expect(r.unknownRoute).toBe(0);
    expect(r.unexpected).toBe(0);
  });

  it('lists a type that never arrived as missing', () => {
    const r = routeTypeCoverage(['Red', '1'], types, [0, 1, 3]);
    expect(r.missing).toEqual([0]);
  });

  it('keeps unknown routes and null routes apart from known ones', () => {
    const r = routeTypeCoverage(['Shuttle-New', null, 'Red'], types, [0, 1, 3]);
    expect(r.unknownRoute).toBe(2);
    expect(r.counts.get(1)).toBe(1);
  });

  it('flags a route type that was not asked for', () => {
    const r = routeTypeCoverage(['CR-Fitchburg', 'Red'], types, [1]);
    expect(r.unexpected).toBe(1);
    expect(r.missing).toEqual([]);
  });
});
