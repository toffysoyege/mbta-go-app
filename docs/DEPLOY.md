# Deploying Live T map

How to run the app on a server of your choice (PLAN 6.5c). The agent does not sign up for hosting; you pick the host and run these steps. Everything here was prepared and checked locally on 2026-11-28: the production Compose file validates, both images build, and the reverse proxy's log masking was tested (see "What was checked").

## What runs

`docker-compose.prod.yml` starts, on one server:

| Service | What it is |
| --- | --- |
| `web` | Caddy 2.8: HTTPS (automatic certificates), the built web app, and the proxy to the API. The only service with public ports (80, 443). |
| `api` | The Fastify API (trip planning, places, health, `/api/live` WebSocket, map tiles). |
| `vehicles`, `alerts`, `predictions`, `bikes` | The live workers: the one MBTA V3 vehicle stream, alerts every 60 s, predictions for followed trips, Bluebikes at the feed's ttl. |
| `otp` | OpenTripPlanner 2.10.0 serving a graph built beforehand, with the Bluebikes GBFS updater. |
| `postgres`, `redis` | PostgreSQL 16 + PostGIS 3, Redis 7. |
| `migrate` | Applies database migrations, then exits; the API waits for it. |

Every long-running service has `restart: unless-stopped`, so one killed for memory comes back by itself.

## Server size

OpenTripPlanner sets the size. Serving the Boston graph uses a 2 GB Java heap (`OTP_JAVA_OPTS=-Xmx2g`, about 2.5 GB of memory in all); building the graph needs 3 GB (`OTP_BUILD_JAVA_OPTS`). With PostgreSQL, Redis, five Node processes (about 150 MB each), and Caddy:

- **At least 8 GB of memory** (this was developed on 5.8 GB, where the system ran out of memory and killed processes), 2 or more CPUs, 20 GB of disk.
- Ports 80 and 443 open, and a DNS name (A and, if you have IPv6, AAAA record) pointing at the server.
- Docker with Compose v2.

The host must let you configure proxy log retention and IP truncation (SPEC rev. 3, "Hosting"); with this setup Caddy does both itself, so any host that runs Docker works.

## 1. Prepare the data (on this machine)

The server needs three things this machine already has: the database (GTFS schedule, places, fares), the OTP graph, and the map tiles. Copy them instead of rebuilding on the server, so the server needs no Java build, osmium, or Massachusetts OSM download.

```sh
# Database: the schedule, places, fares, and migrations table.
docker compose exec -T postgres pg_dump -U livetmap -Fc livetmap > livetmap.dump
# OTP graph (graph.obj, router-config.json, otp-config.json) and map tiles.
tar czf otp-graph.tgz otp/graph/graph.obj otp/graph/router-config.json otp/graph/otp-config.json
tar czf tiles.tgz data/tiles/boston.pmtiles
```

The GTFS schedule changes every few weeks. Before a deployment, refresh it here (`make import`, then `make otp-inputs` and `make otp-graph`), check `make otp-check` and `make test-trips`, then dump and pack again.

## 2. Set up the server

```sh
git clone <your repository> live-t-map && cd live-t-map
tar xzf otp-graph.tgz && tar xzf tiles.tgz
cp .env.example .env
```

Edit `.env`:

| Variable | Value |
| --- | --- |
| `SITE_ADDRESS` | The public host name, for example `t.example.org` (Caddy gets its certificate). |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Choose a long random password. |
| `MBTA_API_KEY` | Your MBTA V3 key (1,000 requests per minute with a key). |
| `GEOCODER_URL`, `GEOCODER_KIND` | A self-hosted Nominatim or Photon the server can reach, or empty: places, stations, and pins still work, and typed addresses say "Address search unavailable". Never the public Nominatim server. |
| `BLUEBIKES_ENABLED` | `true`: all six Bluebikes gates passed on 2026-11-28 (`make bikes-check`). Run `make bikes-check` again after a while on the server to confirm. |
| `OTP_JAVA_OPTS` | `-Xmx2g` (default). |

`SITE_ADDRESS` is not in `.env.example` for local use; add it.

## 3. Start

```sh
docker compose -f docker-compose.prod.yml --env-file .env up -d --build postgres redis
# Restore the database into the empty PostgreSQL.
docker compose -f docker-compose.prod.yml exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner < livetmap.dump
# Everything else (migrate runs first and applies anything newer than the dump).
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

OTP takes one to two minutes to load the graph; the API starts when OTP is healthy.

## 4. Check it (PLAN 6.5c)

1. `https://<SITE_ADDRESS>/api/health` answers `"status":"ok"` with PostgreSQL, Redis, and OTP `ok`, and the vehicle and alert feeds `live` after a minute.
2. Open the site on a desktop and a phone. Vehicles appear within 10 s; plan Park Street to Harvard.
3. The five test trips against the deployed OTP and database:
   `docker compose -f docker-compose.prod.yml exec api npx tsx scripts/test-trips.ts`
4. Bluebikes: `docker compose -f docker-compose.prod.yml exec api npx tsx workers/src/bikes/bikes-check-cli.ts` (all six gates).
5. Restart the API under an open browser (`docker compose -f docker-compose.prod.yml restart api`): the map is correct again within 30 s.
6. **Proxy logs:** `docker compose -f docker-compose.prod.yml exec web tail -n 3 /var/log/caddy/access.log`. Each line's `remote_ip` and `client_ip` end in `.0` (IPv4) or are cut to /48 (IPv6), the `uri` has no `?query`, and there is no Cookie, Authorization, X-Forwarded-For, or Referer header. Files roll at 50 MiB and are deleted after 14 days (`roll_keep_for 336h`).
7. Then run the rest of `docs/acceptance.md` against the deployed site and tick the MVP acceptance boxes in `docs/PLAN.md`.

## Updating

- Code: `git pull`, then `docker compose -f docker-compose.prod.yml --env-file .env up -d --build`.
- Schedule: refresh on this machine (step 1), copy `otp-graph.tgz` and a new dump, restore, and `restart otp api`.
- Logs: `docker compose -f docker-compose.prod.yml logs -f api vehicles bikes`. Application logs hold no coordinates, addresses, or request bodies (PLAN 6.3).

## What was checked (2026-11-28, locally)

- `docker compose -f docker-compose.prod.yml config` validates; `scripts/deploy.test.ts` checks that only `web` publishes ports, every service restarts, OTP is 2.10.0 and only serves, all four workers run, and the Caddyfile's log rules.
- `caddy validate` accepts `deploy/Caddyfile` (Caddy 2.8.4).
- A request through that Caddyfile with `?q=123+Main+St&lat=…&lon=…`, a cookie, and `X-Forwarded-For` logged `remote_ip 172.17.0.0`, `uri /places`, and only the Accept and User-Agent headers.
- Both images (`app` and `web`) build from the Dockerfile.
- Not checked: a real deployment on a host, HTTPS certificates, and the steps above on a server. Those are yours (PLAN 6.5c).
