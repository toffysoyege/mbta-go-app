// Loads routes, route patterns, trips, stops, and shapes from a GTFS zip into a
// staging schema (PLAN item 1.5), then derives route_pattern_stops from each
// pattern's representative trip (PLAN item 1.6). The whole load is one
// transaction: if any row fails, nothing is left behind and the active `gtfs`
// schema is untouched.

import type { ClientBase } from 'pg';
import { coordinate, int, readCsv, requiredInt, requiredText, text } from './csv.js';
import { openZip, type GtfsZip } from './zip.js';

export const STAGING_SCHEMA = 'gtfs_staging';

export const stagedTables = [
  'routes',
  'route_patterns',
  'trips',
  'stops',
  'shapes',
  'route_pattern_stops',
] as const;
export type StagedTable = (typeof stagedTables)[number];
export type RowCounts = Record<StagedTable, number>;

type Value = string | number | boolean | null;

interface Column {
  name: string;
  /** PostgreSQL array element type used to pass the batch. */
  type: 'text' | 'integer' | 'smallint' | 'boolean';
  /** Cast applied after unnest, for geography columns passed as EWKT text. */
  cast?: string;
}

const BATCH = 5000;

/** Inserts rows in batches with one unnest() per column. */
async function insertRows(
  client: ClientBase,
  schema: string,
  table: string,
  columns: Column[],
  rows: Value[][],
  batchSize = BATCH,
): Promise<void> {
  const names = columns.map((c) => c.name).join(', ');
  const unnestArgs = columns.map((c, i) => `$${i + 1}::${c.type}[]`).join(', ');
  const select = columns.map((c) => (c.cast ? `${c.name}::${c.cast}` : c.name)).join(', ');
  const sql = `INSERT INTO "${schema}".${table} (${names})
               SELECT ${select} FROM unnest(${unnestArgs}) AS t(${names})`;
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const params = columns.map((_, i) => batch.map((r) => r[i] ?? null));
    await client.query(sql, params);
  }
}

/** MBTA canonical_route_pattern: 1 canonical, 2 not canonical, 0 or blank no information. */
export function canonicalFlag(value: string | null): boolean | null {
  if (value === '1') return true;
  if (value === '2') return false;
  return null;
}

/**
 * MBTA route_pattern_typicality: 1 to 5 as given; 0 or blank is no information
 * and stays null (unknown is never read as "typical").
 */
export function typicality(value: number | null, file = 'route_patterns.txt'): number | null {
  if (value === null || value === 0) return null;
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw new Error(`${file}: route_pattern_typicality ${value} is not 0 to 5`);
  }
  return value;
}

async function loadRoutes(client: ClientBase, zip: GtfsZip, schema: string): Promise<void> {
  const f = 'routes.txt';
  const rows: Value[][] = [];
  for await (const r of readCsv(zip, f)) {
    rows.push([
      requiredText(r, 'route_id', f),
      text(r, 'route_short_name'),
      text(r, 'route_long_name'),
      requiredInt(r, 'route_type', f),
      text(r, 'route_color'),
      text(r, 'route_text_color'),
      int(r, 'route_sort_order', f),
      text(r, 'route_fare_class'), // MBTA: Rapid Transit, Local Bus, Free, ...
    ]);
  }
  await insertRows(
    client,
    schema,
    'routes',
    [
      { name: 'route_id', type: 'text' },
      { name: 'route_short_name', type: 'text' },
      { name: 'route_long_name', type: 'text' },
      { name: 'route_type', type: 'smallint' },
      { name: 'route_color', type: 'text' },
      { name: 'route_text_color', type: 'text' },
      { name: 'route_sort_order', type: 'integer' },
      { name: 'route_fare_class', type: 'text' },
    ],
    rows,
  );
}

async function loadShapes(client: ClientBase, zip: GtfsZip, schema: string): Promise<void> {
  const f = 'shapes.txt';
  const points = new Map<string, { seq: number; lon: number; lat: number }[]>();
  for await (const r of readCsv(zip, f)) {
    const id = requiredText(r, 'shape_id', f);
    const lat = coordinate(r, 'shape_pt_lat', f);
    const lon = coordinate(r, 'shape_pt_lon', f);
    if (lat === null || lon === null)
      throw new Error(`${f}: shape ${id} has a point with no coordinates`);
    let list = points.get(id);
    if (list === undefined) points.set(id, (list = []));
    list.push({ seq: requiredInt(r, 'shape_pt_sequence', f), lon, lat });
  }
  const rows: Value[][] = [];
  for (const [id, list] of points) {
    if (list.length < 2) throw new Error(`${f}: shape ${id} has fewer than 2 points`);
    list.sort((a, b) => a.seq - b.seq);
    rows.push([id, `SRID=4326;LINESTRING(${list.map((p) => `${p.lon} ${p.lat}`).join(',')})`]);
  }
  await insertRows(
    client,
    schema,
    'shapes',
    [
      { name: 'shape_id', type: 'text' },
      { name: 'shape_geom', type: 'text', cast: 'geography' },
    ],
    rows,
    200, // shapes are long strings
  );
}

async function loadStops(client: ClientBase, zip: GtfsZip, schema: string): Promise<void> {
  const f = 'stops.txt';
  const rows: { id: string; parent: string | null; values: Value[] }[] = [];
  for await (const r of readCsv(zip, f)) {
    const id = requiredText(r, 'stop_id', f);
    const parent = text(r, 'parent_station');
    const lat = coordinate(r, 'stop_lat', f);
    const lon = coordinate(r, 'stop_lon', f);
    rows.push({
      id,
      parent,
      values: [
        id,
        requiredText(r, 'stop_name', f),
        parent,
        int(r, 'location_type', f) ?? 0, // GTFS: empty location_type means 0, a stop or platform
        text(r, 'platform_code'),
        int(r, 'wheelchair_boarding', f), // empty stays null: unknown, not "no"
        lat === null || lon === null ? null : `SRID=4326;POINT(${lon} ${lat})`,
      ],
    });
  }

  // stop_parent_station is checked immediately, so insert parents before children.
  const ordered: Value[][] = [];
  const loaded = new Set<string>();
  let pending = rows;
  while (pending.length > 0) {
    const ready = pending.filter((s) => s.parent === null || loaded.has(s.parent));
    if (ready.length === 0) {
      throw new Error(`${f}: ${pending.length} stops have a parent_station that does not exist`);
    }
    for (const s of ready) {
      ordered.push(s.values);
      loaded.add(s.id);
    }
    pending = pending.filter((s) => !loaded.has(s.id));
  }

  await insertRows(
    client,
    schema,
    'stops',
    [
      { name: 'stop_id', type: 'text' },
      { name: 'stop_name', type: 'text' },
      { name: 'stop_parent_station', type: 'text' },
      { name: 'stop_location_type', type: 'smallint' },
      { name: 'stop_platform_code', type: 'text' },
      { name: 'stop_wheelchair_boarding', type: 'smallint' },
      { name: 'stop_geom', type: 'text', cast: 'geography' },
    ],
    ordered,
  );
}

async function loadRoutePatterns(client: ClientBase, zip: GtfsZip, schema: string): Promise<void> {
  const f = 'route_patterns.txt';
  const rows: Value[][] = [];
  for await (const r of readCsv(zip, f)) {
    rows.push([
      requiredText(r, 'route_pattern_id', f),
      requiredText(r, 'route_id', f),
      requiredInt(r, 'direction_id', f),
      text(r, 'route_pattern_name'),
      canonicalFlag(text(r, 'canonical_route_pattern')),
      text(r, 'representative_trip_id'),
      typicality(int(r, 'route_pattern_typicality', f), f),
    ]);
  }
  await insertRows(
    client,
    schema,
    'route_patterns',
    [
      { name: 'route_pattern_id', type: 'text' },
      { name: 'route_id', type: 'text' },
      { name: 'route_pattern_direction_id', type: 'smallint' },
      { name: 'route_pattern_name', type: 'text' },
      { name: 'route_pattern_canonical', type: 'boolean' },
      { name: 'route_pattern_representative_trip_id', type: 'text' },
      { name: 'route_pattern_typicality', type: 'smallint' },
    ],
    rows,
  );
}

async function loadTrips(client: ClientBase, zip: GtfsZip, schema: string): Promise<void> {
  const f = 'trips.txt';
  const rows: Value[][] = [];
  for await (const r of readCsv(zip, f)) {
    rows.push([
      requiredText(r, 'trip_id', f),
      requiredText(r, 'route_id', f),
      text(r, 'route_pattern_id'),
      text(r, 'shape_id'),
      requiredText(r, 'service_id', f),
      int(r, 'direction_id', f),
      text(r, 'trip_headsign'),
    ]);
  }
  await insertRows(
    client,
    schema,
    'trips',
    [
      { name: 'trip_id', type: 'text' },
      { name: 'route_id', type: 'text' },
      { name: 'route_pattern_id', type: 'text' },
      { name: 'shape_id', type: 'text' },
      { name: 'trip_service_id', type: 'text' },
      { name: 'trip_direction_id', type: 'smallint' },
      { name: 'trip_headsign', type: 'text' },
    ],
    rows,
  );
}

/**
 * For each route pattern, reads its representative trip's stop_times in
 * stop_sequence order and writes route_pattern_stops. Keeps the GTFS
 * stop_sequence values, which live vehicles also report. Full stop_times stay
 * out of PostgreSQL: OTP holds the schedules.
 */
async function loadRoutePatternStops(
  client: ClientBase,
  zip: GtfsZip,
  schema: string,
): Promise<void> {
  const f = 'stop_times.txt';
  const patterns = await client.query<{ route_pattern_id: string; trip_id: string | null }>(
    `SELECT route_pattern_id, route_pattern_representative_trip_id AS trip_id
       FROM "${schema}".route_patterns`,
  );
  const patternsByTrip = new Map<string, string[]>();
  for (const p of patterns.rows) {
    if (p.trip_id === null) continue;
    const list = patternsByTrip.get(p.trip_id) ?? [];
    list.push(p.route_pattern_id);
    patternsByTrip.set(p.trip_id, list);
  }

  const stopsByTrip = new Map<string, { seq: number; stopId: string }[]>();
  for await (const r of readCsv(zip, f)) {
    const tripId = r['trip_id'];
    if (tripId === undefined || !patternsByTrip.has(tripId)) continue;
    const list = stopsByTrip.get(tripId) ?? [];
    list.push({ seq: requiredInt(r, 'stop_sequence', f), stopId: requiredText(r, 'stop_id', f) });
    stopsByTrip.set(tripId, list);
  }

  const missing = [...patternsByTrip.keys()].filter((t) => !stopsByTrip.has(t));
  if (missing.length > 0) {
    throw new Error(
      `${f}: ${missing.length} representative trips have no stop times (first: ${missing[0] ?? ''})`,
    );
  }

  const rows: Value[][] = [];
  for (const [tripId, stops] of stopsByTrip) {
    stops.sort((a, b) => a.seq - b.seq);
    for (let i = 1; i < stops.length; i++) {
      if (stops[i]?.seq === stops[i - 1]?.seq) {
        throw new Error(`${f}: trip ${tripId} repeats stop_sequence ${stops[i]?.seq ?? ''}`);
      }
    }
    for (const patternId of patternsByTrip.get(tripId) ?? []) {
      for (const s of stops) rows.push([patternId, s.seq, s.stopId]);
    }
  }
  await insertRows(
    client,
    schema,
    'route_pattern_stops',
    [
      { name: 'route_pattern_id', type: 'text' },
      { name: 'route_pattern_stop_sequence', type: 'integer' },
      { name: 'stop_id', type: 'text' },
    ],
    rows,
  );
}

export async function countRows(client: ClientBase, schema: string): Promise<RowCounts> {
  const counts = {} as RowCounts;
  for (const table of stagedTables) {
    const res = await client.query<{ n: string }>(`SELECT count(*) AS n FROM "${schema}".${table}`);
    counts[table] = Number(res.rows[0]?.n ?? 0);
  }
  return counts;
}

/**
 * Replaces the staging schema with the contents of the zip and returns row counts.
 * Runs in its own transaction; on any error it rolls back and rethrows.
 */
export async function loadStaging(
  client: ClientBase,
  zipPath: string,
  schema: string = STAGING_SCHEMA,
): Promise<RowCounts> {
  if (schema === 'gtfs' || !/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`refusing to stage into schema ${schema}`);
  }
  const zip = await openZip(zipPath);
  try {
    await client.query('BEGIN');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.query('SELECT gtfs_create_static_tables($1)', [schema]);
    await loadRoutes(client, zip, schema);
    await loadShapes(client, zip, schema);
    await loadStops(client, zip, schema);
    await loadRoutePatterns(client, zip, schema);
    await loadTrips(client, zip, schema);
    await loadRoutePatternStops(client, zip, schema);
    // Deferred keys (route_patterns <-> trips) are checked here.
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    const counts = await countRows(client, schema);
    await client.query('COMMIT');
    return counts;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    zip.close();
  }
}
