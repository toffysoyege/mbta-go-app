// Done-when check for PLAN item 1.6, against the real MBTA feed.
// Needs data/gtfs/MBTA_GTFS.zip (run `make gtfs-check`); skipped, and shown as
// skipped, when the file is not there.

import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { HARVARD, PARK_STREET } from '../otp/check.js';
import { DRAWN_PATTERN_SQL } from '../../../api/src/static-routes.js';
import { insideBBox, MBTA_BBOX } from '../otp/clip.js';
import { loadStaging } from './staging.js';

const zipPath = 'data/gtfs/MBTA_GTFS.zip';
const haveFeed = existsSync(zipPath);

const trunk = [
  'Alewife',
  'Davis',
  'Porter',
  'Harvard',
  'Central',
  'Kendall/MIT',
  'Charles/MGH',
  'Park Street',
  'Downtown Crossing',
  'South Station',
  'Broadway',
  'Andrew',
  'JFK/UMass',
];
const ashmont = [...trunk, 'Savin Hill', 'Fields Corner', 'Shawmut', 'Ashmont'];
const braintree = [
  ...trunk,
  'North Quincy',
  'Wollaston',
  'Quincy Center',
  'Quincy Adams',
  'Braintree',
];

describe.skipIf(!haveFeed)(`Red Line canonical patterns in the real feed (${zipPath})`, () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    await loadStaging(db.client, zipPath);
  }, 180_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('returns Alewife–Ashmont and Alewife–Braintree, stations in order', async () => {
    const result = await db.client.query<{ name: string; stations: string[] }>(
      `SELECT rp.route_pattern_name AS name,
              array_agg(coalesce(parent.stop_name, s.stop_name)
                        ORDER BY rps.route_pattern_stop_sequence) AS stations
         FROM gtfs_staging.route_patterns rp
         JOIN gtfs_staging.route_pattern_stops rps USING (route_pattern_id)
         JOIN gtfs_staging.stops s USING (stop_id)
         LEFT JOIN gtfs_staging.stops parent ON parent.stop_id = s.stop_parent_station
        WHERE rp.route_id = 'Red'
          AND rp.route_pattern_canonical
          AND rp.route_pattern_direction_id = 0
        GROUP BY rp.route_pattern_name
        ORDER BY rp.route_pattern_name`,
    );
    expect(result.rows).toEqual([
      { name: 'Alewife - Ashmont', stations: ashmont },
      { name: 'Alewife - Braintree', stations: braintree },
    ]);
  });

  it('gives the opposite direction the same stations reversed', async () => {
    const result = await db.client.query<{ name: string; stations: string[] }>(
      `SELECT rp.route_pattern_name AS name,
              array_agg(coalesce(parent.stop_name, s.stop_name)
                        ORDER BY rps.route_pattern_stop_sequence) AS stations
         FROM gtfs_staging.route_patterns rp
         JOIN gtfs_staging.route_pattern_stops rps USING (route_pattern_id)
         JOIN gtfs_staging.stops s USING (stop_id)
         LEFT JOIN gtfs_staging.stops parent ON parent.stop_id = s.stop_parent_station
        WHERE rp.route_id = 'Red'
          AND rp.route_pattern_canonical
          AND rp.route_pattern_direction_id = 1
        GROUP BY rp.route_pattern_name
        ORDER BY rp.route_pattern_name`,
    );
    expect(result.rows).toEqual([
      { name: 'Ashmont - Alewife', stations: [...ashmont].reverse() },
      { name: 'Braintree - Alewife', stations: [...braintree].reverse() },
    ]);
  });

  it('matches the station coordinates the OTP check uses', async () => {
    for (const station of [PARK_STREET, HARVARD]) {
      const result = await db.client.query<{ lat: number; lon: number }>(
        `SELECT ST_Y(stop_geom::geometry) AS lat, ST_X(stop_geom::geometry) AS lon
           FROM gtfs_staging.stops WHERE stop_id = $1`,
        [station.stopId],
      );
      expect(result.rows[0]?.lat).toBeCloseTo(station.latitude, 6);
      expect(result.rows[0]?.lon).toBeCloseTo(station.longitude, 6);
    }
  });

  it('keeps every subway and non-shuttle bus stop inside the OTP clip box', async () => {
    // Route types 0 (light rail), 1 (subway), 3 (bus); rail-replacement
    // shuttles are left out on purpose (see MBTA_BBOX).
    const result = await db.client.query<{ stop_id: string; lat: number; lon: number }>(
      `SELECT DISTINCT s.stop_id, ST_Y(s.stop_geom::geometry) AS lat, ST_X(s.stop_geom::geometry) AS lon
         FROM gtfs_staging.route_pattern_stops rps
         JOIN gtfs_staging.route_patterns rp USING (route_pattern_id)
         JOIN gtfs_staging.routes r USING (route_id)
         JOIN gtfs_staging.stops s ON s.stop_id = rps.stop_id
        WHERE r.route_type IN (0, 1, 3) AND r.route_id NOT LIKE 'Shuttle%'`,
    );
    expect(result.rows.length).toBeGreaterThan(1000);
    const outside = result.rows.filter((r) => !insideBBox(MBTA_BBOX, r.lon, r.lat));
    expect(outside).toEqual([]);
  });

  // PLAN 2.4, against the real feed.
  const drawn = (where: string) =>
    db.client.query<{ route_id: string; name: string; because: string }>(
      `SELECT rp.route_id, rp.route_pattern_name AS name,
              CASE WHEN rp.route_pattern_canonical THEN 'canonical' ELSE 'typical' END AS because
         FROM gtfs_staging.route_patterns rp
         JOIN gtfs_staging.routes r USING (route_id)
        WHERE ${DRAWN_PATTERN_SQL} AND ${where}
        ORDER BY rp.route_pattern_name`,
    );

  it('draws exactly the two Red Line canonical branches in each direction', async () => {
    const red = await drawn(`rp.route_id = 'Red' AND rp.route_pattern_direction_id = 0`);
    expect(red.rows).toEqual([
      { route_id: 'Red', name: 'Alewife - Ashmont', because: 'canonical' },
      { route_id: 'Red', name: 'Alewife - Braintree', because: 'canonical' },
    ]);
  });

  it('draws every regular bus route from its typical patterns', async () => {
    const one = await drawn(`rp.route_id = '1'`);
    expect(one.rows.length).toBeGreaterThan(0);
    expect(new Set(one.rows.map((r) => r.because))).toEqual(new Set(['typical']));

    const missing = await db.client.query<{ route_id: string }>(
      `SELECT r.route_id FROM gtfs_staging.routes r
         JOIN gtfs_staging.route_patterns rp USING (route_id)
        WHERE r.route_type = 3 AND r.route_id NOT LIKE 'Shuttle%'
        GROUP BY r.route_id
       HAVING count(*) FILTER (WHERE ${DRAWN_PATTERN_SQL}) = 0`,
    );
    expect(missing.rows).toEqual([]);
  });
});
