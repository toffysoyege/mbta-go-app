// Failure-table checks (PLAN 6.1, SPEC-DETAILED "When something fails"). Each
// row lists what must still work and what the rider must see with one
// service stopped. `make failure-drill DRILL=<service>` stops that service in
// Compose, runs these against the real stack in-process, and starts it again.
// The checks only read; they never change data.

import type { FastifyInstance } from 'fastify';

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Check {
  name: string;
  run(app: FastifyInstance): Promise<string>;
}

/** Park Street to Harvard, inside the planner's area. */
const PARK_TO_HARVARD = {
  from: { lon: -71.0624, lat: 42.35639 },
  to: { lon: -71.118956, lat: 42.373362 },
};

class CheckFailed extends Error {}
const expectThat = (cond: boolean, msg: string) => {
  if (!cond) throw new CheckFailed(msg);
};

async function getJson(app: FastifyInstance, url: string) {
  const res = await app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
}

/** PLAN 6.2: /api/health reports the failure, so the interface can show the banner. */
function healthSays(
  what: string,
  pick: (h: Record<string, unknown>) => unknown,
  want: string,
): Check {
  return {
    name: `/api/health says ${what} is ${want}`,
    async run(app) {
      const { status, body } = await getJson(app, '/api/health');
      expectThat(status === 200, `HTTP ${status}`);
      const got = pick(body);
      expectThat(got === want, `${what}: ${JSON.stringify(got)}`);
      return `${what}: ${want}`;
    },
  };
}
const services = (h: Record<string, unknown>) => (h['services'] ?? {}) as Record<string, unknown>;

/** OTP down: map, live vehicles, places, and navigation by confirmation work; new plans do not. */
export const OTP_DOWN_CHECKS: Check[] = [
  {
    name: 'New trip plans answer "Trip planning is temporarily unavailable"',
    async run(app) {
      const res = await app.inject({ method: 'POST', url: '/api/plan', payload: PARK_TO_HARVARD });
      const body = res.json<{ error?: string }>();
      expectThat(res.statusCode === 503, `HTTP ${res.statusCode}`);
      expectThat(
        body.error === 'Trip planning is temporarily unavailable',
        `error was ${JSON.stringify(body.error)}`,
      );
      return 'HTTP 503 with the message';
    },
  },
  {
    name: 'Place search still works',
    async run(app) {
      const { status, body } = await getJson(app, '/api/places?q=common');
      const results = (body['results'] ?? []) as unknown[];
      expectThat(status === 200, `HTTP ${status}`);
      expectThat(results.length > 0, 'no results');
      return `${results.length} results`;
    },
  },
  {
    name: 'A place page still opens, with the walk time unknown',
    async run(app) {
      const list = await getJson(app, '/api/places?q=common');
      const first = ((list.body['results'] ?? []) as { id?: string; kind?: string }[]).find(
        (r) => r.kind !== 'station' && typeof r.id === 'string',
      );
      expectThat(first !== undefined, 'no place to open');
      const { status, body } = await getJson(
        app,
        `/api/places/${encodeURIComponent(first?.id ?? '')}`,
      );
      const walk = (body['nearest_station'] as { walk?: { status?: string } } | null)?.walk;
      expectThat(status === 200, `HTTP ${status}`);
      expectThat(walk?.status === 'unknown', `walk was ${JSON.stringify(walk)}`);
      return 'walk: unknown';
    },
  },
  {
    name: 'Route lines and stations for the map still load',
    async run(app) {
      const lines = await getJson(app, '/api/map/lines');
      const stations = await getJson(app, '/api/map/stations');
      expectThat(
        lines.status === 200 && stations.status === 200,
        `HTTP ${lines.status}/${stations.status}`,
      );
      const n = ((lines.body['features'] ?? []) as unknown[]).length;
      expectThat(n > 0, 'no route lines');
      return `${n} line features`;
    },
  },
  {
    name: 'Live times for a followed trip still answer',
    async run(app) {
      const { status, body } = await getJson(app, '/api/trips/drill-check/predictions');
      expectThat(status === 200, `HTTP ${status}`);
      return `status ${String(body['status'])}`;
    },
  },
];

/** Geocoder down (or none configured): places, stations, and pins still plan. */
export const GEOCODER_DOWN_CHECKS: Check[] = [
  {
    name: 'A typed address answers "Address search unavailable..."',
    async run(app) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/geocode',
        payload: { address: '1 Beacon Street, Boston' },
      });
      const body = res.json<{ error?: string }>();
      expectThat(res.statusCode === 503, `HTTP ${res.statusCode}`);
      expectThat(
        body.error === 'Address search unavailable. Pick a place, station, or drop a pin',
        `error was ${JSON.stringify(body.error)}`,
      );
      return 'HTTP 503 with the message';
    },
  },
  OTP_DOWN_CHECKS[1] as Check,
  {
    name: 'A trip between two map points (pins) still plans',
    async run(app) {
      const res = await app.inject({ method: 'POST', url: '/api/plan', payload: PARK_TO_HARVARD });
      const body = res.json<{ options?: unknown[] }>();
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}`);
      expectThat((body.options ?? []).length > 0, 'no options');
      return `${body.options?.length ?? 0} options`;
    },
  },
];

/**
 * MBTA feeds down (the `make vehicles` worker stopped or V3 unreachable):
 * planning keeps working on the static schedule, labelled Scheduled. The map
 * banner after 90 s is checked by e2e/vehicles.spec.ts.
 */
export const MBTA_DOWN_CHECKS: Check[] = [
  {
    name: 'Trip planning works on the schedule, labelled Scheduled',
    async run(app) {
      const res = await app.inject({ method: 'POST', url: '/api/plan', payload: PARK_TO_HARVARD });
      const body = res.json<{
        options?: {
          factors: { confidence: string };
          itinerary: { legs: { transit: boolean; time_source: string }[] };
        }[];
      }>();
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}`);
      const options = body.options ?? [];
      expectThat(options.length > 0, 'no options');
      const live = options.filter(
        (o) =>
          o.factors.confidence !== 'scheduled' ||
          o.itinerary.legs.some((l) => l.transit && l.time_source !== 'scheduled'),
      );
      expectThat(live.length === 0, `${live.length} options claim live times`);
      return `${options.length} options, all Scheduled`;
    },
  },
  OTP_DOWN_CHECKS[1] as Check,
];

/** Opens the live socket on a listening app, subscribes, and waits for a matching message. */
async function liveMessage(
  app: FastifyInstance,
  want: (m: { type: string; store?: string }) => boolean,
  timeoutMs: number,
): Promise<{ type: string; store?: string }> {
  const { WebSocket } = await import('ws');
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new CheckFailed('the app is not listening');
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/live`);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new CheckFailed(`nothing in ${timeoutMs / 1000} s`)),
        timeoutMs,
      );
      ws.on('open', () =>
        ws.send(JSON.stringify({ type: 'subscribe', bounds: [-71.2, 42.2, -70.9, 42.5] })),
      );
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { type: string; store?: string };
        if (want(m)) {
          clearTimeout(timer);
          resolve(m);
        }
      });
      ws.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  } finally {
    ws.close();
  }
}

/** Redis down: planning works; the map comes from PostgreSQL; "Live map updates delayed". */
export const REDIS_DOWN_CHECKS: Check[] = [
  GEOCODER_DOWN_CHECKS[2] as Check,
  {
    name: 'Vehicles for the map come from the PostgreSQL current table',
    async run(app) {
      const { status, body } = await getJson(app, '/api/vehicles?bbox=-71.2,42.2,-70.9,42.5');
      expectThat(status === 200, `HTTP ${status}`);
      expectThat(body['source'] === 'postgres', `source ${String(body['source'])}`);
      const n = ((body['vehicles'] ?? []) as unknown[]).length;
      const asOf = typeof body['as_of'] === 'string' ? Date.parse(body['as_of']) : NaN;
      const age = Number.isNaN(asOf)
        ? 'no vehicles'
        : `newest ${Math.round((Date.now() - asOf) / 1000)} s old`;
      return `${n} vehicles, ${age}`;
    },
  },
  {
    name: 'Live times answer "unavailable" at once instead of hanging',
    async run(app) {
      const started = Date.now();
      const { status, body } = await getJson(app, '/api/trips/drill-check/predictions');
      expectThat(status === 503, `HTTP ${status}`);
      expectThat(
        body['error'] === 'Live times unavailable, showing schedules.',
        `error ${JSON.stringify(body['error'])}`,
      );
      return `HTTP 503 in ${Date.now() - started} ms`;
    },
  },
  {
    name: 'The live socket tells clients the store is down',
    async run(app) {
      await liveMessage(app, (m) => m.type === 'heartbeat' && m.store === 'down', 10_000);
      return 'heartbeat with store: down';
    },
  },
];

/** After Redis is back: open clients recover within 30 s, through a fresh snapshot. */
export const REDIS_BACK_CHECKS: Check[] = [
  {
    name: 'Within 30 s of Redis returning, heartbeats say ok and a subscribe gets a snapshot',
    async run(app) {
      const started = Date.now();
      await liveMessage(app, (m) => m.type === 'heartbeat' && m.store === 'ok', 30_000);
      await liveMessage(app, (m) => m.type === 'snapshot', 30_000 - (Date.now() - started));
      return `${Math.round((Date.now() - started) / 1000)} s`;
    },
  },
];

/**
 * PostgreSQL down with the API running (6.1d): plans keep their fares from the
 * in-memory copy; the map's lines and stations, place and station search, and
 * place pages come from memory.
 */
export const POSTGRES_DOWN_CHECKS: Check[] = [
  {
    name: 'Trips between map points still plan, priced from the in-memory fares',
    async run(app) {
      const res = await app.inject({ method: 'POST', url: '/api/plan', payload: PARK_TO_HARVARD });
      const body = res.json<{
        options?: {
          factors: { fare: { status: string; label: string } };
          itinerary: { legs: { route_id: string | null }[] };
        }[];
      }>();
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}`);
      const red = (body.options ?? []).find(
        (o) =>
          o.itinerary.legs.some((l) => l.route_id === 'Red') &&
          o.itinerary.legs.filter((l) => l.route_id !== null).length === 1,
      );
      expectThat(red !== undefined, 'no Red Line-only option');
      expectThat(
        red?.factors.fare.status === 'verified' && red.factors.fare.label === '$2.40',
        `fare was ${JSON.stringify(red?.factors.fare)}`,
      );
      return 'Red Line: $2.40, verified';
    },
  },
  {
    name: "The map's route lines and stations come from memory",
    async run(app) {
      const out: string[] = [];
      for (const url of ['/api/map/lines', '/api/map/stations']) {
        const res = await app.inject({ method: 'GET', url });
        expectThat(res.statusCode === 200, `${url}: HTTP ${res.statusCode}`);
        expectThat(res.headers['x-data-source'] === 'memory', `${url}: not marked as from memory`);
        out.push(`${(res.json<{ features: unknown[] }>().features ?? []).length} features`);
      }
      return out.join(', ');
    },
  },
  {
    name: 'Place and station search answers from memory',
    async run(app) {
      const out: string[] = [];
      for (const [url, want] of [
        ['/api/places?q=common', 'place'],
        ['/api/places?q=harvard', 'station'],
        ['/api/places?category=park,museum', 'place'],
      ] as const) {
        const res = await app.inject({ method: 'GET', url });
        expectThat(res.statusCode === 200, `${url}: HTTP ${res.statusCode}`);
        expectThat(res.headers['x-data-source'] === 'memory', `${url}: not marked as from memory`);
        const results = res.json<{ results: { kind: string }[] }>().results ?? [];
        expectThat(
          results.some((r) => r.kind === want),
          `${url}: no ${want} among ${results.length} results`,
        );
        out.push(`${results.length}`);
      }
      return `${out.join(', ')} results`;
    },
  },
  {
    name: 'A place page opens from memory, with its nearest station',
    async run(app) {
      const list = await getJson(app, '/api/places?q=common');
      const first = ((list.body['results'] ?? []) as { id?: string; kind?: string }[]).find(
        (r) => r.kind === 'place' && typeof r.id === 'string',
      );
      expectThat(first !== undefined, 'no place to open');
      const res = await app.inject({
        method: 'GET',
        url: `/api/places/${encodeURIComponent(first?.id ?? '')}`,
      });
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}`);
      expectThat(res.headers['x-data-source'] === 'memory', 'not marked as from memory');
      const station = res.json<{ nearest_station: { stop_name?: string } | null }>()
        .nearest_station;
      expectThat(typeof station?.stop_name === 'string', 'no nearest station');
      return `nearest station ${station?.stop_name ?? ''}`;
    },
  },
];

const LIMITED = 'Search is limited to addresses and map pins. Fares unavailable';

/**
 * PostgreSQL down when the API starts (6.1e), checked on a second app built
 * after PostgreSQL is gone: planning with typed addresses and pins only;
 * place search, fares, and the Places guide stop, with the limited message.
 */
export const POSTGRES_COLD_CHECKS: Check[] = [
  {
    name: 'Trips between map points still plan, with fares unavailable',
    async run(app) {
      const res = await app.inject({ method: 'POST', url: '/api/plan', payload: PARK_TO_HARVARD });
      const body = res.json<{
        fares_available?: boolean;
        options?: { factors: { fare: { status: string; label: string } } }[];
      }>();
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}`);
      const options = body.options ?? [];
      expectThat(options.length > 0, 'no options');
      expectThat(body.fares_available === false, 'fares_available is not false');
      expectThat(res.headers['x-data-source'] === 'none', 'not marked x-data-source: none');
      const priced = options.filter((o) => o.factors.fare.status !== 'unknown');
      expectThat(
        priced.every((o) => o.factors.fare.label === 'No fare (walk only)'),
        `${priced.length} options carry a fare`,
      );
      return `${options.length} options, fares unknown`;
    },
  },
  {
    name: 'A typed address still resolves through the geocoder',
    async run(app) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/geocode',
        payload: { address: '100 Federal St, Boston' },
      });
      expectThat(res.statusCode === 200, `HTTP ${res.statusCode}: ${res.body.slice(0, 120)}`);
      const n = (res.json<{ results?: unknown[] }>().results ?? []).length;
      expectThat(n > 0, 'no results');
      return `${n} results`;
    },
  },
  {
    name: 'Place search and place pages answer with the limited message',
    async run(app) {
      for (const url of ['/api/places?q=harvard', '/api/places?category=park']) {
        const res = await app.inject({ method: 'GET', url });
        expectThat(res.statusCode === 503, `${url}: HTTP ${res.statusCode}`);
        expectThat(res.headers['x-data-source'] === 'none', `${url}: not marked none`);
        const err = res.json<{ error?: string }>().error;
        expectThat(err === LIMITED, `${url}: error ${JSON.stringify(err)}`);
      }
      return 'HTTP 503 with the message';
    },
  },
];

export interface Drill {
  /** The Compose service to stop, or null when the row has none to stop. */
  compose: string | null;
  /** Why there is nothing to stop, for the drill's output. */
  note?: string;
  checks: Check[];
  /** Checks after the service is back and healthy. */
  after?: Check[];
  /** Checks on a second app started while the service is down (PLAN 6.1e). */
  coldStart?: Check[];
}

export const DRILLS = {
  otp: {
    compose: 'otp',
    checks: [...OTP_DOWN_CHECKS, healthSays('OTP', (h) => services(h)['otp'], 'down')],
  },
  redis: {
    compose: 'redis',
    checks: [...REDIS_DOWN_CHECKS, healthSays('Redis', (h) => services(h)['redis'], 'down')],
    after: REDIS_BACK_CHECKS,
  },
  postgres: {
    compose: 'postgres',
    checks: [
      ...POSTGRES_DOWN_CHECKS,
      healthSays('PostgreSQL data', (h) => h['data_source'], 'memory'),
    ],
    coldStart: [
      ...POSTGRES_COLD_CHECKS,
      healthSays('PostgreSQL data', (h) => h['data_source'], 'none'),
    ],
  },
  geocoder: {
    compose: null,
    note: 'The self-hosted Nominatim (PLAN 4.2b) runs outside Compose: stop mbta-nominatim first, or run with GEOCODER_URL= (no geocoder configured).',
    checks: GEOCODER_DOWN_CHECKS,
  },
  mbta: {
    compose: null,
    note: 'The MBTA feeds come from `make vehicles` and `make alerts`, not Compose; run this with them stopped.',
    checks: MBTA_DOWN_CHECKS,
  },
} satisfies Record<string, Drill>;
export type DrillService = keyof typeof DRILLS;

export async function runChecks(app: FastifyInstance, checks: Check[]): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of checks) {
    try {
      out.push({ name: c.name, ok: true, detail: await c.run(app) });
    } catch (err) {
      out.push({
        name: c.name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}
