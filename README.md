# Live T map

A Boston trip planner that shows every MBTA train and bus moving live on the map. Pick where you are going, compare routes across the subway, buses, and Bluebikes, then let the app follow your trip stop by stop. The goal: less confusing than Google or Apple Maps, because you can see the vehicles move.

![Live T map demo](docs/demo/live-t-map-tour.gif)

**[Watch the full demo tour (MP4, 2 min)](docs/demo/live-t-map-tour.mp4)**. It was recorded from the live app in the evening, with trips planned for 10:00 the next morning, and includes a Bluebikes trip. The waits for trip planning are cut out. The recording laptop has 5.8 GB of memory, where a plan can take 10 to 40 s.

## What it does

- **Live map.** Every MBTA train (drawn as a car in its line color, headlight first) and bus moves live from the MBTA's own feed. Bus route numbers appear when you zoom in. Stations with service alerts get a warning badge.
- **Layers.** Show or hide trains, buses, stations, Bluebikes docks, and places.
- **Tap anything.** A station shows its lines, platforms, and alerts. A vehicle shows its route, destination, next stop, and how fresh its position is. A Bluebikes dock shows free bikes and docks.
- **Places.** Search, or browse by category (parks, museums, universities, and more), sorted by distance from you.
- **Directions.** Compare up to five routes by time, fare, transfers, and walking, re-sort by what matters to you, and plan for now or any time. Fares are real MBTA fares, including the free subway transfer.
- **Bluebikes.** Bike-share legs, checked against live dock counts before they are shown.
- **Navigation.** Start a trip and the app follows you stop by stop, always by your taps ("I'm on the train", "I got off", "I missed it"), rerouting when you miss a stop.
- **Phones too.** Works on a phone over your Wi-Fi.

## How it works

| Part | Built with |
| --- | --- |
| Web app | React 18, TypeScript, Vite, MapLibre GL JS, Tailwind CSS |
| API | Node 20, Fastify, WebSocket for live vehicles |
| Data | PostgreSQL 16 + PostGIS, Redis 7 |
| Trip planning | OpenTripPlanner 2.10.0 (MBTA schedule + OpenStreetMap + Bluebikes) |
| Map | Self-hosted OpenStreetMap tiles (Protomaps) |
| Live data | MBTA V3 API (vehicles, alerts, predictions), Bluebikes GBFS feed |

The browser only talks to this app's own API; the API talks to the MBTA, Bluebikes, and OpenTripPlanner.

## Run it yourself

### What you need

- **Linux or macOS** (Windows with WSL2 works too), about **8 GB of memory** and **10 GB of free disk**.
- **[Docker](https://docs.docker.com/get-docker/)** with Docker Compose.
- **[Node.js 20](https://nodejs.org/)** (20.19 or newer).
- **osmium-tool**, to cut the OpenStreetMap download down to the Boston area: `sudo apt install osmium-tool` (Ubuntu/Debian), `brew install osmium-tool` (macOS), or `sudo pacman -S osmium-tool` (Arch).
- **A free MBTA API key** from [api-v3.mbta.com](https://api-v3.mbta.com/) (sign up, then "Request a key"). It works without one, but more slowly.

### First-time setup (about 20 to 30 minutes)

```sh
git clone https://github.com/toffysoyege/mbta-go-app.git
cd mbta-go-app
npm install
cp .env.example .env
```

Edit `.env`:

```sh
MBTA_API_KEY=your-key-here
BLUEBIKES_ENABLED=true
OTP_DATA_DIR=./otp/graph
OTP_BUILD_ON_START=false
```

Then build the data, in this order:

```sh
make up           # start PostgreSQL, Redis, and OpenTripPlanner in Docker
make import       # download and load the MBTA schedule (GTFS)
make otp-inputs   # download Massachusetts from OpenStreetMap (~310 MB) and clip it to Boston
make otp-graph    # build the trip-planning graph (~2 min, needs ~3 GB of memory)
make places       # load searchable places (parks, museums, ...)
make tiles        # download the Boston map tiles (~75 MB)
```

### Start the app

```sh
make dev
```

Open **http://127.0.0.1:5173/**. This starts the API, the web app, and the live workers (vehicles, alerts, predictions, Bluebikes), and restarts any that stop. **Ctrl+C** stops it.

To get bike-share trips, turn on the **Bluebikes** switch in Directions. It is off by default, and only shows when `.env` has `BLUEBIKES_ENABLED=true`.

**On a laptop with less than 8 GB of memory:**

```sh
make lite
```

It runs the same app at the same address, but builds the web app once and serves the built files instead of running the dev server, and it skips the npm and npx wrapper processes. Pages load in well under a second instead of many seconds. Run `make lite` again after you change the code. Closing browser tabs helps too: OpenTripPlanner alone needs about 2.5 GB.

**On your phone** (same Wi-Fi):

```sh
make phone
```

Open the `https://` address it prints, on your phone, and accept the certificate warning once (the certificate is self-signed; phones only share location with secure pages). On Linux with a firewall, allow the port once, for example `sudo ufw allow from 192.168.0.0/16 to any port 5173 proto tcp`.

When you are done for the day: `make down` stops the Docker services.

### Tests

```sh
make test   # typecheck, lint, unit and database tests, and browser tests
```

Stop `make dev` first: only one Vite dev server can run at a time. The browser tests use your system Chromium if there is one; otherwise run `npx playwright install chromium` once.

### If something does not work

- **Nothing loads:** check that `make dev` is still running in its terminal, and that you opened `http://` for `make dev` and `https://` for `make phone`.
- **"Trip planning is temporarily unavailable":** OpenTripPlanner is still loading its graph (one to two minutes after `make up`), or `.env` is missing `OTP_DATA_DIR=./otp/graph`.
- **No vehicles:** check `MBTA_API_KEY` in `.env`; at night only a few vehicles run.
- **Processes get killed, or pages take many seconds:** the machine is low on memory. Close other apps and browser tabs, and use `make lite` instead of `make dev`. Both restart what stops.
- **No Bluebikes switch in Directions:** set `BLUEBIKES_ENABLED=true` in `.env` and start the app again.

## Project layout

```
api/        the API (Fastify): plans, places, live vehicles, health
web/        the web app (React + MapLibre)
workers/    data import and live workers (GTFS, vehicles, alerts, predictions, Bluebikes, OTP inputs, tiles)
db/         database migrations
e2e/        browser tests (Playwright)
docs/       spec, plan, acceptance checklist, deployment guide, demo
otp/        OpenTripPlanner configuration
deploy/     production reverse proxy (Caddy)
```

`docs/DEPLOY.md` explains how to run it on a server so it does not need your laptop.

## Data and credits

- Transit data from the **MBTA** ([MassDOT Developers License Agreement](https://www.mass.gov/info-details/massdot-developers-data-sources)). This project is not affiliated with or endorsed by the MBTA.
- Map data © **OpenStreetMap contributors** ([ODbL](https://www.openstreetmap.org/copyright)); map tiles built with **Protomaps**.
- Bike-share data from **Bluebikes** (Lyft), under its own data license.
- Trip planning by **OpenTripPlanner** (LGPL); label fonts **Noto Sans** (SIL Open Font License).

## License

The code is under the [MIT License](LICENSE). The data sources above keep their own licenses.
