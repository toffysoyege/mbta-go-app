// Where `make bikes` writes Bluebikes data (PLAN Phase 7):
// - PostgreSQL: bike_stations (upserted from station_information) and
//   bike_station_status (a row only when a station's values change, SPEC 5);
// - Redis: the latest status of every station, which the API reads to check
//   OTP's bike legs, and the time of the last successful check.

import type pg from 'pg';
import type { RedisClient } from '../vehicles/redis-store.js';
import { statusChanged, type BikeStation, type BikeStatus } from './gbfs.js';

/** Redis keys; the prefix keeps test runs apart from the real live keys. */
export function bikeKeys(prefix = 'live:') {
  return {
    status: `${prefix}bikes:status`,
    checkedAt: `${prefix}bikes:checked_at`,
    version: `${prefix}bikes:version`,
  };
}
export type BikeKeys = ReturnType<typeof bikeKeys>;

/** What the API reads per station: the status plus where and what the station is. */
export interface StoredBikeStatus extends BikeStatus {
  name: string | null;
  lat: number | null;
  lon: number | null;
  /** When we received this status (our clock). */
  received_at: string;
}

export async function upsertStations(
  db: pg.ClientBase | pg.Pool,
  stations: BikeStation[],
  updatedAt: string | null,
  now: Date,
): Promise<number> {
  if (!stations.length) return 0;
  await db.query(
    `INSERT INTO bike_stations (bike_station_id, bike_station_name, bike_station_geom,
                                bike_station_capacity, bike_station_updated_at, bike_station_received_at)
     SELECT id, name, ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography, cap, $6, $7
       FROM unnest($1::text[], $2::text[], $3::float8[], $4::float8[], $5::int[])
         AS s(id, name, lon, lat, cap)
     ON CONFLICT (bike_station_id) DO UPDATE SET
       bike_station_name = EXCLUDED.bike_station_name,
       bike_station_geom = EXCLUDED.bike_station_geom,
       bike_station_capacity = EXCLUDED.bike_station_capacity,
       bike_station_updated_at = EXCLUDED.bike_station_updated_at,
       bike_station_received_at = EXCLUDED.bike_station_received_at`,
    [
      stations.map((s) => s.station_id),
      stations.map((s) => s.name),
      stations.map((s) => s.lon),
      stations.map((s) => s.lat),
      stations.map((s) => s.capacity),
      updatedAt,
      now.toISOString(),
    ],
  );
  return stations.length;
}

/**
 * Inserts a status row for each known station whose values changed since the
 * last stored row. Statuses without a real report time, or for stations not
 * in bike_stations yet, are kept only in Redis. Returns how many rows it added.
 */
export async function insertChangedStatus(
  db: pg.ClientBase | pg.Pool,
  statuses: BikeStatus[],
  last: Map<string, BikeStatus>,
  now: Date,
): Promise<number> {
  const known = new Set(
    (await db.query<{ id: string }>('SELECT bike_station_id AS id FROM bike_stations')).rows.map(
      (r) => r.id,
    ),
  );
  const rows = statuses.filter(
    (s) =>
      s.last_reported !== null &&
      known.has(s.station_id) &&
      statusChanged(last.get(s.station_id), s),
  );
  if (rows.length) {
    await db.query(
      `INSERT INTO bike_station_status (bike_station_id, bs_status_last_reported,
              bs_status_bikes_available, bs_status_ebikes_available, bs_status_docks_available,
              bs_status_is_installed, bs_status_is_renting, bs_status_is_returning,
              bs_status_received_at)
       SELECT * , $9::timestamptz FROM unnest($1::text[], $2::timestamptz[], $3::int[], $4::int[],
              $5::int[], $6::boolean[], $7::boolean[], $8::boolean[])
       ON CONFLICT DO NOTHING`,
      [
        rows.map((s) => s.station_id),
        rows.map((s) => s.last_reported),
        rows.map((s) => s.bikes),
        rows.map((s) => s.ebikes),
        rows.map((s) => s.docks),
        rows.map((s) => s.is_installed),
        rows.map((s) => s.is_renting),
        rows.map((s) => s.is_returning),
        now.toISOString(),
      ],
    );
  }
  for (const s of rows) last.set(s.station_id, s);
  return rows.length;
}

/** Replaces the latest statuses in Redis and records the check time. */
export async function writeLatest(
  redis: RedisClient,
  statuses: BikeStatus[],
  stations: Map<string, BikeStation>,
  version: string,
  now: Date,
  keys: BikeKeys = bikeKeys(),
): Promise<void> {
  const received_at = now.toISOString();
  const entries: Record<string, string> = {};
  for (const s of statuses) {
    const st = stations.get(s.station_id);
    const stored: StoredBikeStatus = {
      ...s,
      name: st?.name ?? null,
      lat: st?.lat ?? null,
      lon: st?.lon ?? null,
      received_at,
    };
    entries[s.station_id] = JSON.stringify(stored);
  }
  const tmp = `${keys.status}:next`;
  await redis.del(tmp);
  if (Object.keys(entries).length) {
    await redis.hSet(tmp, entries);
    await redis.rename(tmp, keys.status);
  } else {
    await redis.del(keys.status);
  }
  await redis.set(keys.version, version);
  await redis.set(keys.checkedAt, received_at);
}

/** The latest statuses, keyed by station_id, and when they were checked. */
export async function readLatest(
  redis: RedisClient,
  keys: BikeKeys = bikeKeys(),
): Promise<{ statuses: Map<string, StoredBikeStatus>; checkedAt: string | null }> {
  const [all, checkedAt] = await Promise.all([
    redis.hGetAll(keys.status),
    redis.get(keys.checkedAt),
  ]);
  const statuses = new Map<string, StoredBikeStatus>();
  for (const [id, json] of Object.entries(all)) {
    try {
      statuses.set(id, JSON.parse(json) as StoredBikeStatus);
    } catch {
      // A broken entry is unknown, never available.
    }
  }
  return { statuses, checkedAt };
}
