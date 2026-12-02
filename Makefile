.PHONY: bikes bikes-check dev lite phone phone-cert fonts places-parity up down db-up migrate migrate-down gtfs-check import otp-inputs otp-graph otp-check tiles places api web e2e mbta-key-check vehicles vehicles-route-types test-trips alerts predictions redis-up failure-drill test

COMPOSE_FILE := docker-compose.yml

# Settings come from .env if present; the defaults match docker-compose.yml.
-include .env
POSTGRES_USER ?= livetmap
POSTGRES_PASSWORD ?= livetmap
POSTGRES_DB ?= livetmap
POSTGRES_PORT ?= 5432
export POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB POSTGRES_PORT
# Exported, never echoed, so the password stays out of make's output.
export DATABASE_URL ?= postgres://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@127.0.0.1:$(POSTGRES_PORT)/$(POSTGRES_DB)

MIGRATE := npx node-pg-migrate --migrations-dir db/migrations --migrations-table pgmigrations

# Start every service, wait for health checks, then apply migrations.
up: node_modules
	docker compose up -d --wait
	$(MIGRATE) up

down:
	docker compose down

# Only PostgreSQL, for the database tests.
db-up:
	docker compose up -d --wait postgres

# Only Redis, for the live-state tests.
redis-up:
	docker compose up -d --wait redis

migrate: node_modules db-up
	$(MIGRATE) up

# Roll back every migration.
migrate-down: node_modules db-up
	$(MIGRATE) down --count Infinity

# Download MBTA_GTFS.zip to data/gtfs/, validate it, and write data/gtfs/gtfs-check.json.
gtfs-check: node_modules
	npx tsx workers/src/gtfs/check-cli.ts

# Download, check, and load MBTA GTFS into the staging schema; prints row counts.
# Use `make import IMPORT_ARGS=--no-download` to reuse data/gtfs/MBTA_GTFS.zip.
IMPORT_ARGS ?=
import: migrate
	npx tsx workers/src/gtfs/import-cli.ts $(IMPORT_ARGS)

# Fill otp/graph/ with the Massachusetts OSM extract, the active GTFS zip, and OTP configs.
otp-inputs: node_modules db-up
	npx tsx workers/src/otp/inputs-cli.ts $(OTP_INPUTS_ARGS)

# Build the real OTP 2.10.0 graph from otp/graph/ (clipped OSM + active GTFS),
# save it as otp/graph/graph.obj, then restart the otp service on it.
# The build heap is separate from the serving heap (OTP_JAVA_OPTS).
# To keep serving this graph on `make up`, set OTP_DATA_DIR=./otp/graph and
# OTP_BUILD_ON_START=false in .env.
OTP_BUILD_JAVA_OPTS ?= -Xmx3g
otp-graph: otp-inputs
	docker compose stop otp
	OTP_DATA_DIR=./otp/graph docker compose run --rm --no-deps -e JAVA_OPTS="$(OTP_BUILD_JAVA_OPTS)" --entrypoint /docker-entrypoint.sh otp --build --save
	OTP_DATA_DIR=./otp/graph OTP_BUILD_ON_START=false docker compose up -d --wait otp

# Cut the MBTA area out of the newest Protomaps basemap build into
# data/tiles/boston.pmtiles (range requests only; about 75 MB at z15).
tiles: node_modules
	npx tsx workers/src/tiles/extract-cli.ts $(TILES_ARGS)

# PLAN 6.8: download the basemap label fonts (pinned Protomaps commit) into
# web/public/fonts and check them against web/src/map/fonts-checksums.json.
# The fonts are committed; this re-downloads and verifies them.
fonts: node_modules
	npx tsx scripts/fetch-fonts.ts

# Load searchable places (landmarks, parks, neighborhoods, towns) from the
# clipped OpenStreetMap extract into public.places, with osmium.
places: migrate
	npx tsx workers/src/places/places-cli.ts

# Start the API server on 127.0.0.1:$(API_PORT); serves /tiles/boston.pmtiles.
export API_PORT ?= 3000
# The self-hosted geocoder from .env (PLAN 4.2b); empty GEOCODER_URL turns it off.
export GEOCODER_URL GEOCODER_KIND
# Bluebikes (PLAN Phase 7): true in .env (or `make dev BLUEBIKES_ENABLED=true`)
# shows the toggle; the gates passed on 2026-11-28 (make bikes-check).
export BLUEBIKES_ENABLED
api: node_modules
	npx tsx api/src/server.ts

# Says whether MBTA_API_KEY is set in .env, without printing it.
export MBTA_API_KEY

# Run the one MBTA V3 vehicle stream and print counts (never positions).
# VEHICLES_ARGS="--seconds 30" stops after 30 s.
vehicles: migrate redis-up
	npx tsx workers/src/vehicles/stream-cli.ts $(VEHICLES_ARGS)

# PLAN 3.3: open the one stream briefly and check that light rail, subway, and
# bus all arrive on it (counts only, in memory). Do not run next to a long
# `make vehicles`, so the MBTA only ever sees one stream at a time for long.
vehicles-route-types: db-up
	npx tsx workers/src/vehicles/route-types-cli.ts $(VEHICLES_ARGS)
# PLAN 4.6: plan the five fixed test trips (docs/test-trips.md) on the real OTP
# and print each preference's first option. TEST_TRIPS_ARGS="--depart <ISO>".
test-trips: db-up
	npx tsx scripts/test-trips.ts $(TEST_TRIPS_ARGS)

mbta-key-check:
	@node -e "const k = process.env.MBTA_API_KEY ?? ''; console.log(k ? 'MBTA_API_KEY is set (' + k.length + ' characters)' : 'MBTA_API_KEY is missing'); process.exit(k ? 0 : 1)"

# Poll MBTA V3 alerts every 60 s (If-Modified-Since) into the alerts table.
# ALERTS_ARGS=--once polls one time.
alerts: migrate redis-up
	npx tsx workers/src/alerts/alerts-cli.ts $(ALERTS_ARGS)

# Every 15 s, one V3 request for the predictions of every trip riders follow
# (the API marks them active), into Redis. No active trips, no request.
# PREDICTIONS_ARGS="--once --trip <trip_id>" checks one trip by hand.
predictions: redis-up
	npx tsx workers/src/predictions/predictions-cli.ts $(PREDICTIONS_ARGS)

# PLAN Phase 7: the Bluebikes worker (GBFS 2.3 station status at the feed's
# ttl, at least 30 s, into Redis and PostgreSQL). BIKES_ARGS=--once for one pass.
bikes: migrate redis-up
	npx tsx workers/src/bikes/bikes-cli.ts $(BIKES_ARGS)

# The six Bluebikes gates against the live feed and the running OTP (needs
# make bikes running). Passing them does not turn bikes on: set
# BLUEBIKES_ENABLED=true in .env after ticking the gates in docs/PLAN.md.
bikes-check: redis-up
	npx tsx workers/src/bikes/bikes-check-cli.ts

# PLAN 6.1: stop one Compose service (DRILL=otp), check that row of the failure
# table against the real stack, then start the service again and wait for health.
# PLAN 6.1d-2: compare place search from PostgreSQL and from memory on the real data.
places-parity: node_modules
	npx tsx scripts/places-parity.ts

# DRILL_ARGS=--simulate (postgres only) cuts a TCP pass-through instead of using
# Compose; evidence when Compose is unavailable, not the real drill.
failure-drill: db-up redis-up
	npx tsx scripts/failure-drill.ts $(DRILL) $(DRILL_ARGS)

# Ask the running OTP for Park Street to Harvard; passes only on a Red Line itinerary.
otp-check: node_modules
	npx tsx workers/src/otp/check-cli.ts

# Start the web app (Vite) on 127.0.0.1:$(WEB_PORT); it proxies /tiles and /api to `make api`.
export WEB_PORT ?= 5173
web: node_modules
	npm run dev -w web

# Everything a rider needs, kept running: the API, the web server, and the
# vehicles, alerts, and predictions workers, each started again if it exits
# (a crash or the system's out-of-memory killer). Ctrl+C stops all.
# DEV_ARGS=--no-workers runs only the API and the web server.
dev: migrate redis-up
	npx tsx scripts/dev.ts $(DEV_ARGS)

# make dev for a laptop short of memory (under 8 GB): builds the web app once
# and serves it with vite preview (no dev-server compiling on every load), and
# runs every process with node directly (no npx/npm wrapper processes). Same
# address and restarts; code changes need make lite again.
lite: migrate redis-up
	npm run build -w web
	node --import tsx scripts/dev.ts --lite $(DEV_ARGS)

# Test on a phone on the same Wi-Fi: a self-signed certificate for this
# machine's network address (in data/dev-cert, not committed), then make dev
# listening on the local network over HTTPS. The phone shows a certificate
# warning once; accept it. The firewall must allow port 5173 from the local
# network (see the message). PHONE_IP overrides the detected address.
PHONE_IP ?= $(shell ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
phone-cert:
	@mkdir -p data/dev-cert
	openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=Live T map (dev)" \
	  -addext "subjectAltName=IP:$(PHONE_IP),IP:127.0.0.1,DNS:localhost" \
	  -keyout data/dev-cert/key.pem -out data/dev-cert/cert.pem 2>/dev/null
	@echo "Certificate for $(PHONE_IP) in data/dev-cert/"

phone: migrate redis-up
	@test -f data/dev-cert/cert.pem || $(MAKE) --no-print-directory phone-cert
	@echo "On your phone (same Wi-Fi), open https://$(PHONE_IP):5173/"
	@echo "If it does not load, allow the port once: sudo ufw allow from $(PHONE_IP:%.$(lastword $(subst ., ,$(PHONE_IP)))=%).0/24 to any port 5173 proto tcp"
	WEB_HOST=0.0.0.0 WEB_HTTPS=1 npx tsx scripts/dev.ts $(DEV_ARGS)

# Playwright UI flows in Chromium; starts its own API and web servers.
# Needs data/tiles/boston.pmtiles (make tiles).
e2e: node_modules
	npx playwright test $(E2E_ARGS)

# Typecheck, lint, format check, unit + database + Redis tests, the web build, and
# Playwright (skipped, with a message, until `make tiles` has run).
test: node_modules db-up redis-up
	npm test
	npm run -s build -w web
	@if [ -f data/tiles/boston.pmtiles ]; then npx playwright test; \
	else echo "Skipping Playwright: data/tiles/boston.pmtiles is missing (run make tiles)"; fi

node_modules: package.json api/package.json workers/package.json web/package.json
	npm install
	@touch node_modules
