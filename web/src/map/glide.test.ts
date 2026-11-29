import { describe, expect, it } from 'vitest';
import {
  DRAW_INTERVAL_MS,
  drawIntervalFor,
  FrameMeter,
  Glide,
  GLIDE,
  metersBetween,
  nextDrawDelay,
  type LonLat,
} from './glide';

const A: LonLat = [-71.062, 42.356];
// About 160 m east of A.
const B: LonLat = [-71.06, 42.356];

describe('Glide', () => {
  it('places a vehicle it has not seen before at once', () => {
    const g = new Glide();
    g.set('v', A, 0);
    expect(g.position('v', 0)).toEqual(A);
    expect(g.moving(0)).toBe(false);
  });

  it('glides from the drawn point to the new one instead of jumping', () => {
    const g = new Glide();
    g.set('v', A, 0);
    g.set('v', B, 1_000);
    expect(g.moving(1_000)).toBe(true);
    const mid = g.position('v', 1_000 + GLIDE.firstMs / 2);
    expect(mid?.[0]).toBeCloseTo((A[0] + B[0]) / 2, 6);
    expect(g.position('v', 1_000 + GLIDE.firstMs)).toEqual(B);
    expect(g.moving(1_000 + GLIDE.firstMs)).toBe(false);
  });

  it('glides as long as the gap between updates, within the limits', () => {
    const g = new Glide();
    g.set('v', A, 0);
    g.set('v', B, 0);
    // The next update comes 6 s after the last one: a 6 s glide.
    g.set('v', A, 6_000);
    expect(g.moving(6_000 + 5_900)).toBe(true);
    expect(g.moving(6_000 + 6_000)).toBe(false);
    // A 60 s gap is capped.
    g.set('v', B, 66_000);
    expect(g.moving(66_000 + GLIDE.maxMs)).toBe(false);
  });

  it('starts a new glide from where the vehicle is drawn, not from its old target', () => {
    const g = new Glide();
    g.set('v', A, 0);
    g.set('v', B, 0);
    const half = g.position('v', GLIDE.firstMs / 2) as LonLat;
    g.set('v', A, GLIDE.firstMs / 2);
    expect(g.position('v', GLIDE.firstMs / 2)).toEqual(half);
  });

  it('snaps a jump longer than the limit', () => {
    const g = new Glide();
    const far: LonLat = [-71.0, 42.4];
    expect(metersBetween(A, far)).toBeGreaterThan(GLIDE.snapM);
    g.set('v', A, 0);
    g.set('v', far, 1_000);
    expect(g.position('v', 1_000)).toEqual(far);
  });

  it('snaps every move when the rider asks for reduced motion', () => {
    const g = new Glide(() => true);
    g.set('v', A, 0);
    g.set('v', B, 1_000);
    expect(g.position('v', 1_000)).toEqual(B);
    expect(g.moving(1_000)).toBe(false);
  });

  it('ignores a repeat of the same point and forgets vehicles no longer drawn', () => {
    const g = new Glide();
    g.set('v', A, 0);
    g.set('v', B, 0);
    g.set('v', B, 500);
    expect(g.position('v', GLIDE.firstMs)).toEqual(B);
    g.keepOnly(new Set());
    expect(g.position('v', GLIDE.firstMs)).toBeNull();
  });
});

describe('redraw pacing', () => {
  it('waits out the interval since the last redraw', () => {
    expect(nextDrawDelay(1_000, 1_000)).toBe(DRAW_INTERVAL_MS);
    expect(nextDrawDelay(1_000, 1_040)).toBe(DRAW_INTERVAL_MS - 40);
    expect(nextDrawDelay(1_000, 1_000 + DRAW_INTERVAL_MS)).toBe(0);
    expect(nextDrawDelay(1_000, 1_000, 2_500)).toBe(2_500);
  });

  it('redraws less often when map frames are slow (no GPU)', () => {
    expect(drawIntervalFor(null)).toBe(DRAW_INTERVAL_MS);
    expect(drawIntervalFor(8)).toBe(DRAW_INTERVAL_MS);
    expect(drawIntervalFor(80)).toBe(1_000);
    // Software rendering measured ~180 ms a frame: the page must stay responsive.
    expect(drawIntervalFor(180)).toBe(2_500);
  });

  it('measures frame cost from back-to-back frames, ignoring idle gaps', () => {
    const m = new FrameMeter();
    expect(m.medianMs()).toBeNull();
    let t = 0;
    for (let i = 0; i < 10; i++) m.frame((t += 180));
    m.frame((t += 30_000)); // idle: not a frame cost
    m.frame((t += 180));
    expect(m.medianMs()).toBe(180);
  });
});
