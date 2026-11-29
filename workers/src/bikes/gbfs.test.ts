import { describe, expect, it } from 'vitest';
import {
  chooseVersion,
  feedUrl,
  parseManifest,
  parseStations,
  parseStatus,
  refreshMs,
  statusChanged,
  versionSupported,
} from './gbfs.js';

// Shapes as the live Bluebikes feed sent them on 2026-11-28.
const manifest = {
  last_updated: 1795918966,
  ttl: 60,
  version: '1.1',
  data: {
    en: {
      feeds: [
        {
          name: 'station_status',
          url: 'https://gbfs.lyft.com/gbfs/1.1/bos/en/station_status.json',
        },
        { name: 'gbfs_versions', url: 'https://gbfs.lyft.com/gbfs/1.1/bos/en/gbfs_versions.json' },
      ],
    },
  },
};
const versions = {
  data: {
    versions: [
      { version: 'v1.1', url: 'https://gbfs.lyft.com/gbfs/1.1/bos/gbfs.json' },
      { version: 'v2.3', url: 'https://gbfs.lyft.com/gbfs/2.3/bos/gbfs.json' },
    ],
  },
};
const status = {
  data: {
    stations: [
      {
        station_id: 'A',
        num_bikes_available: 4,
        num_ebikes_available: 1,
        num_docks_available: 11,
        is_installed: 1,
        is_renting: 1,
        is_returning: 1,
        last_reported: 1795920200,
      },
      // Not installed: zeros, flags off, and a last_reported of 86400 (1970).
      {
        station_id: 'B',
        num_bikes_available: 0,
        num_docks_available: 0,
        is_installed: 0,
        is_renting: 0,
        is_returning: 0,
        last_reported: 86400,
      },
      { station_id: 'C', num_bikes_available: -1, is_renting: 'yes', last_reported: 'x' },
    ],
  },
};

describe('Bluebikes GBFS', () => {
  it('reads the manifest the spec names and finds its feeds', () => {
    const m = parseManifest(manifest);
    expect(m).toMatchObject({ version: '1.1', ttl: 60 });
    expect(feedUrl(m, 'gbfs_versions')).toMatch(/gbfs_versions\.json$/);
    expect(feedUrl(m, 'nope')).toBeNull();
  });

  it('chooses 2.3 from gbfs_versions, a version OTP 2.10.0 reads (gate 1)', () => {
    expect(chooseVersion(versions)).toEqual({
      version: '2.3',
      url: 'https://gbfs.lyft.com/gbfs/2.3/bos/gbfs.json',
    });
    expect(chooseVersion({ data: { versions: [{ version: '2.2', url: 'x' }] } })).toBeNull();
    expect(['1.1', '2.3', 'v3.0'].map(versionSupported)).toEqual([true, true, true]);
    expect(['2.2', '2.0', '4.0', ''].map(versionSupported)).toEqual([false, false, false, false]);
  });

  it('refreshes at the ttl, never faster than every 30 s', () => {
    expect(refreshMs(60)).toBe(60_000);
    expect(refreshMs(5)).toBe(30_000);
    expect(refreshMs(undefined)).toBe(60_000);
  });

  it('reads 0 and 1 flags, keeps unknowns null, and rejects a 1970 report time', () => {
    const [a, b, c] = parseStatus(status);
    expect(a).toEqual({
      station_id: 'A',
      bikes: 4,
      ebikes: 1,
      docks: 11,
      is_installed: true,
      is_renting: true,
      is_returning: true,
      last_reported: new Date(1795920200 * 1000).toISOString(),
    });
    expect(b).toMatchObject({ bikes: 0, docks: 0, is_renting: false, last_reported: null });
    // A negative count or a non-boolean flag is unknown, never 0 or true.
    expect(c).toMatchObject({ bikes: null, docks: null, is_renting: null, last_reported: null });
  });

  it('reads stations with their coordinates and capacity', () => {
    expect(
      parseStations({
        data: {
          stations: [
            {
              station_id: 'A',
              name: 'Washington St at Mina Way',
              lat: 42.35,
              lon: -71.17,
              capacity: 15,
            },
            { station_id: 'B', name: 'No position' },
          ],
        },
      }),
    ).toEqual([
      { station_id: 'A', name: 'Washington St at Mina Way', lat: 42.35, lon: -71.17, capacity: 15 },
    ]);
  });

  it('stores a status row only when a value changes (SPEC 5)', () => {
    const [a] = parseStatus(status);
    if (!a) throw new Error('no status');
    expect(statusChanged(undefined, a)).toBe(true);
    expect(statusChanged(a, { ...a, last_reported: '2026-11-29T00:00:00Z' })).toBe(false);
    expect(statusChanged(a, { ...a, bikes: 3 })).toBe(true);
    expect(statusChanged(a, { ...a, is_returning: false })).toBe(true);
  });
});
