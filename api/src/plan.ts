// Trip planning through OTP (PLAN 4.1). OTP 2.10.0 builds every itinerary;
// this code only asks it several differently weighted questions to get a
// diverse set, merges the answers, and normalizes them. Ranking is PLAN 4.4.
//
//   POST /api/plan  { from: {lon, lat}, to: {lon, lat}, depart_at?: ISO time }
//
// A POST, so coordinates never sit in URLs or access logs. The MVP modes are
// subway, light rail, and bus, with walking. Bluebikes join when the rider asks
// and the gates allow it (BLUEBIKES_ENABLED); every bike leg is then checked
// against our own station status (bikes.ts). Cars stay off (gates).

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type pg from 'pg';
import { insideBBox, MBTA_BBOX } from '../../workers/src/otp/clip.js';
import { loadFareRules, priceTrip, type FareRules, type TripFare } from './fares.js';
import { rank, type ActiveAlert } from './ranking.js';
import {
  BIKES_UNAVAILABLE,
  checkBikeItineraries,
  stationIdOf,
  type BikesStatus,
  type LatestBikes,
} from './bikes.js';
import { DATA_SOURCE_HEADER, type DataSource } from '../../shared/data-source.js';

const FEED = 'mbta:';
const stripFeed = (id: string | null | undefined) =>
  id ? (id.startsWith(FEED) ? id.slice(FEED.length) : id) : null;

/** The questions asked of OTP for each plan, in parallel. */
export const CANDIDATE_QUERIES = [
  { name: 'default', transitModes: ['BUS', 'SUBWAY', 'TRAM'], preferences: {} },
  {
    name: 'fewer_transfers',
    transitModes: ['BUS', 'SUBWAY', 'TRAM'],
    preferences: { transit: { transfer: { cost: 600 } } },
  },
  {
    name: 'less_walking',
    transitModes: ['BUS', 'SUBWAY', 'TRAM'],
    preferences: { street: { walk: { reluctance: 4 } } },
  },
  { name: 'rail_only', transitModes: ['SUBWAY', 'TRAM'], preferences: {} },
  { name: 'bus_only', transitModes: ['BUS'], preferences: {} },
] as const;
/**
 * Asked only when the rider turns Bluebikes on (PLAN Phase 7). OTP 2.10.0 needs
 * bike share combined with walking for the same leg.
 */
export const BIKE_QUERIES = [
  {
    name: 'bike_direct',
    transitModes: [],
    preferences: {},
    modes: { directOnly: true, direct: ['WALK', 'BICYCLE_RENTAL'] },
  },
  {
    name: 'bike_transit',
    transitModes: ['BUS', 'SUBWAY', 'TRAM'],
    preferences: {},
    modes: {
      direct: ['WALK'],
      transit: {
        access: ['WALK', 'BICYCLE_RENTAL'],
        egress: ['WALK', 'BICYCLE_RENTAL'],
        transit: [{ mode: 'BUS' }, { mode: 'SUBWAY' }, { mode: 'TRAM' }],
      },
    },
  },
] as const;
/** Second round: the same question with the best answer's routes excluded. */
export const AVOID_BEST = 'avoid_best_routes';
export type CandidateName =
  | (typeof CANDIDATE_QUERIES)[number]['name']
  | (typeof BIKE_QUERIES)[number]['name']
  | typeof AVOID_BEST;

/** OTP returns later departures of the same route; keep this many per route sequence. */
export const MAX_PER_ROUTE_SEQUENCE = 2;
export const MAX_ITINERARIES = 12;

interface Question {
  name: CandidateName;
  transitModes: readonly string[];
  preferences: Record<string, unknown>;
  /** Overrides the transit-only modes built from transitModes. */
  modes?: Record<string, unknown>;
}

export const PLAN_QUERY = `query Plan($o: PlanLabeledLocationInput!, $d: PlanLabeledLocationInput!,
  $dt: PlanDateTimeInput, $modes: PlanModesInput, $prefs: PlanPreferencesInput) {
  planConnection(origin: $o, destination: $d, dateTime: $dt, modes: $modes, preferences: $prefs, first: 5) {
    routingErrors { code description }
    edges { node {
      start end duration numberOfTransfers walkDistance walkTime waitingTime
      legs {
        mode distance duration transitLeg headsign rentedBike
        start { scheduledTime estimated { time delay } }
        end { scheduledTime estimated { time delay } }
        from { name lat lon stop { gtfsId platformCode parentStation { gtfsId } }
               vehicleRentalStation { stationId name } }
        to { name lat lon stop { gtfsId platformCode parentStation { gtfsId } }
             vehicleRentalStation { stationId name } }
        route { gtfsId shortName longName color }
        trip { gtfsId }
        legGeometry { points }
        stopCalls { stopLocation { ... on Stop { gtfsId } } }
        steps { relativeDirection streetName distance bogusName }
      }
    } }
  }
}`;

interface OtpTime {
  scheduledTime: string;
  estimated: { time: string; delay: string } | null;
}
interface OtpPlace {
  name: string | null;
  lat: number;
  lon: number;
  stop: {
    gtfsId: string;
    parentStation: { gtfsId: string } | null;
    platformCode?: string | null;
  } | null;
  vehicleRentalStation?: { stationId: string; name: string | null } | null;
}
export interface OtpLeg {
  mode: string;
  distance: number;
  duration: number;
  transitLeg: boolean;
  headsign: string | null;
  /** True on a leg ridden on a rented (Bluebikes) bike. */
  rentedBike?: boolean | null;
  start: OtpTime;
  end: OtpTime;
  from: OtpPlace;
  to: OtpPlace;
  route: {
    gtfsId: string;
    shortName: string | null;
    longName: string | null;
    color: string | null;
  } | null;
  trip: { gtfsId: string } | null;
  legGeometry: { points: string } | null;
  stopCalls?: unknown[] | null;
  steps?:
    | { relativeDirection: string; streetName: string; distance: number; bogusName?: boolean }[]
    | null;
}
export interface OtpItinerary {
  start: string;
  end: string;
  duration: number;
  numberOfTransfers: number;
  walkDistance: number;
  walkTime: number;
  waitingTime: number;
  legs: OtpLeg[];
}
interface OtpPlanResponse {
  errors?: { message: string }[];
  data?: {
    planConnection: {
      routingErrors: { code: string; description: string }[];
      edges: { node: OtpItinerary }[];
    } | null;
  };
}

export interface PlanPlace {
  name: string | null;
  lon: number;
  lat: number;
  stop_id: string | null;
  parent_station: string | null;
  /** GTFS platform_code, when the feed gives one. */
  platform_code: string | null;
  /** The Bluebikes station (GBFS station_id) at this end of a bike leg, or null. */
  bike_station_id: string | null;
}

export interface PlanLeg {
  mode: string;
  transit: boolean;
  route_id: string | null;
  route_short_name: string | null;
  route_long_name: string | null;
  route_color: string | null;
  trip_id: string | null;
  headsign: string | null;
  from: PlanPlace;
  to: PlanPlace;
  start_scheduled: string;
  end_scheduled: string;
  /** OTP's realtime estimate, or null: there are no realtime updaters yet. */
  start_estimated: string | null;
  end_estimated: string | null;
  /** "live" only when OTP had a realtime estimate; otherwise "scheduled". */
  time_source: 'live' | 'scheduled';
  distance_m: number;
  duration_s: number;
  /** Stops ridden (calls after boarding, exit included); null for walks or when OTP did not say. */
  stops_count: number | null;
  /** Turn-by-turn steps for walk legs, from OTP. */
  steps: { direction: string; street: string | null; distance_m: number }[];
  /** Google encoded polyline from OTP. */
  geometry: string | null;
  /** Ridden on a rented Bluebikes bike. */
  rented_bike: boolean;
  /** For a bike leg that passed our check: the counts the rider sees, and when they were read. */
  bike?: {
    pickup_bikes: number | null;
    pickup_ebikes: number | null;
    dropoff_docks: number | null;
    checked_at: string | null;
  };
}

export interface PlanItinerary {
  itinerary_id: string;
  start: string;
  end: string;
  duration_s: number;
  transfers: number;
  walk_distance_m: number;
  walk_time_s: number;
  wait_s: number;
  legs: PlanLeg[];
  /** Which of our OTP questions returned this itinerary. */
  found_by: CandidateName[];
}

const place = (p: OtpPlace): PlanPlace => ({
  name: p.vehicleRentalStation?.name ?? p.name,
  lon: p.lon,
  lat: p.lat,
  stop_id: stripFeed(p.stop?.gtfsId),
  parent_station: stripFeed(p.stop?.parentStation?.gtfsId),
  platform_code: p.stop?.platformCode ?? null,
  bike_station_id: stationIdOf(p.vehicleRentalStation?.stationId),
});

export function normalizeLeg(l: OtpLeg): PlanLeg {
  const live = l.start.estimated !== null || l.end.estimated !== null;
  return {
    mode: l.mode,
    transit: l.transitLeg,
    route_id: stripFeed(l.route?.gtfsId),
    route_short_name: l.route?.shortName ?? null,
    route_long_name: l.route?.longName ?? null,
    route_color: l.route?.color ?? null,
    trip_id: stripFeed(l.trip?.gtfsId),
    headsign: l.headsign,
    from: place(l.from),
    to: place(l.to),
    start_scheduled: l.start.scheduledTime,
    end_scheduled: l.end.scheduledTime,
    start_estimated: l.start.estimated?.time ?? null,
    end_estimated: l.end.estimated?.time ?? null,
    time_source: live ? 'live' : 'scheduled',
    distance_m: Math.round(l.distance),
    duration_s: Math.round(l.duration),
    geometry: l.legGeometry?.points ?? null,
    rented_bike: l.rentedBike === true,
    // OTP lists every stop the vehicle calls at, boarding and exit included.
    stops_count:
      l.transitLeg && l.stopCalls && l.stopCalls.length > 1 ? l.stopCalls.length - 1 : null,
    steps: l.transitLeg
      ? []
      : (l.steps ?? []).map((s) => ({
          direction: s.relativeDirection,
          street: s.bogusName ? null : s.streetName,
          distance_m: Math.round(s.distance),
        })),
  };
}

/** Two itineraries are the same when they ride the same trips (or walk) between the same places, at the same start minute. */
export function signature(it: OtpItinerary): string {
  const legs = it.legs.map((l) =>
    l.transitLeg
      ? `${l.mode}:${l.trip?.gtfsId ?? l.route?.gtfsId ?? '?'}:${l.from.stop?.gtfsId ?? ''}>${l.to.stop?.gtfsId ?? ''}`
      : l.rentedBike
        ? `BIKE:${l.from.vehicleRentalStation?.stationId ?? ''}>${l.to.vehicleRentalStation?.stationId ?? ''}`
        : l.mode,
  );
  return `${it.start.slice(0, 16)}|${legs.join('|')}`;
}

export function mergeCandidates(
  answers: { name: CandidateName; itineraries: OtpItinerary[] }[],
): PlanItinerary[] {
  const bySig = new Map<string, PlanItinerary>();
  for (const { name, itineraries } of answers) {
    for (const it of itineraries) {
      const sig = signature(it);
      const have = bySig.get(sig);
      if (have) {
        if (!have.found_by.includes(name)) have.found_by.push(name);
        continue;
      }
      bySig.set(sig, {
        itinerary_id: createHash('sha256').update(sig).digest('hex').slice(0, 16),
        start: it.start,
        end: it.end,
        duration_s: Math.round(it.duration),
        transfers: it.numberOfTransfers,
        walk_distance_m: Math.round(it.walkDistance),
        walk_time_s: Math.round(it.walkTime),
        wait_s: Math.round(it.waitingTime),
        legs: it.legs.map(normalizeLeg),
        found_by: [name],
      });
    }
  }
  // OTP's own answers, earliest arrival first; ranking by preference is PLAN 4.4.
  const sorted = [...bySig.values()].sort(
    (a, b) => Date.parse(a.end) - Date.parse(b.end) || a.duration_s - b.duration_s,
  );
  // Diversity filter: at most two departures of the same route sequence.
  const perSequence = new Map<string, number>();
  return sorted
    .filter((it) => {
      const key = routeSequence(it);
      const n = (perSequence.get(key) ?? 0) + 1;
      perSequence.set(key, n);
      return n <= MAX_PER_ROUTE_SEQUENCE;
    })
    .slice(0, MAX_ITINERARIES);
}

/** "Red>Orange", or "WALK" for a walk-only itinerary. */
export function routeSequence(it: PlanItinerary): string {
  const routes = it.legs
    .filter((l) => l.transit || l.rented_bike)
    .map((l) => (l.rented_bike ? 'BIKE' : (l.route_id ?? '?')));
  return routes.length ? routes.join('>') : 'WALK';
}

export class OtpUnavailableError extends Error {}

export type PlanFn = (req: {
  from: { lon: number; lat: number };
  to: { lon: number; lat: number };
  departAt: string;
  /** Also ask OTP for Bluebikes legs (only when the gates allow it). */
  bikes?: boolean;
}) => Promise<{ itineraries: PlanItinerary[]; routing_errors: string[] }>;

export function otpPlanner(
  otpUrl: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 15_000,
): PlanFn {
  return async ({ from, to, departAt, bikes = false }) => {
    const at = (p: { lon: number; lat: number }) => ({
      location: { coordinate: { latitude: p.lat, longitude: p.lon } },
    });
    const ask = async (c: Question) => {
      const res = await fetchFn(`${otpUrl}/otp/gtfs/v1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: PLAN_QUERY,
          variables: {
            o: at(from),
            d: at(to),
            dt: { earliestDeparture: departAt },
            modes: c.modes ?? { transit: { transit: c.transitModes.map((mode) => ({ mode })) } },
            prefs: c.preferences,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new OtpUnavailableError(`OTP answered HTTP ${res.status}`);
      const body = (await res.json()) as OtpPlanResponse;
      if (body.errors?.length)
        throw new OtpUnavailableError(body.errors.map((e) => e.message).join('; '));
      const plan = body.data?.planConnection;
      if (!plan) throw new OtpUnavailableError('OTP returned no plan');
      return {
        name: c.name,
        itineraries: plan.edges.map((e) => e.node),
        errors: plan.routingErrors,
      };
    };
    let answers;
    try {
      const questions: readonly Question[] = bikes
        ? [...CANDIDATE_QUERIES, ...BIKE_QUERIES]
        : CANDIDATE_QUERIES;
      answers = await Promise.all(questions.map(ask));
      // Round two: ask again without the routes of the best first-round
      // answer, so a good alternative on other lines is not crowded out.
      const best = mergeCandidates(answers)[0];
      const avoid = [
        ...new Set(
          (best?.legs ?? [])
            .filter((l) => l.transit && l.route_id)
            .map((l) => `${FEED}${l.route_id ?? ''}`),
        ),
      ];
      if (avoid.length > 0) {
        answers.push(
          await ask({
            name: AVOID_BEST,
            transitModes: ['BUS', 'SUBWAY', 'TRAM'],
            preferences: { transit: { filters: [{ exclude: [{ routes: avoid }] }] } },
          }),
        );
      }
    } catch (err) {
      throw err instanceof OtpUnavailableError
        ? err
        : new OtpUnavailableError('OTP is unreachable');
    }
    const routingErrors = [...new Set(answers.flatMap((a) => a.errors.map((e) => e.code)))];
    return { itineraries: mergeCandidates(answers), routing_errors: routingErrors };
  };
}

const point = z
  .object({ lon: z.number().min(-180).max(180), lat: z.number().min(-90).max(90) })
  .strict();
const planBody = z
  .object({
    from: point,
    to: point,
    depart_at: z.iso.datetime({ offset: true }).optional(),
    // The Bluebikes toggle (PLAN 7.1). Ignored while the gates are closed.
    bikes: z.boolean().default(false),
    // The rider's fare profile, kept in the browser and sent with each trip
    // request; never stored on the server (SPEC-DETAILED).
    rider: z
      .object({
        category: z.enum(['adult', 'reduced']).default('adult'),
        pass: z.string().min(1).max(64).nullable().default(null),
      })
      .strict()
      .default({ category: 'adult', pass: null }),
  })
  .strict();

/** What ranking needs besides OTP: fares and alerts, normally from PostgreSQL. */
export interface PlanContext {
  fareRules(): Promise<FareRules | null>;
  fareClasses(routeIds: string[]): Promise<Map<string, string | null>>;
  suspensions(): Promise<ActiveAlert[]>;
  /** Load the in-memory copies now (at API startup), so they exist before PostgreSQL can fail. */
  warm?(): Promise<void>;
  /** db normally; memory when the last reads failed and the copy answered; none with no copy. */
  dataSource?(): DataSource;
}

const NO_CONTEXT: PlanContext = {
  fareRules: async () => null,
  fareClasses: async () => new Map(),
  suspensions: async () => [],
};

/**
 * Fares and alerts for ranking, from PostgreSQL with an in-memory copy
 * (SPEC-DETAILED failure table, "PostgreSQL down, API already running"):
 * fare rules and every route's fare class are loaded at startup and
 * refreshed every 10 minutes; suspension alerts are read on every plan.
 * When PostgreSQL fails, the last good copy of each is used; with no copy
 * at all, fares are unknown and no suspension is assumed.
 */
export function dbPlanContext(db: pg.Pool, cacheMs = 600_000): PlanContext {
  let rules: { at: number; rules: FareRules } | null = null;
  let classes: { at: number; byRoute: Map<string, string | null> } | null = null;
  let alerts: ActiveAlert[] | null = null;
  // Which copies answered from memory after a failed read (PLAN 6.1d-3).
  const src: Record<'rules' | 'classes' | 'alerts', DataSource> = {
    rules: 'db',
    classes: 'db',
    alerts: 'db',
  };

  const loadRules = async () => {
    if (rules && Date.now() - rules.at < cacheMs) return;
    try {
      rules = { at: Date.now(), rules: await loadFareRules(db) };
      src.rules = 'db';
    } catch {
      // Keep the last good copy if PostgreSQL is down; none means fares unknown.
      src.rules = rules !== null ? 'memory' : 'none';
    }
  };
  const loadClasses = async () => {
    if (classes && Date.now() - classes.at < cacheMs) return;
    try {
      const res = await db.query<{ route_id: string; route_fare_class: string | null }>(
        `SELECT route_id, route_fare_class FROM gtfs.routes`,
      );
      classes = {
        at: Date.now(),
        byRoute: new Map(res.rows.map((r) => [r.route_id, r.route_fare_class])),
      };
      src.classes = 'db';
    } catch {
      // Keep the last good copy.
      src.classes = classes !== null ? 'memory' : 'none';
    }
  };

  return {
    dataSource: () => {
      const all = Object.values(src);
      return all.includes('none') ? 'none' : all.includes('memory') ? 'memory' : 'db';
    },
    async warm() {
      await Promise.all([loadRules(), loadClasses(), this.suspensions()]);
    },
    async fareRules() {
      await loadRules();
      return rules?.rules ?? null;
    },
    async fareClasses(routeIds) {
      await loadClasses();
      // A route not in the copy has no known fare class: its fare stays unknown.
      return new Map(
        routeIds
          .filter((id) => classes?.byRoute.has(id))
          .map((id) => [id, classes?.byRoute.get(id) ?? null]),
      );
    },
    async suspensions() {
      try {
        const res = await db.query<ActiveAlert>(
          `SELECT alert_id, alert_effect AS effect, alert_header AS header,
                  alert_active_periods AS active_periods, alert_informed_entities AS informed_entities
             FROM alerts WHERE alert_effect = 'SUSPENSION'`,
        );
        alerts = res.rows;
        src.alerts = 'db';
      } catch {
        // Keep the last good copy; with none, no suspension is known.
        src.alerts = alerts !== null ? 'memory' : 'none';
      }
      return alerts ?? [];
    },
  };
}

/** Bluebikes for planning: whether the gates allow it, and our latest station status. */
export interface PlanBikes {
  enabled: boolean;
  latest(): Promise<LatestBikes | null>;
}

export async function planRoutes(
  app: FastifyInstance,
  opts: { plan: PlanFn; context?: PlanContext; bikes?: PlanBikes },
): Promise<void> {
  const context = opts.context ?? NO_CONTEXT;
  app.post('/api/plan', async (req, reply) => {
    const body = planBody.parse(req.body);
    for (const [label, p] of [
      ['from', body.from],
      ['to', body.to],
    ] as const) {
      if (!insideBBox(MBTA_BBOX, p.lon, p.lat)) {
        return reply
          .code(422)
          .send({ error: `${label} is outside the area the trip planner covers` });
      }
    }
    const departAt = body.depart_at ?? new Date().toISOString();
    try {
      const withBikes = body.bikes && opts.bikes?.enabled === true;
      const planned = await opts.plan({
        from: body.from,
        to: body.to,
        departAt,
        ...(withBikes ? { bikes: true } : {}),
      });
      // Every bike leg must pass our own station status before it is shown.
      let bikesStatus: BikesStatus | 'off' = 'off';
      let result = planned;
      if (withBikes && opts.bikes) {
        const latest = await opts.bikes.latest().catch(() => null);
        const checked = checkBikeItineraries(planned.itineraries, latest, new Date());
        bikesStatus = checked.status;
        result = { ...planned, itineraries: checked.itineraries };
      }
      const routeIds = [
        ...new Set(
          result.itineraries.flatMap((i) =>
            i.legs.map((l) => l.route_id).filter((r): r is string => r !== null),
          ),
        ),
      ];
      const [rules, classes, suspensions] = await Promise.all([
        context.fareRules(),
        context.fareClasses(routeIds).catch(() => new Map<string, string | null>()),
        context.suspensions().catch(() => []),
      ]);
      const source = context.dataSource?.() ?? 'db';
      if (source !== 'db') reply.header(DATA_SOURCE_HEADER, source);
      const fares = new Map<string, TripFare>();
      for (const it of result.itineraries) {
        const legs = it.legs.map((l) =>
          l.rented_bike
            ? // A Bluebikes ride is a paid leg, priced by its length.
              {
                transit: true,
                route_id: null,
                fare_class: 'Bluebikes',
                start: l.start_scheduled,
                duration_s: l.duration_s,
              }
            : {
                transit: l.transit,
                route_id: l.route_id,
                fare_class: l.route_id ? (classes.get(l.route_id) ?? null) : null,
                start: l.start_scheduled,
              },
        );
        fares.set(
          it.itinerary_id,
          rules
            ? priceTrip(legs, rules, body.rider, it.start)
            : { status: 'unknown', amount_cents: null, label: 'Fare unknown', legs: [], notes: [] },
        );
      }
      return {
        depart_at: departAt,
        routing_errors: result.routing_errors,
        fares_available: rules !== null,
        // off: not asked or gates closed; ok: bike options checked against our
        // status; stale or unknown: no bike options (SPEC-DETAILED failure table).
        bikes: {
          status: bikesStatus,
          message: bikesStatus === 'stale' || bikesStatus === 'unknown' ? BIKES_UNAVAILABLE : null,
        },
        ...rank(result.itineraries, fares, suspensions),
      };
    } catch (err) {
      if (err instanceof OtpUnavailableError) {
        // SPEC-DETAILED failure table: OTP down.
        return reply.code(503).send({ error: 'Trip planning is temporarily unavailable' });
      }
      throw err;
    }
  });
}
