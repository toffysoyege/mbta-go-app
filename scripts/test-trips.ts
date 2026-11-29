// make test-trips: plan the five fixed test trips (PLAN 4.6, docs/test-trips.md)
// on the real OTP and the dev database, and print each preference's first
// option. Exits 1 when a trip has no option or a first option is unexpected.

import pg from 'pg';
import { nextWeekdayMorning } from '../workers/src/otp/check.js';
import { dbSettings } from '../db/connection.js';
import { buildApp } from '../api/src/app.js';
import { dbPlanContext, otpPlanner } from '../api/src/plan.js';
import { PREFERENCES } from '../api/src/ranking.js';
import { mismatches, runTestTrip, TEST_TRIPS } from '../api/src/test-trips.js';

const db = new pg.Pool({ ...dbSettings(), max: 4 });
const context = { ...dbPlanContext(db), suspensions: async () => [] };
const app = await buildApp({
  tilesDir: 'data/tiles',
  db,
  plan: otpPlanner(
    process.env['OTP_URL'] ?? `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`,
    fetch,
    60_000,
  ),
  planContext: context,
  geocode: null,
});
// --depart 2026-11-30T08:00:00-05:00 plans at another time; the default is
// the next weekday morning, as in make otp-check.
const departArg = process.argv.indexOf('--depart');
const departAt =
  departArg >= 0 ? (process.argv[departArg + 1] ?? '') : nextWeekdayMorning(new Date());
console.log(`Depart at ${departAt}`);
let failed = 0;
for (const trip of TEST_TRIPS) {
  const r = await runTestTrip(app, db, trip, departAt);
  const bad = mismatches(r);
  console.log(`\n${trip.name}: ${r.option_count} options ${bad.length ? 'FAIL' : 'ok'}`);
  for (const p of PREFERENCES) {
    const f = r.first[p];
    const desc = f
      ? `${f.sequence} | ${f.option.factors.time_min} min, ${f.option.factors.transfers} transfers, ` +
        `${f.option.factors.walk_m} m walk, ${f.option.factors.fare.label}`
      : 'none';
    console.log(
      `  ${p.padEnd(16)} ${desc}${bad.includes(p) ? `  (expected ${trip.expected_first[p].join(' or ')})` : ''}`,
    );
  }
  if (r.option_count === 0 || bad.length) failed++;
}
await app.close();
process.exit(failed ? 1 : 0);
