// Bluebikes GBFS (PLAN Phase 7). Pure parsing and decisions; the worker in
// bikes-cli.ts does the fetching and writing.
//
// The spec names gbfs.bluebikes.com/gbfs/gbfs.json (SPEC-DETAILED, sources).
// That manifest is GBFS 1.1 and lists the versions on offer in gbfs_versions;
// we use 2.3, the version the spec's freshness and flag rules come from and
// one OTP 2.10.0 reads (gate 1: v1, v2.3, or v3.0).

export const GBFS_MANIFEST_URL = 'http://gbfs.bluebikes.com/gbfs/gbfs.json';

/** GBFS versions OTP 2.10.0 reads (SPEC-DETAILED, Bluebikes gate 1), best first. */
export const OTP_GBFS_VERSIONS = ['3.0', '2.3'] as const;
/** GBFS 1.x also counts as "v1" for the gate, but we prefer a listed 2.3 or 3.0. */
export function versionSupported(version: string): boolean {
  const v = version.replace(/^v/, '');
  return (OTP_GBFS_VERSIONS as readonly string[]).includes(v) || /^1\.\d+$/.test(v);
}

/** Refresh at the feed's ttl, never more often than every 30 s (SPEC 1, rev. 3). */
export function refreshMs(ttlS: number | undefined): number {
  return Math.max(30, Number.isFinite(ttlS) ? (ttlS as number) : 60) * 1000;
}

interface Feed {
  name: string;
  url: string;
}
export interface Manifest {
  version: string;
  ttl: number;
  feeds: Feed[];
}

export function parseManifest(body: unknown): Manifest {
  const b = body as { version?: string; ttl?: number; data?: Record<string, { feeds?: Feed[] }> };
  const lang = b.data?.['en'] ?? Object.values(b.data ?? {})[0];
  return { version: String(b.version ?? ''), ttl: Number(b.ttl ?? 60), feeds: lang?.feeds ?? [] };
}

export function feedUrl(m: Manifest, name: string): string | null {
  return m.feeds.find((f) => f.name === name)?.url ?? null;
}

/** From gbfs_versions: the URL of the best version OTP reads, or null. */
export function chooseVersion(body: unknown): { version: string; url: string } | null {
  const list =
    (body as { data?: { versions?: { version: string; url: string }[] } }).data?.versions ?? [];
  for (const want of OTP_GBFS_VERSIONS) {
    const hit = list.find((v) => v.version.replace(/^v/, '') === want);
    if (hit) return { version: want, url: hit.url };
  }
  return null;
}

export interface BikeStation {
  station_id: string;
  name: string;
  lat: number;
  lon: number;
  capacity: number | null;
}

export function parseStations(body: unknown): BikeStation[] {
  const list = (body as { data?: { stations?: Record<string, unknown>[] } }).data?.stations ?? [];
  return list.flatMap((s) => {
    const lat = Number(s['lat']);
    const lon = Number(s['lon']);
    if (!s['station_id'] || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const cap = s['capacity'];
    return [
      {
        station_id: String(s['station_id']),
        name: String(s['name'] ?? s['station_id']),
        lat,
        lon,
        capacity: typeof cap === 'number' && cap >= 0 ? cap : null,
      },
    ];
  });
}

export interface BikeStatus {
  station_id: string;
  bikes: number | null;
  ebikes: number | null;
  docks: number | null;
  is_installed: boolean | null;
  is_renting: boolean | null;
  is_returning: boolean | null;
  /** ISO time the station last reported, or null when the feed's value is not a real time. */
  last_reported: string | null;
}

const count = (v: unknown) => (typeof v === 'number' && v >= 0 ? v : null);
/** GBFS 2.3 flags are booleans; Bluebikes sends 0 and 1. Anything else is unknown. */
const flag = (v: unknown) => (v === true || v === 1 ? true : v === false || v === 0 ? false : null);
/** Before 2000 is not a report time (uninstalled stations send 86400, a day after 1970). */
const MIN_REPORT_S = Date.UTC(2000, 0, 1) / 1000;

export function parseStatus(body: unknown): BikeStatus[] {
  const list = (body as { data?: { stations?: Record<string, unknown>[] } }).data?.stations ?? [];
  return list.flatMap((s) => {
    if (!s['station_id']) return [];
    const lr = Number(s['last_reported']);
    return [
      {
        station_id: String(s['station_id']),
        bikes: count(s['num_bikes_available']),
        ebikes: count(s['num_ebikes_available']),
        docks: count(s['num_docks_available']),
        is_installed: flag(s['is_installed']),
        is_renting: flag(s['is_renting']),
        is_returning: flag(s['is_returning']),
        last_reported:
          Number.isFinite(lr) && lr >= MIN_REPORT_S ? new Date(lr * 1000).toISOString() : null,
      },
    ];
  });
}

/** Whether a station's values differ from what was last stored (SPEC 5: insert on change). */
export function statusChanged(prev: BikeStatus | undefined, next: BikeStatus): boolean {
  if (!prev) return true;
  return (
    prev.bikes !== next.bikes ||
    prev.ebikes !== next.ebikes ||
    prev.docks !== next.docks ||
    prev.is_installed !== next.is_installed ||
    prev.is_renting !== next.is_renting ||
    prev.is_returning !== next.is_returning
  );
}
