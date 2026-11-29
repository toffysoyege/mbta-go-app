// PLAN 2.4: which route patterns and stations the map draws.

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { minimalFeed, tempDir, withFile, writeGtfsZip } from '../../workers/src/gtfs/fixtures.js';
import { importGtfs } from '../../workers/src/gtfs/import.js';
import { buildApp } from './app.js';

// Red: two canonical branches and one pattern marked not canonical.
// Bus 1: no canonical information (0, as in the MBTA feed); one typical
// pattern and one atypical. Bus 2: canonical unknown and typicality unknown.
const lines = (rows: string[]) => rows.join('\n') + '\n';
const feed = withFile(
  withFile(
    withFile(
      withFile(
        withFile(
          withFile(
            minimalFeed,
            'routes.txt',
            lines([
              'route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color,route_sort_order',
              'Red,1,,Red Line,1,DA291C,FFFFFF,10010',
              '1,1,1,Harvard Square - Nubian Station,3,FFC72C,000000,50010',
              '2,1,2,Nowhere,3,FFC72C,000000,50020',
            ]),
          ),
          'route_patterns.txt',
          lines([
            'route_pattern_id,route_id,direction_id,route_pattern_name,route_pattern_typicality,representative_trip_id,canonical_route_pattern',
            'Red-1-0,Red,0,Alewife - Ashmont,1,T1,1',
            'Red-3-0,Red,0,Alewife - Braintree,1,T2,1',
            'Red-9-0,Red,0,Alewife - JFK/UMass,4,T3,2',
            '1-_-0,1,0,Harvard - Nubian,1,B1,0',
            '1-X-0,1,0,Harvard - Garage,3,B2,0',
            '2-_-0,2,0,Nowhere,,B3,',
          ]),
        ),
        'trips.txt',
        lines([
          'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id,route_pattern_id',
          'Red,WK,T1,Ashmont,0,S1,Red-1-0',
          'Red,WK,T2,Braintree,0,S1,Red-3-0',
          'Red,WK,T3,JFK,0,S1,Red-9-0',
          '1,WK,B1,Nubian,0,S1,1-_-0',
          '1,WK,B2,Garage,0,S1,1-X-0',
          '2,WK,B3,Nowhere,0,S1,2-_-0',
        ]),
      ),
      'stop_times.txt',
      lines([
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        ...['T1', 'T2', 'T3', 'B1', 'B2', 'B3'].flatMap((t) => [
          `${t},08:00:00,08:00:00,70068,1`,
          `${t},08:09:00,08:09:00,70075,2`,
        ]),
      ]),
    ),
    'shapes.txt',
    minimalFeed['shapes.txt'] ?? '',
  ),
  'feed_info.txt',
  minimalFeed['feed_info.txt'] ?? '',
);

describe('map layers (2.4)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await importGtfs(db.client, await writeGtfsZip(feed));
    pool = new pg.Pool({ ...dbSettings(), database: db.name, max: 2 });
    app = await buildApp({ tilesDir: await tempDir(), db: pool });
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  const features = async (url: string) => {
    const res = await app.inject({ url });
    expect(res.statusCode).toBe(200);
    return res.json<{ features: { id: string; properties: Record<string, unknown> }[] }>().features;
  };

  it("draws the Red Line's two canonical branches and the bus's typical pattern only", async () => {
    const drawn = await features('/api/map/lines');
    expect(drawn.map((f) => [f.id, f.properties['drawn_because']])).toEqual([
      ['Red-1-0', 'canonical'],
      ['Red-3-0', 'canonical'],
      ['1-_-0', 'typical'],
    ]);
    expect(drawn[0]?.properties).toMatchObject({
      route_id: 'Red',
      route_type: 1,
      route_color: 'DA291C',
      route_pattern_name: 'Alewife - Ashmont',
    });
    // Bus lines carry their number, for the labels along the line.
    expect(drawn[2]?.properties).toMatchObject({
      route_id: '1',
      route_type: 3,
      route_short_name: '1',
    });
  });

  it('never draws a pattern marked not canonical, an atypical one, or one with no information', async () => {
    const ids = (await features('/api/map/lines')).map((f) => f.id);
    expect(ids).not.toContain('Red-9-0'); // canonical = false
    expect(ids).not.toContain('1-X-0'); // canonical unknown, typicality 3
    expect(ids).not.toContain('2-_-0'); // canonical and typicality both unknown
  });

  it('filters lines by route type', async () => {
    expect((await features('/api/map/lines?type=1')).map((f) => f.id)).toEqual([
      'Red-1-0',
      'Red-3-0',
    ]);
    expect((await features('/api/map/lines?type=3')).map((f) => f.id)).toEqual(['1-_-0']);
  });

  it('draws parent stations on subway patterns, with the lines that serve them', async () => {
    const stations = await features('/api/map/stations');
    expect(stations.map((f) => f.id)).toEqual(['place-harsq', 'place-pktrm']);
    expect(stations[1]?.properties).toMatchObject({
      stop_name: 'Park Street',
      routes: [{ route_id: 'Red', route_color: 'DA291C', route_sort_order: 10010 }],
    });
  });

  it('records the typicality the importer loaded', async () => {
    const res = await db.client.query(
      `SELECT route_pattern_id, route_pattern_typicality FROM gtfs.route_patterns ORDER BY route_pattern_id COLLATE "C"`,
    );
    expect(res.rows).toEqual([
      { route_pattern_id: '1-X-0', route_pattern_typicality: 3 },
      { route_pattern_id: '1-_-0', route_pattern_typicality: 1 },
      { route_pattern_id: '2-_-0', route_pattern_typicality: null },
      { route_pattern_id: 'Red-1-0', route_pattern_typicality: 1 },
      { route_pattern_id: 'Red-3-0', route_pattern_typicality: 1 },
      { route_pattern_id: 'Red-9-0', route_pattern_typicality: 4 },
    ]);
  });
});
