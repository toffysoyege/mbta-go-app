-- trip_metrics (PLAN 6.3; SPEC 5, SPEC-DETAILED "Privacy"): anonymous trip
-- analytics, one row per finished trip, with no coordinates, no address or
-- search text, no user, session, or device id, and no timestamp finer than the
-- hour. Columns are the spec's list: day, hour, preference, modes used, number
-- of options, rank chosen, duration bucket, reroute count, final state. Rows
-- are kept 90 days (api/src/trip-metrics.ts prunes them).

-- Up Migration

CREATE TABLE public.trip_metrics (
  trip_metric_id               bigserial PRIMARY KEY,
  -- Boston date and hour (0-23) when the trip ended.
  trip_metric_day              date NOT NULL,
  trip_metric_hour             smallint NOT NULL CHECK (trip_metric_hour BETWEEN 0 AND 23),
  trip_metric_preference       text NOT NULL CHECK (trip_metric_preference IN (
    'fastest', 'cheapest', 'least_walking', 'fewest_transfers', 'balanced')),
  -- Modes the chosen option used, from a fixed list, sorted.
  trip_metric_modes            text[] NOT NULL CHECK (
    trip_metric_modes <@ ARRAY['subway', 'light_rail', 'bus', 'walk']::text[]),
  trip_metric_option_count     smallint NOT NULL CHECK (trip_metric_option_count BETWEEN 0 AND 50),
  -- 1 for the first card; null when not known.
  trip_metric_rank_chosen      smallint CHECK (trip_metric_rank_chosen BETWEEN 1 AND 50),
  trip_metric_duration_bucket  text NOT NULL CHECK (trip_metric_duration_bucket IN (
    'under_15', '15_30', '30_45', '45_60', '60_90', 'over_90')),
  trip_metric_reroute_count    smallint NOT NULL CHECK (trip_metric_reroute_count BETWEEN 0 AND 100),
  trip_metric_final_state      text NOT NULL CHECK (trip_metric_final_state IN ('arrived', 'ended'))
);

CREATE INDEX trip_metrics_trip_metric_day_idx ON public.trip_metrics (trip_metric_day);

-- Down Migration

DROP TABLE public.trip_metrics;
