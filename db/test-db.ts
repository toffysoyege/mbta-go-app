// Test helper: a throwaway PostgreSQL database, created fresh and dropped afterwards.

import { randomBytes } from 'node:crypto';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { dbSettings, migrationsDir } from './connection.js';

export interface TestDatabase {
  name: string;
  client: pg.Client;
  /** Opens another connection to the same database. */
  connect(): Promise<pg.Client>;
  migrate(direction: 'up' | 'down'): Promise<void>;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const settings = dbSettings();
  const name = `livetmap_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ ...settings, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const extra: pg.Client[] = [];
  const connect = async () => {
    const c = new pg.Client({ ...settings, database: name });
    await c.connect();
    return c;
  };
  const client = await connect();

  return {
    name,
    client,
    connect: async () => {
      const c = await connect();
      extra.push(c);
      return c;
    },
    migrate: async (direction) => {
      await runner({
        dbClient: client,
        dir: migrationsDir,
        direction,
        migrationsTable: 'pgmigrations',
        // Down runs one migration by default; roll back all of them.
        ...(direction === 'down' ? { count: Infinity } : {}),
        log: () => undefined,
      });
    },
    drop: async () => {
      for (const c of [client, ...extra]) await c.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.end();
    },
  };
}
