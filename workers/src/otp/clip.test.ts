import { utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../gtfs/fixtures.js';
import { HARVARD, PARK_STREET } from './check.js';
import { clipIsStale, clipOsm, insideBBox, MBTA_BBOX, osmiumExtractArgs } from './clip.js';

describe('MBTA_BBOX', () => {
  it('holds Park Street and Harvard', () => {
    for (const p of [PARK_STREET, HARVARD]) {
      expect(insideBBox(MBTA_BBOX, p.longitude, p.latitude)).toBe(true);
    }
  });

  it('leaves out Worcester and Providence', () => {
    expect(insideBBox(MBTA_BBOX, -71.7949, 42.2616)).toBe(false);
    expect(insideBBox(MBTA_BBOX, -71.4128, 41.8295)).toBe(false);
  });
});

describe('osmiumExtractArgs', () => {
  it('passes the box as minlon,minlat,maxlon,maxlat and keeps ways whole', () => {
    const args = osmiumExtractArgs(
      { minLon: -71.3, minLat: 42.1, maxLon: -70.8, maxLat: 42.6 },
      'in.pbf',
      'out.pbf',
    );
    expect(args.slice(0, 5)).toEqual([
      'extract',
      '--bbox',
      '-71.3,42.1,-70.8,42.6',
      '--strategy',
      'complete_ways',
    ]);
    expect(args).toContain('--overwrite');
    expect(args.slice(-3)).toEqual(['--output', 'out.pbf', 'in.pbf']);
  });
});

describe('clipIsStale', () => {
  it('is stale when the clip is missing or older than the source, fresh otherwise', async () => {
    const dir = await tempDir();
    const src = join(dir, 'src.pbf');
    const out = join(dir, 'out.pbf');
    await writeFile(src, 'a');
    expect(await clipIsStale(src, out)).toBe(true);

    await writeFile(out, 'b');
    await utimes(src, new Date(1_000_000), new Date(1_000_000));
    await utimes(out, new Date(2_000_000), new Date(2_000_000));
    expect(await clipIsStale(src, out)).toBe(false);

    await utimes(src, new Date(3_000_000), new Date(3_000_000));
    expect(await clipIsStale(src, out)).toBe(true);
  });
});

describe('clipOsm', () => {
  it('fails clearly when osmium cannot be run', async () => {
    const dir = await tempDir();
    await expect(
      clipOsm(join(dir, 'in.pbf'), join(dir, 'out.pbf'), MBTA_BBOX, 'no-such-osmium-binary'),
    ).rejects.toThrow(/is osmium-tool installed/);
  });
});
