// Full GTFS import (PLAN items 1.7, 1.9): validate, load staging, compare its
// row counts with the active import, then swap staging into the active `gtfs`
// schema in one transaction and record the version in gtfs_imports. Any
// failure before the swap leaves the previous version active.
//
// Because every import replaces the whole `gtfs` schema with a fresh copy built
// by gtfs_create_static_tables(), a later migration that changes a GTFS table
// must change that function too, or the next import will undo it.

import type { ClientBase } from 'pg';
import { MAX_ROW_DROP, rowCountProblems } from './row-check.js';
import { countRows, loadStaging, STAGING_SCHEMA, type RowCounts } from './staging.js';
import { checkGtfsZip } from './validate.js';

export const ACTIVE_SCHEMA = 'gtfs';
const RETIRING_SCHEMA = 'gtfs_retiring';

/** Advisory lock key shared by every importer, so only one runs at a time. */
export const IMPORT_LOCK_KEY = 7_264_381_001;

export interface ImportResult {
  gtfsImportId: number;
  feedVersion: string | null;
  counts: RowCounts;
}

export class ImportFailedError extends Error {
  constructor(
    message: string,
    readonly gtfsImportId: number | null,
  ) {
    super(message);
    this.name = 'ImportFailedError';
  }
}

/** GTFS dates are YYYYMMDD; returns YYYY-MM-DD, or null when absent or malformed. */
export function gtfsDate(value: string | null): string | null {
  const m = value === null ? null : /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  return m ? `${m[1] ?? ''}-${m[2] ?? ''}-${m[3] ?? ''}` : null;
}

export async function activeImport(
  client: ClientBase,
): Promise<{ gtfs_import_id: number; gtfs_import_feed_version: string | null } | null> {
  const res = await client.query<{
    gtfs_import_id: string;
    gtfs_import_feed_version: string | null;
  }>(
    `SELECT gtfs_import_id, gtfs_import_feed_version FROM gtfs_imports
      WHERE gtfs_import_status = 'active'`,
  );
  const row = res.rows[0];
  return row
    ? {
        gtfs_import_id: Number(row.gtfs_import_id),
        gtfs_import_feed_version: row.gtfs_import_feed_version,
      }
    : null;
}

export async function importGtfs(
  client: ClientBase,
  zipPath: string,
  opts: { maxRowDrop?: number } = {},
): Promise<ImportResult> {
  const locked = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [
    IMPORT_LOCK_KEY,
  ]);
  if (locked.rows[0]?.ok !== true) {
    throw new ImportFailedError('another GTFS import is already running', null);
  }

  let gtfsImportId: number | null = null;
  try {
    // A 'loading' row left by a crashed run can never finish.
    await client.query(
      `UPDATE gtfs_imports
          SET gtfs_import_status = 'failed', gtfs_import_finished_at = now(),
              gtfs_import_error = 'interrupted before finishing'
        WHERE gtfs_import_status = 'loading'`,
    );

    const check = await checkGtfsZip(zipPath);
    const inserted = await client.query<{ gtfs_import_id: string }>(
      `INSERT INTO gtfs_imports
         (gtfs_import_feed_version, gtfs_import_status, gtfs_import_start_date, gtfs_import_end_date)
       VALUES ($1, 'loading', $2, $3)
       RETURNING gtfs_import_id`,
      [
        check.feedInfo?.feedVersion ?? null,
        gtfsDate(check.feedInfo?.feedStartDate ?? null),
        gtfsDate(check.feedInfo?.feedEndDate ?? null),
      ],
    );
    gtfsImportId = Number(inserted.rows[0]?.gtfs_import_id);

    if (!check.ok) throw new Error(`GTFS check failed: ${check.problems.join('; ')}`);

    const counts = await loadStaging(client, zipPath, STAGING_SCHEMA);
    const previous = (await activeImport(client)) ? await countRows(client, ACTIVE_SCHEMA) : null;
    const problems = rowCountProblems(previous, counts, opts.maxRowDrop ?? MAX_ROW_DROP);
    if (problems.length > 0) {
      throw new Error(`row-count check failed: ${problems.join('; ')}`);
    }
    await swap(client, gtfsImportId);
    return { gtfsImportId, feedVersion: check.feedInfo?.feedVersion ?? null, counts };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Best effort: if the connection itself failed, still report the original error.
    if (gtfsImportId !== null) {
      await client
        .query(
          `UPDATE gtfs_imports
              SET gtfs_import_status = 'failed', gtfs_import_finished_at = now(),
                  gtfs_import_error = $2
            WHERE gtfs_import_id = $1`,
          [gtfsImportId, message.slice(0, 2000)],
        )
        .catch(() => undefined);
    }
    await client.query(`DROP SCHEMA IF EXISTS "${STAGING_SCHEMA}" CASCADE`).catch(() => undefined);
    throw new ImportFailedError(message, gtfsImportId);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [IMPORT_LOCK_KEY]).catch(() => undefined);
  }
}

/** Swaps staging in and records the new active version, all in one transaction. */
async function swap(client: ClientBase, gtfsImportId: number): Promise<void> {
  try {
    await client.query('BEGIN');
    await client.query(`DROP SCHEMA IF EXISTS "${RETIRING_SCHEMA}" CASCADE`);
    await client.query(`ALTER SCHEMA "${ACTIVE_SCHEMA}" RENAME TO "${RETIRING_SCHEMA}"`);
    await client.query(`ALTER SCHEMA "${STAGING_SCHEMA}" RENAME TO "${ACTIVE_SCHEMA}"`);
    await client.query(
      `UPDATE gtfs_imports SET gtfs_import_status = 'superseded'
        WHERE gtfs_import_status = 'active'`,
    );
    await client.query(
      `UPDATE gtfs_imports SET gtfs_import_status = 'active', gtfs_import_finished_at = now()
        WHERE gtfs_import_id = $1`,
      [gtfsImportId],
    );
    await client.query(`DROP SCHEMA "${RETIRING_SCHEMA}" CASCADE`);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}
