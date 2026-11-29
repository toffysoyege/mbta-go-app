import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { minimalFeed, tempDir, withFile, writeGtfsZip } from './fixtures.js';
import { gtfsDate, IMPORT_LOCK_KEY, importGtfs } from './import.js';
import { countRows } from './staging.js';

interface ImportRow {
  gtfs_import_id: string;
  gtfs_import_feed_version: string | null;
  gtfs_import_status: string;
  gtfs_import_error: string | null;
}

const feedInfo = (version: string) =>
  'feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\n' +
  `MBTA,https://www.mbta.com,EN,20261101,20261231,${version}\n`;

const brokenTrips =
  'route_id,service_id,trip_id,shape_id,route_pattern_id\nNoSuchRoute,WK,T1,S1,Red-1-0\n';

describe('gtfsDate', () => {
  it('converts YYYYMMDD and refuses anything else', () => {
    expect(gtfsDate('20261101')).toBe('2026-11-01');
    expect(gtfsDate('2026-11-01')).toBeNull();
    expect(gtfsDate(null)).toBeNull();
  });
});

describe('importGtfs', () => {
  let db: TestDatabase;

  const imports = async () =>
    (
      await db.client.query<ImportRow>(
        `SELECT gtfs_import_id, gtfs_import_feed_version, gtfs_import_status, gtfs_import_error
           FROM gtfs_imports ORDER BY gtfs_import_id`,
      )
    ).rows;
  const active = async () => (await imports()).filter((r) => r.gtfs_import_status === 'active');
  const activeRoutes = async () =>
    (await db.client.query<{ route_id: string }>('SELECT route_id FROM gtfs.routes')).rows.map(
      (r) => r.route_id,
    );
  const schemaExists = async (name: string) =>
    ((await db.client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [name])).rowCount ??
      0) > 0;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('imports a feed into the active schema and records it as the active version', async () => {
    const zip = await writeGtfsZip(withFile(minimalFeed, 'feed_info.txt', feedInfo('v1')));
    const result = await importGtfs(db.client, zip);
    expect(result.feedVersion).toBe('v1');
    expect(result.counts.route_pattern_stops).toBe(2);
    expect(await countRows(db.client, 'gtfs')).toEqual(result.counts);
    const rows = await active();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.gtfs_import_feed_version).toBe('v1');
    expect(await schemaExists('gtfs_staging')).toBe(false);
    const dates = await db.client.query(
      `SELECT to_char(gtfs_import_start_date, 'YYYY-MM-DD') AS s,
              to_char(gtfs_import_end_date, 'YYYY-MM-DD') AS e
         FROM gtfs_imports WHERE gtfs_import_status = 'active'`,
    );
    expect(dates.rows[0]).toEqual({ s: '2026-11-01', e: '2026-12-31' });
  });

  it('leaves exactly one active version after importing twice', async () => {
    const zip = await writeGtfsZip(withFile(minimalFeed, 'feed_info.txt', feedInfo('v2')));
    await importGtfs(db.client, zip);
    const rows = await imports();
    expect(rows.map((r) => [r.gtfs_import_feed_version, r.gtfs_import_status])).toEqual([
      ['v1', 'superseded'],
      ['v2', 'active'],
    ]);
    expect(await activeRoutes()).toEqual(['Red']);
  });

  it('keeps the previous version active when a feed fails to load', async () => {
    const broken = withFile(
      withFile(minimalFeed, 'feed_info.txt', feedInfo('v3-broken')),
      'trips.txt',
      brokenTrips,
    );
    await expect(importGtfs(db.client, await writeGtfsZip(broken))).rejects.toThrow(/foreign key/);
    const rows = await active();
    expect(rows.map((r) => r.gtfs_import_feed_version)).toEqual(['v2']);
    expect(await activeRoutes()).toEqual(['Red']);
    expect(await countRows(db.client, 'gtfs')).toMatchObject({ trips: 1, route_pattern_stops: 2 });
    const failed = (await imports()).at(-1);
    expect(failed?.gtfs_import_status).toBe('failed');
    expect(failed?.gtfs_import_error).toMatch(/foreign key/);
    expect(await schemaExists('gtfs_staging')).toBe(false);
  });

  it('keeps the previous version active when the file is not a zip', async () => {
    const path = join(await tempDir(), 'MBTA_GTFS.zip');
    await writeFile(path, 'not a zip');
    await expect(importGtfs(db.client, path)).rejects.toThrow(/zip does not open/);
    expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v2']);
  });

  it('keeps the previous version active when a required file is missing', async () => {
    const zip = await writeGtfsZip(withFile(minimalFeed, 'stop_times.txt', null));
    await expect(importGtfs(db.client, zip)).rejects.toThrow(/missing file stop_times.txt/);
    expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v2']);
  });

  it('refuses to run while another import holds the lock', async () => {
    const other = await db.connect();
    await other.query('SELECT pg_advisory_lock($1)', [IMPORT_LOCK_KEY]);
    try {
      const zip = await writeGtfsZip(minimalFeed);
      await expect(importGtfs(db.client, zip)).rejects.toThrow(/already running/);
    } finally {
      await other.query('SELECT pg_advisory_unlock($1)', [IMPORT_LOCK_KEY]);
    }
    expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v2']);
  });

  it('marks a run that was interrupted mid-load as failed', async () => {
    await db.client.query(
      `INSERT INTO gtfs_imports (gtfs_import_feed_version, gtfs_import_status) VALUES ('crashed', 'loading')`,
    );
    await importGtfs(
      db.client,
      await writeGtfsZip(withFile(minimalFeed, 'feed_info.txt', feedInfo('v4'))),
    );
    const crashed = (await imports()).find((r) => r.gtfs_import_feed_version === 'crashed');
    expect(crashed?.gtfs_import_status).toBe('failed');
    expect(crashed?.gtfs_import_error).toBe('interrupted before finishing');
    expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v4']);
  });

  describe('row-count check against the active import (1.9)', () => {
    const extraStops =
      minimalFeed['stops.txt'] +
      'place-cntsq,Central,42.365486,-71.103802,1,,,1\n' +
      'place-knncl,Kendall/MIT,42.36249,-71.08617,1,,,1\n';

    it('passes an import whose tables grow or stay the same', async () => {
      const bigger = withFile(
        withFile(minimalFeed, 'feed_info.txt', feedInfo('v5')),
        'stops.txt',
        extraStops,
      );
      const result = await importGtfs(db.client, await writeGtfsZip(bigger));
      expect(result.counts.stops).toBe(6);
      expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v5']);
    });

    it('fails a drop of more than 20% and keeps the previous version active', async () => {
      const smaller = withFile(minimalFeed, 'feed_info.txt', feedInfo('v6-smaller'));
      await expect(importGtfs(db.client, await writeGtfsZip(smaller))).rejects.toThrow(
        /row-count check failed: stops dropped 33% from 6 to 4/,
      );
      expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v5']);
      expect(await countRows(db.client, 'gtfs')).toMatchObject({ stops: 6 });
      const failed = (await imports()).at(-1);
      expect(failed?.gtfs_import_feed_version).toBe('v6-smaller');
      expect(failed?.gtfs_import_status).toBe('failed');
      expect(failed?.gtfs_import_error).toMatch(/stops dropped 33%/);
      expect(await schemaExists('gtfs_staging')).toBe(false);
    });

    it('lets a looser threshold accept the same drop', async () => {
      const smaller = withFile(minimalFeed, 'feed_info.txt', feedInfo('v7-smaller'));
      await importGtfs(db.client, await writeGtfsZip(smaller), { maxRowDrop: 0.5 });
      expect((await active()).map((r) => r.gtfs_import_feed_version)).toEqual(['v7-smaller']);
    });
  });
});

describe('importGtfs row-count check on a first import (1.9)', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('passes with no previous version to compare against', async () => {
    // The active schema exists but is empty before the first import.
    expect(await countRows(db.client, 'gtfs')).toMatchObject({ stops: 0, trips: 0 });
    const result = await importGtfs(db.client, await writeGtfsZip(minimalFeed));
    expect(result.counts.stops).toBe(4);
  });
});
