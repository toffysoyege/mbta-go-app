// Prepares otp/graph/ for an OTP 2.10.0 graph build (PLAN items 1.8a, 1.8c):
// the OSM extract clipped to the MBTA area, the same GTFS zip the importer
// made active, and the config files from otp/config/.

import { copyFile, link, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ClientBase } from 'pg';
import { checkGtfsZip } from '../gtfs/validate.js';
import { CLIPPED_OSM_FILE } from './clip.js';

export const OSM_URL =
  'https://download.geofabrik.de/north-america/us/massachusetts-latest.osm.pbf';
// The graph is built from the clipped extract (see clip.ts), not the statewide one.
export const OSM_FILE = CLIPPED_OSM_FILE;
export const GTFS_FILE = 'mbta-gtfs.zip';
// router-config.json holds the Bluebikes GBFS updater (PLAN Phase 7). OTP reads
// it when the server starts, so changing it needs a restart, not a new graph.
export const CONFIG_FILES = ['build-config.json', 'otp-config.json', 'router-config.json'] as const;

interface BuildConfig {
  transitFeeds?: { type?: string; source?: string }[];
  osm?: { source?: string }[];
}

/** Checks that build-config.json points at exactly the files this script provides. */
export async function checkBuildConfig(configDir: string): Promise<string[]> {
  const config = JSON.parse(
    await readFile(join(configDir, 'build-config.json'), 'utf8'),
  ) as BuildConfig;
  const problems: string[] = [];
  const gtfs = (config.transitFeeds ?? []).filter((f) => f.type === 'gtfs').map((f) => f.source);
  const osm = (config.osm ?? []).map((o) => o.source);
  if (gtfs.length !== 1 || gtfs[0] !== GTFS_FILE) {
    problems.push(`build-config.json should list one GTFS feed, ${GTFS_FILE}`);
  }
  if (osm.length !== 1 || osm[0] !== OSM_FILE) {
    problems.push(`build-config.json should list one OSM source, ${OSM_FILE}`);
  }
  return problems;
}

/**
 * Confirms the GTFS zip is the version the importer made active, so OTP and
 * PostgreSQL describe the same schedule. Returns a problem, or null if they match.
 */
export async function gtfsMatchesActive(
  client: ClientBase,
  gtfsPath: string,
): Promise<string | null> {
  const check = await checkGtfsZip(gtfsPath);
  if (!check.ok) return `GTFS zip fails its check: ${check.problems.join('; ')}`;
  const active = await client.query<{ v: string | null }>(
    `SELECT gtfs_import_feed_version AS v FROM gtfs_imports WHERE gtfs_import_status = 'active'`,
  );
  const row = active.rows[0];
  if (row === undefined) return 'no GTFS version is active yet; run make import first';
  const zipVersion = check.feedInfo?.feedVersion ?? null;
  if (zipVersion === null || row.v === null) {
    return 'cannot confirm the GTFS zip matches the active import: a feed_version is missing';
  }
  if (zipVersion !== row.v) {
    return `GTFS zip is "${zipVersion}" but the active import is "${row.v}"; run make import first`;
  }
  return null;
}

/** Hard-links when possible (the OSM extract is hundreds of MB), else copies. */
async function linkOrCopy(from: string, to: string): Promise<void> {
  await rm(to, { force: true });
  try {
    await link(from, to);
  } catch {
    await copyFile(from, to);
  }
}

export interface PreparedFile {
  name: string;
  bytes: number;
}

export async function prepareOtpInputs(opts: {
  osmPath: string;
  gtfsPath: string;
  configDir: string;
  outDir: string;
}): Promise<PreparedFile[]> {
  const problems = await checkBuildConfig(opts.configDir);
  if (problems.length > 0) throw new Error(problems.join('; '));
  await stat(opts.osmPath); // fails clearly if the extract is missing
  await mkdir(opts.outDir, { recursive: true });

  // OTP picks up any *.osm.pbf it finds in the folder, so drop older extracts
  // (such as the statewide one from 1.8a) instead of building from two.
  for (const name of await readdir(opts.outDir)) {
    if (name.endsWith('.osm.pbf') && name !== OSM_FILE) await rm(join(opts.outDir, name));
  }

  await linkOrCopy(opts.osmPath, join(opts.outDir, OSM_FILE));
  await copyFile(opts.gtfsPath, join(opts.outDir, GTFS_FILE));
  for (const name of CONFIG_FILES) {
    await copyFile(join(opts.configDir, name), join(opts.outDir, basename(name)));
  }

  const files: PreparedFile[] = [];
  for (const name of (await readdir(opts.outDir)).sort()) {
    files.push({ name, bytes: (await stat(join(opts.outDir, name))).size });
  }
  return files;
}
