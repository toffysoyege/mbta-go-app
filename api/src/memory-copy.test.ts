// PLAN 6.1d-1: what keeps working from memory when PostgreSQL goes down with
// the API running: plan fares and suspensions, and the map's lines and stations.

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { minimalFeed, tempDir, writeGtfsZip } from '../../workers/src/gtfs/fixtures.js';
import { importGtfs } from '../../workers/src/gtfs/import.js';
import { buildApp } from './app.js';
import { dbPlanContext } from './plan.js';

/** A stand-in pool that answers until `down` is set, then fails like a closed server. */
function fakePool() {
  const state = { down: false, queries: 0 };
  const pool = {
    async query(sql: string) {
      state.queries++;
      if (state.down) throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      if (sql.includes('route_fare_class')) {
        return {
          rows: [
            { route_id: 'Red', route_fare_class: 'Rapid Transit' },
            { route_id: '1', route_fare_class: 'Local Bus' },
          ],
        };
      }
      if (sql.includes('FROM alerts')) {
        return {
          rows: [
            {
              alert_id: 'a1',
              effect: 'SUSPENSION',
              header: 'No Red Line',
              active_periods: [],
              informed_entities: [{ route: 'Red' }],
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  return { state, pool: pool as unknown as pg.Pool };
}

describe('dbPlanContext in-memory copy', () => {
  it('loads fare classes once at warm-up and answers from memory with PostgreSQL down', async () => {
    const { state, pool } = fakePool();
    const ctx = dbPlanContext(pool);
    await ctx.warm?.();
    state.down = true;
    expect(await ctx.fareClasses(['Red', '1', 'Unknown-Route'])).toEqual(
      new Map([
        ['Red', 'Rapid Transit'],
        ['1', 'Local Bus'],
      ]),
    );
    // The last good suspension alerts are kept, never dropped to "none".
    expect((await ctx.suspensions()).map((a) => a.alert_id)).toEqual(['a1']);
    expect(await ctx.fareRules()).not.toBeNull();
  });

  it('refreshes fare classes after the cache time, keeping the copy if that fails', async () => {
    const { state, pool } = fakePool();
    const ctx = dbPlanContext(pool, 0); // always stale: every call tries PostgreSQL
    await ctx.warm?.();
    const before = state.queries;
    await ctx.fareClasses(['Red']);
    expect(state.queries).toBeGreaterThan(before);
    state.down = true;
    expect((await ctx.fareClasses(['Red'])).get('Red')).toBe('Rapid Transit');
  });

  it('marks a plan priced from the copy as from memory (6.1d-3), and not once PostgreSQL is back', async () => {
    const { state, pool } = fakePool();
    const ctx = dbPlanContext(pool);
    const app = await buildApp({
      tilesDir: await tempDir(),
      planContext: ctx,
      plan: async () => ({ itineraries: [], routing_errors: [] }),
      geocode: null,
      warm: true,
    });
    const payload = {
      from: { lon: -71.0624, lat: 42.35639 },
      to: { lon: -71.118956, lat: 42.373362 },
    };
    try {
      await app.ready();
      expect(ctx.dataSource?.()).toBe('db');
      const up = await app.inject({ method: 'POST', url: '/api/plan', payload });
      expect(up.statusCode).toBe(200);
      expect(up.headers['x-data-source']).toBeUndefined();
      state.down = true;
      const down = await app.inject({ method: 'POST', url: '/api/plan', payload });
      expect(down.statusCode).toBe(200);
      expect(down.headers['x-data-source']).toBe('memory');
      state.down = false;
      const back = await app.inject({ method: 'POST', url: '/api/plan', payload });
      expect(back.headers['x-data-source']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('marks a plan with PostgreSQL down since startup as from nowhere, fares unavailable (6.1e)', async () => {
    const { state, pool } = fakePool();
    state.down = true;
    const app = await buildApp({
      tilesDir: await tempDir(),
      planContext: dbPlanContext(pool),
      plan: async () => ({ itineraries: [], routing_errors: [] }),
      geocode: null,
      warm: true,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/plan',
        payload: {
          from: { lon: -71.0624, lat: 42.35639 },
          to: { lon: -71.118956, lat: 42.373362 },
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-data-source']).toBe('none');
      expect(res.json<{ fares_available: boolean }>().fares_available).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('knows nothing without a copy: fares unknown, routes without a class', async () => {
    const { state, pool } = fakePool();
    state.down = true;
    const ctx = dbPlanContext(pool);
    expect(await ctx.fareRules()).toBeNull();
    expect((await ctx.fareClasses(['Red'])).size).toBe(0);
  });
});

describe("the map's lines and stations from memory", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await importGtfs(db.client, await writeGtfsZip(minimalFeed));
  });
  afterAll(async () => {
    await db?.drop();
  });

  it('serves the startup copy, marked as from memory, once PostgreSQL is gone', async () => {
    const pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    const app = await buildApp({ tilesDir: await tempDir(), db: pool, geocode: null, warm: true });
    try {
      const live = await app.inject({ url: '/api/map/lines' });
      expect(live.headers['x-data-source']).toBeUndefined();
      await pool.end(); // every query fails from here on
      for (const url of ['/api/map/lines', '/api/map/stations']) {
        const res = await app.inject({ url });
        expect(res.statusCode).toBe(200);
        expect(res.headers['x-data-source']).toBe('memory');
      }
      expect((await app.inject({ url: '/api/map/lines' })).json()).toEqual(live.json());
      // A URL never answered before has no copy: an honest error, not an empty map.
      const none = await app.inject({ url: '/api/map/lines?type=3' });
      expect(none.statusCode).toBe(503);
      expect(none.headers['x-data-source']).toBe('none');
      // Bad input is still bad input.
      expect((await app.inject({ url: '/api/map/lines?type=x' })).statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
