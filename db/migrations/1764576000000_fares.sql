-- Fare engine tables and verified seeds (PLAN item 4.3; SPEC 5, SPEC-DETAILED
-- "Fare engine"), plus routes.route_fare_class from MBTA routes.txt, which
-- says which fare a route charges (Rapid Transit, Local Bus, Free, ...).
--
-- Status rules (in api/src/fares.ts): Verified = a rule whose source was
-- checked within 90 days of the trip; Estimated = a rule that is unverified
-- or past that; Unknown = no rule. Only a pass can make a leg cost $0.
--
-- The seeds are the fares docs/SPEC.md revision 3 lists as verified on
-- mbta.com. Their verified_at is the date that spec was frozen (2026-11-27):
-- re-check them on mbta.com by 2027-02-25, or they show as Estimated.
-- Transfer rules are not verified (the MBTA has been piloting fare changes),
-- so fare_transfer_rules starts empty.

-- Up Migration

-- Every import rebuilds the gtfs schema, so the table function must add the
-- column too (same wrapping as the route_pattern_typicality migration).
ALTER FUNCTION public.gtfs_create_static_tables(text) RENAME TO gtfs_create_static_tables_v2;

CREATE FUNCTION public.gtfs_create_static_tables(target_schema text)
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  PERFORM public.gtfs_create_static_tables_v2(target_schema);
  EXECUTE format('ALTER TABLE %I.routes ADD COLUMN route_fare_class text', target_schema);
END;
$fn$;

ALTER TABLE gtfs.routes ADD COLUMN route_fare_class text;

CREATE TABLE public.fare_products (
  fare_product_id          text PRIMARY KEY,
  fare_product_name        text NOT NULL,
  -- What a single fare is for ('rapid_transit', 'local_bus', 'bluebikes'),
  -- or 'pass' for a pass, whose modes are in fare_coverage.
  fare_product_mode        text NOT NULL,
  fare_product_category    text NOT NULL,
  -- 'one_way', 'month', or '30_minutes'.
  fare_product_period      text NOT NULL,
  fare_product_price       numeric(8, 2) NOT NULL CHECK (fare_product_price > 0),
  fare_product_valid_from  date,
  fare_product_valid_to    date,
  fare_product_source_url  text NOT NULL,
  fare_product_verified_at date
);

CREATE TABLE public.fare_coverage (
  fare_product_id     text NOT NULL REFERENCES public.fare_products (fare_product_id) ON DELETE CASCADE,
  fare_coverage_mode  text NOT NULL,
  PRIMARY KEY (fare_product_id, fare_coverage_mode)
);

CREATE TABLE public.fare_transfer_rules (
  fare_transfer_id           text PRIMARY KEY,
  fare_transfer_from_mode    text NOT NULL,
  fare_transfer_to_mode      text NOT NULL,
  fare_transfer_window_min   integer NOT NULL CHECK (fare_transfer_window_min > 0),
  -- What the second leg costs within the window (0 = free transfer).
  fare_transfer_price        numeric(8, 2) NOT NULL CHECK (fare_transfer_price >= 0),
  fare_transfer_source_url   text NOT NULL,
  fare_transfer_verified_at  date
);

INSERT INTO public.fare_products VALUES
  ('subway_one_way', 'Subway one-way', 'rapid_transit', 'adult', 'one_way', 2.40,
   NULL, NULL, 'https://www.mbta.com/fares', '2026-11-27'),
  ('local_bus_one_way', 'Local bus one-way', 'local_bus', 'adult', 'one_way', 1.70,
   NULL, NULL, 'https://www.mbta.com/fares', '2026-11-27'),
  ('linkpass_monthly', 'LinkPass', 'pass', 'adult', 'month', 90.00,
   NULL, NULL, 'https://www.mbta.com/fares', '2026-11-27'),
  ('bluebikes_single_ride', 'Bluebikes single ride', 'bluebikes', 'adult', '30_minutes', 3.00,
   NULL, NULL, 'https://www.mbta.com/fares', '2026-11-27');

INSERT INTO public.fare_coverage VALUES
  ('linkpass_monthly', 'rapid_transit'),
  ('linkpass_monthly', 'local_bus');

-- Down Migration

DROP TABLE public.fare_transfer_rules;
DROP TABLE public.fare_coverage;
DROP TABLE public.fare_products;
ALTER TABLE gtfs.routes DROP COLUMN route_fare_class;
DROP FUNCTION public.gtfs_create_static_tables(text);
ALTER FUNCTION public.gtfs_create_static_tables_v2(text) RENAME TO gtfs_create_static_tables;
