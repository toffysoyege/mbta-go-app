// The failure checks themselves (PLAN 6.1): they pass on an app that behaves
// as the failure table says and fail, with a reason, on one that does not.

import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import {
  GEOCODER_DOWN_CHECKS,
  MBTA_DOWN_CHECKS,
  OTP_DOWN_CHECKS,
  runChecks,
} from './failure-checks.js';

/** A stand-in API with OTP down; `broken` makes one answer wrong. */
function fakeApi(broken?: 'plan' | 'walk' | 'places'): FastifyInstance {
  const app = Fastify();
  app.post('/api/plan', async (_req, reply) =>
    broken === 'plan'
      ? { options: [] }
      : reply.code(503).send({ error: 'Trip planning is temporarily unavailable' }),
  );
  app.get('/api/places', async () => ({
    results: broken === 'places' ? [] : [{ kind: 'place', id: 'osm-1', name: 'Boston Common' }],
  }));
  app.get('/api/places/:id', async () => ({
    place: { place_id: 'osm-1' },
    nearest_station: {
      walk:
        broken === 'walk'
          ? { status: 'otp', duration_s: 60 }
          : { status: 'unknown', reason: 'OTP down' },
    },
  }));
  app.get('/api/map/lines', async () => ({ features: [{}] }));
  app.get('/api/map/stations', async () => ({ features: [{}] }));
  app.get('/api/trips/:id/predictions', async () => ({ status: 'pending' }));
  return app;
}

/** A stand-in API with OTP up, no geocoder, and no live feeds; `live` claims a live time. */
function upApi(live = false): FastifyInstance {
  const app = Fastify();
  app.post('/api/geocode', async (_req, reply) =>
    reply
      .code(503)
      .send({ error: 'Address search unavailable. Pick a place, station, or drop a pin' }),
  );
  app.post('/api/plan', async () => ({
    options: [
      {
        factors: { confidence: live ? 'live' : 'scheduled' },
        itinerary: { legs: [{ transit: true, time_source: live ? 'live' : 'scheduled' }] },
      },
    ],
  }));
  app.get('/api/places', async () => ({ results: [{ kind: 'place', id: 'osm-1' }] }));
  return app;
}

describe('geocoder and MBTA-feed checks', () => {
  it('pass when addresses are refused with the message and plans are Scheduled', async () => {
    expect((await runChecks(upApi(), GEOCODER_DOWN_CHECKS)).filter((r) => !r.ok)).toEqual([]);
    expect((await runChecks(upApi(), MBTA_DOWN_CHECKS)).filter((r) => !r.ok)).toEqual([]);
  });

  it('fail when a plan claims live times with the feeds down', async () => {
    const bad = (await runChecks(upApi(true), MBTA_DOWN_CHECKS)).filter((r) => !r.ok);
    expect(bad[0]?.detail).toBe('1 options claim live times');
  });
});

describe('OTP down checks', () => {
  it('all pass when the API behaves as the failure table says', async () => {
    const results = await runChecks(fakeApi(), OTP_DOWN_CHECKS);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results).toHaveLength(5);
  });

  it.each([
    ['plan', 'New trip plans', 'HTTP 200'],
    ['walk', 'A place page', 'walk was'],
    ['places', 'Place search', 'no results'],
  ] as const)('fails with a reason when %s is wrong', async (broken, name, reason) => {
    const results = await runChecks(fakeApi(broken), OTP_DOWN_CHECKS);
    const bad = results.filter((r) => !r.ok);
    expect(bad.some((r) => r.name.startsWith(name) && r.detail.includes(reason))).toBe(true);
  });
});
