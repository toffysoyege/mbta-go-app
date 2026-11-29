import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { dbSettings } from '../../db/connection.js';
import { nextWeekdayMorning } from '../../workers/src/otp/check.js';
import { buildApp } from './app.js';
import { dbPlanContext, otpPlanner, type PlanItinerary, type PlanLeg } from './plan.js';
import { PREFERENCES } from './ranking.js';
import {
  mismatches,
  routeSequenceOf,
  runTestTrip,
  TEST_TRIPS,
  type TripResult,
} from './test-trips.js';

const leg = (transit: boolean, route_id: string | null) => ({ transit, route_id }) as PlanLeg;
const itinerary = (legs: PlanLeg[]) => ({ legs }) as PlanItinerary;

describe('test trip helpers', () => {
  it('names a trip by its transit routes in order', () => {
    expect(
      routeSequenceOf(itinerary([leg(false, null), leg(true, 'Orange'), leg(true, 'Red')])),
    ).toBe('Orange > Red');
    expect(routeSequenceOf(itinerary([leg(false, null)]))).toBe('walk');
  });

  it('reports the preferences whose first option was not expected', () => {
    const trip = TEST_TRIPS[0];
    if (!trip) throw new Error('no test trips');
    const first = Object.fromEntries(
      PREFERENCES.map((p) => [p, { sequence: trip.expected_first[p][0] }]),
    ) as unknown as TripResult['first'];
    expect(mismatches({ trip, option_count: 3, first })).toEqual([]);
    expect(
      mismatches({ trip, option_count: 3, first: { ...first, fastest: null, balanced: null } }),
    ).toEqual(['fastest', 'balanced']);
  });

  it('has five trips with different start and end stations', () => {
    expect(TEST_TRIPS).toHaveLength(5);
    expect(new Set(TEST_TRIPS.map((t) => t.id)).size).toBe(5);
    for (const t of TEST_TRIPS) expect(t.from_stop_id).not.toBe(t.to_stop_id);
  });
});

// The real check: OTP with the real graph and the dev database with an active
// GTFS import and the fare seeds. Skipped when either is missing.
const otpUrl = `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`;
const otpUp = await fetch(`${otpUrl}/otp/actuators/health`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.ok)
  .catch(() => false);
const db = new pg.Pool({ ...dbSettings(), max: 4 });
const imported = await db
  .query<{ n: string }>(`SELECT count(*) AS n FROM gtfs.stops WHERE stop_id = ANY($1::text[])`, [
    TEST_TRIPS.flatMap((t) => [t.from_stop_id, t.to_stop_id]),
  ])
  .then((r) => Number(r.rows[0]?.n) > 0)
  .catch(() => false);
afterAll(() => db.end());

describe.skipIf(!otpUp || !imported)('the five test trips on the real OTP', () => {
  it('each returns OTP itineraries, and every preference puts the expected option first', async () => {
    const app = await buildApp({
      tilesDir: 'data/tiles',
      db,
      // A longer OTP timeout than the API's 15 s: make test runs many files at
      // once, and a busy or cold OTP is not what this test checks.
      plan: otpPlanner(otpUrl, fetch, 60_000),
      // Today's suspension alerts would change the answers; that rule has its own tests.
      planContext: { ...dbPlanContext(db), suspensions: async () => [] },
      geocode: null,
    });
    try {
      const departAt = nextWeekdayMorning(new Date());
      for (const trip of TEST_TRIPS) {
        const r = await runTestTrip(app, db, trip, departAt);
        expect(r.option_count, trip.name).toBeGreaterThan(0);
        const got = Object.fromEntries(PREFERENCES.map((p) => [p, r.first[p]?.sequence]));
        expect(mismatches(r), `${trip.name}: ${JSON.stringify(got)}`).toEqual([]);
      }
    } finally {
      await app.close();
    }
  }, 180_000);
});
