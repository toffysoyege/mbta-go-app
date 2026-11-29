// Checks database names against the convention in CLAUDE.md and docs/SPEC.md section 5:
// - every column starts with its entity name, or is a foreign key that keeps the
//   name of the key it points to (trips.route_id);
// - a single-column primary key is <entity>_id;
// - all names are lowercase.

import type { ClientBase } from 'pg';

/** Entity prefix for every table we own, keyed by "schema.table". */
export const tablePrefixes: Readonly<Record<string, string>> = {
  'gtfs.routes': 'route',
  'gtfs.route_patterns': 'route_pattern',
  'gtfs.trips': 'trip',
  'gtfs.shapes': 'shape',
  'gtfs.stops': 'stop',
  'gtfs.route_pattern_stops': 'route_pattern_stop',
  'public.gtfs_imports': 'gtfs_import',
  'public.places': 'place',
  'public.vehicles_current': 'vehicle',
  'public.vehicle_samples': 'vehicle_sample',
  'public.alerts': 'alert',
  'public.fare_products': 'fare_product',
  'public.fare_coverage': 'fare_coverage',
  'public.fare_transfer_rules': 'fare_transfer',
  'public.trip_metrics': 'trip_metric',
  'public.bike_stations': 'bike_station',
  // CLAUDE.md: bike station status columns use the bs_status_ prefix.
  'public.bike_station_status': 'bs_status',
};

/**
 * Columns that name another entity's key without a foreign key. SPEC 5 lists
 * exactly these on the live tables and says why: live feeds can mention a
 * trip or route before the next schedule import, and a foreign key would
 * reject those rows. They keep the referenced key's name, as a foreign key would.
 */
export const unenforcedReferences: Readonly<Record<string, readonly string[]>> = {
  'public.vehicles_current': ['route_id', 'trip_id', 'stop_id'],
  'public.vehicle_samples': ['vehicle_id', 'route_id', 'trip_id'],
};

/** Tables created by tools, not by us, so the convention does not apply. */
export const toolOwnedTables: readonly string[] = [
  'public.pgmigrations', // node-pg-migrate bookkeeping
  'public.spatial_ref_sys', // PostGIS
];

export interface ColumnInfo {
  table: string; // "schema.table"
  column: string;
}

export interface ForeignKeyColumn extends ColumnInfo {
  referencedColumn: string;
}

export interface SchemaInfo {
  tables: string[];
  columns: ColumnInfo[];
  primaryKeys: Record<string, string[]>;
  foreignKeys: ForeignKeyColumn[];
}

const lowercase = /^[a-z][a-z0-9_]*$/;

/** Returns one message per violation; an empty list means the schema follows the convention. */
export function namingViolations(info: SchemaInfo): string[] {
  const violations: string[] = [];
  const fkNames = new Map<string, string>();
  for (const fk of info.foreignKeys) {
    fkNames.set(`${fk.table}.${fk.column}`, fk.referencedColumn);
  }

  for (const table of info.tables) {
    if (toolOwnedTables.includes(table)) continue;
    const tableName = table.split('.')[1] ?? table;
    if (!lowercase.test(tableName)) violations.push(`${table}: table name is not lowercase`);
    const prefix = tablePrefixes[table];
    if (prefix === undefined) {
      violations.push(`${table}: no entity prefix registered in db/naming.ts`);
      continue;
    }

    const pk = info.primaryKeys[table] ?? [];
    if (pk.length === 1 && pk[0] !== `${prefix}_id`) {
      violations.push(`${table}: primary key ${pk[0] ?? ''} should be ${prefix}_id`);
    }

    for (const { column } of info.columns.filter((c) => c.table === table)) {
      if (!lowercase.test(column)) violations.push(`${table}.${column}: not lowercase`);
      const referenced = fkNames.get(`${table}.${column}`);
      const hasPrefix = column.startsWith(`${prefix}_`);
      const keepsReferencedName = referenced !== undefined && referenced === column;
      const unenforced = unenforcedReferences[table]?.includes(column) === true;
      if (!hasPrefix && !keepsReferencedName && !unenforced) {
        violations.push(
          referenced === undefined
            ? `${table}.${column}: does not start with ${prefix}_`
            : `${table}.${column}: foreign key to ${referenced} should be named ${referenced} or start with ${prefix}_`,
        );
      }
    }
  }
  return violations;
}

/** Reads tables, columns, and keys for the given schemas from a live database. */
export async function readSchemaInfo(client: ClientBase, schemas: string[]): Promise<SchemaInfo> {
  const tables = await client.query<{ name: string }>(
    `SELECT table_schema || '.' || table_name AS name
       FROM information_schema.tables
      WHERE table_schema = ANY($1) AND table_type = 'BASE TABLE'
      ORDER BY 1`,
    [schemas],
  );
  const columns = await client.query<ColumnInfo>(
    `SELECT table_schema || '.' || table_name AS table, column_name AS column
       FROM information_schema.columns
      WHERE table_schema = ANY($1)
      ORDER BY table_schema, table_name, ordinal_position`,
    [schemas],
  );
  const keys = await client.query<{
    table: string;
    type: 'p' | 'f';
    column: string;
    referenced_column: string | null;
  }>(
    `SELECT n.nspname || '.' || t.relname AS table,
            c.contype AS type,
            a.attname AS column,
            af.attname AS referenced_column
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       CROSS JOIN LATERAL unnest(c.conkey, coalesce(c.confkey, c.conkey)) AS k(col, refcol)
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.col
       LEFT JOIN pg_attribute af ON c.contype = 'f' AND af.attrelid = c.confrelid AND af.attnum = k.refcol
      WHERE c.contype IN ('p', 'f') AND n.nspname = ANY($1)`,
    [schemas],
  );

  const primaryKeys: Record<string, string[]> = {};
  const foreignKeys: ForeignKeyColumn[] = [];
  for (const row of keys.rows) {
    if (row.type === 'p') {
      (primaryKeys[row.table] ??= []).push(row.column);
    } else if (row.referenced_column !== null) {
      foreignKeys.push({
        table: row.table,
        column: row.column,
        referencedColumn: row.referenced_column,
      });
    }
  }
  return {
    tables: tables.rows.map((r) => r.name),
    columns: columns.rows,
    primaryKeys,
    foreignKeys,
  };
}
