-- Live tables from docs/SPEC.md section 5 (PLAN item 3.1): vehicles_current,
-- vehicle_samples, and alerts. They live in public, because GTFS imports
-- replace the gtfs schema.
--
-- route_id, trip_id, and stop_id are stored without foreign keys: live feeds
-- can name a trip or route before the next schedule import (SPEC 5).
--
-- Every live row carries the source's time and our received time (CLAUDE.md).
-- Unknown values stay null: a missing bearing or speed is never 0.

-- Up Migration

CREATE TABLE public.vehicles_current (
  vehicle_id                     text PRIMARY KEY,
  route_id                       text,
  trip_id                        text,
  stop_id                        text,
  vehicle_label                  text,
  vehicle_direction_id           smallint CHECK (vehicle_direction_id IN (0, 1)),
  -- MBTA V3 current_status: INCOMING_AT, STOPPED_AT, IN_TRANSIT_TO.
  vehicle_current_status         text
    CHECK (vehicle_current_status IN ('INCOMING_AT', 'STOPPED_AT', 'IN_TRANSIT_TO')),
  vehicle_current_stop_sequence  integer,
  vehicle_bearing                real CHECK (vehicle_bearing >= 0 AND vehicle_bearing <= 360),
  vehicle_speed                  real CHECK (vehicle_speed >= 0),
  vehicle_geom                   geography(Point, 4326) NOT NULL,
  -- The feed's updated_at for this vehicle, and when we received it.
  vehicle_updated_at             timestamptz NOT NULL,
  vehicle_received_at            timestamptz NOT NULL
);
CREATE INDEX vehicles_current_vehicle_geom_idx ON public.vehicles_current USING gist (vehicle_geom);
CREATE INDEX vehicles_current_route_id_idx ON public.vehicles_current (route_id);
CREATE INDEX vehicles_current_trip_id_idx ON public.vehicles_current (trip_id);

-- One sample per vehicle every 30 s, kept 7 days (PLAN 3.5).
CREATE TABLE public.vehicle_samples (
  vehicle_id                 text NOT NULL,
  vehicle_sample_time        timestamptz NOT NULL,
  route_id                   text,
  trip_id                    text,
  vehicle_sample_geom        geography(Point, 4326) NOT NULL,
  vehicle_sample_received_at timestamptz NOT NULL,
  PRIMARY KEY (vehicle_id, vehicle_sample_time)
);
-- The retention job deletes by time.
CREATE INDEX vehicle_samples_vehicle_sample_time_idx ON public.vehicle_samples (vehicle_sample_time);

CREATE TABLE public.alerts (
  alert_id                 text PRIMARY KEY,
  alert_effect             text,
  alert_cause              text,
  alert_severity           smallint,
  alert_lifecycle          text,
  alert_active_periods     jsonb NOT NULL DEFAULT '[]',
  alert_informed_entities  jsonb NOT NULL DEFAULT '[]',
  alert_header             text,
  alert_description        text,
  alert_url                text,
  -- The feed's updated_at for this alert, and when we received it.
  alert_updated_at         timestamptz,
  alert_received_at        timestamptz NOT NULL
);
CREATE INDEX alerts_alert_informed_entities_idx ON public.alerts USING gin (alert_informed_entities);

-- Down Migration

DROP TABLE public.alerts;
DROP TABLE public.vehicle_samples;
DROP TABLE public.vehicles_current;
