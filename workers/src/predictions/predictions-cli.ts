// make predictions: every 15 s, ask MBTA V3 once for the predictions of every
// trip a rider is following (the API marks them active), and keep them in
// Redis. No active trips means no request at all. Logs counts only.
// --once polls one time; --seconds N stops after N seconds; --trip ID marks
// a trip active first (for a manual check).

import { createClient } from 'redis';
import { redisUrl } from '../vehicles/redis-store.js';
import {
  activeTrips,
  markActive,
  pollPredictions,
  PREDICTIONS_INTERVAL_MS,
  storePredictions,
  TRIP_ID_PATTERN,
} from './predictions.js';

const args = process.argv.slice(2);
const once = args.includes('--once');
const secondsArg = args.indexOf('--seconds');
const seconds = secondsArg >= 0 ? Number(args[secondsArg + 1]) : null;
const tripArg = args.indexOf('--trip');
const prefix = process.env['LIVE_REDIS_PREFIX'] ?? 'live:';
const apiKey = process.env['MBTA_API_KEY'] || undefined;
if (!apiKey)
  console.warn('MBTA_API_KEY is not set: polling without a key (MBTA limits keyless use).');

const redis = createClient({ url: redisUrl() });
redis.on('error', (e: Error) => console.error(`Redis: ${e.message}`));
await redis.connect();
if (tripArg >= 0) {
  const trip = args[tripArg + 1] ?? '';
  if (!TRIP_ID_PATTERN.test(trip)) {
    console.error('--trip needs a GTFS trip id');
    process.exit(1);
  }
  await markActive(redis, trip, new Date(), prefix);
}

const tick = async () => {
  const now = new Date();
  const stamp = now.toISOString();
  const trips = await activeTrips(redis, now, prefix);
  if (trips.length === 0) return;
  const r = await pollPredictions({ tripIds: trips, apiKey });
  if (r.status === 'error') {
    // Keep what Redis holds; it expires on its own, and clients fall back to schedules.
    console.error(`${stamp} predictions: ${r.reason}; keeping the previous answers`);
    return;
  }
  await storePredictions(redis, r.byTrip, r.sourceTime, new Date(), prefix);
  const n = [...r.byTrip.values()].reduce((s, l) => s + l.length, 0);
  console.log(`${stamp} predictions: ${trips.length} active trips, ${n} predictions`);
};

await tick();
if (!once) {
  const timer = setInterval(
    () => void tick().catch((e: unknown) => console.error(e)),
    PREDICTIONS_INTERVAL_MS,
  );
  const stop = () => {
    clearInterval(timer);
    void redis.quit();
  };
  process.on('SIGINT', stop);
  if (seconds !== null) setTimeout(stop, seconds * 1000);
} else {
  await redis.quit();
}
