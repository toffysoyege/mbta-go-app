-- places (PLAN item 2.5): landmarks, parks, neighborhoods, and towns the rider
-- can search for without a geocoder. Lives in public, because GTFS imports
-- replace the gtfs schema.
--
-- Every row names where it came from: place_source ('openstreetmap'), the
-- source's own id (place_source_ref, such as 'way/123'), and when that source
-- data was published (place_source_updated_at, from the extract's timestamp).

-- Up Migration

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE public.places (
  place_id                 text PRIMARY KEY,
  place_name               text NOT NULL,
  place_category           text NOT NULL CHECK (place_category IN (
    'neighborhood', 'town', 'park', 'museum', 'attraction', 'university',
    'hospital', 'library', 'venue', 'airport')),
  place_geom               geography(Point, 4326) NOT NULL,
  place_source             text NOT NULL,
  place_source_ref         text NOT NULL,
  place_source_updated_at  timestamptz,
  place_loaded_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (place_source, place_source_ref)
);

CREATE INDEX places_place_geom_idx ON public.places USING gist (place_geom);
CREATE INDEX places_place_category_idx ON public.places (place_category);
-- Search by name: trigram similarity and substring matches.
CREATE INDEX places_place_name_trgm_idx ON public.places USING gin (lower(place_name) gin_trgm_ops);

-- Down Migration

DROP TABLE public.places;
-- pg_trgm stays installed, like postgis: other objects may use it.
