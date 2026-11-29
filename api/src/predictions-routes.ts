// GET /api/trips/:trip_id/predictions (PLAN 5.3). The rider's browser asks
// every 15 s while following a trip; each ask marks the trip active, and
// `make predictions` polls V3 once for all active trips. The answer comes from
// Redis with the source's time, our received time, and the server's clock
// (as_of), so the browser measures age on the server's clock. "pending" means
// we have not polled this trip yet; the browser shows schedules meanwhile.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  markActive,
  readPredictions,
  TRIP_ID_PATTERN,
} from '../../workers/src/predictions/predictions.js';
import type { RedisClient } from '../../workers/src/vehicles/redis-store.js';

export interface PredictionsOptions {
  redis: RedisClient;
  /** Redis key prefix. Not "prefix": Fastify reads that as a URL prefix. */
  keyPrefix?: string;
  now?: () => Date;
}

const params = z.object({ trip_id: z.string().regex(TRIP_ID_PATTERN) }).strict();

export async function predictionsRoutes(
  app: FastifyInstance,
  opts: PredictionsOptions,
): Promise<void> {
  const prefix = opts.keyPrefix ?? 'live:';
  const now = opts.now ?? (() => new Date());
  app.get('/api/trips/:trip_id/predictions', async (req, reply) => {
    const { trip_id } = params.parse(req.params);
    const at = now();
    reply.header('cache-control', 'no-store');
    try {
      await markActive(opts.redis, trip_id, at, prefix);
      const stored = await readPredictions(opts.redis, trip_id, prefix);
      return {
        trip_id,
        as_of: at.toISOString(),
        status: stored ? 'ok' : 'pending',
        source_time: stored?.source_time ?? null,
        received_at: stored?.received_at ?? null,
        predictions: stored?.predictions ?? null,
      };
    } catch {
      // Redis down: no live times; the browser keeps the schedule.
      return reply.code(503).send({ error: 'Live times unavailable, showing schedules.' });
    }
  });
}
