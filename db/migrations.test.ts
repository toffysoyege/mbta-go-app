import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { namingViolations, readSchemaInfo, type SchemaInfo } from './naming.js';
import { createTestDatabase, type TestDatabase } from './test-db.js';

const staticTables = [
  'gtfs.route_pattern_stops',
  'gtfs.route_patterns',
  'gtfs.routes',
  'gtfs.shapes',
  'gtfs.stops',
  'gtfs.trips',
  'public.gtfs_imports',
  'public.places',
  'public.vehicles_current',
  'public.vehicle_samples',
  'public.alerts',
  'public.fare_products',
  'public.fare_coverage',
  'public.fare_transfer_rules',
];

describe('namingViolations', () => {
  const base: SchemaInfo = {
    tables: ['gtfs.trips'],
    columns: [
      { table: 'gtfs.trips', column: 'trip_id' },
      { table: 'gtfs.trips', column: 'route_id' },
      { table: 'gtfs.trips', column: 'trip_headsign' },
    ],
    primaryKeys: { 'gtfs.trips': ['trip_id'] },
    foreignKeys: [{ table: 'gtfs.trips', column: 'route_id', referencedColumn: 'route_id' }],
  };

  it('accepts prefixed columns and foreign keys that keep the referenced name', () => {
    expect(namingViolations(base)).toEqual([]);
  });

  it('rejects a column without the entity prefix', () => {
    const info = {
      ...base,
      columns: [...base.columns, { table: 'gtfs.trips', column: 'headsign' }],
    };
    expect(namingViolations(info)).toEqual(['gtfs.trips.headsign: does not start with trip_']);
  });

  it('rejects a foreign key that renames the referenced key', () => {
    const info: SchemaInfo = {
      ...base,
      columns: [...base.columns, { table: 'gtfs.trips', column: 'shape' }],
      foreignKeys: [
        ...base.foreignKeys,
        { table: 'gtfs.trips', column: 'shape', referencedColumn: 'shape_id' },
      ],
    };
    expect(namingViolations(info)).toHaveLength(1);
  });

  it('allows the live tables their unenforced route_id and trip_id, and nobody else', () => {
    const live: SchemaInfo = {
      tables: ['public.vehicles_current'],
      columns: [
        { table: 'public.vehicles_current', column: 'vehicle_id' },
        { table: 'public.vehicles_current', column: 'route_id' },
        { table: 'public.vehicles_current', column: 'trip_id' },
      ],
      primaryKeys: { 'public.vehicles_current': ['vehicle_id'] },
      foreignKeys: [],
    };
    expect(namingViolations(live)).toEqual([]);
    const elsewhere = {
      ...base,
      columns: [...base.columns, { table: 'gtfs.trips', column: 'stop_id' }],
    };
    expect(namingViolations(elsewhere)).toEqual(['gtfs.trips.stop_id: does not start with trip_']);
  });

  it('rejects a primary key not named <entity>_id', () => {
    const info = { ...base, primaryKeys: { 'gtfs.trips': ['trip_headsign'] } };
    expect(namingViolations(info)).toEqual([
      'gtfs.trips: primary key trip_headsign should be trip_id',
    ]);
  });

  it('rejects uppercase names and unregistered tables', () => {
    const info: SchemaInfo = {
      ...base,
      tables: [...base.tables, 'gtfs.extra'],
      columns: [...base.columns, { table: 'gtfs.trips', column: 'trip_Name' }],
    };
    expect(namingViolations(info)).toEqual([
      'gtfs.trips.trip_Name: not lowercase',
      'gtfs.extra: no entity prefix registered in db/naming.ts',
    ]);
  });
});

describe('migrations on an empty database', () => {
  let db: TestDatabase;
  let client: pg.Client;
  const migrate = (direction: 'up' | 'down') => db.migrate(direction);

  beforeAll(async () => {
    db = await createTestDatabase();
    client = db.client;
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('runs up and creates every static table', async () => {
    await migrate('up');
    const info = await readSchemaInfo(client, ['gtfs', 'public']);
    for (const table of staticTables) expect(info.tables).toContain(table);
  });

  it('follows the naming convention in every column', async () => {
    const info = await readSchemaInfo(client, ['gtfs', 'public']);
    expect(info.columns.length).toBeGreaterThan(30);
    expect(namingViolations(info)).toEqual([]);
  });

  it('allows at most one active GTFS import', async () => {
    await client.query(`INSERT INTO gtfs_imports (gtfs_import_status) VALUES ('active')`);
    await expect(
      client.query(`INSERT INTO gtfs_imports (gtfs_import_status) VALUES ('active')`),
    ).rejects.toThrow(/gtfs_imports_one_active/);
  });

  it('creates an identical staging schema through gtfs_create_static_tables', async () => {
    await client.query(`SELECT gtfs_create_static_tables('gtfs_staging')`);
    const columnsOf = async (schema: string) =>
      (
        await client.query<{ c: string }>(
          `SELECT table_name || '.' || column_name || ':' || data_type AS c
             FROM information_schema.columns WHERE table_schema = $1 ORDER BY 1`,
          [schema],
        )
      ).rows.map((r) => r.c);
    expect(await columnsOf('gtfs_staging')).toEqual(await columnsOf('gtfs'));
    await client.query(`DROP SCHEMA gtfs_staging CASCADE`);
  });

  it('runs down cleanly and leaves none of its objects behind', async () => {
    await migrate('down');
    const info = await readSchemaInfo(client, ['gtfs', 'public']);
    expect(info.tables.filter((t) => staticTables.includes(t))).toEqual([]);
    const schema = await client.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'gtfs'`);
    expect(schema.rowCount).toBe(0);
    const fn = await client.query(
      `SELECT 1 FROM pg_proc WHERE proname = 'gtfs_create_static_tables'`,
    );
    expect(fn.rowCount).toBe(0);
  });

  it('runs up again after down', async () => {
    await migrate('up');
    const info = await readSchemaInfo(client, ['gtfs', 'public']);
    expect(namingViolations(info)).toEqual([]);
  });
});
