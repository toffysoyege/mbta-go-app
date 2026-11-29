import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { minimalFeed, withFile, writeGtfsZip } from './fixtures.js';
import { canonicalFlag, countRows, loadStaging, typicality } from './staging.js';

describe('canonicalFlag', () => {
  it('maps MBTA values without turning "no information" into false', () => {
    expect(canonicalFlag('1')).toBe(true);
    expect(canonicalFlag('2')).toBe(false);
    expect(canonicalFlag('0')).toBeNull();
    expect(canonicalFlag(null)).toBeNull();
  });
});

describe('typicality', () => {
  it('keeps 1 to 5, reads 0 or blank as unknown, and rejects anything else', () => {
    expect([1, 2, 3, 4, 5].map((v) => typicality(v))).toEqual([1, 2, 3, 4, 5]);
    expect(typicality(0)).toBeNull();
    expect(typicality(null)).toBeNull();
    expect(() => typicality(6)).toThrow(/route_pattern_typicality 6 is not 0 to 5/);
    expect(() => typicality(-1)).toThrow(/not 0 to 5/);
  });
});

describe('loadStaging', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  // Platforms listed before their stations, shape points out of order, and a
  // pattern with no canonical information: the loader must cope with all three.
  const feed = withFile(
    withFile(
      withFile(
        minimalFeed,
        'stops.txt',
        'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code,wheelchair_boarding\n' +
          '70075,Park Street,42.35639,-71.0624,,place-pktrm,,\n' +
          '70068,Harvard,42.373362,-71.118956,0,place-harsq,1,1\n' +
          'place-pktrm,Park Street,42.35639,-71.0624,1,,,1\n' +
          'place-harsq,Harvard,42.373362,-71.118956,1,,,1\n',
      ),
      'shapes.txt',
      'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nS1,42.35639,-71.0624,2\nS1,42.373362,-71.118956,1\n',
    ),
    'route_patterns.txt',
    'route_pattern_id,route_id,direction_id,route_pattern_name,representative_trip_id,canonical_route_pattern\nRed-1-0,Red,0,Alewife - Ashmont,T1,0\n',
  );

  it('loads every table and returns row counts', async () => {
    const counts = await loadStaging(db.client, await writeGtfsZip(feed));
    expect(counts).toEqual({
      routes: 1,
      route_patterns: 1,
      trips: 1,
      stops: 4,
      shapes: 1,
      route_pattern_stops: 2,
    });
  });

  it('keeps unknown values null and applies GTFS defaults only where GTFS defines them', async () => {
    const stop = await db.client.query(
      `SELECT stop_parent_station, stop_location_type, stop_wheelchair_boarding, stop_platform_code
         FROM gtfs_staging.stops WHERE stop_id = '70075'`,
    );
    expect(stop.rows[0]).toEqual({
      stop_parent_station: 'place-pktrm',
      stop_location_type: 0,
      stop_wheelchair_boarding: null,
      stop_platform_code: null,
    });
    const pattern = await db.client.query(
      `SELECT route_pattern_canonical, route_pattern_typicality FROM gtfs_staging.route_patterns`,
    );
    // The fixture has no route_pattern_typicality column at all: unknown, not typical.
    expect(pattern.rows[0]).toEqual({
      route_pattern_canonical: null,
      route_pattern_typicality: null,
    });
  });

  it('builds shapes in shape_pt_sequence order and stops as points', async () => {
    const shape = await db.client.query<{ wkt: string }>(
      `SELECT ST_AsText(shape_geom) AS wkt FROM gtfs_staging.shapes WHERE shape_id = 'S1'`,
    );
    expect(shape.rows[0]?.wkt).toBe('LINESTRING(-71.118956 42.373362,-71.0624 42.35639)');
    const stop = await db.client.query<{ wkt: string }>(
      `SELECT ST_AsText(stop_geom) AS wkt FROM gtfs_staging.stops WHERE stop_id = 'place-pktrm'`,
    );
    expect(stop.rows[0]?.wkt).toBe('POINT(-71.0624 42.35639)');
  });

  it('leaves the previous staging load and the active schema alone when a feed is broken', async () => {
    const broken = withFile(
      feed,
      'trips.txt',
      'route_id,service_id,trip_id,shape_id,route_pattern_id\nNoSuchRoute,WK,T1,S1,Red-1-0\n',
    );
    await expect(loadStaging(db.client, await writeGtfsZip(broken))).rejects.toThrow(/foreign key/);
    expect(await countRows(db.client, 'gtfs_staging')).toEqual({
      routes: 1,
      route_patterns: 1,
      trips: 1,
      stops: 4,
      shapes: 1,
      route_pattern_stops: 2,
    });
    expect(await countRows(db.client, 'gtfs')).toEqual({
      routes: 0,
      route_patterns: 0,
      trips: 0,
      stops: 0,
      shapes: 0,
      route_pattern_stops: 0,
    });
  });

  it('rejects a representative trip that does not exist', async () => {
    const broken = withFile(
      feed,
      'route_patterns.txt',
      'route_pattern_id,route_id,direction_id,representative_trip_id,canonical_route_pattern\nRed-1-0,Red,0,Missing,1\n',
    );
    await expect(loadStaging(db.client, await writeGtfsZip(broken))).rejects.toThrow(
      /1 representative trips have no stop times \(first: Missing\)/,
    );
  });

  it('derives pattern stops from the representative trip only, in stop_sequence order', async () => {
    const twoTrips = withFile(
      withFile(
        feed,
        'trips.txt',
        'route_id,service_id,trip_id,shape_id,route_pattern_id\nRed,WK,T1,S1,Red-1-0\nRed,WK,T2,S1,Red-1-0\n',
      ),
      'stop_times.txt',
      'trip_id,stop_id,stop_sequence\n' +
        // T1 rows out of order, with GTFS-style gaps in stop_sequence.
        'T1,70075,20\nT2,70075,1\nT1,70068,10\nT2,70068,2\n',
    );
    await loadStaging(db.client, await writeGtfsZip(twoTrips));
    const rows = await db.client.query(
      `SELECT route_pattern_id, route_pattern_stop_sequence, stop_id
         FROM gtfs_staging.route_pattern_stops ORDER BY route_pattern_stop_sequence`,
    );
    expect(rows.rows).toEqual([
      { route_pattern_id: 'Red-1-0', route_pattern_stop_sequence: 10, stop_id: '70068' },
      { route_pattern_id: 'Red-1-0', route_pattern_stop_sequence: 20, stop_id: '70075' },
    ]);
  });

  it('rejects a representative trip that repeats a stop_sequence', async () => {
    const broken = withFile(
      feed,
      'stop_times.txt',
      'trip_id,stop_id,stop_sequence\nT1,70068,1\nT1,70075,1\n',
    );
    await expect(loadStaging(db.client, await writeGtfsZip(broken))).rejects.toThrow(
      /repeats stop_sequence 1/,
    );
  });

  it('rejects pattern stops that point at a missing stop', async () => {
    const broken = withFile(
      feed,
      'stop_times.txt',
      'trip_id,stop_id,stop_sequence\nT1,70068,1\nT1,no-such-stop,2\n',
    );
    await expect(loadStaging(db.client, await writeGtfsZip(broken))).rejects.toThrow(/foreign key/);
  });

  it('rejects a stop whose parent station is missing', async () => {
    const broken = withFile(
      feed,
      'stops.txt',
      'stop_id,stop_name,stop_lat,stop_lon,parent_station\n70068,Harvard,42.37,-71.11,place-nowhere\n',
    );
    await expect(loadStaging(db.client, await writeGtfsZip(broken))).rejects.toThrow(
      /parent_station that does not exist/,
    );
  });

  it('refuses to load straight into the active schema', async () => {
    await expect(loadStaging(db.client, await writeGtfsZip(feed), 'gtfs')).rejects.toThrow(
      /refusing/,
    );
  });
});
