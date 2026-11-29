// make alerts: poll MBTA V3 alerts every 60 s with If-Modified-Since into the
// alerts table. After every successful check (200 or 304) it records the time
// in Redis (live:alerts:checked_at) for the "Alerts may be out of date"
// banner. Stops on Ctrl-C, or after --once / --seconds N.

import pg from 'pg';
import { createClient } from 'redis';
import { dbSettings } from '../../../db/connection.js';
import { redisUrl } from '../vehicles/redis-store.js';
import { ALERTS_INTERVAL_MS, alertsUrl, pollAlerts, replaceAlerts } from './alerts.js';

const args = process.argv.slice(2);
const once = args.includes('--once');
const urlArg = args.indexOf('--url');
const url = alertsUrl(urlArg >= 0 ? args[urlArg + 1] : undefined);
const apiKey = process.env['MBTA_API_KEY'] || undefined;
if (!apiKey)
  console.warn('MBTA_API_KEY is not set: polling without a key (MBTA limits keyless use).');

const db = new pg.Client(dbSettings());
await db.connect();
const redis = createClient({ url: redisUrl() });
redis.on('error', (e: Error) => console.error(`Redis: ${e.message}`));
await redis.connect();

let lastModified: string | null = null;
const tick = async () => {
  const now = new Date();
  const result = await pollAlerts({ url, apiKey, lastModified });
  const stamp = now.toISOString();
  if (result.status === 'error') {
    console.error(`${stamp} alerts: ${result.reason}; keeping the previous alerts`);
    return;
  }
  if (result.status === 'ok') {
    const r = await replaceAlerts(db, result.alerts, now);
    lastModified = result.lastModified;
    console.log(`${stamp} alerts: ${result.alerts.length} current (${r.removed} ended)`);
  } else {
    console.log(`${stamp} alerts: not modified`);
  }
  await redis.set('live:alerts:checked_at', stamp);
};

const abort = new AbortController();
process.on('SIGINT', () => abort.abort());
await tick();
if (!once) {
  const timer = setInterval(() => void tick(), ALERTS_INTERVAL_MS);
  await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve()));
  clearInterval(timer);
}
await db.end();
await redis.quit();
