import { describe, expect, it } from 'vitest';
import { HEALTHY_RUN_MS, nextFailureCount, prefixLines, restartDelayMs } from './supervise.js';

describe('make dev supervisor', () => {
  it('restarts after 2 s, doubling up to 30 s', () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(restartDelayMs)).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });

  it('starts the pauses over after a healthy run', () => {
    expect(nextFailureCount(4, HEALTHY_RUN_MS)).toBe(1);
    expect(nextFailureCount(4, 5_000)).toBe(5);
    expect(nextFailureCount(0, 1_000)).toBe(1);
  });

  it('prefixes whole lines and carries a partial one', () => {
    const a = prefixLines('api', 'one\ntw', '');
    expect(a).toEqual({ lines: ['[api] one'], carry: 'tw' });
    expect(prefixLines('api', 'o\n', a.carry)).toEqual({ lines: ['[api] two'], carry: '' });
  });
});
