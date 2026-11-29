-- route_patterns.route_pattern_typicality (PLAN item 2.4).
--
-- MBTA route_pattern_typicality: 1 typical, 2 deviation, 3 highly atypical,
-- 4 diversion, 5 canonical-only (not in service). 0 or blank means no
-- information and loads as null. The map draws a pattern whose canonical flag
-- is unknown (null) when its typicality is 1.
--
-- Every import rebuilds the gtfs schema with gtfs_create_static_tables(), so
-- that function must add the column too. The original function is kept under
-- a new name and the new one calls it, so the first migration stays as it was.

-- Up Migration

ALTER FUNCTION public.gtfs_create_static_tables(text) RENAME TO gtfs_create_static_tables_v1;

CREATE FUNCTION public.gtfs_create_static_tables(target_schema text)
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  PERFORM public.gtfs_create_static_tables_v1(target_schema);
  EXECUTE format(
    'ALTER TABLE %I.route_patterns ADD COLUMN route_pattern_typicality smallint
       CHECK (route_pattern_typicality BETWEEN 1 AND 5)',
    target_schema);
END;
$fn$;

ALTER TABLE gtfs.route_patterns ADD COLUMN route_pattern_typicality smallint
  CHECK (route_pattern_typicality BETWEEN 1 AND 5);

-- Down Migration

ALTER TABLE gtfs.route_patterns DROP COLUMN route_pattern_typicality;
DROP FUNCTION public.gtfs_create_static_tables(text);
ALTER FUNCTION public.gtfs_create_static_tables_v1(text) RENAME TO gtfs_create_static_tables;
