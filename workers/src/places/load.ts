// Loads places into public.places (PLAN item 2.5). Replaces every row from the
// same source in one transaction, so a failed load leaves the old rows.

import type { ClientBase } from 'pg';
import { MIN_PARK_AREA_M2, type OsmFeature } from './osm-places.js';

export interface LoadResult {
  loaded: number;
  byCategory: Record<string, number>;
}

const BATCH = 2000;

export async function loadPlaces(
  client: ClientBase,
  features: OsmFeature[],
  source: { name: string; updatedAt: Date | null },
): Promise<LoadResult> {
  try {
    await client.query('BEGIN');
    await client.query(
      `CREATE TEMP TABLE places_incoming (
         ref text, name text, category text, geometry text
       ) ON COMMIT DROP`,
    );
    for (let i = 0; i < features.length; i += BATCH) {
      const batch = features.slice(i, i + BATCH);
      await client.query(
        `INSERT INTO places_incoming
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])`,
        [
          batch.map((f) => f.ref),
          batch.map((f) => f.name),
          batch.map((f) => f.category),
          batch.map((f) => JSON.stringify(f.geometry)),
        ],
      );
    }
    await client.query('DELETE FROM public.places WHERE place_source = $1', [source.name]);
    await client.query(
      `WITH shaped AS (
         SELECT ref, name, category, ST_SetSRID(ST_GeomFromGeoJSON(geometry), 4326) AS g
           FROM places_incoming
       ), kept AS (
         SELECT ref, name, category,
                -- A point inside the shape, even for L-shaped parks or campuses.
                ST_PointOnSurface(g) AS point
           FROM shaped
          WHERE ST_IsValid(g)
            AND (category <> 'park' OR GeometryType(g) = 'POINT'
                 OR ST_Area(g::geography) >= $3)
       ), unique_places AS (
         -- The same place can be mapped twice (a node and an area, or two
         -- parts): keep one per name and category within 300 m, preferring the
         -- lowest ref so reloads are stable.
         SELECT DISTINCT ON (a.ref) a.*
           FROM kept a
          WHERE NOT EXISTS (
                SELECT 1 FROM kept b
                 WHERE b.name = a.name AND b.category = a.category AND b.ref < a.ref
                   AND ST_DWithin(a.point::geography, b.point::geography, 300))
       )
       INSERT INTO public.places
         (place_id, place_name, place_category, place_geom, place_source, place_source_ref,
          place_source_updated_at)
       SELECT 'osm-' || replace(ref, '/', '-'), name, category, point::geography, $1, ref, $2
         FROM unique_places`,
      [source.name, source.updatedAt, MIN_PARK_AREA_M2],
    );
    const counts = await client.query<{ place_category: string; n: string }>(
      `SELECT place_category, count(*) AS n FROM public.places WHERE place_source = $1
        GROUP BY 1 ORDER BY 1`,
      [source.name],
    );
    await client.query('COMMIT');
    const byCategory = Object.fromEntries(counts.rows.map((r) => [r.place_category, Number(r.n)]));
    return { loaded: Object.values(byCategory).reduce((a, b) => a + b, 0), byCategory };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}
