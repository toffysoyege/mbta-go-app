# Live T map

A Boston trip-planning web app. The rider picks a start and destination (a landmark, station, town, or dropped pin) and the app finds the fastest door-to-door trip across MBTA subway and buses, Bluebikes, and later drive-and-park. It shows vehicles moving on a live map, highlights the rider's own vehicle, and follows the rider stop by stop ("Are you on the train?", "I got off", "I missed it"), rerouting when a stop is missed.

The goal is to be less confusing than Google or Apple Maps, because the rider can see the vehicles move.

## Read these first, every session

1. `docs/SPEC.md`: the frozen build spec, revision 3. This is the source of truth.
2. `docs/PLAN.md`: the phased plan and checklists. It shows what is done and what is next.
3. `docs/SPEC-DETAILED.md`, if present: the full spec review with reasons and sources. If it disagrees with `docs/SPEC.md`, stop and ask.
4. The latest file in `docs/nightly/`, if any: what the last unattended run did and what it left open.

The spec is frozen. Do not change `docs/SPEC.md` or `docs/SPEC-DETAILED.md`. If something in the spec looks wrong or impossible, write it up as a question (see "When you need a decision") instead of working around it.

## Stack (pinned, from the spec)

- Frontend: React 18 + TypeScript, Vite, MapLibre GL JS, Tailwind CSS + shadcn/ui, tweakcn Minimal Neutral theme, light only, Geist font.
- Backend: Node 20 + TypeScript, Fastify, `ws` for WebSocket, Zod for validation.
- Data: PostgreSQL 16 + PostGIS 3, Redis 7.
- Routing: OpenTripPlanner **2.10.0**, pinned. Never upgrade it as a side effect.
- Map data: self-hosted PMTiles built from OpenStreetMap; MBTA GTFS shapes for route lines.
- Infra and tests: Docker Compose for local dev; Vitest for logic; Playwright for UI flows.

## Commands

All are Makefile targets. Docker must be running.

- Start everything: `make up` (PostgreSQL, Redis, OTP; waits for every health check, then runs migrations).
- Run the app for a rider: `make dev` (API, web server on http://127.0.0.1:5173/, and the vehicles, alerts, and predictions workers; any that exits is started again). Stop it before `make test` (Vite allows one dev server).
- Stop everything: `make down`.
- Run all tests: `make test` (typecheck, ESLint, Prettier, Vitest; starts PostgreSQL first). Tests named `*.data.test.ts` use the real feed in `data/gtfs/` and are skipped when it is missing.
- Import GTFS: `make import` (download, check, stage, row-count check, atomic swap). `make import IMPORT_ARGS=--no-download` reuses `data/gtfs/MBTA_GTFS.zip`.
- Check the GTFS feed only: `make gtfs-check`.
- Migrations: `make migrate`, `make migrate-down` (rolls back all).
- OTP inputs: `make otp-inputs` (downloads the Massachusetts extract once, clips it to the MBTA area with osmium, fills `otp/graph/`). `OTP_INPUTS_ARGS=--refresh-osm` downloads again.
- OTP graph: `make otp-graph` (builds `otp/graph/graph.obj` with OTP 2.10.0, about 2 min with a 3 GB heap, then restarts `otp` on it). Never run it unattended unless the free memory allows it.
- OTP check: `make otp-check` (Park Street to Harvard must ride the Red Line).
- To serve the real graph on every `make up`, `.env` needs `OTP_DATA_DIR=./otp/graph` and `OTP_BUILD_ON_START=false`. Without them, `make up` serves the tiny bootstrap graph in `otp/bootstrap/`.
- Live workers: `make vehicles` (the one V3 stream; `VEHICLES_ARGS="--seconds 60"`), `make alerts`, `make predictions` (one V3 request every 15 s for followed trips). `make vehicles-route-types` checks that one stream carries light rail, subway, and bus.
- Test trips: `make test-trips` plans the five trips in `docs/test-trips.md` on the real OTP.
- Failure drills: `make failure-drill DRILL=otp|redis|postgres|geocoder|mbta` stops that Compose service (`docker compose stop`, so OTP keeps its graph), checks the failure-table row, and starts it again. `DRILL=postgres DRILL_ARGS=--simulate` cuts a TCP pass-through instead (no Compose); it is evidence, not the real drill.
- Place search parity: `make places-parity` compares place search from PostgreSQL and from the in-memory copy on the real data.
- One Playwright file: `make e2e E2E_ARGS="e2e/gps.spec.ts"`.

## Rules that always apply

**Data honesty**
- Unknown values are never treated as zero, free, available, or reliable. Show "Fare unknown", "Scheduled", "Availability unknown", and so on.
- Never invent a data source. There is no live parking feed; parking is static only in the MVP.
- Every live value carries the source's timestamp and our received time.

**Product rules**
- OTP builds every itinerary. Our code only re-ranks and filters.
- GPS never decides which vehicle the rider boarded. Boarding needs the rider's tap; riding progress comes from the vehicle matched by `trip_id`.
- Rerouting is a temporary state that returns to the state of the rider's current leg.
- Bluebikes routing stays hidden until its compatibility checks in `docs/PLAN.md` pass.
- Drive and park stays off until its gates in `docs/PLAN.md` pass.

**External services**
- Never put the public Nominatim server into app code. It forbids autocomplete and production use.
- The frontend talks only to our API, never to the MBTA, Bluebikes, OTP, or a geocoder.
- Respect MBTA rate limits: 1,000 requests per minute with a key; one server-side vehicle stream, not one per rider.

**Database naming**
- Every column starts with its entity name (`route_short_name`, `stop_name`).
- A primary key is `<entity>_id`. A foreign key keeps the name of the key it points to (`trips.route_id`).
- Bike station status columns use the `bs_status_` prefix.
- All names are lowercase.

**Code**
- TypeScript strict mode. No `any` without a comment explaining why.
- Every feature ships with tests. A task is not done until `make test` passes.
- Secrets live in `.env` (never committed). Keep `.env.example` up to date with every variable, including `MBTA_API_KEY`.
- No coordinates, addresses, or request bodies in logs or in `trip_metrics`.

## Overnight routine rules

These apply whenever you run unattended, for example from a scheduled task or `claude -p`. The prompt lives in `nightly-task.md`.

**Scope**
1. Each night, work through the checklist in `docs/PLAN.md` in order, starting at the first unchecked item, one item at a time. Commit each finished item separately so the morning review is easy.
2. If an item is too big to finish in one sitting, split it in `docs/PLAN.md` into smaller unchecked items, do the first one, and continue.
3. Move into the next phase only when every item in the current phase is checked, or when the next item needs nothing from the owner.
4. Never skip a gate. Bluebikes and drive-and-park items wait until their gates are checked.

**Budget and stop conditions**
5. Stop the night when any of these happens, whichever comes first:
    - You have worked for 8 hours.
    - You have completed 25 items.
    - You reach an item that needs a decision marked "Ask first" in `docs/PLAN.md`.
    - The same item fails `make test` twice in a row after honest attempts to fix it.
    - The spec looks wrong (see rule 18).
    - You hit a usage or rate limit from Claude or a service.
    - A command needs something outside the permissions in `.claude/settings.json`.
6. When you stop, write the report (rule 19) and end. Do not start an item you cannot finish within the budget; leave it unchecked and say so.

**Git**
7. Start from an up-to-date `main`, unless the most recent `nightly/` branch has not been merged yet. In that case, continue on that branch so you build on its work, and say so in the report. Use one branch per night, named `nightly/YYYY-MM-DD-short-name`. If three or more nightly branches are waiting unmerged, do no new work: write a report titled "Waiting for review" and stop.
8. Commit in small, clear steps. Never commit to `main`, never merge, never force-push, never rewrite history.
9. If a remote and the GitHub CLI are available, push the branch and open a pull request. If not, leave the branch local; the report is enough.

**Quality**
10. Run `make test` before finishing. If tests fail and you cannot fix them within the task, commit the work anyway on the branch, mark the report "Tests failing", and explain why.
11. Tick the checkbox in `docs/PLAN.md` only when the item's own done-when condition is met and tests pass.
12. Do not change pinned versions, the spec, or these rules.

**Safety**
13. Do not delete files outside this repository. Do not run `rm -rf` on anything but build output folders such as `dist/` or `node_modules/`.
14. Do not use secrets that are not already in `.env`. Never print secret values in logs or reports.
15. Do not sign up for services, buy anything, or contact anyone.
16. Network use is limited to installing packages and downloading public data the spec names, such as `MBTA_GTFS.zip` and an OpenStreetMap extract for Massachusetts.

**When you need a decision**
17. If an item needs a choice from "Decisions" in `docs/PLAN.md` that is still open, use the listed default only if the default is marked "OK to use". Otherwise stop, and write the question in the report.
18. If the spec seems wrong, stop and explain the problem in the report instead of changing the spec.

**The morning report**
19. Every run ends by writing `docs/nightly/YYYY-MM-DD.md` with these headings, and committing it on the branch:
    - **Items completed:** every `docs/PLAN.md` item checked tonight, with its commit.
    - **Stopped because:** which stop condition from rule 5 ended the night.
    - **Result:** Done, Partly done, Blocked, or Tests failing, for the last item attempted.
    - **What changed:** files and a plain summary.
    - **Tests:** what ran and the result.
    - **Questions for you:** decisions or problems, or "None".
    - **Next item:** what the next run will pick up.
20. Keep the report short and honest. Do not claim something works unless a test or a command showed it.
