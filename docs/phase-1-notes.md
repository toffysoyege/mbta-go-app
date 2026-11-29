# Phase 1 notes

Things learned while building the foundation (PLAN items 1.1 to 1.10).

## GTFS import

- Feed: "Fall 2026, 2026-11-25T15:33:25+00:00, version D". `trips.txt` has a
  `route_pattern_id` column.
- Row counts: routes 402, route_patterns 1,192, trips 88,598, stops 10,332,
  shapes 1,125, route_pattern_stops 23,504.
- A full import takes 31 to 44 s on this machine (37.6 s on the last run).
- Every MBTA bus pattern has `canonical_route_pattern = 0` (no information). It
  loads as null, not false. Item 2.4 draws those with
  `route_pattern_typicality = 1` instead (owner decision).
- Since 1.9, an import fails and keeps the previous version active when any
  table comes in empty or drops by more than 20% from the active import.

## OpenTripPlanner 2.10.0

- It reads OSM only as PBF. An `.osm` XML file is silently ignored.
- `--build --serve` in one step serves an empty transit layer: every transit
  query fails with "Index N out of bounds for length 0". The compose service
  and `make otp-graph` build and save first, then load and serve.
- The image has no curl or wget; the health check uses bash `/dev/tcp`.
- The statewide Massachusetts extract (312 MB) is clipped with osmium to the
  MBTA subway and bus area, lon -71.33 to -70.81, lat 42.08 to 42.62
  (91 MB). Commuter rail and shuttle stops outside the box get no street
  links, which is fine for the subway-and-bus MVP.
- The build warns that the OSM source has no time zone, so time-restricted
  OSM entities (such as part-time turn bans) are not created. Setting
  `osmDefaults.timeZone` in `build-config.json` would fix that; not done yet.

## OTP memory use

- Graph build (clipped extract + full MBTA GTFS): finished with a 3 GB heap
  (`-Xmx3g`) in 2 min 8 s on a 5.7 GiB machine with swap. Peak use was not
  measured.
- Saved graph: `graph.obj` is 165 MB; 564,981 vertices, 1,510,103 edges,
  7,756 transit stops.
- Serving with `-Xmx2g`: the container used 1.26 GiB after loading the graph
  and answering one query (`docker compose stats`). Not yet measured under
  load.

## Tooling

- npm 12 runs on Node 20 with a warning on every command (open question).
- Vitest stays on 3 despite dev-only `npm audit` findings (owner decision).
- `node-pg-migrate` pulls in a dev-only `minimatch`/`glob` advisory; left
  as is (owner decision).
