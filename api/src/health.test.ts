// PLAN 6.2: GET /api/health reports each service and the age of each feed.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RedisClient } from '../../workers/src/vehicles/redis-store.js';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';
import { geocoderStatusUrl } from './geocode.js';
import { ALERTS_CHECKED_KEY, checkHealth, feedAge, HEALTH_LIMITS } from './health.js';

const NOW = new Date('2026-11-28T15:00:00Z');
const ago = (s: number) => new Date(NOW.getTime() - s * 1000).toISOString();

/** A pool that answers the feed version, fails, or never answers. */
function pool(mode: 'ok' | 'down' | 'hang'): pg.Pool {
  return {
    query: () =>
      mode === 'ok'
        ? Promise.resolve({ rows: [{ v: 'Fall 2026' }] })
        : mode === 'down'
          ? Promise.reject(new Error('connect ECONNREFUSED'))
          : new Promise(() => undefined),
  } as unknown as pg.Pool;
}

/** A Redis client with the two feed times, or one whose commands fail. */
function redis(values: Record<string, string> | 'down'): RedisClient {
  const fail = () => Promise.reject(new Error('The client is closed'));
  return {
    ping: values === 'down' ? fail : () => Promise.resolve('PONG'),
    get: values === 'down' ? fail : (k: string) => Promise.resolve(values[k] ?? null),
  } as unknown as RedisClient;
}

describe('feedAge', () => {
  it('says live, stale, or unknown, never treating a missing time as fresh', () => {
    expect(feedAge(null, 90, NOW)).toEqual({ received_at: null, age_s: null, status: 'unknown' });
    expect(feedAge('not a time', 90, NOW).status).toBe('unknown');
    expect(feedAge(ago(10), 90, NOW)).toEqual({ received_at: ago(10), age_s: 10, status: 'live' });
    expect(feedAge(ago(90), 90, NOW).status).toBe('stale');
  });
});

describe('geocoderStatusUrl', () => {
  it('points at the status page, never a lookup, and is null without a geocoder', () => {
    expect(geocoderStatusUrl({})).toBeNull();
    expect(geocoderStatusUrl({ GEOCODER_URL: 'http://127.0.0.1:8082/' })).toBe(
      'http://127.0.0.1:8082/status',
    );
    expect(
      geocoderStatusUrl({ GEOCODER_URL: 'http://127.0.0.1:2322', GEOCODER_KIND: 'photon' }),
    ).toBe('http://127.0.0.1:2322/api?q=boston&limit=1');
    expect(() =>
      geocoderStatusUrl({ GEOCODER_URL: 'https://nominatim.openstreetmap.org' }),
    ).toThrow();
  });
});

describe('checkHealth', () => {
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    // /otp/actuators/health and /status answer 200; /broken answers 500.
    server = http.createServer((req, res) => {
      res.statusCode = req.url?.startsWith('/broken') ? 500 : 200;
      res.end('OK');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('reports every service up and both feeds live', async () => {
    const h = await checkHealth({
      db: pool('ok'),
      redis: redis({ 'live:vehicles:as_of': ago(5), [ALERTS_CHECKED_KEY]: ago(60) }),
      vehiclesAsOfKey: 'live:vehicles:as_of',
      otpUrl: base,
      geocoderStatusUrl: `${base}/status`,
      copiesLoaded: () => true,
      now: () => NOW,
    });
    expect(h).toEqual({
      checked_at: NOW.toISOString(),
      status: 'ok',
      services: { postgres: 'ok', redis: 'ok', otp: 'ok', geocoder: 'ok' },
      feeds: {
        vehicles: { received_at: ago(5), age_s: 5, status: 'live' },
        alerts: { received_at: ago(60), age_s: 60, status: 'live' },
      },
      gtfs: { feed_version: 'Fall 2026' },
      data_source: 'db',
    });
  });

  it('reports what is down, stale, or off, and whether copies answer for PostgreSQL', async () => {
    const h = await checkHealth({
      db: pool('down'),
      redis: redis({
        'live:vehicles:as_of': ago(HEALTH_LIMITS.vehiclesS + 1),
        [ALERTS_CHECKED_KEY]: ago(HEALTH_LIMITS.alertsS + 1),
      }),
      vehiclesAsOfKey: 'live:vehicles:as_of',
      otpUrl: `${base}/broken`,
      geocoderStatusUrl: null,
      copiesLoaded: () => true,
      now: () => NOW,
    });
    expect(h.status).toBe('degraded');
    expect(h.services).toEqual({ postgres: 'down', redis: 'ok', otp: 'down', geocoder: 'off' });
    expect(h.feeds.vehicles.status).toBe('stale');
    expect(h.feeds.alerts.status).toBe('stale');
    expect(h.data_source).toBe('memory');
    expect(h.gtfs.feed_version).toBeNull();
  });

  it('with Redis down the feed ages are unknown; with no copy PostgreSQL down means none', async () => {
    const h = await checkHealth({
      db: pool('down'),
      redis: redis('down'),
      otpUrl: 'http://127.0.0.1:1', // nothing listens
      geocoderStatusUrl: 'http://127.0.0.1:1/status',
      copiesLoaded: () => false,
      now: () => NOW,
    });
    expect(h.services).toEqual({ postgres: 'down', redis: 'down', otp: 'down', geocoder: 'down' });
    expect(h.feeds.vehicles.status).toBe('unknown');
    expect(h.feeds.alerts.status).toBe('unknown');
    expect(h.data_source).toBe('none');
  });

  it('a service that never answers counts as down after the timeout', async () => {
    const started = Date.now();
    const h = await checkHealth({
      db: pool('hang'),
      otpUrl: base,
      geocoderStatusUrl: null,
      timeoutMs: 200,
    });
    expect(h.services.postgres).toBe('down');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('GET /api/health answers 200 with no caching, even with nothing configured', async () => {
    const app = await buildApp({
      tilesDir: await tempDir(),
      otpUrl: base,
      geocode: null,
    });
    try {
      const res = await app.inject({ url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.json()).toMatchObject({
        services: { postgres: 'off', redis: 'off', otp: 'ok', geocoder: 'off' },
        feeds: { vehicles: { status: 'unknown' }, alerts: { status: 'unknown' } },
      });
    } finally {
      await app.close();
    }
  });
});
