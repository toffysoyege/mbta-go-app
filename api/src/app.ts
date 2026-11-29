// The API server (Fastify). The web app talks only to this server.
// Routes so far:
//   GET /tiles/boston.pmtiles  self-hosted basemap, with HTTP Range support (PLAN 2.1)
//   GET /api/routes, /api/shapes, /api/stops, /api/stops/:stop_id  static GTFS (PLAN 2.3)
//   GET /api/map/lines, /api/map/stations  what the map draws (PLAN 2.4)
//   GET /api/places  place and station search, no geocoder (PLAN 2.5)
//   WS  /api/live  live vehicles: subscribe, snapshot, deltas, heartbeat (PLAN 3.6)
//   POST /api/plan  OTP itineraries from several weighted questions, merged (PLAN 4.1)
//   POST /api/geocode  submitted addresses only, self-hosted geocoder (PLAN 4.2)
//   POST /api/metrics/trip  anonymous trip metrics, no coordinates (PLAN 6.3)
//   GET /api/health  service status and feed ages, for the interface's banners (PLAN 6.2)

import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { resolve } from 'node:path';
import type pg from 'pg';
import { ZodError } from 'zod';
import { liveSocket, type LiveOptions } from './live.js';
import { infoRoutes } from './info-routes.js';
import {
  dbPlanContext,
  otpPlanner,
  planRoutes,
  type PlanBikes,
  type PlanContext,
  type PlanFn,
} from './plan.js';
import type { RedisClient } from '../../workers/src/vehicles/redis-store.js';
import { geocodeRoutes, geocoderFromEnv, geocoderStatusUrl, type GeocodeFn } from './geocode.js';
import { healthRoutes } from './health.js';
import { PlacesCopy } from './places-memory.js';
import { tripMetricsRoutes } from './trip-metrics.js';
import { otpWalk, type WalkFn } from './otp-walk.js';
import { placesRoutes } from './places-routes.js';
import { predictionsRoutes, type PredictionsOptions } from './predictions-routes.js';
import { staticRoutes } from './static-routes.js';
import { vehiclesFallbackRoutes } from './vehicles-fallback.js';

export interface AppOptions {
  /** Folder holding boston.pmtiles (made by `make tiles`). */
  tilesDir: string;
  /** PostgreSQL pool; without it, only the tiles are served. */
  db?: pg.Pool;
  /** OpenTripPlanner base URL (default http://127.0.0.1:8080). */
  otpUrl?: string;
  /** Walking times; defaults to asking OTP at otpUrl. Tests pass a stub. */
  walk?: WalkFn;
  /** Live vehicles over WebSocket at /api/live; off when not given. */
  live?: LiveOptions;
  /** Trip planning; defaults to asking OTP at otpUrl. Tests pass a stub. */
  plan?: PlanFn;
  /** Fares and alerts for ranking; defaults to reading them from db. */
  planContext?: PlanContext;
  /**
   * Bluebikes (PLAN Phase 7): enabled only once every gate in docs/PLAN.md
   * passes (BLUEBIKES_ENABLED=true), and our latest station status.
   */
  bikes?: PlanBikes;
  /** Address lookup; undefined reads GEOCODER_URL, null turns it off. */
  geocode?: GeocodeFn | null;
  /** Live predictions for followed trips, from Redis (PLAN 5.3); off when not given. */
  predictions?: PredictionsOptions;
  /** Load the in-memory copies (fares, map lines and stations, places) at startup (PLAN 6.1d). */
  warm?: boolean;
  /** /api/health (PLAN 6.2): the Redis client to ping and a geocoder status URL override. */
  health?: { redis?: RedisClient; geocoderStatusUrl?: string | null };
  logger?: boolean;
  /** Where the log goes (default stdout); the log-redaction tests capture it (PLAN 6.3). */
  logStream?: NodeJS.WritableStream;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    // Never log request bodies or query strings (they can hold coordinates).
    logger: opts.logger
      ? {
          ...(opts.logStream ? { stream: opts.logStream } : {}),
          serializers: {
            // The route pattern only, such as /tiles/*, never the full URL.
            req: (req: FastifyRequest) => ({ method: req.method, route: req.routeOptions.url }),
          },
        }
      : false,
  });

  // Fastify's own 404 logs "Route GET:<full url> not found", query string and
  // all (search text, coordinates). Ours answers the same without logging it;
  // the completed-request line still records the 404 (PLAN 6.3).
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not found' }));

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'invalid request',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const status =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (status >= 500)
      app.log.error({ err: { message: (err as Error).message } }, 'request failed');
    return reply
      .code(status)
      .send({ error: status >= 500 ? 'internal error' : (err as Error).message });
  });

  await app.register(fastifyStatic, {
    root: resolve(opts.tilesDir),
    prefix: '/tiles/',
    // Only the .pmtiles archive is served; no directory listings, no dotfiles.
    allowedPath: (pathName) => pathName.endsWith('.pmtiles'),
    acceptRanges: true,
    cacheControl: true,
    maxAge: '1h',
  });

  const placesCopy = opts.db ? new PlacesCopy(opts.db) : null;
  if (opts.db && placesCopy) {
    await app.register(staticRoutes, { db: opts.db, warm: opts.warm ?? false });
    await app.register(vehiclesFallbackRoutes, { db: opts.db });
    await app.register(placesRoutes, {
      db: opts.db,
      walk: opts.walk ?? otpWalk(opts.otpUrl ?? 'http://127.0.0.1:8080'),
      warm: opts.warm ?? false,
      copy: placesCopy,
    });
    // PLAN 6.3: anonymous trip metrics, pruned hourly after 90 days when warm (the server).
    await app.register(tripMetricsRoutes, { db: opts.db, prune: opts.warm ?? false });
  }

  // PLAN 6.2: what is up, and how old each feed is, for the interface's banners.
  await app.register(healthRoutes, {
    ...(opts.db ? { db: opts.db } : {}),
    ...(opts.health?.redis ? { redis: opts.health.redis } : {}),
    ...(opts.live ? { vehiclesAsOfKey: opts.live.store.keys.asOf } : {}),
    otpUrl: opts.otpUrl ?? 'http://127.0.0.1:8080',
    geocoderStatusUrl:
      opts.health?.geocoderStatusUrl !== undefined
        ? opts.health.geocoderStatusUrl
        : opts.geocode === undefined
          ? geocoderStatusUrl()
          : null,
    copiesLoaded: () => placesCopy?.get() != null,
  });

  if (opts.live) await liveSocket(app, opts.live);
  if (opts.predictions) await app.register(predictionsRoutes, opts.predictions);
  // undefined: read GEOCODER_URL; null: no geocoder (typed addresses unavailable).
  await app.register(geocodeRoutes, {
    geocode: opts.geocode === undefined ? geocoderFromEnv() : opts.geocode,
  });
  const context = opts.planContext ?? (opts.db ? dbPlanContext(opts.db) : undefined);
  await app.register(planRoutes, {
    plan: opts.plan ?? otpPlanner(opts.otpUrl ?? 'http://127.0.0.1:8080'),
    ...(context ? { context } : {}),
    ...(opts.bikes ? { bikes: opts.bikes } : {}),
  });
  // Alerts and Bluebikes docks for the map's layers and panels.
  if (opts.db) {
    await app.register(infoRoutes, {
      db: opts.db,
      ...(opts.health?.redis ? { redis: opts.health.redis } : {}),
      ...(opts.bikes ? { bikes: opts.bikes } : {}),
    });
  }
  // What the interface may offer: the Bluebikes toggle stays hidden until the gates pass.
  app.get('/api/config', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return { bikes_enabled: opts.bikes?.enabled === true };
  });

  const warm = context?.warm?.bind(context);
  if (opts.warm && warm) {
    // PLAN 6.1d: fill the in-memory fares while starting, with PostgreSQL up.
    app.addHook('onReady', async () => {
      await warm();
    });
  }
  return app;
}
