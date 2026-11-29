// make failure-drill DRILL=otp: PLAN 6.1. Stops one Compose service with
// `docker compose stop` (the container keeps its configuration, so OTP comes
// back on the same graph), runs that failure row's checks against the real
// stack in-process, and always starts the service again and waits for it to be
// healthy. Prints one line per check; exits 1 if any failed.
//
// `--simulate` (PostgreSQL only) leaves Compose alone: the app reaches PostgreSQL
// through an in-process TCP pass-through (scripts/tcp-cut.ts) that is cut for
// the checks and restored afterwards. Use it only when Compose cannot be used;
// it is evidence, not the drill PLAN 6.1 asks for.

import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { createClient } from 'redis';
import { dbSettings } from '../db/connection.js';
import { buildApp } from '../api/src/app.js';
import { DRILLS, runChecks, type Drill, type DrillService } from '../api/src/failure-checks.js';
import { redisUrl, RedisVehicleStore } from '../workers/src/vehicles/redis-store.js';
import { TcpCut } from './tcp-cut.js';

const run = promisify(execFile);
const service = process.argv[2] as DrillService | undefined;
const simulate = process.argv.includes('--simulate');
if (!service || !(service in DRILLS) || (simulate && service !== 'postgres')) {
  console.error(`Usage: failure-drill <${Object.keys(DRILLS).join('|')}> | postgres --simulate`);
  process.exit(2);
}
const otpUrl = process.env['OTP_URL'] ?? `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`;

async function compose(...args: string[]) {
  await run('docker', ['compose', ...args], { timeout: 600_000 });
}

/** Waits for the service's health check (Compose) to say healthy. */
async function waitHealthy(name: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const { stdout } = await run('docker', [
      'compose',
      'ps',
      '--format',
      '{{.Service}} {{.Health}}',
    ]);
    if (stdout.split('\n').some((l) => l.trim() === `${name} healthy`)) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`${name} did not become healthy in ${timeoutMs / 1000} s`);
}

const settings = dbSettings();
const pass = simulate ? new TcpCut({ host: settings.host, port: settings.port }) : null;
const db = new pg.Pool({
  ...settings,
  ...(pass ? { host: '127.0.0.1', port: await pass.open() } : {}),
  max: 4,
});
db.on('error', () => undefined); // a PostgreSQL drill expects errors (see api/src/server.ts)
// As in api/src/server.ts: commands fail at once while Redis is down.
const redis = createClient({ url: redisUrl(), disableOfflineQueue: true });
const subscriber = redis.duplicate();
for (const c of [redis, subscriber]) c.on('error', () => undefined); // a Redis drill expects errors
await Promise.all([redis.connect(), subscriber.connect()]);
const app = await buildApp({
  tilesDir: process.env['TILES_DIR'] ?? 'data/tiles',
  db,
  otpUrl,
  // Live vehicles under the drill's own prefix, with quick heartbeats.
  live: { store: new RedisVehicleStore(redis, 'drill:'), subscriber, heartbeatMs: 500 },
  predictions: { redis, keyPrefix: 'drill:' },
  // As in api/src/server.ts: /api/health pings this client, so a stopped Redis
  // reads "down" (without it, the row reads "off", meaning not configured).
  health: { redis },
  warm: true,
  // The geocoder as the server would have it (GEOCODER_URL), so its row is real.
  logger: false,
});
await app.listen({ host: '127.0.0.1', port: 0 });

let failed = 0;
const report = async (checks: Parameters<typeof runChecks>[1], on = app) => {
  for (const r of await runChecks(on, checks)) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.detail}`);
    if (!r.ok) failed++;
  }
};
/** PLAN 6.1e: a second app, started while the service is down, with its own pool. */
const coldReport = async (checks: Parameters<typeof runChecks>[1]) => {
  console.log('Starting a second API with the service down...');
  const coldDb = new pg.Pool({
    ...settings,
    ...(pass ? { host: '127.0.0.1', port: pass.port } : {}),
    max: 2,
  });
  coldDb.on('error', () => undefined);
  const cold = await buildApp({
    tilesDir: process.env['TILES_DIR'] ?? 'data/tiles',
    db: coldDb,
    otpUrl,
    warm: true,
    logger: false,
  });
  try {
    await cold.ready();
    await report(checks, cold);
  } finally {
    await cold.close();
    await coldDb.end();
  }
};
const drill: Drill = DRILLS[service];
if (pass) {
  console.log('SIMULATED: cutting the connection to PostgreSQL (Compose untouched)...');
  await pass.cut();
  try {
    await report(drill.checks);
    if (drill.coldStart) await coldReport(drill.coldStart);
  } finally {
    await pass.open();
    console.log('SIMULATED: connection to PostgreSQL restored.');
    await app.close();
    await db.end();
    await Promise.all([redis.quit(), subscriber.quit()]).catch(() => undefined);
  }
  process.exit(failed ? 1 : 0);
}
if (drill.compose) {
  // Whatever happens, never leave the service stopped.
  const name = drill.compose;
  const rescue = (err: unknown) => {
    console.error(
      `Drill crashed (${err instanceof Error ? err.message : String(err)}); starting ${name}.`,
    );
    execFileSync('docker', ['compose', 'start', name], { stdio: 'inherit' });
    process.exit(1);
  };
  process.on('uncaughtException', rescue);
  process.on('unhandledRejection', rescue);
  console.log(`Stopping ${drill.compose}...`);
  await compose('stop', drill.compose);
} else {
  console.log(`Nothing to stop: ${drill.note ?? ''}`);
}
try {
  await report(drill.checks);
  if (drill.coldStart) await coldReport(drill.coldStart);
} finally {
  if (drill.compose) {
    console.log(`Starting ${drill.compose} again...`);
    await compose('start', drill.compose);
    await waitHealthy(drill.compose, 600_000);
    console.log(`${drill.compose} is healthy.`);
  }
}
try {
  if (drill.after) await report(drill.after);
} finally {
  await app.close();
  await db.end();
  const keys = await redis.keys('drill:*');
  if (keys.length) await redis.del(keys);
  await Promise.all([redis.quit(), subscriber.quit()]).catch(() => undefined);
}
process.exit(failed ? 1 : 0);
