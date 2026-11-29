// make vehicles: run the one MBTA V3 vehicle stream, keep the latest state in
// Redis with change signals (PLAN 3.4), mirror it into PostgreSQL every 30 s
// with samples and 7-day retention (PLAN 3.5), and print counts. Logs
// carry counts only, never positions. Stops on Ctrl-C, or after --seconds N.

import pg from 'pg';
import { createClient } from 'redis';
import { dbSettings } from '../../../db/connection.js';
import { FLUSH_INTERVAL_MS, flushCurrent, pruneSamples, writeSamples } from './pg-writer.js';
import { redisUrl, RedisVehicleStore } from './redis-store.js';
import type { VehicleChange } from './state.js';
import { VehicleState } from './state.js';
import { runVehicleStream, vehiclesUrl } from './stream.js';

const args = process.argv.slice(2);
const secondsArg = args.indexOf('--seconds');
const seconds = secondsArg >= 0 ? Number(args[secondsArg + 1]) : null;
// --url points the worker at another V3, such as scripts/fake-v3.ts in smoke runs.
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : undefined;
const apiKey = process.env['MBTA_API_KEY'] || undefined;
if (!apiKey) {
  console.warn('MBTA_API_KEY is not set: connecting without a key (MBTA limits keyless use).');
}

const redis = createClient({ url: redisUrl() });
redis.on('error', (err: Error) => console.error(`Redis: ${err.message}`));
await redis.connect();
const store = new RedisVehicleStore(redis);

// Apply changes to Redis strictly in order, one after another.
let queue = Promise.resolve();
let redisFailures = 0;
const toRedis = (change: VehicleChange) => {
  queue = queue
    .then(() => store.apply(change))
    .then(
      () => undefined,
      (err: unknown) => {
        redisFailures++;
        console.error(`Redis write failed: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
};

const state = new VehicleState();
const abort = new AbortController();
process.on('SIGINT', () => abort.abort());
if (seconds !== null) setTimeout(() => abort.abort(), seconds * 1000);

const byRoute = () => {
  const routes = new Map<string, number>();
  for (const v of state.all())
    routes.set(v.routeId ?? '(none)', (routes.get(v.routeId ?? '(none)') ?? 0) + 1);
  return routes;
};
const report = setInterval(() => {
  console.log(`${new Date().toISOString()} vehicles ${state.size} on ${byRoute().size} routes`);
}, 30_000);

// PLAN 3.5: every 30 s, mirror the state into vehicles_current and take one
// sample per vehicle; prune samples older than 7 days once an hour.
// One pooled connection, so a PostgreSQL restart only fails a few flushes
// instead of ending the one V3 stream (PLAN 6.1d).
const pgPool = new pg.Pool({ ...dbSettings(), max: 1 });
pgPool.on('error', (e: Error) => console.error(`PostgreSQL: ${e.message}`));
const withPg = async <T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> => {
  const c = await pgPool.connect();
  try {
    return await fn(c);
  } finally {
    c.release();
  }
};
let flushing = false;
const flush = async () => {
  if (flushing) return; // never overlap two flushes
  flushing = true;
  try {
    // From the worker's own state, not Redis: with Redis down, PostgreSQL is
    // the map's fallback and must stay at most 30 s behind (PLAN 6.1c).
    const vehicles = state.all();
    const { r, samples } = await withPg(async (c) => ({
      r: await flushCurrent(c, vehicles),
      samples: await writeSamples(c, vehicles),
    }));
    console.log(
      `${new Date().toISOString()} postgres: ${r.upserted} updated, ${r.removed} removed, ${samples} samples`,
    );
  } catch (err) {
    console.error(`postgres flush failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    flushing = false;
  }
};
const flushTimer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
const prune = async () => {
  try {
    const n = await withPg((c) => pruneSamples(c));
    if (n > 0) console.log(`${new Date().toISOString()} postgres: pruned ${n} old samples`);
  } catch (err) {
    console.error(`sample prune failed: ${err instanceof Error ? err.message : String(err)}`);
  }
};
const pruneTimer = setInterval(() => void prune(), 3_600_000);
void prune();

const stats = await runVehicleStream({
  url: vehiclesUrl(base),
  apiKey,
  state,
  signal: abort.signal,
  onChange: toRedis,
  onStatus: (m) => console.log(`${new Date().toISOString()} ${m}`),
});
clearInterval(report);
clearInterval(flushTimer);
clearInterval(pruneTimer);
await queue;
await flush();
await pgPool.end();
await redis.quit();
console.log(
  `Stopped. ${state.size} vehicles on ${byRoute().size} routes; ` +
    `${stats.connects} connects, ${stats.events} events, ${stats.applied} applied, ` +
    `${stats.stale} stale, ${stats.nonRevenue} non-revenue, ${stats.invalid} invalid, ` +
    `${redisFailures} Redis write failures.`,
);
console.log(`Routes: ${[...byRoute().keys()].sort().join(' ')}`);
