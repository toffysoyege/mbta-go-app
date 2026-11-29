# Live T map: build spec for Claude Code (revision 3, frozen)

Everything decided while prototyping, so the real build matches it. Read top to bottom.

This file is a copy of the Excalidraw build spec (`live-t-map-build-spec.excalidraw`). Where a diagram box still carries wording from before revision 3, the revision 3 rule is written here and marked **Revision 3**; follow that one.

---

## 1. What a rider does

1. **Search a place.** A landmark, station, town, or dropped pin.
2. **Fastest trip.** Walk, T, bus, Bluebikes, drive and park.
3. **Start the trip.** Prompt for a walk, bike, or drive leg.
4. **Board.** The vehicle arrives: "I'm on" or "Next one."
5. **Ride.** The map follows; shows the next stop and time left.
6. **Get off.** "I got off" or "I missed it."
7. **Reroute.** Missed? Recalculate from the next stop.
8. **Arrive.** Trip complete; plan a new trip.

The Places guide (list, categories, place pages) can start any trip with Directions or Start here.

---

## 2. Architecture

Data moves through five stages: live sources, collect, store, plan and serve, show.

| Stage | Component | What it does |
| --- | --- | --- |
| Live sources | MBTA V3 API | Vehicles, predictions, alerts |
| Live sources | MBTA GTFS static | Stops, shapes, schedules |
| Live sources | Bluebikes GBFS | `station_status` |
| Live sources | Parking (static only) | Live data is Phase 2 |
| Collect | Ingestion workers | One worker per feed: normalize, timestamp, and load GTFS into PostGIS |
| Store | Redis | Latest state per entity; pub/sub only signals that something changed |
| Store | PostgreSQL 16 + PostGIS | Stations, places, fares, history, trip metrics |
| Plan | OpenTripPlanner 2.10.0 | GTFS + OSM; its own GTFS-RT and GBFS updaters |
| Plan | Cost engine | Time, transfers, fares, parking |
| Plan | Geocoder | Self-hosted or contracted (open decision) |
| Serve | API server, Node 20 + TypeScript | REST: `/places`, `/plan`, `/health`. WebSocket: snapshot, then deltas |
| Show | Web app, React + MapLibre GL | Places and Directions tabs |
| Show | Map tiles | Self-hosted PMTiles (OSM) |

**Revision 3:** The diagram's worker box says "poll every 30 s." Vehicles come from one V3 streaming connection, predictions are polled every 15 s for active trips only, alerts every 60 s, and Bluebikes at the feed's `ttl`, at least 30 s. See section 12.

**Revision 3:** The diagram's geocoder box says "Nominatim on OpenStreetMap." The public Nominatim server is never used in the app. The geocoder is self-hosted Photon or Nominatim, or a paid provider; see section 11.

**Revision 3:** The diagram's PostgreSQL box says "trip searches." The table is now `trip_metrics`, with no coordinates.

OTP and our workers both read the live feeds; section 12 says which copy wins.

Legend used in the diagram: dashed = outside data, dark fill = we build it, gray fill = data store, white = rider-facing.

---

## 3. Tech stack

| Area | Choice |
| --- | --- |
| Frontend | React 18 + TypeScript, built with Vite; MapLibre GL JS for the map; Tailwind CSS + shadcn/ui components; tweakcn Minimal Neutral, light only, Geist |
| Backend | Node 20 + TypeScript with Fastify; REST endpoints + WebSocket (`ws`); Zod for request validation |
| Data | PostgreSQL 16 + PostGIS 3; Redis 7 for live state and pub/sub; pgRouting optional, for drive legs |
| Routing | OpenTripPlanner 2.10.0, pinned; geocoder self-hosted or contracted; ranking + fare engine (ours) |
| Map data | OSM vector tiles as PMTiles (Protomaps); MBTA GTFS shapes for route lines |
| Infra + tests | Docker Compose for local dev; Vitest for logic; Playwright for UI flows |

**Revision 3:** pgRouting is not needed in the MVP, because drive and park is off until verified, and OTP handles drive legs when it is turned on.

---

## 4. Real data formats

**MBTA V3 vehicles**

```
GET https://api-v3.mbta.com/vehicles
    ?filter[route]=Red
{ "attributes": {
    "current_status": "IN_TRANSIT_TO",
    "latitude": 42.3564,
    "longitude": -71.0624,
    "direction_id": 0, "bearing": 180 } }
```

**GBFS `station_status.json`**

```
{ "station_id": "...",
  "num_bikes_available": 4,
  "num_ebikes_available": 1,
  "num_docks_available": 11,
  "last_reported": 1764240000 }
```

**GTFS `stops.txt`** (exact station coordinates)

```
stop_id,stop_name,stop_lat,stop_lon
place-pktrm,Park Street,42.3564,-71.0624
```

`shapes.txt` holds the true route geometry.

**Verified fares (mbta.com)**

| Fare | Price |
| --- | --- |
| Subway one-way | $2.40 |
| Local bus one-way | $1.70 |
| LinkPass, subway + bus | $90.00 per month |
| Bluebikes ride | $3.00 per 30 minutes |

Notes:
- Prototype coordinates are approximate: load exact ones from GTFS.
- Neighborhoods and parks: Analyze Boston GeoJSON (data.boston.gov).
- Reduced fares and transfer rules are unverified: show Estimated or Unknown.

---

## 5. PostgreSQL schema (PostGIS)

**Naming convention:** every column starts with its entity name; PK = `<entity>_id`; a foreign key keeps the referenced key's name. All lowercase, since PostgreSQL folds unquoted names to lowercase.

Stop sequences come from each route pattern's representative trip in `stop_times`. Full `stop_times` stay in OTP, not in PostgreSQL.

### `routes`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `route_id` | GTFS route_id, such as `Red`, `Green-B`, `1` |
| | `route_short_name`, `route_long_name` | |
| | `route_type`, `route_color` | |
| | `route_text_color`, `route_sort_order` | |

### `route_patterns`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `route_pattern_id` | |
| FK | `route_id` | → `routes` |
| | `route_pattern_direction_id` | |
| | `route_pattern_name` | |
| | `route_pattern_canonical` | Map draws canonical patterns only |
| FK | `route_pattern_representative_trip_id` | → `trips` |

### `trips`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `trip_id` | |
| FK | `route_id` | → `routes` |
| FK | `route_pattern_id` | → `route_patterns` (verify the column exists in `trips.txt`) |
| FK | `shape_id` | → `shapes` |
| | `trip_service_id`, `trip_direction_id` | |
| | `trip_headsign` | |

### `shapes`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `shape_id` | |
| | `shape_geom` | `geography(LineString)` |

### `stops`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `stop_id` | GTFS stop_id |
| | `stop_name` | |
| FK | `stop_parent_station` | → `stops` (a platform belongs to at most one station) |
| | `stop_location_type`, `stop_platform_code` | |
| | `stop_wheelchair_boarding` | |
| | `stop_geom` | `geography(Point,4326)` |

### `route_pattern_stops`
| Key | Column | Notes |
| --- | --- | --- |
| PK, FK | `route_pattern_id` | → `route_patterns` |
| PK | `route_pattern_stop_sequence` | |
| FK | `stop_id` | → `stops` |

Derived from each pattern's representative trip in `stop_times`, in `stop_sequence` order.

### `vehicles_current`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `vehicle_id` | One row per vehicle |
| | `route_id`, `trip_id`, `stop_id` | No foreign keys (see below) |
| | `vehicle_current_status` | |
| | `vehicle_bearing`, `vehicle_speed` | |
| | `vehicle_geom` | |
| | `vehicle_updated_at`, `vehicle_received_at` | Upsert only when `vehicle_updated_at` is newer |

### `vehicle_samples`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `vehicle_id` | |
| PK | `vehicle_sample_time` | |
| | `route_id`, `trip_id` | |
| | `vehicle_sample_geom` | |

One sample per vehicle every 30 s, kept 7 days.

### `bike_station_status`
| Key | Column | Notes |
| --- | --- | --- |
| PK, FK | `bike_station_id` | → `bike_stations` |
| PK | `bs_status_last_reported` | |
| | `bs_status_bikes_available` | |
| | `bs_status_ebikes_available` | |
| | `bs_status_docks_available` | |
| | `bs_status_is_installed` | |
| | `bs_status_is_renting`, `bs_status_is_returning` | |

Insert only when values change.

### `alerts`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `alert_id` | |
| | `alert_effect`, `alert_cause` | |
| | `alert_severity`, `alert_lifecycle` | |
| | `alert_active_periods` | `jsonb` |
| | `alert_informed_entities` | `jsonb`, GIN index |
| | `alert_header`, `alert_updated_at` | |

### `fare_products`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `fare_product_id` | |
| | `fare_product_mode`, `fare_product_category` | |
| | `fare_product_period`, `fare_product_price` | |
| | `fare_product_valid_from`, `fare_product_valid_to` | |
| | `fare_product_source_url` | |
| | `fare_product_verified_at` | |

### `trip_metrics`
| Key | Column | Notes |
| --- | --- | --- |
| PK | `trip_metric_id` | |
| | `trip_metric_day`, `trip_metric_hour` | |
| | `trip_metric_preference`, `trip_metric_modes` | |
| | `trip_metric_option_count` | |
| | `trip_metric_rank_chosen` | |
| | `trip_metric_duration_bucket` | |
| | `trip_metric_reroute_count` | **No coordinates** |

### Also in the schema (not drawn as tables in the diagram)

- `bike_stations` (prefix `bike_station_`)
- `parking_facilities` (prefix `parking_facility_`, static only)
- `places` (prefix `place_`)
- `gtfs_imports` (prefix `gtfs_import_`)
- `fare_coverage` (prefix `fare_coverage_`): `fare_product_id` FK, `fare_coverage_mode`
- `fare_transfer_rules` (prefix `fare_transfer_`)

### Relationships (crow's foot)

A bar means exactly one; a fork means one or many.

| Child (many) | Parent (one) | Through |
| --- | --- | --- |
| `route_patterns` | `routes` | `route_id` |
| `trips` | `route_patterns` | `route_pattern_id` |
| `trips` | `shapes` | `shape_id` |
| `route_pattern_stops` | `stops` | `stop_id` |
| `route_pattern_stops` | `route_patterns` | `route_pattern_id` |
| `stops` (platforms) | `stops` (station) | `stop_parent_station` |

Live tables (`vehicles_current`, `vehicle_samples`, `alerts`) store `route_id` and `trip_id` without foreign keys, because live feeds can mention a trip or route before the next schedule import, and a foreign key would reject those rows.

---

## 6. Routing and ranking rules

```
// Production: OTP 2.10.0 builds every itinerary.
// The prototype speed rules below are a TEST ORACLE only.
WALK 80 m/min, BIKE 250 m/min + 2 min, RAIL m/500 + 0.6, BUS m*1.15/230 + 0.5
// Ranking: hard rules first, then sort by the chosen preference
Drop: suspended leg, bike data > 15 min old, station can't rent/return
Unknown fare  -> excluded from Cheapest/Balanced, label "Fare unknown"
No prediction -> rank by schedule, label "Scheduled"
Balanced = time + 6*transfers + 0.5*walk_min + cost/0.25 (known cost only)
Data confidence (live/scheduled/estimated/unknown) is a label, never a score
Unknown is never treated as 0, free, available, or reliable
```

- Bluebikes routing ships only after the compatibility checks pass on OTP 2.10.0.
- Drive and park stays off until garages are verified in OTP and OpenStreetMap.

---

## 7. Trip states

The main path:

1. **ready:** start walking, riding, or driving.
2. **moving:** the map follows you.
3. **next leg?** If yes, `plan()` starts the next one. On the last leg, go to **arrived**.
4. **wait:** ETA to your stop. "Next one" skips that vehicle.
5. **boarding:** the vehicle holds.
6. **riding:** next-stop ring.
7. **got off?** If yes, more legs start the next one; otherwise **arrived**.
8. If no (missed it): **rerouting**.

**Rerouting is temporary** and returns to the state of the current leg:
- Staying on board is part of the new plan: back to **riding**, with the same `trip_id`.
- A new vehicle is needed: back to **waiting**.

Rules:
- GPS never confirms boarding; riding progress comes from the vehicle matched by `trip_id`.
- Rerouting while walking, waiting, riding, or after a missed transfer each plans from the right place: the latest accepted position while walking, the stop while waiting, the vehicle's next stop while riding, and the transfer stop after a missed transfer.

---

## 8. Screens and map behavior

**Map**
- Drag to pan, scroll or pinch to zoom.
- Double-click zooms in; arrow keys and +/- also work.
- Labels and icons keep their screen size.
- Lines keep a constant thickness.
- After A and B are set, show only your vehicle.
- The camera follows; Re-center if the rider panned away.
- Expand = full screen; Escape exits.
- Hide list = full map; the list is hidden during prompts.
- Phone: the panel sits below the map and becomes a sheet when expanded.

**Places tab**
- Search and category chips filter the list and the pins together.
- Cards are sorted by distance from you: your location if shared, else the start point, else Park Street.
- A place page shows the nearest station and the walk, the lines there, Directions, and Start here.

**Directions tab**
- From and To search with suggestions, a swap button, Bluebikes and Drive and park toggles, total time, legs, and Clear route.

**Prompts (bottom of the map)**
- Start walking / riding / driving.
- I'm on the train / Next one.
- I got off / I missed it.
- Plan a new trip.
- Example prompt: "Your Red Line train is at Park Street. Are you on it?"

---

## 9. Theme: tweakcn Minimal Neutral

**Interface**
| Token | Color |
| --- | --- |
| background | `#FAFAFA` |
| card | `#FFFFFF` |
| text | `#171717` |
| muted fill | `#F5F5F5` |
| muted text | `#737373` |
| border | `#E5E5E5` |

**Transit**
| Line | Color |
| --- | --- |
| Red Line | `#DA291C` |
| Orange Line | `#ED8B00` |
| Blue Line | `#003DA5` |
| Green Line | `#00843D` |
| Bus, dashed | `#FFC72C` |
| Silver Line | `#7C878E` |

**Markers**
| Marker | Color |
| --- | --- |
| Bluebikes | `#0EA5E9` |
| Car, garage | `#374151` |
| Place pin | `#7C3AED` |
| Start (A) | `#16A34A` |
| Destination (B) | `#DC2626` |
| Walk, dotted | `#171717` |

Rules:
- Light only: no dark mode, so the viewer can't flip it.
- Geist font. Radius 8 px. Flat: borders, no shadows.
- The T colors are the only strong color in the interface.
- Keep the MBTA's exact line colors for recognition.

Theme source: https://tweakcn.com/themes/cmho4nr9l000h04l1gu419ckw

---

## 10. Phased plan and first task

1. Foundation: Compose, OTP 2.10.0, GTFS import, OTP graph.
2. Map and static data: tiles, routes, stations, places guide.
3. Live vehicles: V3 stream, Redis, snapshot + WebSocket.
4. Planning: search, geocoder, OTP, ranking, fare engine.
5. Navigation: states, confirmations, rerouting, GPS rules.
6. Hardening: failures, alerts, privacy, mobile, checklist.
7. Then Bluebikes (after its checks); later park-and-ride.

**First task for Claude Code: Phase 1 only, no frontend, no live data.** Done when:
- One command starts Postgres + PostGIS, Redis, and OTP 2.10.0 with health checks.
- The importer loads `MBTA_GTFS.zip` and prints row counts per table.
- Red Line canonical patterns return Alewife–Ashmont and Alewife–Braintree in order.
- A broken feed leaves the previous version active.
- OTP answers Park Street to Harvard with a Red Line itinerary; the importer has tests.

The working checklist lives in `docs/PLAN.md`.

---

## 11. Decide before building

| Decision | Note |
| --- | --- |
| Geocoder | Self-hosted Photon or Nominatim, or a paid provider. Never public Nominatim. |
| Live or simulated at launch | Real feeds need an MBTA API key; keep simulation as a demo mode. |
| Backend language | This plan says Node + TypeScript. FastAPI works if you prefer Python. |
| Hosting | Must fit OTP's memory and allow proxy log retention and IP truncation. |
| Thresholds | Accept the proposed GPS and freshness values, then tune on 20 real trips. |
| Vehicle history | Keep 7 days of samples; drop if unused after a month. |

**Still unverified:** the Bluebikes GBFS version, `trips.route_pattern_id`, the multi-type stream filter, garages in OSM, reduced fares and transfer rules, and OTP's memory needs.

---

## 12. Live data: who owns what, and how clients stay in sync

| Data | OTP uses it for | Our copy is used for | Rider sees |
| --- | --- | --- | --- |
| Vehicle positions | Not loaded | Map, navigation | Our V3 stream copy |
| Predictions | Itinerary times | Countdown after selection | OTP when planning; V3 for the `trip_id` after selection |
| Alerts | Info on legs | Hard ranking rules, banners | Our alerts table |
| Bluebikes | Choosing bike legs | Re-check before showing | Our latest status |

Discrepancy rules:
- If OTP's bike leg fails our status, drop it.
- If V3 differs from OTP by 2 or more minutes, show the V3 time, and offer a reroute if a transfer breaks.

**WebSocket sync**
1. Subscribe: map bounds, routes, `trip_id`.
2. Snapshot from Redis + `as_of`.
3. Deltas: upsert or remove + source time.
4. Ignore deltas that are not newer (dedup).
5. Heartbeat every 15 s; if silent for 30 s, reconnect.
6. Backoff 1, 2, 4, 8, 16 s, then every 30 s, with jitter.
7. Every reconnect = fresh snapshot.

**MBTA streaming**
- One server stream for `/vehicles` (subway, light rail, bus). Riders never connect to the MBTA.
- Predictions polled every 15 s for active `trip_id`s only.
- Alerts polled every 60 s with `If-Modified-Since`.
- `reset` = replace all; `add`/`update` = upsert if newer; `remove` = delete.

---

## 13. MVP acceptance checklist (summary)

- [ ] Map: real tiles, GTFS shapes, pan/zoom/pinch, phone at 375 px.
- [ ] Vehicles appear in 10 s; fade at 60 s, hidden at 5 min; banner if the stream is cut.
- [ ] Search: places and stations without a geocoder; addresses on submit; pins.
- [ ] 5 test trips plan via OTP; all 5 preferences sort as expected.
- [ ] Fares: $2.40 and $1.70 Verified, LinkPass covers both, never a false $0.
- [ ] A trip completes by taps only, with location denied.
- [ ] No boarding without "I'm on"; a missed stop keeps the `trip_id` when staying on board.
- [ ] Every failure row reproduced in Compose; snapshot recovery in 30 s.
- [ ] `trip_metrics` has no coordinates; logs have no request bodies.

The full checklist, with every testable item, is in `docs/PLAN.md` under "MVP acceptance."

---

## 14. Changelog, revision 3

1. Source-of-truth policy for OTP versus our live copies.
2. Snapshot + WebSocket deltas replace bare pub/sub.
3. Stop sequences derived from representative trips.
4. `vehicles_current` + 7-day samples replace one table.
5. OTP pinned to 2.10.0; Bluebikes gated by tests.
6. Rerouting is temporary and returns to the current leg.
7. GPS rules defined; GPS never confirms boarding.
8. Data confidence labels replace a reliability score.
9. Drive and park off until verified; no live parking.
10. Failure table says exactly what keeps working.
11. Fare engine with Verified, Estimated, Unknown, and Covered statuses.
12. `trip_metrics` without coordinates; logging claims are targets to verify.

