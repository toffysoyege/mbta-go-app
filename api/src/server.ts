// make api: start the API server on 127.0.0.1:API_PORT (default 3000).

import pg from 'pg';
import { createClient } from 'redis';
import { dbSettings } from '../../db/connection.js';
import { redisUrl, RedisVehicleStore } from '../../workers/src/vehicles/redis-store.js';
import { bikeKeys, readLatest } from '../../workers/src/bikes/store.js';
import { buildApp } from './app.js';

const port = Number(process.env['API_PORT'] ?? 3000);
const db = new pg.Pool({ ...dbSettings(), max: 10 });
// PostgreSQL restarting ends idle connections with an error event. Unhandled, it
// would crash the API; handled, queries fail until it is back and the in-memory
// copies answer meanwhile (PLAN 6.1d). The message names no data.
db.on('error', (e: Error) => console.error(`PostgreSQL: ${e.message}`));

// Live vehicles come from Redis (filled by make vehicles). The client
// reconnects by itself, so a Redis restart only pauses live updates.
// Commands fail at once while Redis is down instead of queueing (PLAN 6.1c), so
// the live socket can say "store down" and the map falls back to PostgreSQL.
const redis = createClient({ url: redisUrl(), disableOfflineQueue: true });
const subscriber = redis.duplicate();
for (const c of [redis, subscriber])
  c.on('error', (e: Error) => console.error(`Redis: ${e.message}`));
await Promise.all([redis.connect(), subscriber.connect()]);

const app = await buildApp({
  tilesDir: process.env['TILES_DIR'] ?? 'data/tiles',
  db,
  otpUrl: process.env['OTP_URL'] ?? `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`,
  live: {
    // LIVE_REDIS_PREFIX keeps test runs (Playwright) apart from the real live keys.
    store: new RedisVehicleStore(redis, process.env['LIVE_REDIS_PREFIX'] ?? 'live:'),
    subscriber,
    ...(process.env['LIVE_HEARTBEAT_MS']
      ? { heartbeatMs: Number(process.env['LIVE_HEARTBEAT_MS']) }
      : {}),
  },
  // Predictions for the trips riders follow, written by make predictions.
  predictions: { redis, keyPrefix: process.env['LIVE_REDIS_PREFIX'] ?? 'live:' },
  // Fares, map lines, and stations in memory too, for PostgreSQL outages (PLAN 6.1d).
  warm: true,
  // /api/health pings Redis and reads the feed times (PLAN 6.2).
  health: { redis },
  // Bluebikes (PLAN Phase 7): off until every gate passes; then BLUEBIKES_ENABLED=true.
  bikes: {
    enabled: process.env['BLUEBIKES_ENABLED'] === 'true',
    latest: () => readLatest(redis, bikeKeys(process.env['LIVE_REDIS_PREFIX'] ?? 'live:')),
  },
  logger: true,
});
app.addHook('onClose', async () => {
  await db.end();
  await Promise.all([subscriber.quit(), redis.quit()]);
});
// 127.0.0.1 locally; API_HOST=0.0.0.0 inside the production container, where
// only the reverse proxy reaches it (docker-compose.prod.yml publishes no API port).
await app.listen({ host: process.env['API_HOST'] ?? '127.0.0.1', port });
