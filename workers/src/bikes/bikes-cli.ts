// make bikes: the Bluebikes worker (PLAN Phase 7). Reads the GBFS manifest the
// spec names, picks version 2.3 from its gbfs_versions list (stopping if no
// version OTP 2.10.0 reads is offered, gate 1), then reads station_information
// on start and once a day, and station_status at the feed's ttl (at least
// 30 s). Writes the latest status to Redis and changed statuses to PostgreSQL
// (workers/src/bikes/store.ts). Stops on Ctrl-C, or after --once.

import pg from 'pg';
import { createClient } from 'redis';
import { dbSettings } from '../../../db/connection.js';
import { redisUrl } from '../vehicles/redis-store.js';
import {
  chooseVersion,
  feedUrl,
  GBFS_MANIFEST_URL,
  parseManifest,
  parseStations,
  parseStatus,
  refreshMs,
  type BikeStation,
  type BikeStatus,
} from './gbfs.js';
import { insertChangedStatus, upsertStations, writeLatest } from './store.js';

const once = process.argv.includes('--once');
const DAY_MS = 86_400_000;

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
  return res.json();
}

// 1. Which version, and where its feeds are.
const top = parseManifest(await getJson(GBFS_MANIFEST_URL));
const versionsUrl = feedUrl(top, 'gbfs_versions');
const chosen = versionsUrl ? chooseVersion(await getJson(versionsUrl)) : null;
if (!chosen) {
  console.error(
    `bikes: the feed offers no GBFS version OTP 2.10.0 reads (manifest ${top.version}); bike routing stays off`,
  );
  process.exit(1);
}
const manifest = parseManifest(await getJson(chosen.url));
const infoUrl = feedUrl(manifest, 'station_information');
const statusUrl = feedUrl(manifest, 'station_status');
if (!infoUrl || !statusUrl) {
  console.error('bikes: the 2.3 manifest lists no station_information or station_status');
  process.exit(1);
}
console.log(`bikes: GBFS ${chosen.version} from ${new URL(chosen.url).host}`);

const db = new pg.Client(dbSettings());
db.on('error', (e: Error) => console.error(`PostgreSQL: ${e.message}`));
await db.connect();
const redis = createClient({ url: redisUrl() });
redis.on('error', (e: Error) => console.error(`Redis: ${e.message}`));
await redis.connect();

let stations = new Map<string, BikeStation>();
let infoAt = 0;
let ttl = manifest.ttl;
const last = new Map<string, BikeStatus>();

const tick = async () => {
  const now = new Date();
  const stamp = now.toISOString();
  try {
    if (Date.now() - infoAt > DAY_MS) {
      const body = (await getJson(infoUrl)) as { last_updated?: number };
      const list = parseStations(body);
      stations = new Map(list.map((s) => [s.station_id, s]));
      const updated = body.last_updated ? new Date(body.last_updated * 1000).toISOString() : null;
      await upsertStations(db, list, updated, now);
      infoAt = Date.now();
      console.log(`${stamp} bikes: ${list.length} stations`);
    }
    const body = (await getJson(statusUrl)) as { ttl?: number };
    if (typeof body.ttl === 'number') ttl = body.ttl;
    const statuses = parseStatus(body);
    await writeLatest(redis, statuses, stations, chosen.version, now);
    const added = await insertChangedStatus(db, statuses, last, now);
    const renting = statuses.filter((s) => s.is_renting && (s.bikes ?? 0) > 0).length;
    console.log(
      `${stamp} bikes: ${statuses.length} statuses, ${renting} with bikes to rent, ${added} changed`,
    );
  } catch (e) {
    // Keep the last good status; its check time ages, and after 15 minutes the
    // API hides bike options (SPEC-DETAILED failure table).
    console.error(`${stamp} bikes: ${(e as Error).message}; keeping the last status`);
  }
};

const abort = new AbortController();
process.on('SIGINT', () => abort.abort());
process.on('SIGTERM', () => abort.abort());
await tick();
if (!once) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = () => {
    timer = setTimeout(() => {
      void tick().then(loop);
    }, refreshMs(ttl));
  };
  loop();
  await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve()));
  clearTimeout(timer);
}
await db.end();
await redis.quit();
