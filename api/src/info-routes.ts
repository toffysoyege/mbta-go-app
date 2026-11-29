// Map information endpoints for the contextual panels and layers (frontend
// refinement, 2026-11-28). Only data we already collect: nothing is invented.
//
//   GET /api/alerts            active MBTA alerts (make alerts), each with the
//                              routes it names and the parent stations of the
//                              stops it names, and when alerts were last checked
//   GET /api/bikes/stations    Bluebikes docks with our latest counts (make bikes)
//                              as GeoJSON, when BLUEBIKES_ENABLED; 404 otherwise

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { ALERTS_CHECKED_KEY } from './health.js';
import type { RedisClient } from '../../workers/src/vehicles/redis-store.js';
import { bikesFreshness, type LatestBikes } from './bikes.js';

export interface InfoOptions {
  db: pg.Pool;
  redis?: RedisClient;
  bikes?: { enabled: boolean; latest(): Promise<LatestBikes | null> };
}

interface AlertRow {
  alert_id: string;
  effect: string | null;
  severity: number | null;
  header: string | null;
  description: string | null;
  url: string | null;
  updated_at: string | null;
  received_at: string;
  active_periods: { start: string | null; end: string | null }[];
  informed_entities: Record<string, string | number>[];
}

/** Active now: no periods given, or one that has started and not ended. */
export function activeAt(
  periods: { start: string | null; end: string | null }[],
  now: Date,
): boolean {
  if (!periods.length) return true;
  const t = now.getTime();
  return periods.some(
    (p) =>
      (p.start === null || Date.parse(p.start) <= t) && (p.end === null || Date.parse(p.end) >= t),
  );
}

export async function infoRoutes(app: FastifyInstance, opts: InfoOptions): Promise<void> {
  app.get('/api/alerts', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const res = await opts.db.query<AlertRow>(
      `SELECT alert_id, alert_effect AS effect, alert_severity AS severity,
              alert_header AS header, alert_description AS description, alert_url AS url,
              alert_updated_at AS updated_at, alert_received_at AS received_at,
              alert_active_periods AS active_periods, alert_informed_entities AS informed_entities
         FROM alerts`,
    );
    const now = new Date();
    const active = res.rows.filter((a) => activeAt(a.active_periods, now));
    // Stops named by alerts, mapped to their parent stations (what the map draws).
    const stopIds = [
      ...new Set(
        active.flatMap((a) =>
          a.informed_entities
            .map((e) => e['stop'])
            .filter((s): s is string => typeof s === 'string'),
        ),
      ),
    ];
    const parents = new Map<string, string>();
    if (stopIds.length) {
      const st = await opts.db.query<{ stop_id: string; parent: string }>(
        `SELECT stop_id, COALESCE(stop_parent_station, stop_id) AS parent
           FROM gtfs.stops WHERE stop_id = ANY($1::text[])`,
        [stopIds],
      );
      for (const r of st.rows) parents.set(r.stop_id, r.parent);
    }
    const checkedAt = opts.redis
      ? await opts.redis.get(ALERTS_CHECKED_KEY).catch(() => null)
      : null;
    return {
      checked_at: checkedAt,
      alerts: active.map((a) => {
        const routes = [
          ...new Set(
            a.informed_entities
              .map((e) => e['route'])
              .filter((r): r is string => typeof r === 'string'),
          ),
        ];
        const stations = [
          ...new Set(
            a.informed_entities
              .map((e) => e['stop'])
              .filter((s): s is string => typeof s === 'string')
              .map((s) => parents.get(s) ?? s),
          ),
        ];
        return {
          alert_id: a.alert_id,
          effect: a.effect,
          severity: a.severity,
          header: a.header,
          description: a.description,
          url: a.url,
          updated_at: a.updated_at,
          received_at: a.received_at,
          routes,
          stations,
        };
      }),
    };
  });

  app.get('/api/bikes/stations', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!opts.bikes?.enabled) return reply.code(404).send({ error: 'Bluebikes are not enabled' });
    const latest = await opts.bikes.latest().catch(() => null);
    const status = bikesFreshness(latest, new Date());
    return {
      checked_at: latest?.checkedAt ?? null,
      // ok: fresh; stale: over 15 minutes old; unknown: never read.
      status,
      type: 'FeatureCollection',
      features: [...(latest?.statuses.values() ?? [])]
        .filter((s) => s.lat !== null && s.lon !== null)
        .map((s) => ({
          type: 'Feature',
          id: s.station_id,
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          properties: {
            station_id: s.station_id,
            name: s.name,
            bikes: s.bikes,
            ebikes: s.ebikes,
            docks: s.docks,
            is_installed: s.is_installed,
            is_renting: s.is_renting,
            is_returning: s.is_returning,
            last_reported: s.last_reported,
          },
        })),
    };
  });
}
