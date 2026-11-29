# Live T map: detailed spec (revision 3)

This file holds the detail behind `docs/SPEC.md`: the thresholds, tables, rules, and sources from the implementation-ready spec review. `docs/SPEC.md` is the summary and the diagram; this file is the full rule set. If the two disagree, stop and ask (see CLAUDE.md).

---

## Summary

The concept, stack, features, and Minimal Neutral design stay as they are. This review closes the gaps that would force Claude Code to guess: which pipeline owns each feed, what OTP does versus our own code, how routes are ranked, what happens when data is stale or a service is down, and how the trip state machine reacts to unreliable GPS.

## What was verified

| Claim | Status | What the documentation says |
| --- | --- | --- |
| MBTA V3 API needs a key for production | Confirmed | 20 requests per minute without a key; 1,000 per minute with a key. Server-sent event streaming requires a key. Predictions update about every 12 s; vehicles more than once per second. |
| MBTA GTFS-RT feeds | Confirmed | `cdn.mbta.com/realtime/{Alerts,TripUpdates,VehiclePositions}.pb`, plus JSON and enhanced JSON variants. Enhanced alerts include `PARK_CAR` activity. Non-revenue trips are marked `revenue: false`. Light rail non-revenue trips are not fully identified. |
| MBTA static GTFS | Confirmed | `cdn.mbta.com/MBTA_GTFS.zip` |
| Bluebikes GBFS | Confirmed | `http://gbfs.bluebikes.com/gbfs/gbfs.json` (from bluebikes.com/system-data). Exact GBFS version not verified; test it. |
| GBFS freshness and station flags | Confirmed (GBFS v2.3) | Station data no more than 5 minutes old. Station flags `is_renting`, `is_returning`, `is_installed`. `last_reported` per station. |
| OTP 2.10.0 GBFS support | Confirmed, partial | OTP has partial support for GBFS v1, v2.3, and v3.0. Its rental updater refreshes every 1 minute by default. |
| OTP bike sharing | Confirmed | `BIKE_RENTAL` needs a GBFS updater. |
| OTP park and ride | Confirmed, with a catch | `CAR_TO_PARK` needs park-and-ride areas in the OSM input. MBTA garage coverage in OSM is unverified. |
| OTP real-time delays | Confirmed | GTFS-RT trip updates, vehicle positions, alerts, and GBFS updaters. |
| Public Nominatim limits | Confirmed | Maximum 1 request per second for the whole app; autocomplete is forbidden; results must be cached. Never use it in production. |
| MBTA subway, bus, LinkPass prices | Confirmed | Subway one-way $2.40; local bus $1.70; LinkPass $90.00 per month. |
| Route patterns and branches | Confirmed | Route patterns describe variations within a route, and each has a representative trip that gives its canonical stops and shape. Some branches have multiple patterns. |
| Shuttle buses | Confirmed | MBTA gives shuttles their own route IDs and links them through `multi_route_trips.txt`. |
| `trips.txt` carries `route_pattern_id` | Assumption | Check the column in the downloaded feed. |
| Vehicle timestamps are per vehicle | Confirmed | Each vehicle in the V3 stream carries its own `updated_at`. |

Assumptions and unverified items are listed in "Open decisions and risks" below.

## Architecture and data flow

Each feed gets its own worker because the formats, refresh rates, and failure modes all differ: static GTFS, GTFS-RT, the MBTA V3 API, and GBFS.

Redis holds only the latest state. PostgreSQL holds everything that must survive a restart. The API is the only thing the frontend talks to.

- **Static data:** the importer downloads `MBTA_GTFS.zip` once a day and whenever its `Last-Modified` header changes. It runs the MobilityData GTFS validator, loads the feed into a staging schema, checks row counts against the previous version, then swaps schemas in one transaction and records the version in `gtfs_imports`. A failed check keeps the old schema active and raises an alert. After a successful swap, the OTP graph is rebuilt and replaced with no downtime by keeping the old OTP instance running until the new one is healthy.
- **Real-time data:** each worker normalizes its feed into one internal shape with a `feed_timestamp` from the source and a `received_at` from our clock.

| Feed | Method | Interval | Writes to | Notes |
| --- | --- | --- | --- | --- |
| Vehicles | V3 API server-sent events | Continuous | Redis now; PostgreSQL sampled every 30 s | Drop `revenue: false` trips; reconnect with backoff |
| Predictions | V3 API server-sent events | Continuous | Redis | Only for stops on active trips, to stay within rate limits |
| Alerts | V3 API with `If-Modified-Since` | 60 s | PostgreSQL and Redis | Unchanged responses return 304 and do not count against the key |
| Bluebikes | GBFS `station_status` | The feed's `ttl`, at least 30 s | Redis now; PostgreSQL on change | Read `station_information` daily |
| Parking | Manual or scheduled import | When new data exists | PostgreSQL | Always labeled "Estimated" |

**Why two consumers read the same feeds.** OTP needs live delays and bike availability inside its own routing graph, and it reads them through its updaters on its own schedule. Our workers need the same data for the map, navigation, ranking checks, and history. Sharing one copy would mean building a custom bridge into OTP, so both read the feeds directly. The two copies can briefly disagree, and the policy below decides who wins.

| Data | OTP uses it for | Our copy is used for | Source of truth shown to the rider |
| --- | --- | --- | --- |
| Vehicle positions | Not loaded into OTP | Map, navigation, "your train" | Our V3 stream copy |
| Predictions | Itinerary times at plan time, from GTFS-RT trip updates | Countdown and arrival after the rider picks a route | Planning: OTP. After selection: V3 predictions for that `trip_id` |
| Alerts | Attached to legs as information | Hard ranking rules and banners | Our alerts table; OTP's copy is never used to drop an option |
| Bluebikes | Choosing bike legs | Re-checking every bike leg before it is shown | Our latest station status at response time |

Discrepancy rules:
- When OTP proposes a bike leg that our latest status shows cannot rent or return, the option is dropped with a reason.
- When the rider's V3 prediction differs from OTP's planned time by 2 minutes or more, the card updates to the V3 time and shows "Updated." If the change breaks a transfer, the app offers a reroute.
- Every API response carries an `as_of` time per source, so the interface never mixes ages silently.

## Live updates: snapshot, then deltas

Redis keeps the latest state of each entity in a hash, and its pub/sub channel only signals that something changed. Missed signals are harmless because clients recover through snapshots.

1. The client opens a WebSocket and subscribes with its map bounds, selected routes, and active `trip_id`, if any.
2. The API replies with a snapshot from Redis, filtered to that subscription, plus an `as_of` time.
3. After that, the API sends deltas: upsert or remove, entity type, ID, and the entity's source timestamp.
4. The client ignores any delta whose source timestamp is not newer than what it already holds. This removes duplicates.
5. The API sends a heartbeat every 15 seconds. If the client hears nothing for 30 seconds, it reconnects.
6. Reconnects back off at 1, 2, 4, 8, and 16 seconds, then every 30 seconds, with random jitter. Every reconnect starts with a fresh snapshot, so no sequence numbers are needed.
7. If an API instance loses its own Redis subscription, it sends every connected client a fresh snapshot after resubscribing.
8. When the rider pans the map, the client sends new bounds and receives a snapshot for the new area.

Filtering happens on the server: vehicles inside the bounds plus a 20% margin on the selected routes, the rider's own vehicle always, and docks and alerts for what is visible. The API sends at most one update per entity every 2 seconds per client. The map animates between positions instead of jumping.

## MBTA streaming behavior

One server-side stream serves all riders; riders never connect to the MBTA.

| Item | MVP behavior |
| --- | --- |
| Vehicle subscription | One V3 server-sent events stream for `/vehicles`, filtered to subway, light rail, and bus route types. Commuter rail and ferry are a later phase. |
| Predictions | Not streamed system-wide. The API polls `/predictions` every 15 seconds for the `trip_id`s of active trips, batched into one request, using `If-Modified-Since`. |
| Alerts | Polled every 60 seconds with `If-Modified-Since`. |
| `reset` event | Replace the whole vehicle set in Redis; delete vehicles not in the reset. |
| `add` and `update` events | Upsert only if `updated_at` is newer than the stored value. |
| `remove` event | Delete the vehicle from Redis and mark it removed in the current table. |
| Non-revenue trips | Dropped when marked. |
| Reconnect | Back off from 1 second up to 60 seconds with jitter; the stream starts again with a reset. |
| Rate-limit budget | One open stream counts as one request; prediction and alert polls stay well under 100 requests per minute against the 1,000 limit. On HTTP 429, wait for the reset header. |

Whether one stream can combine several route types in one filter is an **assumption** to test. If not, use one stream per route type.

The frontend talks only to the API. It never calls the MBTA, Bluebikes, OTP, or the geocoder directly, which keeps keys on the server and applies freshness rules in one place.

## Trip planning

OTP is the only component that builds itineraries. The geocoder turns words into coordinates, the ranking engine judges what OTP returns, and the API coordinates them.

**OTP version.** Pin OpenTripPlanner **2.10.0** in Docker Compose and in the build scripts. Upgrades are a separate, tested change, never a side effect of rebuilding.

**Bluebikes in OTP is not done until it passes these checks** against the live feed, using OTP 2.10.0:
- [ ] The feed's `version` field is read and is one OTP supports (v1, v2.3, or v3.0); if not, bike routing stays off.
- [ ] Station locations in OTP match `station_information` for 10 sampled stations.
- [ ] A station with zero bikes is never used as a pickup; a station with zero docks is never used as a drop-off.
- [ ] A station with `is_renting` or `is_returning` false is never used for that action.
- [ ] After the feed stops updating for 15 minutes, our ranking removes bike options even if OTP still proposes them.
- [ ] OTP's bike counts and ours differ by no more than one refresh cycle in a side-by-side check.

Until every box is ticked, the Bluebikes toggle stays hidden in production.

**Walking connections and transfers.** OTP computes walking to and from stops on the street network and links each stop to nearby streets when the graph is built. Transfers between stops are walked on that same network, so their time reflects real paths. Whether to also load minimum transfer times from GTFS `transfers.txt` is an **assumption** to check against the MBTA feed.

**From choice to navigation.** The selected option keeps OTP's leg geometry and, for each transit leg, its GTFS `trip_id`. Navigation matches the rider's vehicle by that `trip_id` instead of guessing from position, which avoids following the wrong train on shared tracks.

**Drive and park.** Off in the MVP until garages are verified (see "Parking" below).

## Route ranking and preferences

Ranking turns each OTP candidate into a set of measured factors, removes options that fail hard rules, then sorts by the rider's chosen preference. Every weight is a **Decision**: it lives in one config file, starts at the proposed value, and gets tuned with real trips.

**Measured factors**

| Factor | Unit | Source |
| --- | --- | --- |
| Door-to-door time | minutes | OTP, including real-time delays |
| Fare cost | dollars or unknown | Fare engine, using the rider's pass |
| Bluebikes cost | dollars or unknown | Fare engine, from ride length |
| Walking distance | meters | OTP leg geometry |
| Transfers | count | OTP legs |
| Wait at the first stop | minutes | OTP, then live predictions |
| Data confidence | live, scheduled, estimated, or unknown, per leg | Age and presence of live data |

**Data confidence describes how current our information is, not how reliable the service is.** The MVP makes no claim about service reliability, because freshness and alerts cannot predict whether a train will be late.

**Hard rules (applied first):** a bike leg starts at a station with `is_renting` false or no bikes; a bike leg ends at a station with `is_returning` false or no docks; a leg uses a stop or route under a suspension alert; a garage marked full.

**Preferences:** Fastest (door-to-door time, then fewer transfers), Cheapest (total cost, then time), Least walking (walking distance, then time), Fewest transfers (transfer count, then time), Balanced (weighted score below, then time).

**Balanced score** is a generalized cost in minutes, the standard approach in transit planning. It is computed only for options whose cost is known. Proposed starting weights, all configurable:

```
score = time + 6 × transfers + 0.5 × (walk meters / 80) + cost / 0.25
```

In words: a transfer counts as 6 extra minutes, each walking minute counts 1.5 times, and every 25 cents counts as 1 minute. These numbers are placeholders, not research findings. Data confidence is never added to the score; it is shown as a label instead.

**Unknown values are never treated as zero, free, available, or reliable.**

| Situation | Eligible? | Ranking effect | Label on the card |
| --- | --- | --- | --- |
| Bike data 5 to 15 minutes old | Yes | Normal, by time | Bike availability not live |
| Bike data older than 15 minutes | No | Bike options removed | Listed under "Not available right now" |
| Station missing from the bike feed | No | That bike leg removed | Station status unknown |
| Parking availability unknown | Only if drive and park is enabled | Normal, by time | Parking availability unknown |
| Fare unknown for any leg | Yes | Excluded from Cheapest and Balanced; listed after known-cost options | Fare unknown |
| No live prediction for a leg | Yes | Ranked by scheduled time | Scheduled |
| Alert suspends a leg | No | Removed | Listed under "Not available right now," with the alert |

**Every result explains itself.** Each card shows a one-line reason, for example "Fastest: 21 min" or "Cheapest: covered by your LinkPass." The API returns the factor values with each option so the interface never recalculates them.

OTP itself is asked for diverse candidates with several mode combinations. Our ranking does not change the paths, only their order and which ones survive the hard rules.

## Freshness and failure handling

Every live value is labeled live, scheduled, estimated, or unknown. An old value is never shown as current. Staleness is measured from the feed's own timestamp, not from when our server received it.

**Freshness labels.** Thresholds are Decisions, set per feed in config.

| Data | Live if younger than | Then shown as | Removed after |
| --- | --- | --- | --- |
| Vehicle position | 60 s | "Last seen 2 min ago," faded icon | 5 min, icon hidden |
| Arrival prediction | 90 s | Scheduled time, labeled "Scheduled" | Never removed; falls back to schedule |
| Service alert | 5 min kept | "Alerts may be out of date" after 30 min without a refresh | Kept while active |
| Bluebikes station | 5 min (GBFS ceiling) | "Updated 7 min ago" | 15 min; bike options hidden |
| Garage availability | Not applicable (no live source) | Always "Estimated" | Not applicable |

The interface shows the newest timestamp it used on each route card and in the navigation view, for example "Live, updated 20 s ago."

**When something fails.** Each fallback below is a requirement, not a nice-to-have.

| Failure | Still works | Stops working | Rider sees |
| --- | --- | --- | --- |
| MBTA feeds down | Trip planning on the static schedule; map, places, navigation by confirmation | Live vehicles after 5 min; live countdowns | Banner: "Live times unavailable, showing schedules." Times labeled Scheduled |
| Rider's vehicle position missing | Countdown from predictions or schedule | The vehicle icon for that trip | "Vehicle position unavailable." No scheduled position is drawn on the map |
| Redis down | Planning; map from the PostgreSQL current-vehicles table, up to 30 s behind; clients poll every 15 s | WebSocket pushes | "Live map updates delayed" |
| PostgreSQL down, API already running | Planning with typed addresses and pins; places, stations, and fares from the API's in-memory copy loaded at startup and refreshed every 10 min | New trip metrics, which are dropped, not queued; history | "Some information may be out of date" |
| PostgreSQL down when the API starts | Planning with typed addresses and pins only | Places and station search, fares, the Places guide | "Search is limited to addresses and map pins. Fares unavailable" |
| OTP down | Map, live vehicles, places, active navigation by confirmation | New trip plans and reroutes | "Trip planning is temporarily unavailable" |
| Geocoder down | Places and station search, map pins | Typed addresses | "Address search unavailable. Pick a place, station, or drop a pin" |
| Bluebikes feed down | Everything else | Bike options after 15 min stale | "Bike options unavailable right now" |
| OTP and our data disagree | Everything | Nothing | Our source-of-truth copy wins, per the policy above |
| GPS denied or lost | Everything, by confirmation | Off-route and arrival hints | "Location unavailable" badge |
| No routes found | Everything else | That trip | The reason, plus suggestions: allow bikes, change the time |

There is no write queue. Trip metrics are analytics only, so losing a few during an outage is acceptable, and a queue in memory would lose them on restart anyway.

**Health endpoint.** The API exposes `/health` with the age of each feed and the status of Redis, PostgreSQL, OTP, and the geocoder. The frontend polls it every 60 seconds to drive the banners above.

## Database schema review

The schema keeps its shape, but static transit tables mirror GTFS IDs exactly, history tables need feed timestamps and de-duplication, and nothing ties a trip to a person.

**How MBTA GTFS fits together.** A route (`Red`) has several route patterns, such as Alewife to Ashmont and Alewife to Braintree. Each trip belongs to one route and, in the MBTA feed, one route pattern, and points to one shape. A route pattern names a representative trip, and that trip's `stop_times` give the pattern's ordered stops. `route_patterns.txt` itself holds no stop list.

```
routes 1 ── * route_patterns ── representative_trip_id ──> trips
routes 1 ── * trips * ── 1 shapes
trips 1 ── * stop_times * ── 1 stops (platforms) * ── 1 parent stations
```

**Derivation at import.** For each route pattern, read its representative trip's `stop_times` in `stop_sequence` order and write them to `route_pattern_stops`. Take the pattern's shape from that trip's `shape_id`. The map draws canonical patterns only, which gives the Red Line its two branches and the Green Line its four routes. Full `stop_times` stay out of PostgreSQL, because OTP holds the schedules.

| Table | Change | Why |
| --- | --- | --- |
| `routes` (was `lines`) | Key on GTFS `route_id` (`Red`, `Green-B`, `1`); add route_type, text_color, sort_order | Real-time feeds reference `route_id`; the Green Line is four routes |
| `route_patterns` (new) | `route_pattern_id` PK, `route_id` FK, direction_id, name, canonical flag, `representative_trip_id` | Branches come from MBTA patterns |
| `trips` (new) | `trip_id` PK, `route_id` FK, `route_pattern_id` FK, direction_id, `shape_id` FK, service_id, headsign | Matches a live `trip_id` to its pattern and shape during navigation |
| `route_pattern_stops` (replaces `line_stops`) | `route_pattern_id`, `stop_sequence`, `stop_id`; PK on the first two | Derived from the representative trip |
| `stops` (was `stations`) | Key on GTFS `stop_id`; add `parent_station`, location_type, platform_code, wheelchair_boarding | Feeds reference platforms; the map shows parent stations |
| `shapes` | `shape_id` PK, `geom geography(LineString)` | True route geometry |
| `gtfs_imports` (new) | `feed_version` PK, imported_at, start_date, end_date, status | Active version and rollback |
| `vehicles_current` (replaces `vehicle_positions`) | `vehicle_id` PK, route_id, trip_id, stop_id, current_status, bearing, speed, geom, updated_at, received_at | One row per vehicle, upserted only when `updated_at` is newer; also the fallback when Redis is down |
| `vehicle_samples` (new) | `vehicle_id`, `sampled_at`, route_id, trip_id, geom; PK on the first two | One sample per vehicle every 30 s, kept 7 days |
| `bike_stations` | Add region_id, is_virtual, updated_at | Stations move and close |
| `bike_station_status` | Add `is_installed`, `is_renting`, `is_returning`, `last_reported`, `feed_last_updated`, `received_at`; PK (station_id, last_reported); insert only on change | Renting and returning rules decide bike legs |
| `parking_facilities` | Static only: name, geom, `mbta_facility_id`, capacity, `fee_daily`, `source_url` | MVP parking is static |
| `parking_availability` | Move to Phase 2 | No verified live source |
| `alerts` (new) | `alert_id` PK, effect, cause, severity, lifecycle, `active_periods` jsonb, `informed_entities` jsonb, header, updated_at | Ranking rules and banners |
| `fare_products`, `fare_coverage`, `fare_transfer_rules` | As in "Fare engine" below | Every price has a source and a date |
| `rider_profiles` | Dropped from the MVP | No accounts |
| `trip_metrics` (replaces `trip_searches`) | See "Privacy" below; no coordinates | Anonymous analytics only |
| `places` | Add `slug` unique, source, updated_at; category as an enum | Stable links to place pages |

Out of the MVP: `parking_availability` moves to Phase 2, and `rider_profiles` is dropped because there are no accounts.

**Why the old unique key was replaced.** `(vehicle_id, feed_timestamp)` only works if the timestamp is per vehicle. The V3 stream does give each vehicle its own `updated_at`, but GTFS-RT also has a feed-wide header timestamp, and mixing the two would reject real updates or store duplicates. The current table sidesteps this with one row per vehicle and a newer-only upsert.

**Indexes.** GIST on every geometry column (`stop_geom`, `shape_geom`, `vehicle_geom`, `bike_station_geom`, `parking_facility_geom`, `place_geom`). B-tree on `vehicles_current(route_id)`, `vehicle_samples(vehicle_sample_time)`, `trips(route_pattern_id)`, and `route_pattern_stops(stop_id)`. GIN on `alerts(alert_informed_entities)` for route and stop lookups.

**Constraints.** Foreign keys from `route_patterns`, `trips`, and `route_pattern_stops` to their parents, with deletes restricted so a bad GTFS import fails loudly instead of orphaning rows. Live tables (`vehicles_current`, `vehicle_samples`, `alerts`) reference `route_id` without a foreign key, because live feeds can mention a route before the next schedule import.

**Retention.** Proposed defaults, all Decisions:

| Data | Kept for | Why |
| --- | --- | --- |
| Vehicle samples | 7 days | Replays and ETA checks during the MVP |
| Bike station status | 7 days | Debugging availability |
| Alerts | 30 days after closing | Disruption review |
| Trip metrics | 90 days | Tuning ranking; no coordinates |
| GTFS imports | Last 3 versions | Rollback |

## Privacy

The MVP has no accounts and keeps personal history on the rider's device. Nothing in the current requirements needs sign-in, so adding it would only add risk.

| Question | MVP answer |
| --- | --- |
| Accounts | None. No sign-in, email, or user ID |
| Fare profile (rider type, pass) | Browser local storage; sent with each trip request; not stored on the server |
| Browser local storage | Fare profile, up to 10 recent searches, and saved places, all cleared by a "Clear history" button |
| Live location | Held in browser memory during a session and cleared when the trip ends. Sent only as the start point of a plan or reroute request; never streamed or stored as a track |
| Server-side trip records | `trip_metrics` only, with no coordinates: day, hour, preference, modes used, number of options, rank chosen, duration bucket, reroute count, final state. Kept 90 days |
| Why no coordinates | No MVP analytics needs them. Rounded coordinates can still reveal home and work locations |
| Application logs | Must not record request bodies, coordinates, or address text; log route, status, and timing only. Kept 14 days |
| Reverse proxy and server logs | Target: IP addresses truncated or dropped and logs kept 14 days. This depends on the hosting setup and must be configured and checked at deployment |
| Linking requests together | No user or session ID is stored with trip metrics |
| Third-party geocoder | A hosted provider receives the typed address text under its own policy. Self-hosting keeps it in-house. The public Nominatim server is never used in production |

**Analytics.** Product analytics, if added, count events such as "trip planned" or "reroute happened," with no coordinates or free-text searches. A privacy check before launch confirms the logging targets above are actually in effect.

If accounts arrive later, saved commutes across devices need their own review covering consent, export, and deletion.

**Location permission behavior.**
- The app asks for location only when the rider taps "Use my location" or "Start," never on page load.
- If permission is denied, the app keeps working: riders type a start point, pick a place, or drop a pin, and navigation advances on their confirmations.
- If permission is granted, location stays in memory during the session and is not written to storage.
- The interface shows when location is in use, with a visible badge during navigation.

## Navigation states

The prototype already asks the rider at each key moment, and that stays the rule: GPS can suggest a transition, but only a rider confirmation or matched vehicle data makes it happen.

```
Planning → Route selected → Walking to stop → Waiting → Boarding → Riding
Riding → Transfer → Waiting (next platform)
Riding → Walking to destination → Arrived
Any active state → Rerouting (temporary) → back to the state of the current leg
Any active state → Paused / Cancelled (Pause and End trip)
```

Rerouting is a temporary state. It plans from where the rider really is and then returns to the state that matches the rider's new current leg, which can mean staying on board.

**The active trip record** carries the rider's identity through every reroute: `itinerary_id`, `leg_index`, and for a transit leg the `trip_id` and `vehicle_id`. A reroute keeps the same `trip_id` when the new plan's first leg continues on the same vehicle.

| Rerouting while | New plan starts from | Returns to |
| --- | --- | --- |
| Walking | The latest accepted GPS position, or the last confirmed stop or place | Walking to stop, or Walking to destination |
| Waiting | The stop the rider is waiting at | Waiting for a new vehicle, or Walking to another stop |
| Riding | The vehicle's next stop, taken from the vehicle's current stop in the feed | Riding, with the same `trip_id`, when staying on board is part of the best plan; otherwise Riding until the rider confirms getting off at the new exit stop |
| After a missed transfer | The transfer stop | Waiting for the next vehicle, or Walking to another stop |

If OTP is unavailable during a reroute, the rider keeps the current leg and sees "Can't reroute right now"; the app retries when they tap "Try again."

**Triggers.** Each transition has one primary trigger, plus a GPS hint that can prompt the rider but never completes the transition alone.

| From | To | Primary trigger | GPS hint, prompts only |
| --- | --- | --- | --- |
| Route selected | Walking to stop | Rider taps Start | None |
| Walking to stop | Waiting | Rider taps "I'm here" | Inside the stop area for the consistency window |
| Waiting | Boarding | The vehicle with the planned `trip_id` reaches the stop, from vehicle data | None |
| Boarding | Riding | Rider taps "I'm on" | None; GPS never confirms boarding |
| Riding | Transfer or Walking to destination | Rider taps "I got off" at the exit stop | None while riding |
| Riding | Rerouting | Rider taps "I missed it," or the rider's vehicle leaves the exit stop and the rider has not confirmed getting off, followed by a prompt | None |
| Any active state | Rerouting | An alert suspends or detours a remaining leg | None |
| Waiting at a transfer | Rerouting | The planned vehicle departs and the rider has not tapped "I'm on" | None |
| Walking legs | Rerouting | Rider taps "Reroute" after the off-route prompt | Off the planned path beyond the threshold for the consistency window |
| Walking to destination | Arrived | Rider taps "Arrived" | Inside the destination area for the consistency window |

The distance thresholds and reading counts in the GPS table are Decisions, set in config and tested on real trips. The counts above are proposed starting values.

**Pause and End trip.** Pause freezes the trip, stops prompts and position use, and keeps the plan. Resume returns to the paused state and refreshes live data first. End trip moves to Cancelled from any active state and clears the plan.

**Delays.** A delay alone never triggers rerouting. When a delay makes a planned transfer impossible, the app offers a new plan with the reason, and the rider can accept it or keep the original.

## GPS rules

In the MVP, GPS does only three things: sets a start point, prompts arrival at a stop or destination while walking, and prompts off-route while walking. It never decides which vehicle the rider boarded and is not used while riding, since signal is often missing underground.

| Rule | Proposed value, configurable |
| --- | --- |
| Minimum accuracy | Readings worse than 50 m are ignored for prompts; up to 100 m is shown as a blue circle |
| Reading rate | Process at most one reading every 5 seconds from the browser's position watch |
| Consistency window | 3 accepted readings spanning at least 15 seconds |
| Drift | Discard a reading that implies a speed over 150 km/h from the previous one |
| Walking versus vehicle | Sustained speed over 15 km/h for the consistency window is treated as being in a vehicle, which suppresses walking prompts |
| Several vehicles nearby | Never chosen automatically. The planned `trip_id` is offered first; if two vehicles could match, the rider picks by direction and headsign |
| Signal lost | No accepted reading for 30 seconds shows "Location unavailable" and pauses GPS prompts; the trip continues on confirmations and vehicle data |
| Recovery | Two accepted readings in a row restore GPS prompts |

Automatic boarding detection is out of scope for the MVP, because it cannot be validated reliably with browser GPS alone.

**Delays and walking.** Arrival estimates use live predictions when available, and the schedule otherwise, labeled as such.

## Frontend requirements

The layout, Minimal Neutral theme, Places and Directions tabs, and map behavior stay as built in the prototype. What changes is that Directions shows up to five comparable options instead of one route, and every time and price says where it came from.

**Route comparison.** Each option card shows the fields below. A preference control above the list (Fastest, Cheapest, Least walking, Fewest transfers, Balanced) re-sorts without a new request.

| Field | Example | Notes |
| --- | --- | --- |
| Total time | 24 min | Door to door |
| Depart and arrive | Leave 8:41, arrive 9:05 | From live predictions when available |
| Total cost | $2.40, or "Covered by your LinkPass" | Labeled Covered by pass, Verified, Estimated, or Fare unknown |
| Modes | Walk, Red Line, walk | Icons in order, with line colors |
| Transfers | 1 transfer | |
| Walking | 650 m | |
| Status | Live, Scheduled, Delayed 4 min, or Alert | Tapping the alert shows its text |
| Reason | "Fastest by 6 min" or "Cheapest: covered by your LinkPass" | One line explaining its rank |

**Route details.** Opening an option lists its legs in order:
- **Walk legs:** distance, time, and turn-by-turn steps from OTP.
- **Transit legs:** route name and direction (for example "Red Line toward Ashmont"), boarding stop, platform when GTFS provides it, departure time with its live or scheduled label, number of stops, exit stop, and arrival time.
- **Transfers:** where to change, the walk between platforms, and the time available. A warning appears when it is under 3 minutes.
- **Bike legs:** start and end stations with live bike and dock counts.
- **Drive legs:** the garage, its availability label, and parking cost or "unknown."

**Navigation view.** While a trip is active, the panel shows:
- The current leg and the next instruction, in large text.
- The next stop and the rider's exit stop, with stops remaining.
- Progress through the whole journey as a segmented bar, one segment per leg.
- The rider's vehicle on the map when a live position exists; otherwise "Vehicle position unavailable," with no scheduled position drawn.
- An arrival estimate, updated live.
- Alerts affecting any remaining leg.
- Pause and End trip controls, always visible.

**Places guide.** Keeps the prototype's behavior: category chips, search, distance sort, and place pages. A place page lists the nearest station and walking time, the lines serving it, and buttons to start a trip to or from it.

## Fare engine

The fare engine prices each leg from a rules table and labels every price with how sure it is. It does not claim complete MBTA fare accuracy; it only reports what has been verified.

**Inputs.** Each leg's mode and `route_id`, the rider's fare category, the rider's pass, and the trip date.

**Rules it holds.**

| Table | Fields | Purpose |
| --- | --- | --- |
| `fare_products` | fare_product_mode, fare_product_category, fare_product_price, fare_product_period, fare_product_valid_from, fare_product_valid_to, fare_product_source_url, fare_product_verified_at | Single fares and passes |
| `fare_coverage` | fare_product_id, fare_coverage_mode | What each pass covers, for example LinkPass covers subway and local bus |
| `fare_transfer_rules` | fare_transfer_from_mode, fare_transfer_to_mode, fare_transfer_window_min, fare_transfer_price, fare_transfer_source_url, fare_transfer_verified_at | Transfers between legs |

**Output per leg and per trip.**

| Status | Meaning | Example |
| --- | --- | --- |
| Covered by pass | The rider's pass covers this leg | Covered by your LinkPass |
| Verified | A rule with a source checked within 90 days | $2.40 |
| Estimated | A rule exists but is unverified or past its review date | About $1.70 |
| Unknown | No rule for this mode or fare category | Fare unknown |

The trip's status is the weakest status of its legs, so one unknown leg makes the total unknown.

**Verified for the MVP:** subway $2.40, local bus $1.70, and the $90 monthly LinkPass covering subway and local bus, from mbta.com, plus a $3.00 single Bluebikes ride up to 30 minutes. Everything else starts as estimated or unknown: reduced fares, transfer discounts, commuter rail zones, ferry, Silver Line airport fares, and Bluebikes memberships. Transfer rules in particular must be checked against mbta.com before they are marked verified, since the MBTA has been piloting fare changes.

## Parking

Drive and park is **off in the MVP** and appears only when both gates below pass. No live parking data is used anywhere, because no verified source exists.

- [ ] Each garage we show exists as a park-and-ride area in the OpenStreetMap extract that OTP builds from, and an OTP `CAR_TO_PARK` query ends a drive leg at it.
- [ ] Each garage has a static record with name, location, and a `source_url`; capacity and daily price are filled only where a source states them.

When enabled, a garage shows its name, capacity if known, price if known, and always "Availability unknown." The `parking_availability` table and any live integration move to Phase 2.

## Open decisions and risks

Four decisions block the first build: geocoder, live times, backend language, and hosting. The rest have defaults and can be tuned later. Each has a proposed default so Claude Code can start without waiting.

| Decision | Proposed default | Blocks |
| --- | --- | --- |
| Geocoder for typed addresses | Self-hosted Photon or Nominatim, or a paid provider; public Nominatim for local testing only | Address search (Phase 4) |
| Live times at launch | Real feeds with an MBTA API key; simulation kept as a demo mode | Live features (Phase 3) |
| Backend language | Node 20 + TypeScript (Python with FastAPI is possible) | Phase 1 |
| Hosting provider | Any host that can run OTP with enough memory and lets us configure proxy log retention and IP truncation | Deployment, privacy check (Phase 6) |
| Parking data source | Static facility facts only; availability always "Estimated" | Drive and park (Later) |
| Park-and-ride coverage in OTP | Check OSM for MBTA garages; add them to the extract if missing | Drive and park (Later) |
| GPS and freshness thresholds | Accept the proposed values, then tune on 20 real trips | Navigation tuning |
| Balanced-score weights | `time + 6×transfers + 0.5×walk_min + cost/0.25` | Ranking tuning |
| Vehicle sample history | Keep 7 days; drop entirely if no one uses replays in the first month | Storage size |
| Map tile source | Self-hosted PMTiles built from OpenStreetMap | Phase 2 |

**Assumptions to test before the feature that depends on them ships:**
- The Bluebikes feed uses a GBFS version that OTP 2.10.0 reads correctly.
- MBTA `trips.txt` includes a `route_pattern_id` column.
- One V3 vehicle stream can filter on several route types at once.
- MBTA garages are mapped as park-and-ride areas in OpenStreetMap.
- Whether MBTA `transfers.txt` minimum transfer times improve OTP results.
- OTP 2.10.0 memory needs for a Massachusetts graph fit the chosen server.
- Self-hosting details for the chosen geocoder, if Photon or Nominatim.
- Current MBTA transfer rules and reduced fares, which may be under a pilot.
- Hosting can be configured to truncate IP addresses in proxy logs.

**Risks:**
- **Green Line identification.** MBTA notes that non-passenger light rail trips are not fully marked, so a Green Line train shown as "your train" could occasionally be out of service. Prefer predictions matched to the rider's trip over raw positions.
- **OTP memory and build time.** A Massachusetts graph with GTFS and OSM may need several gigabytes of memory. Size the server before choosing hosting.
- **Fares.** Reduced fares and transfer rules are unconfirmed; they show as Estimated or Unknown until verified.
- **Feed licenses.** MBTA data is governed by the MassDOT Developers License Agreement, and Bluebikes data by its own license. Read both before launch.
- **Naming.** The official MBTA app is "MBTA Go," so a similar name may cause confusion or trademark issues.

## Sources

Pages opened for this review:
- [MBTA V3 API best practices](https://mbta.com/developers/v3-api/best-practices): rate limits, caching, update frequency, alerts, predictions, current fares
- [MBTA V3 API streaming](https://www.mbta.com/developers/v3-api/streaming): server-sent events and event types
- [MBTA GTFS-RT documentation](https://github.com/mbta/gtfs-documentation/blob/master/reference/gtfs-realtime.md): feed URLs, enhanced fields, non-revenue trips, alert activities
- [Bluebikes system data](https://bluebikes.com/system-data): GBFS feed URL and station list
- [GBFS v2.3 specification](https://github.com/MobilityData/gbfs/blob/v2.3/gbfs.md): data latency, station flags, timestamps
- [OpenTripPlanner routing modes](https://docs.opentripplanner.org/en/latest/RoutingModes): bike rental and park-and-ride prerequisites
- [OpenTripPlanner updater configuration](https://docs.opentripplanner.org/en/v2.7.0/UpdaterConfig/): GTFS-RT and GBFS updaters
- [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/): rate limit and the autocomplete ban

Added for revision 3:
- [OpenTripPlanner GBFS configuration](https://docs.opentripplanner.org/en/latest/GBFS-Config/): supported GBFS versions, update frequency, version 2.10.0
- [MBTA GTFS documentation](https://github.com/mbta/gtfs-documentation/blob/master/reference/gtfs.md): route patterns, representative trips, shuttle routes

Not verified against documentation in this review: Photon's self-hosting details, OTP memory needs for a Massachusetts graph, and OpenStreetMap park-and-ride coverage for MBTA garages.
