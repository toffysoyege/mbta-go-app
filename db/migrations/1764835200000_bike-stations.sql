-- Bluebikes stations and their status (PLAN Phase 7; docs/SPEC.md section 5).
-- Filled by `make bikes` from the GBFS feed the spec names
-- (gbfs.bluebikes.com/gbfs/gbfs.json, version 2.3 read through its
-- gbfs_versions list): station_information daily, station_status at the feed's
-- ttl (at least 30 s). The latest status is also kept in Redis; this table keeps
-- a row only when a station's values change (SPEC 5: "Insert only when values
-- change"). Unknown values stay null; a missing count is never 0.

-- Up Migration

CREATE TABLE public.bike_stations (
  bike_station_id          text PRIMARY KEY,
  bike_station_name        text NOT NULL,
  bike_station_geom        geography(Point, 4326) NOT NULL,
  bike_station_capacity    integer CHECK (bike_station_capacity >= 0),
  -- station_information's last_updated, and when we received it.
  bike_station_updated_at  timestamptz,
  bike_station_received_at timestamptz NOT NULL
);
CREATE INDEX bike_stations_bike_station_geom_idx ON public.bike_stations USING gist (bike_station_geom);

CREATE TABLE public.bike_station_status (
  bike_station_id             text NOT NULL REFERENCES public.bike_stations (bike_station_id)
                              ON DELETE CASCADE,
  -- The feed's last_reported for this station.
  bs_status_last_reported     timestamptz NOT NULL,
  bs_status_bikes_available   integer CHECK (bs_status_bikes_available >= 0),
  bs_status_ebikes_available  integer CHECK (bs_status_ebikes_available >= 0),
  bs_status_docks_available   integer CHECK (bs_status_docks_available >= 0),
  bs_status_is_installed      boolean,
  bs_status_is_renting        boolean,
  bs_status_is_returning      boolean,
  bs_status_received_at       timestamptz NOT NULL,
  PRIMARY KEY (bike_station_id, bs_status_last_reported)
);

-- Down Migration

DROP TABLE public.bike_station_status;
DROP TABLE public.bike_stations;
