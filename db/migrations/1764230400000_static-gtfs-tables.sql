-- Static GTFS tables from docs/SPEC.md section 5.
--
-- The GTFS tables live in their own schema, `gtfs`, so the importer can build a
-- staging copy and swap it in one transaction (PLAN items 1.5 and 1.7). The DDL
-- lives in one function, gtfs_create_static_tables(schema), so the active schema
-- and every staging schema always have exactly the same shape.
--
-- `gtfs_imports` lives in `public`, because it must survive every schema swap.

-- Up Migration

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE FUNCTION public.gtfs_create_static_tables(target_schema text)
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  EXECUTE format('CREATE SCHEMA %I', target_schema);

  EXECUTE format($ddl$
    CREATE TABLE %1$I.routes (
      route_id          text PRIMARY KEY,
      route_short_name  text,
      route_long_name   text,
      route_type        smallint NOT NULL,
      route_color       text,
      route_text_color  text,
      route_sort_order  integer
    );

    CREATE TABLE %1$I.shapes (
      shape_id    text PRIMARY KEY,
      shape_geom  geography(LineString, 4326) NOT NULL
    );
    CREATE INDEX ON %1$I.shapes USING gist (shape_geom);

    CREATE TABLE %1$I.stops (
      stop_id                   text PRIMARY KEY,
      stop_name                 text NOT NULL,
      stop_parent_station       text REFERENCES %1$I.stops (stop_id) ON DELETE RESTRICT,
      stop_location_type        smallint NOT NULL DEFAULT 0,
      stop_platform_code        text,
      stop_wheelchair_boarding  smallint,
      -- Some GTFS location types (generic nodes, boarding areas) may lack coordinates.
      stop_geom                 geography(Point, 4326)
    );
    CREATE INDEX ON %1$I.stops USING gist (stop_geom);
    CREATE INDEX ON %1$I.stops (stop_parent_station);

    CREATE TABLE %1$I.route_patterns (
      route_pattern_id                      text PRIMARY KEY,
      route_id                              text NOT NULL REFERENCES %1$I.routes (route_id) ON DELETE RESTRICT,
      route_pattern_direction_id            smallint NOT NULL,
      route_pattern_name                    text,
      -- MBTA canonical_route_pattern: 1 = canonical (true), 2 = not canonical
      -- (false), 0 or blank = no information (null, never false).
      route_pattern_canonical               boolean,
      route_pattern_representative_trip_id  text
    );
    CREATE INDEX ON %1$I.route_patterns (route_id);

    CREATE TABLE %1$I.trips (
      trip_id            text PRIMARY KEY,
      route_id           text NOT NULL REFERENCES %1$I.routes (route_id) ON DELETE RESTRICT,
      -- Nullable until PLAN item 1.4 confirms trips.txt carries route_pattern_id.
      route_pattern_id   text,
      shape_id           text REFERENCES %1$I.shapes (shape_id) ON DELETE RESTRICT,
      trip_service_id    text NOT NULL,
      trip_direction_id  smallint,
      trip_headsign      text
    );
    CREATE INDEX ON %1$I.trips (route_pattern_id);
    CREATE INDEX ON %1$I.trips (route_id);

    -- route_patterns and trips point at each other, so these two keys are
    -- checked at commit, which lets an import load both tables in any order.
    ALTER TABLE %1$I.route_patterns
      ADD FOREIGN KEY (route_pattern_representative_trip_id)
      REFERENCES %1$I.trips (trip_id) DEFERRABLE INITIALLY DEFERRED;
    ALTER TABLE %1$I.trips
      ADD FOREIGN KEY (route_pattern_id)
      REFERENCES %1$I.route_patterns (route_pattern_id) DEFERRABLE INITIALLY DEFERRED;

    CREATE TABLE %1$I.route_pattern_stops (
      route_pattern_id             text NOT NULL REFERENCES %1$I.route_patterns (route_pattern_id) ON DELETE RESTRICT,
      route_pattern_stop_sequence  integer NOT NULL,
      stop_id                      text NOT NULL REFERENCES %1$I.stops (stop_id) ON DELETE RESTRICT,
      PRIMARY KEY (route_pattern_id, route_pattern_stop_sequence)
    );
    CREATE INDEX ON %1$I.route_pattern_stops (stop_id);
  $ddl$, target_schema);
END;
$fn$;

SELECT public.gtfs_create_static_tables('gtfs');

CREATE TABLE public.gtfs_imports (
  gtfs_import_id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- feed_info.txt feed_version, or null if the feed does not give one.
  gtfs_import_feed_version  text,
  gtfs_import_status        text NOT NULL
    CHECK (gtfs_import_status IN ('loading', 'active', 'superseded', 'failed')),
  gtfs_import_started_at    timestamptz NOT NULL DEFAULT now(),
  gtfs_import_finished_at   timestamptz,
  gtfs_import_start_date    date,
  gtfs_import_end_date      date,
  gtfs_import_error         text
);

-- At most one active version at any time.
CREATE UNIQUE INDEX gtfs_imports_one_active
  ON public.gtfs_imports (gtfs_import_status)
  WHERE gtfs_import_status = 'active';

-- Down Migration

DROP TABLE public.gtfs_imports;
DROP SCHEMA gtfs CASCADE;
DROP FUNCTION public.gtfs_create_static_tables(text);
-- The postgis extension is left installed: it may have existed before this
-- migration (the postgis image installs it), and other objects may depend on it.
