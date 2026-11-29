import Fastify from 'fastify';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import type { StoredBikeStatus } from '../../workers/src/bikes/store.js';
import { activeAt, infoRoutes } from './info-routes.js';

const now = Date.now();
const iso = (ms: number) => new Date(now + ms).toISOString();

// A stand-in pool: the alerts table and the stop-to-parent lookup.
const fakeDb = {
  query: async (sql: string) => {
    if (sql.includes('FROM alerts'))
      return {
        rows: [
          {
            alert_id: 'live',
            effect: 'DETOUR',
            severity: 7,
            header: 'Route 137 detoured',
            description: null,
            url: null,
            updated_at: iso(-60_000),
            received_at: iso(-30_000),
            active_periods: [{ start: iso(-3_600_000), end: iso(3_600_000) }],
            informed_entities: [
              { stop: '70075', route: 'Red', route_type: 1 },
              { stop: 'place-pktrm', route: 'Red' },
            ],
          },
          {
            alert_id: 'later',
            effect: 'SUSPENSION',
            severity: 7,
            header: 'Next weekend',
            description: null,
            url: null,
            updated_at: null,
            received_at: iso(0),
            active_periods: [{ start: iso(86_400_000), end: null }],
            informed_entities: [{ route: 'Orange' }],
          },
        ],
      };
    if (sql.includes('FROM gtfs.stops'))
      return {
        rows: [
          { stop_id: '70075', parent: 'place-pktrm' },
          { stop_id: 'place-pktrm', parent: 'place-pktrm' },
        ],
      };
    throw new Error(`unexpected query: ${sql}`);
  },
} as unknown as pg.Pool;

const station: StoredBikeStatus = {
  station_id: 'A',
  bikes: 4,
  ebikes: 1,
  docks: 9,
  is_installed: true,
  is_renting: true,
  is_returning: true,
  last_reported: iso(-60_000),
  name: 'Park St',
  lat: 42.35,
  lon: -71.06,
  received_at: iso(-30_000),
};

async function app(bikesEnabled: boolean) {
  const a = Fastify();
  await a.register(infoRoutes, {
    db: fakeDb,
    bikes: {
      enabled: bikesEnabled,
      latest: async () => ({ statuses: new Map([['A', station]]), checkedAt: iso(-30_000) }),
    },
  });
  return a;
}

describe('map information endpoints', () => {
  it('knows which alerts are active now', () => {
    const d = new Date(now);
    expect(activeAt([], d)).toBe(true);
    expect(activeAt([{ start: iso(-1000), end: null }], d)).toBe(true);
    expect(activeAt([{ start: iso(1000), end: null }], d)).toBe(false);
    expect(activeAt([{ start: null, end: iso(-1000) }], d)).toBe(false);
  });

  it('lists active alerts with their routes and the parent stations of their stops', async () => {
    const res = await (await app(false)).inject({ url: '/api/alerts' });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      alerts: { alert_id: string; routes: string[]; stations: string[] }[];
    }>();
    // The future suspension is not active yet.
    expect(body.alerts.map((a) => a.alert_id)).toEqual(['live']);
    expect(body.alerts[0]).toMatchObject({ routes: ['Red'], stations: ['place-pktrm'] });
  });

  it('serves Bluebikes docks with counts only when enabled', async () => {
    expect((await (await app(false)).inject({ url: '/api/bikes/stations' })).statusCode).toBe(404);
    const res = await (await app(true)).inject({ url: '/api/bikes/stations' });
    const body = res.json<{
      status: string;
      features: { geometry: { coordinates: number[] }; properties: Record<string, unknown> }[];
    }>();
    expect(body.status).toBe('ok');
    expect(body.features[0]?.geometry.coordinates).toEqual([-71.06, 42.35]);
    expect(body.features[0]?.properties).toMatchObject({ name: 'Park St', bikes: 4, docks: 9 });
  });
});
