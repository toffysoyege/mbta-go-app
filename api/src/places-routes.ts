// Place search without a geocoder (PLAN item 2.5).
//
//   GET /api/places?q=harv          places and stations whose names match, best first
//   GET /api/places?category=park   places in those categories, nearest first
//   Both take ?near=lon,lat for distances (else Park Street) and ?limit=.
//   GET /api/places/:place_id      a place page: the place, its nearest subway
//                                  station by OTP walking time, and the lines there
//
// Names only: this endpoint never resolves street addresses (that is the
// geocoder's job, PLAN 4.2), and it never calls anything outside our database.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z, ZodError } from 'zod';
import { DATA_SOURCE_HEADER, LIMITED_MESSAGE } from '../../shared/data-source.js';
import { PLACE_CATEGORIES } from '../../workers/src/places/osm-places.js';
import type { Walk, WalkFn } from './otp-walk.js';
import {
  nearestRapidStations,
  PlacesCopy,
  searchSnapshot,
  type PlacesSnapshot,
} from './places-memory.js';
import { DRAWN_PATTERN_SQL, feedVersion } from './static-routes.js';

export const PARK_STREET = { lon: -71.0624242, lat: 42.3563946 };

const lonLat = z
  .string()
  .transform((s) => s.split(',').map(Number))
  .refine(
    (v) =>
      v.length === 2 &&
      v.every(Number.isFinite) &&
      Math.abs(v[0] ?? NaN) <= 180 &&
      Math.abs(v[1] ?? NaN) <= 90,
    'lon,lat',
  )
  .transform(([lon = 0, lat = 0]) => ({ lon, lat }));

const placesQuery = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    category: z
      .string()
      .transform((s) => s.split(','))
      .pipe(z.array(z.enum(PLACE_CATEGORIES)).min(1))
      .optional(),
    near: lonLat.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

/** Escapes LIKE wildcards so a typed % or _ matches itself. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const placeParams = z.object({ place_id: z.string().min(1).max(80) });

/** How many of the closest stations (straight line) get an OTP walk. */
const WALK_CANDIDATES = 3;

interface StationCandidate {
  stop_id: string;
  stop_name: string;
  lon: number;
  lat: number;
  straight_line_m: number;
  routes: unknown;
}

/** The candidate with the shortest OTP walk, else the closest in a straight line. */
async function nearestByWalk(
  walk: WalkFn,
  from: { lon: number; lat: number },
  near: StationCandidate[],
) {
  const candidates = await Promise.all(
    near.map(async (s) => ({ ...s, walk: await walk(from, { lon: s.lon, lat: s.lat }) })),
  );
  const byTime = (c: { walk: Walk }) => (c.walk.status === 'otp' ? c.walk.duration_s : Infinity);
  const walked = candidates.filter((c) => c.walk.status === 'otp');
  const nearest =
    walked.length > 0
      ? walked.reduce((best, c) => (byTime(c) < byTime(best) ? c : best))
      : (candidates[0] ?? null);
  return nearest
    ? {
        stop_id: nearest.stop_id,
        stop_name: nearest.stop_name,
        lon: nearest.lon,
        lat: nearest.lat,
        straight_line_m: nearest.straight_line_m,
        routes: nearest.routes ?? [],
        walk: nearest.walk,
      }
    : null;
}

export interface PlacesRoutesOptions {
  db: pg.Pool;
  walk: WalkFn;
  /** Load the in-memory copy at startup and refresh it every 10 minutes (PLAN 6.1d-2). */
  warm?: boolean;
  /** Refresh interval for the copy; tests shorten it. */
  refreshMs?: number;
  /** The copy to use (shared with /api/health); a new one by default. */
  copy?: PlacesCopy;
}

export async function placesRoutes(app: FastifyInstance, opts: PlacesRoutesOptions): Promise<void> {
  const { db, walk } = opts;

  // PLAN 6.1d-2: with PostgreSQL down, answer from the last good in-memory copy,
  // marked x-data-source: memory so the interface can say it may be out of date.
  const copy = opts.copy ?? new PlacesCopy(db, opts.refreshMs);
  if (opts.warm) {
    app.addHook('onReady', async () => {
      await copy.refresh(); // PostgreSQL down at startup: no copy (PLAN 6.1e)
      copy.start();
    });
    app.addHook('onClose', async () => copy.stop());
  }
  /** The copy, marked as from memory; or null after answering 503 when there is none. */
  const fromMemory = (err: unknown, reply: FastifyReply): PlacesSnapshot | null => {
    if (err instanceof ZodError) throw err;
    const snap = copy.get();
    if (snap === null) {
      // PLAN 6.1e: PostgreSQL down since startup, so there is nothing to search.
      void reply.code(503).header(DATA_SOURCE_HEADER, 'none').send({ error: LIMITED_MESSAGE });
      return null;
    }
    reply.header(DATA_SOURCE_HEADER, 'memory');
    return snap;
  };

  // A place page: the place, and its nearest subway or light rail station by
  // walking time (OTP), with the lines there. If OTP cannot say, the closest
  // station in a straight line is shown with the walk marked unknown.
  app.get('/api/places/:place_id', async (req, reply) => {
    const { place_id } = placeParams.parse(req.params);
    let snap: PlacesSnapshot | null;
    try {
      return await placePageFromDb(place_id, reply);
    } catch (err) {
      snap = fromMemory(err, reply);
    }
    if (snap === null) return reply;
    const row = snap.places.find((p) => p.place_id === place_id);
    if (!row) return reply.code(404).send({ error: 'place not found' });
    const from = { lon: row.lon, lat: row.lat };
    return {
      feed_version: snap.feed_version,
      place: row,
      nearest_station: await nearestByWalk(
        walk,
        from,
        nearestRapidStations(snap, from, WALK_CANDIDATES),
      ),
    };
  });

  async function placePageFromDb(place_id: string, reply: FastifyReply) {
    const place = await db.query<{ lon: number; lat: number; [k: string]: unknown }>(
      `SELECT place_id, place_name, place_category, place_source, place_source_ref,
              place_source_updated_at,
              ST_X(place_geom::geometry) AS lon, ST_Y(place_geom::geometry) AS lat
         FROM public.places WHERE place_id = $1`,
      [place_id],
    );
    const row = place.rows[0];
    if (!row) return reply.code(404).send({ error: 'place not found' });

    const near = await db.query<StationCandidate>(
      `SELECT st.stop_id, st.stop_name,
              ST_X(st.stop_geom::geometry) AS lon, ST_Y(st.stop_geom::geometry) AS lat,
              round(ST_Distance(st.stop_geom, $1::geography))::int AS straight_line_m,
              (SELECT jsonb_agg(DISTINCT jsonb_build_object(
                        'route_id', r.route_id, 'route_long_name', r.route_long_name,
                        'route_color', r.route_color, 'route_sort_order', r.route_sort_order))
                 FROM gtfs.stops p
                 JOIN gtfs.route_pattern_stops rps ON rps.stop_id = p.stop_id
                 JOIN gtfs.route_patterns rp ON rp.route_pattern_id = rps.route_pattern_id
                 JOIN gtfs.routes r ON r.route_id = rp.route_id
                WHERE p.stop_parent_station = st.stop_id AND r.route_type IN (0, 1)
                  AND ${DRAWN_PATTERN_SQL}) AS routes
         FROM gtfs.stops st
        WHERE st.stop_location_type = 1 AND st.stop_geom IS NOT NULL
          AND EXISTS (
                SELECT 1 FROM gtfs.stops p
                  JOIN gtfs.route_pattern_stops rps ON rps.stop_id = p.stop_id
                  JOIN gtfs.route_patterns rp ON rp.route_pattern_id = rps.route_pattern_id
                  JOIN gtfs.routes r ON r.route_id = rp.route_id
                 WHERE p.stop_parent_station = st.stop_id AND r.route_type IN (0, 1))
        ORDER BY st.stop_geom <-> $1::geography
        LIMIT $2`,
      [`SRID=4326;POINT(${row.lon} ${row.lat})`, WALK_CANDIDATES],
    );

    const version = await feedVersion(db);
    const from = { lon: row.lon, lat: row.lat };
    return {
      ...version,
      place: row,
      nearest_station: await nearestByWalk(walk, from, near.rows),
    };
  }

  app.get('/api/places', async (req, reply) => {
    const q = placesQuery.parse(req.query);
    const origin = q.near ?? PARK_STREET;
    const distance_from = q.near ? 'near' : 'park_street';
    try {
      return { distance_from, results: await searchDb(q, origin) };
    } catch (err) {
      const snap = fromMemory(err, reply);
      if (snap === null) return reply;
      return {
        distance_from,
        results: searchSnapshot(snap, {
          q: q.q ?? null,
          categories: q.category ?? null,
          origin,
          limit: q.limit,
        }),
      };
    }
  });

  async function searchDb(q: z.infer<typeof placesQuery>, origin: { lon: number; lat: number }) {
    const needle = q.q?.toLowerCase() ?? null;
    const like = needle === null ? null : likeEscape(needle);

    // Places and (only when searching by name) stations, in one ranked list:
    // exact name, then name prefix, then a word starting with the text, then
    // a substring or close spelling, then distance.
    const res = await db.query(
      `WITH origin AS (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS g),
       candidates AS (
         SELECT 'place' AS kind, p.place_id AS id, p.place_name AS name,
                p.place_category AS category, p.place_geom AS geom
           FROM public.places p
          WHERE ($4::text[] IS NULL OR p.place_category = ANY($4::text[]))
         UNION ALL
         SELECT 'station', s.stop_id, s.stop_name, 'station', s.stop_geom
           FROM gtfs.stops s
          WHERE $3::text IS NOT NULL AND $4::text[] IS NULL
            AND s.stop_location_type = 1 AND s.stop_geom IS NOT NULL
       )
       SELECT c.kind, c.id, c.name, c.category,
              ST_Y(c.geom::geometry) AS lat, ST_X(c.geom::geometry) AS lon,
              round(ST_Distance(c.geom, origin.g))::int AS distance_m
         FROM candidates c, origin
        WHERE $3::text IS NULL
           OR lower(c.name) LIKE '%' || $5 || '%'
           OR similarity(lower(c.name), $3) >= 0.35
        ORDER BY
          ($3::text IS NOT NULL AND lower(c.name) = $3) DESC,
          ($3::text IS NOT NULL AND lower(c.name) LIKE $5 || '%') DESC,
          ($3::text IS NOT NULL AND ' ' || lower(c.name) LIKE '% ' || $5 || '%') DESC,
          CASE WHEN $3::text IS NULL THEN 0 ELSE similarity(lower(c.name), $3) END DESC,
          ST_Distance(c.geom, origin.g),
          c.id
        LIMIT $6`,
      [origin.lon, origin.lat, needle, q.category ?? null, like, q.limit],
    );
    return res.rows;
  }
}
