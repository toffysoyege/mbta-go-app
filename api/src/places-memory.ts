// PLAN 6.1d-2: place and station search from memory, for when PostgreSQL goes
// down with the API running (SPEC-DETAILED, failure table). The copy is loaded
// at startup and refreshed every 10 minutes; a failed refresh keeps the last
// good copy. Searches rank as the PostgreSQL query in places-routes.ts does:
// exact name, then name prefix, then a word starting with the text, then
// pg_trgm similarity, then distance, then id.

import type pg from 'pg';
import { DRAWN_PATTERN_SQL, feedVersion } from './static-routes.js';

export interface LonLat {
  lon: number;
  lat: number;
}

/** A place row as the place page returns it. */
export interface PlaceRow extends LonLat {
  place_id: string;
  place_name: string;
  place_category: string;
  place_source: string;
  place_source_ref: string;
  place_source_updated_at: Date | string | null;
}

/** A parent station with the subway and light rail routes the map draws there. */
export interface StationRow extends LonLat {
  stop_id: string;
  stop_name: string;
  /** Has any subway or light rail pattern (place pages pick from these). */
  rapid_transit: boolean;
  routes: unknown[] | null;
}

export interface SearchResult extends LonLat {
  kind: 'place' | 'station';
  id: string;
  name: string;
  category: string;
  distance_m: number;
}

export interface PlacesSnapshot {
  feed_version: string | null;
  places: PlaceRow[];
  stations: StationRow[];
  loaded_at: Date;
}

/** Ten minutes, as the failure table asks. */
export const PLACES_REFRESH_MS = 10 * 60 * 1000;

/** Reads everything the place search and place pages need from PostgreSQL. */
export async function loadPlacesSnapshot(db: pg.Pool): Promise<PlacesSnapshot> {
  const places = await db.query<PlaceRow>(
    `SELECT place_id, place_name, place_category, place_source, place_source_ref,
            place_source_updated_at,
            ST_X(place_geom::geometry) AS lon, ST_Y(place_geom::geometry) AS lat
       FROM public.places`,
  );
  const stations = await db.query<StationRow>(
    `SELECT st.stop_id, st.stop_name,
            ST_X(st.stop_geom::geometry) AS lon, ST_Y(st.stop_geom::geometry) AS lat,
            EXISTS (
              SELECT 1 FROM gtfs.stops p
                JOIN gtfs.route_pattern_stops rps ON rps.stop_id = p.stop_id
                JOIN gtfs.route_patterns rp ON rp.route_pattern_id = rps.route_pattern_id
                JOIN gtfs.routes r ON r.route_id = rp.route_id
               WHERE p.stop_parent_station = st.stop_id AND r.route_type IN (0, 1)
            ) AS rapid_transit,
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
      WHERE st.stop_location_type = 1 AND st.stop_geom IS NOT NULL`,
  );
  return {
    ...(await feedVersion(db)),
    places: places.rows,
    stations: stations.rows,
    loaded_at: new Date(),
  };
}

/**
 * pg_trgm's trigrams: each run of letters and digits, lowercased, padded with
 * two spaces in front and one behind, cut into three-character pieces.
 */
export function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const padded = `  ${word} `;
    const chars = Array.from(padded);
    for (let i = 0; i + 3 <= chars.length; i++) out.add(chars.slice(i, i + 3).join(''));
  }
  return out;
}

/** pg_trgm's similarity(): shared trigrams over all distinct trigrams (0 if none). */
export function similarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/**
 * Distance in meters on the WGS84 spheroid (Vincenty's inverse formula), as
 * PostGIS measures geography, so near-equal distances sort the same way.
 * Falls back to a great circle if the iteration does not settle.
 */
export function distanceM(a: LonLat, b: LonLat): number {
  const rad = Math.PI / 180;
  const A = 6_378_137;
  const F = 1 / 298.257223563;
  const B = A * (1 - F);
  const L = (b.lon - a.lon) * rad;
  const U1 = Math.atan((1 - F) * Math.tan(a.lat * rad));
  const U2 = Math.atan((1 - F) * Math.tan(b.lat * rad));
  const [sinU1, cosU1, sinU2, cosU2] = [Math.sin(U1), Math.cos(U1), Math.sin(U2), Math.cos(U2)];
  let lambda = L;
  for (let i = 0; i < 100; i++) {
    const sinL = Math.sin(lambda);
    const cosL = Math.cos(lambda);
    const sinSigma = Math.hypot(cosU2 * sinL, cosU1 * sinU2 - sinU1 * cosU2 * cosL);
    if (sinSigma === 0) return 0; // the same point
    const cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    const sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinL) / sinSigma;
    const cos2Alpha = 1 - sinAlpha * sinAlpha;
    const cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha;
    const C = (F / 16) * cos2Alpha * (4 + F * (4 - 3 * cos2Alpha));
    const prev = lambda;
    lambda =
      L +
      (1 - C) *
        F *
        sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM ** 2)));
    if (Math.abs(lambda - prev) < 1e-12) {
      const u2 = (cos2Alpha * (A * A - B * B)) / (B * B);
      const k1 = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
      const k2 = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
      const dSigma =
        k2 *
        sinSigma *
        (cos2SigmaM +
          (k2 / 4) *
            (cosSigma * (-1 + 2 * cos2SigmaM ** 2) -
              (k2 / 6) * cos2SigmaM * (-3 + 4 * sinSigma ** 2) * (-3 + 4 * cos2SigmaM ** 2)));
      return B * k1 * (sigma - dSigma);
    }
  }
  return greatCircleM(a, b);
}

function greatCircleM(a: LonLat, b: LonLat): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Same threshold as the PostgreSQL search. */
const SIMILARITY_MIN = 0.35;

export interface SearchQuery {
  q: string | null;
  categories: readonly string[] | null;
  origin: LonLat;
  limit: number;
}

/** The PostgreSQL search in places-routes.ts, over the in-memory copy. */
export function searchSnapshot(snap: PlacesSnapshot, query: SearchQuery): SearchResult[] {
  const needle = query.q?.toLowerCase() ?? null;
  const candidates: Omit<SearchResult, 'distance_m'>[] = [];
  for (const p of snap.places) {
    if (query.categories && !query.categories.includes(p.place_category)) continue;
    candidates.push({
      kind: 'place',
      id: p.place_id,
      name: p.place_name,
      category: p.place_category,
      lon: p.lon,
      lat: p.lat,
    });
  }
  // Stations only when searching by name, never in a category list.
  if (needle !== null && query.categories === null) {
    for (const s of snap.stations) {
      candidates.push({
        kind: 'station',
        id: s.stop_id,
        name: s.stop_name,
        category: 'station',
        lon: s.lon,
        lat: s.lat,
      });
    }
  }

  const scored = candidates.flatMap((c) => {
    const distance = distanceM(query.origin, c);
    if (needle === null) return [{ c, distance, keys: [0, 0, 0, 0] }];
    const name = c.name.toLowerCase();
    const sim = similarity(name, needle);
    if (!name.includes(needle) && sim < SIMILARITY_MIN) return [];
    const keys = [
      name === needle ? 1 : 0,
      name.startsWith(needle) ? 1 : 0,
      ` ${name}`.includes(` ${needle}`) ? 1 : 0,
      sim,
    ];
    return [{ c, distance, keys }];
  });
  scored.sort((x, y) => {
    for (let i = 0; i < x.keys.length; i++) {
      const d = (y.keys[i] ?? 0) - (x.keys[i] ?? 0);
      if (d !== 0) return d;
    }
    if (x.distance !== y.distance) return x.distance - y.distance;
    // PostgreSQL's text order for the ids here (ASCII ids), as in ORDER BY c.id.
    return x.c.id < y.c.id ? -1 : x.c.id > y.c.id ? 1 : 0;
  });
  return scored
    .slice(0, query.limit)
    .map(({ c, distance }) => ({ ...c, distance_m: Math.round(distance) }));
}

/** The closest stations with subway or light rail, straight line, nearest first. */
export function nearestRapidStations(
  snap: PlacesSnapshot,
  from: LonLat,
  n: number,
): (StationRow & { straight_line_m: number })[] {
  return snap.stations
    .filter((s) => s.rapid_transit)
    .map((s) => ({ ...s, straight_line_m: Math.round(distanceM(from, s)) }))
    .sort((a, b) => a.straight_line_m - b.straight_line_m)
    .slice(0, n);
}

/**
 * The last good copy, refreshed every `refreshMs`. `get()` is null until one
 * load has succeeded (PostgreSQL down when the API starts, PLAN 6.1e).
 */
export class PlacesCopy {
  private snap: PlacesSnapshot | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: pg.Pool,
    private readonly refreshMs = PLACES_REFRESH_MS,
  ) {}

  get(): PlacesSnapshot | null {
    return this.snap;
  }

  /** Loads a fresh copy; on failure the previous one stays. Returns whether it loaded. */
  async refresh(): Promise<boolean> {
    try {
      this.snap = await loadPlacesSnapshot(this.db);
      return true;
    } catch {
      return false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refresh(), this.refreshMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
