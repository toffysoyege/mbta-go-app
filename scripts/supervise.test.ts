import { describe, expect, it } from 'vitest';
import {
  HEALTHY_RUN_MS,
  devProcs,
  nextFailureCount,
  prefixLines,
  restartDelayMs,
} from './supervise.js';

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

describe('make dev and make lite processes', () => {
  it('make dev: the API, the web dev server, and four workers through npx and npm', () => {
    const procs = devProcs({ workers: true, lite: false });
    expect(procs.map((p) => p.name)).toEqual([
      'api',
      'web',
      'vehicles',
      'alerts',
      'predictions',
      'bikes',
    ]);
    expect(procs[0]?.cmd).toEqual(['npx', 'tsx', 'api/src/server.ts']);
    expect(procs[1]?.cmd).toEqual(['npm', 'run', 'dev', '-w', 'web']);
  });

  it('make lite: the same processes, node directly, and vite preview of the built app', () => {
    const procs = devProcs({ workers: true, lite: true, viteBin: '/x/vite.js' });
    expect(procs.map((p) => p.name)).toEqual([
      'api',
      'web',
      'vehicles',
      'alerts',
      'predictions',
      'bikes',
    ]);
    expect(procs.every((p) => p.cmd[0] === 'node')).toBe(true);
    expect(procs[0]?.cmd).toEqual(['node', '--import', 'tsx', 'api/src/server.ts']);
    expect(procs[1]?.cmd).toEqual([
      'node',
      '/x/vite.js',
      'preview',
      '--config',
      'web/vite.config.ts',
    ]);
  });

  it('--no-workers leaves only the API and the web server', () => {
    expect(devProcs({ workers: false, lite: true }).map((p) => p.name)).toEqual(['api', 'web']);
  });
});
