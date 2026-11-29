// Vehicles in PostgreSQL (PLAN 3.5): every 30 s the current table mirrors the
// latest state and each vehicle gets one sample; samples are kept 7 days.
// No coordinates are logged here; they only go into the tables.

import type { ClientBase } from 'pg';
import type { Vehicle } from './normalize.js';

export const FLUSH_INTERVAL_MS = 30_000;
export const SAMPLE_RETENTION_DAYS = 7;
const BATCH = 2000;

const columns = (vs: Vehicle[]) => [
  vs.map((v) => v.vehicleId),
  vs.map((v) => v.routeId),
  vs.map((v) => v.tripId),
  vs.map((v) => v.stopId),
  vs.map((v) => v.label),
  vs.map((v) => v.directionId),
  vs.map((v) => v.currentStatus),
  vs.map((v) => v.currentStopSequence),
  vs.map((v) => v.bearing),
  vs.map((v) => v.speed),
  vs.map((v) => `SRID=4326;POINT(${v.lon} ${v.lat})`),
  vs.map((v) => v.updatedAt),
  vs.map((v) => v.receivedAt),
];

/**
 * Makes vehicles_current match the given latest state: upserts each vehicle
 * only when its vehicle_updated_at is newer, and deletes vehicles that are no
 * longer in the state. One transaction, so readers never see half a flush.
 */
export async function flushCurrent(
  client: ClientBase,
  vehicles: Vehicle[],
): Promise<{ upserted: number; removed: number }> {
  let upserted = 0;
  try {
    await client.query('BEGIN');
    for (let i = 0; i < vehicles.length; i += BATCH) {
      const res = await client.query(
        `INSERT INTO vehicles_current (vehicle_id, route_id, trip_id, stop_id, vehicle_label,
           vehicle_direction_id, vehicle_current_status, vehicle_current_stop_sequence,
           vehicle_bearing, vehicle_speed, vehicle_geom, vehicle_updated_at, vehicle_received_at)
         SELECT id, route, trip, stop, label, dir, status, seq, bearing, speed,
                geom::geography, updated, received
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
                       $6::smallint[], $7::text[], $8::int[], $9::real[], $10::real[],
                       $11::text[], $12::timestamptz[], $13::timestamptz[])
             AS t(id, route, trip, stop, label, dir, status, seq, bearing, speed, geom, updated, received)
         ON CONFLICT (vehicle_id) DO UPDATE SET
           route_id = excluded.route_id, trip_id = excluded.trip_id, stop_id = excluded.stop_id,
           vehicle_label = excluded.vehicle_label,
           vehicle_direction_id = excluded.vehicle_direction_id,
           vehicle_current_status = excluded.vehicle_current_status,
           vehicle_current_stop_sequence = excluded.vehicle_current_stop_sequence,
           vehicle_bearing = excluded.vehicle_bearing, vehicle_speed = excluded.vehicle_speed,
           vehicle_geom = excluded.vehicle_geom,
           vehicle_updated_at = excluded.vehicle_updated_at,
           vehicle_received_at = excluded.vehicle_received_at
         WHERE excluded.vehicle_updated_at > vehicles_current.vehicle_updated_at`,
        columns(vehicles.slice(i, i + BATCH)),
      );
      upserted += res.rowCount ?? 0;
    }
    const removed = await client.query(
      `DELETE FROM vehicles_current WHERE NOT (vehicle_id = ANY($1::text[]))`,
      [vehicles.map((v) => v.vehicleId)],
    );
    await client.query('COMMIT');
    return { upserted, removed: removed.rowCount ?? 0 };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

/**
 * One sample per vehicle per flush, stamped with the feed's own updated_at,
 * so a vehicle that has not reported since the last flush adds no duplicate.
 */
export async function writeSamples(client: ClientBase, vehicles: Vehicle[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < vehicles.length; i += BATCH) {
    const vs = vehicles.slice(i, i + BATCH);
    const res = await client.query(
      `INSERT INTO vehicle_samples (vehicle_id, vehicle_sample_time, route_id, trip_id,
         vehicle_sample_geom, vehicle_sample_received_at)
       SELECT id, t, route, trip, geom::geography, received
         FROM unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::text[],
                     $6::timestamptz[]) AS s(id, t, route, trip, geom, received)
       ON CONFLICT (vehicle_id, vehicle_sample_time) DO NOTHING`,
      [
        vs.map((v) => v.vehicleId),
        vs.map((v) => v.updatedAt),
        vs.map((v) => v.routeId),
        vs.map((v) => v.tripId),
        vs.map((v) => `SRID=4326;POINT(${v.lon} ${v.lat})`),
        vs.map((v) => v.receivedAt),
      ],
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

/** Deletes samples older than the retention window, in batches so no lock is held long. */
export async function pruneSamples(
  client: ClientBase,
  now: Date = new Date(),
  days: number = SAMPLE_RETENTION_DAYS,
  batch = 50_000,
): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  let total = 0;
  for (;;) {
    const res = await client.query(
      `DELETE FROM vehicle_samples
        WHERE ctid IN (SELECT ctid FROM vehicle_samples WHERE vehicle_sample_time < $1 LIMIT $2)`,
      [cutoff, batch],
    );
    total += res.rowCount ?? 0;
    if ((res.rowCount ?? 0) < batch) return total;
  }
}
