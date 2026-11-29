import { describe, expect, it } from 'vitest';
import { HARVARD, nextWeekdayMorning, PARK_STREET } from '../../workers/src/otp/check.js';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';
import {
  CANDIDATE_QUERIES,
  mergeCandidates,
  otpPlanner,
  type OtpItinerary,
  type OtpLeg,
} from './plan.js';

const t = (hhmm: string) => ({ scheduledTime: `2026-11-30T${hhmm}:00-05:00`, estimated: null });
const stop = (id: string, parent: string | null = null) => ({
  gtfsId: `mbta:${id}`,
  parentStation: parent ? { gtfsId: `mbta:${parent}` } : null,
});
const walk = (from: string, to: string): OtpLeg => ({
  mode: 'WALK',
  distance: 210.4,
  duration: 180,
  transitLeg: false,
  headsign: null,
  start: t(from),
  end: t(to),
  from: { name: 'Origin', lat: 42.355, lon: -71.0655, stop: null },
  to: { name: 'Park Street', lat: 42.3564, lon: -71.0624, stop: stop('70075', 'place-pktrm') },
  route: null,
  trip: null,
  legGeometry: { points: 'abc' },
  steps: [
    { relativeDirection: 'DEPART', streetName: 'Tremont Street', distance: 120.4 },
    { relativeDirection: 'LEFT', streetName: 'path', distance: 90, bogusName: true },
  ],
});
const red = (trip: string, from: string, to: string): OtpLeg => ({
  mode: 'SUBWAY',
  distance: 5000,
  duration: 600,
  transitLeg: true,
  headsign: 'Alewife',
  start: t(from),
  end: t(to),
  from: { name: 'Park Street', lat: 42.3564, lon: -71.0624, stop: stop('70075', 'place-pktrm') },
  to: { name: 'Harvard', lat: 42.3734, lon: -71.119, stop: stop('70068', 'place-harsq') },
  route: { gtfsId: 'mbta:Red', shortName: null, longName: 'Red Line', color: 'DA291C' },
  trip: { gtfsId: `mbta:${trip}` },
  legGeometry: { points: 'xyz' },
  stopCalls: [{}, {}, {}, {}, {}], // Park Street, Charles/MGH, Kendall, Central, Harvard
});
const itinerary = (legs: OtpLeg[]): OtpItinerary => ({
  start: legs[0]?.start.scheduledTime ?? '',
  end: legs.at(-1)?.end.scheduledTime ?? '',
  duration: 960,
  numberOfTransfers: 0,
  walkDistance: 210.4,
  walkTime: 180,
  waitingTime: 60,
  legs,
});

const first = itinerary([walk('10:00', '10:03'), red('T1', '10:04', '10:14')]);
const second = itinerary([walk('10:04', '10:07'), red('T2', '10:08', '10:18')]);
const walkOnly = itinerary([walk('10:00', '10:40')]);

describe('mergeCandidates', () => {
  it('keeps one copy of each itinerary and records which questions found it', () => {
    const merged = mergeCandidates([
      { name: 'default', itineraries: [first, second] },
      { name: 'fewer_transfers', itineraries: [second] },
      { name: 'less_walking', itineraries: [first, walkOnly] },
      { name: 'rail_only', itineraries: [] },
    ]);
    expect(
      merged.map((m) => [m.legs.map((l) => l.trip_id ?? l.mode).join(','), m.found_by]),
    ).toEqual([
      ['WALK,T1', ['default', 'less_walking']],
      ['WALK,T2', ['default', 'fewer_transfers']],
      ['WALK', ['less_walking']],
    ]);
  });

  it('normalizes legs, strips the feed id, and labels scheduled times as scheduled', () => {
    const [it0] = mergeCandidates([{ name: 'default', itineraries: [first] }]);
    expect(it0).toMatchObject({ duration_s: 960, transfers: 0, walk_distance_m: 210, wait_s: 60 });
    // Walk legs keep OTP's steps; a made-up street name ("path") is left out.
    expect(it0?.legs[0]?.steps).toEqual([
      { direction: 'DEPART', street: 'Tremont Street', distance_m: 120 },
      { direction: 'LEFT', street: null, distance_m: 90 },
    ]);
    expect(it0?.legs[0]?.stops_count).toBeNull();
    expect(it0?.legs[1]).toEqual({
      mode: 'SUBWAY',
      transit: true,
      route_id: 'Red',
      route_short_name: null,
      route_long_name: 'Red Line',
      route_color: 'DA291C',
      trip_id: 'T1',
      headsign: 'Alewife',
      from: {
        name: 'Park Street',
        lon: -71.0624,
        lat: 42.3564,
        stop_id: '70075',
        parent_station: 'place-pktrm',
        platform_code: null,
        bike_station_id: null,
      },
      to: {
        name: 'Harvard',
        lon: -71.119,
        lat: 42.3734,
        stop_id: '70068',
        parent_station: 'place-harsq',
        platform_code: null,
        bike_station_id: null,
      },
      start_scheduled: '2026-11-30T10:04:00-05:00',
      end_scheduled: '2026-11-30T10:14:00-05:00',
      start_estimated: null,
      end_estimated: null,
      time_source: 'scheduled',
      distance_m: 5000,
      duration_s: 600,
      geometry: 'xyz',
      stops_count: 4,
      steps: [],
      rented_bike: false,
    });
  });

  it('calls a leg live only when OTP gives a realtime estimate', () => {
    const live = itinerary([
      {
        ...red('T9', '10:04', '10:14'),
        start: { ...t('10:04'), estimated: { time: '2026-11-30T10:06:00-05:00', delay: 'PT2M' } },
      },
    ]);
    const [it0] = mergeCandidates([{ name: 'default', itineraries: [live] }]);
    expect(it0?.legs[0]).toMatchObject({
      time_source: 'live',
      start_estimated: '2026-11-30T10:06:00-05:00',
    });
  });
});

describe('otpPlanner', () => {
  it('asks OTP one question per candidate, with only subway, light rail, and bus', async () => {
    const sent: { variables: { modes: unknown; prefs: unknown } }[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as (typeof sent)[number]);
      return new Response(
        JSON.stringify({
          data: { planConnection: { routingErrors: [], edges: [{ node: first }] } },
        }),
      );
    }) as unknown as typeof fetch;
    const r = await otpPlanner(
      'http://otp',
      fetchFn,
    )({
      from: { lon: -71.0655, lat: 42.355 },
      to: { lon: -71.119, lat: 42.3734 },
      departAt: '2026-11-30T10:00:00-05:00',
    });
    // One question per candidate, then one more avoiding the best answer's routes.
    expect(sent).toHaveLength(CANDIDATE_QUERIES.length + 1);
    expect(sent.at(-1)?.variables.prefs).toEqual({
      transit: { filters: [{ exclude: [{ routes: ['mbta:Red'] }] }] },
    });
    const modes = sent.map((s) => JSON.stringify(s.variables.modes));
    expect(
      modes.every((m) => !m.includes('RAIL"') && !m.includes('FERRY') && !m.includes('BICYCLE')),
    ).toBe(true);
    expect(r.itineraries).toHaveLength(1);
    expect(r.itineraries[0]?.found_by).toEqual([
      ...CANDIDATE_QUERIES.map((c) => c.name),
      'avoid_best_routes',
    ]);
  });
});

describe('the diversity filter', () => {
  it('keeps at most two departures of the same route sequence', () => {
    const departures = ['10:04', '10:08', '10:12', '10:16'].map((m, i) =>
      itinerary([red(`T${i}`, m, `10:${String(Number(m.slice(3)) + 10).padStart(2, '0')}`)]),
    );
    const merged = mergeCandidates([{ name: 'default', itineraries: [...departures, walkOnly] }]);
    expect(merged.map((m) => m.legs[0]?.trip_id ?? 'walk')).toEqual(['T0', 'T1', 'walk']);
  });
});

describe('POST /api/plan', () => {
  const body = { from: { lon: -71.0655, lat: 42.355 }, to: { lon: -71.119, lat: 42.3734 } };

  it('plans, rejects bad input, refuses places outside the area, and says when OTP is down', async () => {
    let otpUp = true;
    const app = await buildApp({
      tilesDir: await tempDir(),
      plan: async () => {
        if (!otpUp) {
          const { OtpUnavailableError } = await import('./plan.js');
          throw new OtpUnavailableError('down');
        }
        return { itineraries: [], routing_errors: ['NO_TRANSIT_CONNECTION'] };
      },
    });
    const post = (payload: unknown) =>
      app.inject({ method: 'POST', url: '/api/plan', payload: payload as object });

    const ok = await post({ ...body, depart_at: '2026-11-30T10:00:00-05:00' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      depart_at: '2026-11-30T10:00:00-05:00',
      routing_errors: ['NO_TRANSIT_CONNECTION'],
      fares_available: false,
      // Not asked for bikes, so bike options are off.
      bikes: { status: 'off', message: null },
      options: [],
      orders: { fastest: [], cheapest: [], least_walking: [], fewest_transfers: [], balanced: [] },
      not_available: [],
    });
    expect((await post({ from: body.from })).statusCode).toBe(400);
    expect((await post({ ...body, depart_at: 'tomorrow' })).statusCode).toBe(400);
    expect((await post({ ...body, extra: 1 })).statusCode).toBe(400);
    const far = await post({ ...body, to: { lon: -71.8, lat: 42.26 } }); // Worcester
    expect(far.statusCode).toBe(422);
    expect(far.json()).toEqual({ error: 'to is outside the area the trip planner covers' });

    otpUp = false;
    const down = await post(body);
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ error: 'Trip planning is temporarily unavailable' });
    await app.close();
  });
});

// Against the running OTP with the real graph (make otp-graph); skipped when OTP is not up.
const otpUrl = `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`;
const otpUp = await fetch(`${otpUrl}/otp/actuators/health`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.ok)
  .catch(() => false);

describe.skipIf(!otpUp)(`real OTP at ${otpUrl}`, () => {
  it('plans Park Street to Harvard with a Red Line itinerary from more than one question', async () => {
    const r = await otpPlanner(otpUrl)({
      from: { lon: PARK_STREET.longitude, lat: PARK_STREET.latitude },
      to: { lon: HARVARD.longitude, lat: HARVARD.latitude },
      departAt: nextWeekdayMorning(new Date()),
    });
    const redTrips = r.itineraries.filter((i) => i.legs.some((l) => l.route_id === 'Red'));
    expect(redTrips.length).toBeGreaterThan(0);
    expect(redTrips[0]?.legs.find((l) => l.route_id === 'Red')).toMatchObject({
      mode: 'SUBWAY',
      time_source: 'scheduled',
      trip_id: expect.any(String),
    });
    expect(new Set(r.itineraries.flatMap((i) => i.found_by)).size).toBeGreaterThan(1);
  }, 60_000);
});
