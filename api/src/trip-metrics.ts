// Anonymous trip metrics (PLAN 6.3; SPEC-DETAILED "Privacy").
//
//   POST /api/metrics/trip   one finished trip: preference, modes, option count,
//                            rank chosen, duration bucket, reroute count, final state
//
// The body is a closed list of enums and small counts (Zod strict), so no
// coordinate, address, search text, or id can reach the table. The server sets
// the day and hour (Boston time) itself; nothing finer is stored, and nothing
// links two rows. With PostgreSQL down the metric is dropped, not queued
// (SPEC-DETAILED failure table): the answer says stored: false. Rows older than
// 90 days are pruned.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';

export const TRIP_METRIC_MODES = ['subway', 'light_rail', 'bus', 'walk'] as const;
export const DURATION_BUCKETS = [
  'under_15',
  '15_30',
  '30_45',
  '45_60',
  '60_90',
  'over_90',
] as const;
export const TRIP_METRICS_KEEP_DAYS = 90;

export const tripMetricBody = z
  .object({
    preference: z.enum(['fastest', 'cheapest', 'least_walking', 'fewest_transfers', 'balanced']),
    modes: z
      .array(z.enum(TRIP_METRIC_MODES))
      .max(TRIP_METRIC_MODES.length)
      .refine((m) => new Set(m).size === m.length, 'modes must not repeat'),
    option_count: z.number().int().min(0).max(50),
    rank_chosen: z.number().int().min(1).max(50).nullable(),
    duration_bucket: z.enum(DURATION_BUCKETS),
    reroute_count: z.number().int().min(0).max(100),
    final_state: z.enum(['arrived', 'ended']),
  })
  .strict();
export type TripMetric = z.infer<typeof tripMetricBody>;

/** The Boston date (YYYY-MM-DD) and hour (0-23) of `at`. */
export function bostonDayHour(at: Date): { day: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: `${parts['year'] ?? ''}-${parts['month'] ?? ''}-${parts['day'] ?? ''}`,
    hour: Number(parts['hour']),
  };
}

export async function storeTripMetric(db: pg.Pool, m: TripMetric, at: Date): Promise<void> {
  const { day, hour } = bostonDayHour(at);
  await db.query(
    `INSERT INTO public.trip_metrics (trip_metric_day, trip_metric_hour, trip_metric_preference,
       trip_metric_modes, trip_metric_option_count, trip_metric_rank_chosen,
       trip_metric_duration_bucket, trip_metric_reroute_count, trip_metric_final_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      day,
      hour,
      m.preference,
      [...m.modes].sort(),
      m.option_count,
      m.rank_chosen,
      m.duration_bucket,
      m.reroute_count,
      m.final_state,
    ],
  );
}

/** Deletes rows older than 90 days (Boston date); returns how many. */
export async function pruneTripMetrics(db: pg.Pool, at: Date): Promise<number> {
  const { day } = bostonDayHour(at);
  const res = await db.query(
    `DELETE FROM public.trip_metrics WHERE trip_metric_day < $1::date - $2::int`,
    [day, TRIP_METRICS_KEEP_DAYS],
  );
  return res.rowCount ?? 0;
}

export interface TripMetricsOptions {
  db: pg.Pool;
  /** Prune once an hour while the API runs (off in tests). */
  prune?: boolean;
  now?: () => Date;
}

export async function tripMetricsRoutes(
  app: FastifyInstance,
  opts: TripMetricsOptions,
): Promise<void> {
  const now = opts.now ?? (() => new Date());

  app.post('/api/metrics/trip', async (req, reply) => {
    const metric = tripMetricBody.parse(req.body);
    try {
      await storeTripMetric(opts.db, metric, now());
      return reply.code(202).send({ stored: true });
    } catch {
      // PostgreSQL down: dropped, not queued. Analytics only; the rider never waits on it.
      return reply.code(202).send({ stored: false });
    }
  });

  if (opts.prune) {
    const prune = () => void pruneTripMetrics(opts.db, now()).catch(() => undefined);
    let timer: NodeJS.Timeout | null = null;
    app.addHook('onReady', async () => {
      prune();
      timer = setInterval(prune, 60 * 60 * 1000);
      timer.unref();
    });
    app.addHook('onClose', async () => {
      if (timer) clearInterval(timer);
    });
  }
}
