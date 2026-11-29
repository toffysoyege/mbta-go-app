// Static GTFS endpoints from PostGIS (PLAN item 2.3). Every response names the
// active GTFS feed version it came from.
//
//   GET /api/routes                  routes, optionally ?type=0,1,3
//   GET /api/shapes?route_id=Red     GeoJSON: one line per route pattern, from
//                                    its representative trip's shape
//   GET /api/stops                   GeoJSON points; ?bbox=, ?location_type=, ?route_id=
//   GET /api/stops/:stop_id          one stop, its child stops, and the routes serving it
//   GET /api/map/lines               GeoJSON: the route patterns the map draws (PLAN 2.4)
//   GET /api/map/stations            GeoJSON: parent stations on those patterns (PLAN 2.4)

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z, ZodError } from 'zod';
import { DATA_SOURCE_HEADER } from '../../shared/data-source.js';
import { TRIP_ID_PATTERN } from '../../workers/src/predictions/predictions.js';

const MAX_STOPS = 10_000;

const csvInts = z
  .string()
  .regex(/^\d+(,\d+)*$/, 'a comma-separated list of integers')
  .transform((s) => s.split(',').map(Number));

const bbox = z
  .string()
  .transform((s) => s.split(',').map(Number))
  .refine((v) => {
    const [minLon = NaN, minLat = NaN, maxLon = NaN, maxLat = NaN] = v;
    return (
      v.length === 4 &&
      v.every(Number.isFinite) &&
      minLon >= -180 &&
      maxLon <= 180 &&
      minLat >= -90 &&
      maxLat <= 90 &&
      minLon < maxLon &&
      minLat < maxLat
    );
  }, 'minLon,minLat,maxLon,maxLat');

const routesQuery = z.object({ type: csvInts.optional() }).strict();
const shapesQuery = z.object({ route_id: z.string().min(1).max(64) }).strict();
const stopsQuery = z
  .object({
    bbox: bbox.optional(),
    location_type: csvInts.optional(),
    route_id: z.string().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_STOPS).default(2000),
  })
  .strict();
const stopParams = z.object({ stop_id: z.string().min(1).max(64) });
const tripParams = z.object({ trip_id: z.string().regex(TRIP_ID_PATTERN) });
const mapQuery = z.object({ type: csvInts.optional() }).strict();

/** Subway, light rail, and bus: the MVP's modes (GTFS route_type 1, 0, 3). */
const MAP_ROUTE_TYPES = [0, 1, 3];

/**
 * Which route patterns the map draws (SPEC 5, "Map draws canonical patterns
 * only", narrowed by the 2026-11-27 owner decision in PLAN): canonical ones,
 * and where the canonical flag is unknown (null, every MBTA bus pattern),
 * the typical ones (route_pattern_typicality = 1). A pattern marked not
 * canonical (false) is never drawn.
 */
export const DRAWN_PATTERN_SQL = `(rp.route_pattern_canonical
   OR (rp.route_pattern_canonical IS NULL AND rp.route_pattern_typicality = 1))`;

interface FeedVersion {
  feed_version: string | null;
}

export async function feedVersion(db: pg.Pool): Promise<FeedVersion> {
  const res = await db.query<{ v: string | null }>(
    `SELECT gtfs_import_feed_version AS v FROM gtfs_imports WHERE gtfs_import_status = 'active'`,
  );
  return { feed_version: res.rows[0]?.v ?? null };
}

export async function staticRoutes(
  app: FastifyInstance,
  opts: { db: pg.Pool; warm?: boolean },
): Promise<void> {
  const { db } = opts;

  app.get('/api/routes', async (req) => {
    const q = routesQuery.parse(req.query);
    const res = await db.query(
      `SELECT route_id, route_short_name, route_long_name, route_type, route_color,
              route_text_color, route_sort_order
         FROM gtfs.routes
        WHERE $1::int[] IS NULL OR route_type = ANY($1::int[])
        ORDER BY route_sort_order NULLS LAST, route_id`,
      [q.type ?? null],
    );
    return { ...(await feedVersion(db)), routes: res.rows };
  });

  app.get('/api/shapes', async (req, reply) => {
    const q = shapesQuery.parse(req.query);
    const route = await db.query('SELECT 1 FROM gtfs.routes WHERE route_id = $1', [q.route_id]);
    if (route.rowCount === 0) return reply.code(404).send({ error: 'route not found' });
    const res = await db.query<{
      route_pattern_id: string;
      geometry: string;
      [k: string]: unknown;
    }>(
      `SELECT rp.route_pattern_id, rp.route_id, rp.route_pattern_direction_id,
              rp.route_pattern_name, rp.route_pattern_canonical, rp.route_pattern_typicality,
              t.shape_id,
              ST_AsGeoJSON(s.shape_geom::geometry, 6) AS geometry
         FROM gtfs.route_patterns rp
         JOIN gtfs.trips t ON t.trip_id = rp.route_pattern_representative_trip_id
         JOIN gtfs.shapes s ON s.shape_id = t.shape_id
        WHERE rp.route_id = $1
        ORDER BY rp.route_pattern_direction_id, rp.route_pattern_id`,
      [q.route_id],
    );
    return {
      ...(await feedVersion(db)),
      type: 'FeatureCollection',
      features: res.rows.map(({ geometry, ...properties }) => ({
        type: 'Feature',
        id: properties.route_pattern_id,
        geometry: JSON.parse(geometry) as unknown,
        properties,
      })),
    };
  });

  app.get('/api/stops', async (req) => {
    const q = stopsQuery.parse(req.query);
    const res = await db.query<{ stop_id: string; geometry: string; [k: string]: unknown }>(
      `SELECT s.stop_id, s.stop_name, s.stop_location_type, s.stop_parent_station,
              s.stop_platform_code, s.stop_wheelchair_boarding,
              ST_AsGeoJSON(s.stop_geom::geometry, 6) AS geometry
         FROM gtfs.stops s
        WHERE s.stop_geom IS NOT NULL
          AND ($1::float8[] IS NULL OR s.stop_geom::geometry &&
               ST_MakeEnvelope($1[1], $1[2], $1[3], $1[4], 4326))
          AND ($2::int[] IS NULL OR s.stop_location_type = ANY($2::int[]))
          AND ($3::text IS NULL OR s.stop_id IN (
                -- A route's stops, and the stations those stops belong to.
                SELECT x.id FROM gtfs.route_pattern_stops rps
                  JOIN gtfs.route_patterns rp USING (route_pattern_id)
                  JOIN gtfs.stops c ON c.stop_id = rps.stop_id
                  CROSS JOIN LATERAL (VALUES (c.stop_id), (c.stop_parent_station)) AS x(id)
                 WHERE rp.route_id = $3 AND x.id IS NOT NULL))
        ORDER BY s.stop_id
        LIMIT $4`,
      [q.bbox ?? null, q.location_type ?? null, q.route_id ?? null, q.limit + 1],
    );
    const truncated = res.rows.length > q.limit;
    return {
      ...(await feedVersion(db)),
      type: 'FeatureCollection',
      truncated,
      features: res.rows.slice(0, q.limit).map(({ geometry, ...properties }) => ({
        type: 'Feature',
        id: properties.stop_id,
        geometry: JSON.parse(geometry) as unknown,
        properties,
      })),
    };
  });

  // PLAN 6.1d: the map's lines and stations keep a last good copy per URL in
  // memory (filled at startup, see AppOptions.warm, and on every good answer).
  // With PostgreSQL down, the copy is served, marked x-data-source: memory.
  const copies = new Map<string, unknown>();
  type Handler = (req: Pick<FastifyRequest, 'query' | 'url'>) => Promise<unknown>;
  const warmers: [string, Handler][] = [];
  const withCopy = (path: string, handler: Handler) => {
    warmers.push([path, handler]);
    return async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = await handler(req);
        copies.set(req.url, body);
        return body;
      } catch (err) {
        if (err instanceof ZodError) throw err;
        const copy = copies.get(req.url);
        if (copy === undefined) {
          // No copy of this URL (PostgreSQL down since startup, PLAN 6.1e): an
          // honest "unavailable", never an empty map.
          return reply
            .code(503)
            .header(DATA_SOURCE_HEADER, 'none')
            .send({ error: 'Route lines unavailable' });
        }
        reply.header(DATA_SOURCE_HEADER, 'memory');
        return copy;
      }
    };
  };
  if (opts.warm) {
    // Fill the copies while the API starts, before it listens.
    app.addHook('onReady', async () => {
      for (const [path, handler] of warmers) {
        try {
          copies.set(path, await handler({ query: {}, url: path }));
        } catch {
          // PostgreSQL down at startup: no copy (PLAN 6.1e covers that case).
        }
      }
    });
  }

  app.get(
    '/api/map/lines',
    withCopy('/api/map/lines', async (req) => {
      const q = mapQuery.parse(req.query);
      const res = await db.query<{ geometry: string; [k: string]: unknown }>(
        `SELECT rp.route_pattern_id, rp.route_id, r.route_type, r.route_color, r.route_sort_order,
              r.route_short_name, rp.route_pattern_direction_id, rp.route_pattern_name,
              CASE WHEN rp.route_pattern_canonical THEN 'canonical' ELSE 'typical' END
                AS drawn_because,
              -- About 2 m of simplification keeps bus lines small without visible change.
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(s.shape_geom::geometry, 0.00002), 6)
                AS geometry
         FROM gtfs.route_patterns rp
         JOIN gtfs.routes r ON r.route_id = rp.route_id
         JOIN gtfs.trips t ON t.trip_id = rp.route_pattern_representative_trip_id
         JOIN gtfs.shapes s ON s.shape_id = t.shape_id
        WHERE ${DRAWN_PATTERN_SQL}
          AND r.route_type = ANY($1::int[])
        ORDER BY r.route_sort_order NULLS LAST, rp.route_pattern_id`,
        [q.type ?? MAP_ROUTE_TYPES],
      );
      return {
        ...(await feedVersion(db)),
        type: 'FeatureCollection',
        features: res.rows.map(({ geometry, ...properties }) => ({
          type: 'Feature',
          id: properties['route_pattern_id'],
          geometry: JSON.parse(geometry) as unknown,
          properties,
        })),
      };
    }),
  );

  app.get(
    '/api/map/stations',
    withCopy('/api/map/stations', async (req) => {
      const q = mapQuery.parse(req.query);
      // Parent stations (location_type 1) whose platforms are on a drawn pattern
      // of the given route types (default subway and light rail), with those routes.
      const res = await db.query<{ geometry: string; [k: string]: unknown }>(
        `SELECT st.stop_id, st.stop_name,
              jsonb_agg(DISTINCT jsonb_build_object(
                'route_id', r.route_id, 'route_color', r.route_color,
                'route_sort_order', r.route_sort_order)) AS routes,
              ST_AsGeoJSON(st.stop_geom::geometry, 6) AS geometry
         FROM gtfs.route_patterns rp
         JOIN gtfs.routes r ON r.route_id = rp.route_id
         JOIN gtfs.route_pattern_stops rps ON rps.route_pattern_id = rp.route_pattern_id
         JOIN gtfs.stops p ON p.stop_id = rps.stop_id
         JOIN gtfs.stops st ON st.stop_id = p.stop_parent_station
        WHERE ${DRAWN_PATTERN_SQL}
          AND r.route_type = ANY($1::int[])
          AND st.stop_location_type = 1
          AND st.stop_geom IS NOT NULL
        GROUP BY st.stop_id
        ORDER BY st.stop_id`,
        [q.type ?? [0, 1]],
      );
      return {
        ...(await feedVersion(db)),
        type: 'FeatureCollection',
        features: res.rows.map(({ geometry, ...properties }) => ({
          type: 'Feature',
          id: properties['stop_id'],
          geometry: JSON.parse(geometry) as unknown,
          properties,
        })),
      };
    }),
  );

  // PLAN 5.4b: a trip's stops in order, from its route pattern (the pattern's
  // representative trip in stop_times). Rerouting uses it to find the stop
  // after the vehicle's current one.
  app.get('/api/trips/:trip_id/stops', async (req, reply) => {
    const { trip_id } = tripParams.parse(req.params);
    const res = await db.query(
      `SELECT s.stop_id, s.stop_name, s.stop_parent_station,
              rps.route_pattern_stop_sequence AS stop_sequence,
              ST_Y(s.stop_geom::geometry) AS stop_lat, ST_X(s.stop_geom::geometry) AS stop_lon
         FROM gtfs.trips t
         JOIN gtfs.route_pattern_stops rps ON rps.route_pattern_id = t.route_pattern_id
         JOIN gtfs.stops s ON s.stop_id = rps.stop_id
        WHERE t.trip_id = $1
        ORDER BY rps.route_pattern_stop_sequence`,
      [trip_id],
    );
    if (res.rowCount === 0) {
      // Not in the schedule (an added trip, say): no stop list to go by.
      return reply.code(404).send({ error: 'trip not found in the active schedule' });
    }
    // The trip's own headsign and direction, for the vehicle panel.
    const trip = await db.query<{
      route_id: string;
      trip_headsign: string | null;
      trip_direction_id: number | null;
    }>(`SELECT route_id, trip_headsign, trip_direction_id FROM gtfs.trips WHERE trip_id = $1`, [
      trip_id,
    ]);
    return { ...(await feedVersion(db)), trip_id, ...trip.rows[0], stops: res.rows };
  });

  app.get('/api/stops/:stop_id', async (req, reply) => {
    const { stop_id } = stopParams.parse(req.params);
    const stop = await db.query(
      `SELECT stop_id, stop_name, stop_location_type, stop_parent_station, stop_platform_code,
              stop_wheelchair_boarding,
              ST_Y(stop_geom::geometry) AS stop_lat, ST_X(stop_geom::geometry) AS stop_lon
         FROM gtfs.stops WHERE stop_id = $1`,
      [stop_id],
    );
    if (stop.rowCount === 0) return reply.code(404).send({ error: 'stop not found' });
    const children = await db.query(
      `SELECT stop_id, stop_name, stop_location_type, stop_platform_code
         FROM gtfs.stops WHERE stop_parent_station = $1 ORDER BY stop_id`,
      [stop_id],
    );
    // Routes whose patterns stop here or at one of this station's platforms.
    const routes = await db.query(
      `SELECT DISTINCT r.route_id, r.route_short_name, r.route_long_name, r.route_type,
              r.route_color, r.route_text_color, r.route_sort_order
         FROM gtfs.route_pattern_stops rps
         JOIN gtfs.stops s ON s.stop_id = rps.stop_id
         JOIN gtfs.route_patterns rp USING (route_pattern_id)
         JOIN gtfs.routes r ON r.route_id = rp.route_id
        WHERE s.stop_id = $1 OR s.stop_parent_station = $1
        ORDER BY r.route_sort_order NULLS LAST, r.route_id`,
      [stop_id],
    );
    return {
      ...(await feedVersion(db)),
      stop: stop.rows[0],
      children: children.rows,
      routes: routes.rows,
    };
  });
}
