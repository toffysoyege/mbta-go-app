# MVP acceptance: what checks each box (PLAN 6.5)

The MVP acceptance list in `docs/PLAN.md` must pass on the deployed build, on a desktop browser and on a phone 375 px wide. There is no deployed build yet (hosting is a Phase 6 deployment item), so this file records, for each box, the automated check that covers it on the local stack and what is still left for the owner.

Status words: **Automated** (a named test or command checks it; it passed on the date given), **Partly** (automated in part; the rest is listed), **Manual** (needs a person, a real phone, or the deployed build).

Last automated run: 2026-11-28, branch `nightly/2026-11-28-phase6`, `make test` (Vitest, the web build, and Playwright in Chromium), `make test-trips`, and the drills named below. Updated later on 2026-11-28 (branch `bus-numbers`) with the owner's real Compose drills, live-feed timings, and an API restart under an open browser; see the rows marked 2026-11-28 evening.

## Live map

| Box | Status | Checked by |
| --- | --- | --- |
| Real Boston geography from self-hosted tiles; all subway lines from GTFS shapes | Automated | `e2e/map.spec.ts` (basemap, no other origin), `e2e/lines.spec.ts` (Red Line branches, a bus route, stations), `api/src/map-routes.test.ts` |
| Pan, zoom, pinch, re-center, full screen on desktop and phone | Partly | `e2e/map-behavior.spec.ts` (drag, wheel, double-click, keys, pinch handler on, Re-center, Expand and Escape, Hide list, the 375 px layout), `e2e/mobile.spec.ts`. **Manual:** a real pinch and touch pan on a phone |

## Vehicles and freshness

| Box | Status | Checked by |
| --- | --- | --- |
| Subway and bus vehicles appear within 10 s and move | Partly | `e2e/vehicles.spec.ts` (seeded vehicles drawn and moving within 10 s), `api/src/live.test.ts`. 2026-11-28 evening, real feed with `make vehicles`: on the production build (`vite preview` of `web/dist`) in a fresh browser each time, 132 to 133 vehicles drawn 8.2, 3.8, and 3.9 s after opening (the dev server's first, compiling load took 10.9 s). **Left:** repeat on the deployed build |
| A vehicle not updated for 60 s fades and shows Last seen; after 5 minutes it disappears | Automated | `e2e/vehicles.spec.ts`, `web/src/live/freshness.test.ts` |
| With the stream cut, the Live times unavailable banner within 2 minutes | Automated | `e2e/vehicles.spec.ts` (banner at 90 s of silence), `make failure-drill DRILL=mbta` (passed 2026-11-28: plans all Scheduled, places work) |
| Panning loads vehicles for the new area; vehicles far outside the view are not sent | Automated | `e2e/vehicles.spec.ts` "sends only vehicles near the view…" (added 2026-11-28), `api/src/live.test.ts` (server-side bounds filter) |

## Stations and routes

| Box | Status | Checked by |
| --- | --- | --- |
| Tapping a station shows its name and lines; Red Line both branches; Green Line four routes | Automated | `e2e/lines.spec.ts` "tapping Park Street…" (Red Line and Green Line B, C, D, E; the popup was added 2026-11-28), `web/src/map/station-popup.test.ts`, `workers/src/gtfs/red-line.data.test.ts` |

## Search

| Box | Status | Checked by |
| --- | --- | --- |
| Typing in From or To suggests places and stations without calling any geocoder | Automated | `e2e/directions.spec.ts`, `api/src/places-routes.test.ts`; `/api/geocode` is POST only (`api/src/geocode.test.ts`) |
| A submitted address resolves through the geocoder; with it off, the message appears and places work | Automated | PLAN 4.2b (an address resolved through the self-hosted Nominatim on 2026-11-28), `POSTGRES_COLD_CHECKS` (an address resolved, 2026-11-28), `make failure-drill DRILL=geocoder GEOCODER_URL=` (passed 2026-11-28), `e2e/health.spec.ts` (the banner) |
| A dropped pin works as a start or destination | Automated | `e2e/map-behavior.spec.ts` "a dropped pin becomes the destination…" |

## Planning and comparison

| Box | Status | Checked by |
| --- | --- | --- |
| Five fixed test trips each return at least one OTP itinerary | Automated | `make test-trips` (2026-11-28, 10:00 Boston on Monday 2026-11-30: 10, 7, 10, 11, and 4 options), `api/src/test-trips.test.ts` |
| Each option shows total time, depart and arrive, cost with label, modes, transfers, walking, status, reason | Automated | `e2e/directions.spec.ts`, `web/src/directions/trip-view.test.ts` |
| Switching preference re-sorts without a request; each preference's expected first option | Automated | `e2e/directions.spec.ts` (one request), `api/src/test-trips.test.ts` against `docs/test-trips.md` |
| No option shows $0 unless covered by a pass | Automated | `api/src/fares.test.ts`, `api/src/ranking.test.ts` (walk-only shows "No fare (walk only)", owner decision) |

## Fares

| Box | Status | Checked by |
| --- | --- | --- |
| Subway $2.40 Verified, local bus $1.70 Verified, LinkPass covers both | Automated | `api/src/fares.test.ts`, `e2e/directions.spec.ts` (LinkPass), `make test-trips` ($2.40 Red, $1.70 bus 1; Orange > Red $2.40 with the verified free subway transfer, PLAN 4.3b) |
| A leg with no fare rule shows Fare unknown, and the trip is excluded from Cheapest | Automated | `api/src/fares.test.ts`, `api/src/ranking.test.ts` |

## Route details and navigation

| Box | Status | Checked by |
| --- | --- | --- |
| Each leg shows the details in the spec's frontend requirements | Automated | `e2e/directions.spec.ts` ("4 stops", walking steps), `web/src/directions/trip-view.test.ts` |
| A full test trip by taps only, with location denied | Automated | `e2e/navigation.spec.ts` |
| Boarding never without the rider tapping I'm on | Automated | `web/src/nav/machine.test.ts`, `e2e/rider-vehicle.spec.ts` |
| I missed it while riding plans from the vehicle's next stop; staying on board keeps the `trip_id` | Automated | `e2e/reroute.spec.ts`, `web/src/nav/reroute.test.ts`, `web/src/nav/machine.test.ts` |
| A missed transfer returns to Waiting with a new vehicle | Automated | `e2e/reroute.spec.ts` (pinned to the fixed test departure since 2026-11-28, so it no longer skips at night) |
| Pause, Resume, End trip from every active state | Automated | `e2e/navigation.spec.ts`, `web/src/nav/machine.test.ts` |

## GPS

| Box | Status | Checked by |
| --- | --- | --- |
| Location asked only after Use my location or Start | Partly | `e2e/navigation.spec.ts`, `e2e/gps.spec.ts` (no request before Start, emulated location). **Manual:** the permission prompt on a real phone |
| Readings worse than 50 m never trigger a prompt | Partly | `e2e/gps.spec.ts`, `web/src/nav/gps.test.ts`. **Manual:** a walk with a real phone's GPS |

## Failures

| Box | Status | Checked by |
| --- | --- | --- |
| Each failure-table row reproduced by stopping that service in Compose | Automated (local) | Real Compose drills on 2026-11-28 evening (owner): `DRILL=postgres` 9/9 (live outage and cold start), `DRILL=otp` 6/6, `DRILL=redis` 6/6 after the drill passed its Redis client to `/api/health`; geocoder and MBTA drills on 2026-11-28 (PLAN 6.1a to 6.1e). Bluebikes feed down waits for Phase 7. **Left:** repeat on the deployed build |
| Restarting Redis or the API leaves open clients with a correct map within 30 s, through a fresh snapshot | Automated (local) | `REDIS_BACK_CHECKS` in the Redis drill (0 s, 2026-11-28 evening), `web/src/live/client.test.ts`, `e2e/redis-down.spec.ts`. API restarted under an open browser on 2026-11-28 evening: the API answered at 02:12:32 UTC and the page got a fresh snapshot of 144 vehicles at 02:12:41 (9 s), then stayed correct. **Left:** repeat on the deployed build |

## Privacy

| Box | Status | Checked by |
| --- | --- | --- |
| `trip_metrics` has no coordinates or address text; logs have no request bodies | Automated | `api/src/trip-metrics.test.ts` (columns, strict input), `api/src/log-redaction.test.ts` (no body, query, coordinate, or address text on success, error, 404, bad input), `e2e/trip-metrics.spec.ts`. Proxy logs and IP truncation are checked at deployment |

## Left for the owner

1. Deploy, then repeat the automated checks against the deployed build (vehicles within 10 s on the production build, the drills, an API restart under an open browser).
2. On a real phone 375 px wide: pinch and touch pan, the location prompt (only after Use my location or Start), a short GPS walk, and the layout of each screen.

Done on 2026-11-28 evening and no longer left: the Compose drills (owner), vehicles within 10 s on the real feed (dev server, warm), and the API restart under an open browser.
