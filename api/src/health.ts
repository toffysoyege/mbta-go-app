// GET /api/health (PLAN 6.2, SPEC-DETAILED "Health endpoint"): the age of each
// feed and the status of Redis, PostgreSQL, OTP, and the geocoder. The web app
// polls it every 60 s to drive its banners. Every check has a short timeout and
// runs in parallel; the endpoint always answers 200 with what it found, so a
// failing service is reported, never hidden behind an error. It names no
// coordinates, addresses, or secrets.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { RedisClient } from '../../workers/src/vehicles/redis-store.js';

export type ServiceStatus = 'ok' | 'down' | 'off';

/** Freshness limits from SPEC-DETAILED, in seconds. */
export const HEALTH_LIMITS = {
  /** No vehicle update for 90 s: "Live times unavailable, showing schedules." (PLAN 3.7). */
  vehiclesS: 90,
  /** No successful alerts check for 30 min: "Alerts may be out of date". */
  alertsS: 30 * 60,
};

/** The key `make alerts` sets on every successful check (PLAN 3.8). */
export const ALERTS_CHECKED_KEY = 'live:alerts:checked_at';

export interface HealthOptions {
  db?: pg.Pool;
  redis?: RedisClient;
  /** Redis key holding the newest vehicle update time (the live store's as_of key). */
  vehiclesAsOfKey?: string;
  otpUrl: string;
  /** URL that answers 200 when the geocoder is up, or null when none is configured. */
  geocoderStatusUrl: string | null;
  /** Whether the in-memory copies hold data (PLAN 6.1d), for "out of date" vs "limited". */
  copiesLoaded?: () => boolean;
  timeoutMs?: number;
  now?: () => Date;
}

export interface FeedAge {
  /** When we last received data from the feed (our clock), or null if never. */
  received_at: string | null;
  age_s: number | null;
  status: 'live' | 'stale' | 'unknown';
}

export interface Health {
  checked_at: string;
  status: 'ok' | 'degraded';
  services: {
    postgres: ServiceStatus;
    redis: ServiceStatus;
    otp: ServiceStatus;
    geocoder: ServiceStatus;
  };
  feeds: { vehicles: FeedAge; alerts: FeedAge };
  gtfs: { feed_version: string | null };
  /** db: PostgreSQL answers; memory: it is down and copies answer; none: no copies either. */
  data_source: 'db' | 'memory' | 'none';
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function httpOk(url: string, ms: number): Promise<ServiceStatus> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return res.ok ? 'ok' : 'down';
  } catch {
    return 'down';
  }
}

export function feedAge(receivedAt: string | null, limitS: number, now: Date): FeedAge {
  const t = receivedAt === null ? NaN : Date.parse(receivedAt);
  if (Number.isNaN(t)) return { received_at: null, age_s: null, status: 'unknown' };
  const age = Math.max(0, Math.round((now.getTime() - t) / 1000));
  return { received_at: receivedAt, age_s: age, status: age < limitS ? 'live' : 'stale' };
}

export async function checkHealth(opts: HealthOptions): Promise<Health> {
  const ms = opts.timeoutMs ?? 2000;
  const now = opts.now?.() ?? new Date();

  const postgres = (async () => {
    if (!opts.db) return { status: 'off' as const, feed_version: null };
    try {
      const res = await within(
        ms,
        opts.db.query<{ v: string | null }>(
          `SELECT gtfs_import_feed_version AS v FROM gtfs_imports
            WHERE gtfs_import_status = 'active'`,
        ),
      );
      return { status: 'ok' as const, feed_version: res.rows[0]?.v ?? null };
    } catch {
      return { status: 'down' as const, feed_version: null };
    }
  })();

  const redis = (async () => {
    const r = opts.redis;
    if (!r) return { status: 'off' as const, vehicles: null, alerts: null };
    try {
      const [, vehicles, alerts] = await within(
        ms,
        Promise.all([
          r.ping(),
          opts.vehiclesAsOfKey ? r.get(opts.vehiclesAsOfKey) : Promise.resolve(null),
          r.get(ALERTS_CHECKED_KEY),
        ]),
      );
      return { status: 'ok' as const, vehicles, alerts };
    } catch {
      return { status: 'down' as const, vehicles: null, alerts: null };
    }
  })();

  const otp = httpOk(`${opts.otpUrl.replace(/\/$/, '')}/otp/actuators/health`, ms);
  const geocoder: Promise<ServiceStatus> = opts.geocoderStatusUrl
    ? httpOk(opts.geocoderStatusUrl, ms)
    : Promise.resolve('off');

  const [pg, rd, otpStatus, geoStatus] = await Promise.all([postgres, redis, otp, geocoder]);
  const services = {
    postgres: pg.status,
    redis: rd.status,
    otp: otpStatus,
    geocoder: geoStatus,
  };
  const feeds = {
    vehicles: feedAge(rd.vehicles, HEALTH_LIMITS.vehiclesS, now),
    alerts: feedAge(rd.alerts, HEALTH_LIMITS.alertsS, now),
  };
  const data_source =
    pg.status === 'down' ? (opts.copiesLoaded?.() ? 'memory' : 'none') : ('db' as const);
  const degraded =
    Object.values(services).includes('down') ||
    feeds.vehicles.status !== 'live' ||
    feeds.alerts.status !== 'live';
  return {
    checked_at: now.toISOString(),
    status: degraded ? 'degraded' : 'ok',
    services,
    feeds,
    gtfs: { feed_version: pg.feed_version },
    data_source,
  };
}

export async function healthRoutes(app: FastifyInstance, opts: HealthOptions): Promise<void> {
  app.get('/api/health', async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return checkHealth(opts);
  });
}
