// PLAN 6.3 (SPEC-DETAILED "Privacy"): application logs record route, status,
// and timing only, never request bodies, query strings, coordinates, or address
// text, including when a request fails.

import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';

const SECRETS = ['Secret', 'Garden', 'Lane', '42.3512', '71.0601', '42.3734', '71.1189', 'q='];

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      done();
    },
  });
  return { lines, stream };
}

describe('log redaction', () => {
  it('logs route, status, and timing, and none of the request', async () => {
    const { lines, stream } = capture();
    const app = await buildApp({
      tilesDir: await tempDir(),
      logger: true,
      logStream: stream,
      // A planner that fails, so the error path is logged too.
      plan: async () => {
        throw new Error('planner exploded');
      },
      geocode: async () => [{ name: '12 Secret Lane, Boston', lon: -71.0601, lat: 42.3512 }],
    });
    try {
      const plan = await app.inject({
        method: 'POST',
        url: '/api/plan',
        payload: { from: { lon: -71.0601, lat: 42.3512 }, to: { lon: -71.1189, lat: 42.3734 } },
      });
      expect(plan.statusCode).toBe(500);
      const geo = await app.inject({
        method: 'POST',
        url: '/api/geocode',
        payload: { address: '12 Secret Lane, Boston' },
      });
      expect(geo.statusCode).toBe(200);
      // A route that does not exist, with a revealing query string.
      await app.inject({ url: '/api/places?q=Secret%20Garden&near=-71.0601,42.3512' });
      // Bad input echoes nothing either.
      await app.inject({
        method: 'POST',
        url: '/api/geocode',
        payload: { address: '12 Secret Lane', extra: 'Garden' },
      });
    } finally {
      await app.close();
    }

    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(4);
    for (const s of SECRETS) expect(text, `log contains ${s}`).not.toContain(s);
    const entries = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    // Requests are logged by route pattern, with status and timing.
    expect(
      entries.some((e) => (e['req'] as { route?: string } | undefined)?.route === '/api/plan'),
    ).toBe(true);
    const done = entries.filter((e) => e['msg'] === 'request completed');
    expect(done.length).toBe(4);
    for (const e of done) {
      expect(typeof e['responseTime']).toBe('number');
      expect(typeof (e['res'] as { statusCode?: unknown }).statusCode).toBe('number');
    }
    // The failure is logged by its message only.
    expect(entries.some((e) => e['msg'] === 'request failed')).toBe(true);
  });
});
