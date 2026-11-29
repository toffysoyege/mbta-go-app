// PLAN 6.1d-2: place and station search, and place pages, from the in-memory
// copy once PostgreSQL is gone, ranked as the PostgreSQL search ranks.

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { minimalFeed, tempDir, writeGtfsZip } from '../../workers/src/gtfs/fixtures.js';
import { importGtfs } from '../../workers/src/gtfs/import.js';
import { loadPlaces } from '../../workers/src/places/load.js';
import type { OsmFeature } from '../../workers/src/places/osm-places.js';
import { buildApp } from './app.js';
import type { WalkFn } from './otp-walk.js';
import {
  distanceM,
  loadPlacesSnapshot,
  PlacesCopy,
  similarity,
  trigrams,
} from './places-memory.js';

const point = (lon: number, lat: number) => ({ type: 'Point', coordinates: [lon, lat] });
const features: OsmFeature[] = [
  { ref: 'node/1', name: 'Boston Common', category: 'park', geometry: point(-71.0655, 42.355) },
  {
    ref: 'node/2',
    name: 'Harvard Square',
    category: 'attraction',
    geometry: point(-71.1189, 42.3734),
  },
  {
    ref: 'node/3',
    name: 'Harvard Yard',
    category: 'university',
    geometry: point(-71.1167, 42.3745),
  },
  {
    ref: 'node/4',
    name: 'Museum of Fine Arts',
    category: 'museum',
    geometry: point(-71.0942, 42.3394),
  },
  {
    ref: 'node/5',
    name: 'Jamaica Plain',
    category: 'neighborhood',
    geometry: point(-71.1145, 42.3097),
  },
  { ref: 'node/6', name: '50% Off Books', category: 'venue', geometry: point(-71.06, 42.35) },
  {
    ref: 'node/7',
    name: 'Parkman Bandstand',
    category: 'attraction',
    geometry: point(-71.0654, 42.3548),
  },
  { ref: 'node/8', name: 'Café Pamplona', category: 'venue', geometry: point(-71.1153, 42.3727) },
];

const QUERIES = [
  'q=harv',
  'q=harvard',
  'q=park',
  'q=common',
  'q=fine arts',
  'q=jamaca plain',
  'q=50%25',
  'q=%25',
  'q=caf%C3%A9',
  'q=boston common',
  'category=park,museum,university',
  'category=attraction&near=-71.1189,42.3734',
  'q=harvard&limit=2',
  'q=harvard&near=-71.0655,42.355',
];

type Result = { kind: string; id: string; name: string; category: string; distance_m: number };

describe('pg_trgm in JavaScript', () => {
  it('cuts words into padded trigrams as pg_trgm does', () => {
    expect([...trigrams('Cat')].sort()).toEqual(['  c', ' ca', 'at ', 'cat']);
    expect(trigrams('%').size).toBe(0);
  });
});

describe('places from memory (6.1d-2)', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await importGtfs(db.client, await writeGtfsZip(minimalFeed));
    await loadPlaces(db.client, features, { name: 'openstreetmap', updatedAt: null });
  });
  afterAll(async () => {
    await db?.drop();
  });

  it('measures distance as PostGIS does, within half a meter', async () => {
    const pairs = [
      [-71.0624, 42.3564, -71.119, 42.3734], // Park Street to Harvard
      [-71.0624, 42.3564, -71.0, 42.2], // to Quincy, farther
      [-71.0655, 42.355, -71.0654, 42.3548], // a few meters
    ] as const;
    for (const [lon1, lat1, lon2, lat2] of pairs) {
      const res = await db.client.query<{ d: number }>(
        `SELECT ST_Distance(ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
                            ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)::float8 AS d`,
        [lon1, lat1, lon2, lat2],
      );
      const want = res.rows[0]?.d ?? NaN;
      const got = distanceM({ lon: lon1, lat: lat1 }, { lon: lon2, lat: lat2 });
      expect(Math.abs(got - want)).toBeLessThanOrEqual(0.5);
    }
  });

  it("gives the same similarity as PostgreSQL's pg_trgm", async () => {
    const pairs = [
      ['jamaica plain', 'jamaca plain'],
      ['harvard square', 'harv'],
      ['museum of fine arts', 'fine arts'],
      ['café pamplona', 'cafe'],
      ['50% off books', '50%'],
      ['park street', 'parkstreet'],
      ['a', 'a'],
      ['%', '%'],
    ];
    for (const [a = '', b = ''] of pairs) {
      const res = await db.client.query<{ s: number }>('SELECT similarity($1, $2)::float8 AS s', [
        a,
        b,
      ]);
      expect(similarity(a, b), `${a} / ${b}`).toBeCloseTo(res.rows[0]?.s ?? NaN, 5);
    }
  });

  it('answers every search as PostgreSQL does, then from memory once PostgreSQL is gone', async () => {
    const pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    const walk: WalkFn = async () => ({ status: 'unknown', reason: 'OTP is unreachable' });
    const app = await buildApp({
      tilesDir: await tempDir(),
      db: pool,
      walk,
      geocode: null,
      warm: true,
    });
    try {
      const fromDb = new Map<string, Result[]>();
      for (const qs of QUERIES) {
        const res = await app.inject({ url: `/api/places?${qs}` });
        expect(res.statusCode, qs).toBe(200);
        expect(res.headers['x-data-source']).toBeUndefined();
        fromDb.set(qs, res.json<{ results: Result[] }>().results);
      }
      const page = await app.inject({ url: '/api/places/osm-node-2' });
      expect(page.statusCode).toBe(200);

      await pool.end(); // every query fails from here on

      for (const qs of QUERIES) {
        const res = await app.inject({ url: `/api/places?${qs}` });
        expect(res.statusCode, qs).toBe(200);
        expect(res.headers['x-data-source'], qs).toBe('memory');
        const mem = res.json<{ results: Result[] }>().results;
        const want = fromDb.get(qs) ?? [];
        expect(
          mem.map((r) => [r.kind, r.id, r.name, r.category]),
          qs,
        ).toEqual(want.map((r) => [r.kind, r.id, r.name, r.category]));
        mem.forEach((r, i) => {
          const d = want[i]?.distance_m ?? NaN;
          expect(Math.abs(r.distance_m - d), `${qs} ${r.name}`).toBeLessThanOrEqual(1);
        });
      }

      // The place page from memory: same place, same nearest station and lines.
      const memPage = await app.inject({ url: '/api/places/osm-node-2' });
      expect(memPage.statusCode).toBe(200);
      expect(memPage.headers['x-data-source']).toBe('memory');
      const a = page.json<Record<string, Record<string, unknown>>>();
      const b = memPage.json<Record<string, Record<string, unknown>>>();
      expect(b['feed_version']).toEqual(a['feed_version']);
      expect(b['place']).toEqual(a['place']);
      expect(b['nearest_station']?.['stop_id']).toBe('place-harsq');
      expect(b['nearest_station']?.['routes']).toEqual(a['nearest_station']?.['routes']);
      expect(b['nearest_station']?.['walk']).toEqual({
        status: 'unknown',
        reason: 'OTP is unreachable',
      });

      expect((await app.inject({ url: '/api/places/osm-node-0' })).statusCode).toBe(404);
      // Bad input is still bad input.
      expect((await app.inject({ url: '/api/places?category=casino' })).statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('keeps the last good copy when a refresh fails, and has none without a first load', async () => {
    const pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 1 });
    const copy = new PlacesCopy(pool, 60_000);
    expect(copy.get()).toBeNull();
    expect(await copy.refresh()).toBe(true);
    const first = copy.get();
    expect(first?.places.length).toBe(8);
    expect(first?.stations.some((s) => s.stop_id === 'place-harsq' && s.rapid_transit)).toBe(true);
    await pool.end();
    expect(await copy.refresh()).toBe(false);
    expect(copy.get()).toBe(first);

    const deadPool = new pg.Pool({ ...dbSettings(), database: db.name, max: 1 });
    await deadPool.end();
    await expect(loadPlacesSnapshot(deadPool)).rejects.toThrow();
    const empty = new PlacesCopy(deadPool);
    expect(await empty.refresh()).toBe(false);
    expect(empty.get()).toBeNull();
  });

  it('without a copy (PostgreSQL down at startup, 6.1e), search is limited, not an empty list', async () => {
    const pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 1 });
    await pool.end();
    const app = await buildApp({ tilesDir: await tempDir(), db: pool, geocode: null, warm: true });
    try {
      for (const url of [
        '/api/places?q=harvard',
        '/api/places?category=park',
        '/api/places/osm-node-2',
      ]) {
        const res = await app.inject({ url });
        expect(res.statusCode, url).toBe(503);
        expect(res.headers['x-data-source'], url).toBe('none');
        expect(res.json(), url).toEqual({
          error: 'Search is limited to addresses and map pins. Fares unavailable',
        });
      }
      // Bad input is still bad input.
      expect((await app.inject({ url: '/api/places?category=casino' })).statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
