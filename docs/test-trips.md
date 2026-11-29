# Five fixed test trips (PLAN 4.6)

These trips check planning and ranking end to end: real OTP 2.10.0 on the clipped graph, the active GTFS import, the fare seeds, and the ranking engine, through `POST /api/plan`. The definitions and expected answers live in `api/src/test-trips.ts`.

- `make test-trips` plans all five and prints each preference's first option. `TEST_TRIPS_ARGS="--depart 2026-11-30T17:15:00-05:00"` plans at another time.
- `make test` runs the same check in `api/src/test-trips.test.ts`. It is skipped when OTP is down or the dev database has no GTFS import.
- Departure: a fixed time, never "now" (owner decision 2026-11-27): 10:00 Boston time on the next weekday, as in `make otp-check`. Only the date moves forward, because OTP plans only inside the GTFS feed's service dates; a fixed calendar date would stop planning when the feed rolls over. The answers below were also checked at 07:45 and 17:15 on Monday 2026-11-30.
- Start and end are each station's coordinates from GTFS (the parent stop).
- Suspension alerts are left out, so the expected answers don't change with today's service changes. The suspension rule has its own tests (4.4).
- A first option is named by its transit routes in order (`Orange > Red`), or `walk` when it has none. Exact minutes change with schedules, so only the routes are checked.

Where the answer changed between 07:45, 10:00, and 17:15 on Monday 2026-11-30, every answer seen is listed and accepted.

## The trips and their expected first options

### 1. Park Street to Harvard (`place-pktrm` to `place-harsq`)

| Preference | Expected first option | Seen at 10:00 |
| --- | --- | --- |
| Fastest | Red | Red, 13 min, $2.40 |
| Cheapest | 1, or 69 | Bus 1, 54 min, 2.6 km walking, $1.70. At 17:15, bus 69 |
| Least walking | Red | Red, 249 m walking |
| Fewest transfers | Red | Red, 0 transfers |
| Balanced | Red | Red |

### 2. Forest Hills to Kendall/MIT (`place-forhl` to `place-knncl`)

| Preference | Expected first option | Seen at 10:00 |
| --- | --- | --- |
| Fastest | Orange > Red | 30 min, 1 transfer, $2.40 (free subway transfer) |
| Cheapest | 39 | Bus 39, 65 min, $1.70 |
| Least walking | Orange > Red | 302 m walking |
| Fewest transfers | 39 | Bus 39, one seat, 2.97 km walking |
| Balanced | Orange > Red | Orange > Red |

### 3. Museum of Fine Arts to North Station (`place-mfa` to `place-north`)

| Preference | Expected first option | Seen at 10:00 |
| --- | --- | --- |
| Fastest | Orange, or 708 > Orange | CT3 (route 708) then Orange, 21 min. At 07:45 and 17:15, Orange alone (23 to 24 min) |
| Cheapest | 43, or 39 | Bus 43, 44 min, $1.70. At 07:45, bus 39 |
| Least walking | Green-E, or 39 > Green-D | Green-E, 300 m. At 07:45, bus 39 then Green-D, 295 m |
| Fewest transfers | Orange | Orange, 23 min; Green-E is also one seat but slower |
| Balanced | Orange | Orange |

### 4. Harvard to Nubian (`place-harsq` to `place-nubn`)

| Preference | Expected first option | Seen at 10:00 |
| --- | --- | --- |
| Fastest | Red > 749 | Red, then SL5 (route 749), 38 min |
| Cheapest | 1, or 47 | Bus 1, 44 min, $1.70. At 17:15, bus 47 |
| Least walking | 1 | Bus 1, 226 m walking |
| Fewest transfers | 1, or Red | Bus 1, 44 min. At 17:15 a Red ride with a 2.6 km walk was faster than bus 1 (61 min) |
| Balanced | 1, or Red > 749 | Bus 1. At 17:15, Red > 749 |

### 5. South Station to Airport (`place-sstat` to `place-aport`)

| Preference | Expected first option | Seen at 10:00 |
| --- | --- | --- |
| Every preference | 743 | SL3 (route 743), one seat, 15 min, $2.40 |

## What the trips show

- All five return OTP itineraries: 4 to 12 options each.
- **Walk-only trips are left out of Cheapest** when any transit option exists (owner amendment 2026-11-27, recorded in the Decisions table of `docs/PLAN.md`). They stay in the list, labelled "No fare (walk only)", after every transit option. If every option is walk-only, Cheapest ranks them. Before the amendment a walk came first for Cheapest on four of the five trips.
- **Subway-to-subway changes cost one fare**: Orange > Red is $2.40, Verified, with a note that the free transfer needs a CharlieCard or contactless payment within 2 hours of the first tap (PLAN 4.3b, verified on https://www.mbta.com/fares/transfers on 2026-11-28). Bus 39 ($1.70) is still Cheapest on trip 2. Other transfers (bus and subway mixed) have no verified rule yet, so those totals stay Estimated ("About").
