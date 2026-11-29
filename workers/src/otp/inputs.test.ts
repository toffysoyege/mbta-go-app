import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { minimalFeed, tempDir, withFile, writeGtfsZip } from '../gtfs/fixtures.js';
import { importGtfs } from '../gtfs/import.js';
import { checkBuildConfig, gtfsMatchesActive, prepareOtpInputs } from './inputs.js';

describe('checkBuildConfig', () => {
  it('accepts the committed otp/config/build-config.json', async () => {
    expect(await checkBuildConfig('otp/config')).toEqual([]);
  });

  it('rejects a config that points at other files', async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, 'build-config.json'),
      JSON.stringify({ transitFeeds: [{ type: 'gtfs', source: 'other.zip' }], osm: [] }),
    );
    expect(await checkBuildConfig(dir)).toHaveLength(2);
  });
});

describe('prepareOtpInputs', () => {
  it('puts the OSM extract, GTFS zip, and configs in the output folder', async () => {
    const dir = await tempDir();
    const osmPath = join(dir, 'ma.osm.pbf');
    const gtfsPath = join(dir, 'MBTA_GTFS.zip');
    await writeFile(osmPath, 'osm bytes');
    await writeFile(gtfsPath, 'gtfs bytes');
    const outDir = join(dir, 'graph');

    const files = await prepareOtpInputs({ osmPath, gtfsPath, configDir: 'otp/config', outDir });
    expect(files.map((f) => f.name)).toEqual([
      'boston-mbta.osm.pbf',
      'build-config.json',
      'mbta-gtfs.zip',
      'otp-config.json',
      'router-config.json',
    ]);
    expect(await readFile(join(outDir, 'boston-mbta.osm.pbf'), 'utf8')).toBe('osm bytes');
    expect(await readFile(join(outDir, 'mbta-gtfs.zip'), 'utf8')).toBe('gtfs bytes');

    // Running again replaces the files instead of failing.
    await writeFile(osmPath, 'new osm');
    await prepareOtpInputs({ osmPath, gtfsPath, configDir: 'otp/config', outDir });
    expect(await readFile(join(outDir, 'boston-mbta.osm.pbf'), 'utf8')).toBe('new osm');
  });

  it('removes other OSM extracts so OTP builds from the clipped one only', async () => {
    const dir = await tempDir();
    const osmPath = join(dir, 'clip.osm.pbf');
    const gtfsPath = join(dir, 'MBTA_GTFS.zip');
    await writeFile(osmPath, 'clipped');
    await writeFile(gtfsPath, 'gtfs');
    const outDir = join(dir, 'graph');
    await mkdir(outDir);
    await writeFile(join(outDir, 'massachusetts-latest.osm.pbf'), 'statewide');

    const files = await prepareOtpInputs({ osmPath, gtfsPath, configDir: 'otp/config', outDir });
    expect(files.map((f) => f.name).filter((n) => n.endsWith('.osm.pbf'))).toEqual([
      'boston-mbta.osm.pbf',
    ]);
  });

  it('fails clearly when the OSM extract is missing', async () => {
    const dir = await tempDir();
    await mkdir(join(dir, 'graph'));
    await expect(
      prepareOtpInputs({
        osmPath: join(dir, 'missing.osm.pbf'),
        gtfsPath: join(dir, 'missing.zip'),
        configDir: 'otp/config',
        outDir: join(dir, 'graph'),
      }),
    ).rejects.toThrow(/ENOENT/);
  });
});

describe('gtfsMatchesActive', () => {
  let db: TestDatabase;
  const feed = (version: string) =>
    withFile(
      minimalFeed,
      'feed_info.txt',
      `feed_publisher_name,feed_publisher_url,feed_lang,feed_version\nMBTA,https://www.mbta.com,EN,${version}\n`,
    );

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('refuses when nothing has been imported', async () => {
    expect(await gtfsMatchesActive(db.client, await writeGtfsZip(feed('A')))).toMatch(
      /no GTFS version is active/,
    );
  });

  it('accepts the zip that was imported, and refuses a different one', async () => {
    const zipA = await writeGtfsZip(feed('A'));
    await importGtfs(db.client, zipA);
    expect(await gtfsMatchesActive(db.client, zipA)).toBeNull();
    expect(await gtfsMatchesActive(db.client, await writeGtfsZip(feed('B')))).toMatch(
      /is "B" but the active import is "A"/,
    );
  });
});
