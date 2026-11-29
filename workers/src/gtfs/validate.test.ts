import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { downloadGtfs } from './download.js';
import { minimalFeed, tempDir, withFile, writeGtfsZip } from './fixtures.js';
import { checkGtfsZip } from './validate.js';

describe('checkGtfsZip', () => {
  it('passes a complete feed and finds route_pattern_id in trips.txt', async () => {
    const check = await checkGtfsZip(await writeGtfsZip(minimalFeed));
    expect(check.problems).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.tripsHasRoutePatternId).toBe(true);
    expect(check.feedInfo).toEqual({
      feedVersion: 'Test v1',
      feedStartDate: '20261101',
      feedEndDate: '20261231',
    });
  });

  it('reports a feed whose trips.txt has no route_pattern_id', async () => {
    const trips = 'route_id,service_id,trip_id\nRed,WK,T1\n';
    const check = await checkGtfsZip(await writeGtfsZip(withFile(minimalFeed, 'trips.txt', trips)));
    expect(check.ok).toBe(true);
    expect(check.tripsHasRoutePatternId).toBe(false);
  });

  it('handles a byte-order mark and CRLF line endings in headers', async () => {
    const trips =
      String.fromCharCode(0xfeff) +
      'route_id,service_id,trip_id,route_pattern_id\r\nRed,WK,T1,Red-1-0\r\n';
    const check = await checkGtfsZip(await writeGtfsZip(withFile(minimalFeed, 'trips.txt', trips)));
    expect(check.ok).toBe(true);
    expect(check.tripsHasRoutePatternId).toBe(true);
  });

  it('fails when a required file is missing', async () => {
    const check = await checkGtfsZip(await writeGtfsZip(withFile(minimalFeed, 'stops.txt', null)));
    expect(check.ok).toBe(false);
    expect(check.problems).toContain('missing file stops.txt');
  });

  it('says the column is unknown, not absent, when trips.txt is missing', async () => {
    const check = await checkGtfsZip(await writeGtfsZip(withFile(minimalFeed, 'trips.txt', null)));
    expect(check.ok).toBe(false);
    expect(check.tripsHasRoutePatternId).toBeNull();
  });

  it('fails when a required column is missing', async () => {
    const stopTimes = 'trip_id,stop_id\nT1,70068\n';
    const check = await checkGtfsZip(
      await writeGtfsZip(withFile(minimalFeed, 'stop_times.txt', stopTimes)),
    );
    expect(check.problems).toEqual(['stop_times.txt is missing columns: stop_sequence']);
  });

  it('fails when there is no service calendar', async () => {
    const check = await checkGtfsZip(
      await writeGtfsZip(withFile(minimalFeed, 'calendar.txt', null)),
    );
    expect(check.problems).toEqual(['missing both calendar.txt and calendar_dates.txt']);
  });

  it('fails cleanly when the file is not a zip', async () => {
    const path = join(await tempDir(), 'broken.zip');
    await writeFile(path, 'this is not a zip');
    const check = await checkGtfsZip(path);
    expect(check.ok).toBe(false);
    expect(check.problems[0]).toMatch(/^zip does not open/);
  });
});

describe('downloadGtfs', () => {
  it('saves the body and keeps the source Last-Modified time', async () => {
    const dest = join(await tempDir(), 'MBTA_GTFS.zip');
    const fakeFetch = (() =>
      Promise.resolve(
        new Response('zip bytes', {
          headers: { 'last-modified': 'Wed, 25 Nov 2026 16:26:07 GMT' },
        }),
      )) as typeof fetch;
    const result = await downloadGtfs(dest, 'https://example.test/gtfs.zip', fakeFetch);
    expect(await readFile(dest, 'utf8')).toBe('zip bytes');
    expect(result.bytes).toBe(9);
    expect(result.sourceLastModified).toBe('Wed, 25 Nov 2026 16:26:07 GMT');
    expect(Date.parse(result.receivedAt)).not.toBeNaN();
  });

  it('keeps the previous file when the download fails', async () => {
    const dir = await tempDir();
    const dest = join(dir, 'MBTA_GTFS.zip');
    await writeFile(dest, 'previous');
    const fakeFetch = (() =>
      Promise.resolve(new Response('oops', { status: 503 }))) as typeof fetch;
    await expect(downloadGtfs(dest, 'https://example.test/gtfs.zip', fakeFetch)).rejects.toThrow(
      /HTTP 503/,
    );
    expect(await readFile(dest, 'utf8')).toBe('previous');
    expect(await readdir(dir)).toEqual(['MBTA_GTFS.zip']);
  });
});
