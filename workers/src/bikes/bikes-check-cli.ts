// make bikes-check: runs the six Bluebikes gates (docs/PLAN.md Phase 7,
// SPEC-DETAILED) against the live feed, our Redis copy, and the running OTP.
// Needs `make bikes` (or `make dev`) running, so our copy refreshes during the
// count check, and OTP started with router-config.json. Prints one line per
// gate; exits 1 if any fails. Nothing here turns bikes on: that is
// BLUEBIKES_ENABLED, set by the owner once every gate is checked.

import { createClient } from 'redis';
import {
  BIKE_STALE_MS,
  bikeLegProblem,
  checkBikeItineraries,
  stationIdOf,
} from '../../../api/src/bikes.js';
import { otpPlanner } from '../../../api/src/plan.js';
import { redisUrl } from '../vehicles/redis-store.js';
import { countWithinOneCycle, locationsMatch, sampleIds, type GateResult } from './check.js';
import {
  chooseVersion,
  feedUrl,
  GBFS_MANIFEST_URL,
  parseManifest,
  versionSupported,
} from './gbfs.js';
import { readLatest, type StoredBikeStatus } from './store.js';

const otpUrl = process.env['OTP_URL'] ?? `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`;
const results: GateResult[] = [];
const report = (r: GateResult) => {
  results.push(r);
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  gate ${r.gate} ${r.name}: ${r.detail}`);
};

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface OtpStation {
  stationId: string;
  lat: number;
  lon: number;
  availableVehicles: { total: number } | null;
  availableSpaces: { total: number } | null;
}
async function otpStations(): Promise<Map<string, OtpStation>> {
  const res = await fetch(`${otpUrl}/otp/gtfs/v1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query:
        '{ vehicleRentalStations { stationId lat lon availableVehicles { total } availableSpaces { total } } }',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json()) as { data?: { vehicleRentalStations?: OtpStation[] } };
  return new Map(
    (body.data?.vehicleRentalStations ?? []).map((s) => [stationIdOf(s.stationId) ?? '', s]),
  );
}

const redis = createClient({ url: redisUrl() });
redis.on('error', () => undefined);
await redis.connect();

// Gate 1: a GBFS version OTP 2.10.0 reads.
{
  const top = parseManifest(await getJson(GBFS_MANIFEST_URL));
  const versionsUrl = feedUrl(top, 'gbfs_versions');
  const chosen = versionsUrl ? chooseVersion(await getJson(versionsUrl)) : null;
  const v = chosen ? parseManifest(await getJson(chosen.url)).version : '';
  report({
    gate: 1,
    name: 'feed version',
    ok: chosen !== null && versionSupported(v),
    detail: `manifest ${top.version}; offers ${chosen ? `${chosen.version}, whose own version field reads ${v}` : 'no 2.3 or 3.0'}`,
  });
}

let latest = await readLatest(redis);
const ageS = latest.checkedAt ? (Date.now() - Date.parse(latest.checkedAt)) / 1000 : Infinity;
if (ageS > 120) {
  console.error(`Our copy is ${Math.round(ageS)} s old: start make bikes first.`);
  process.exit(1);
}

// Gate 2: station locations in OTP match station_information for 10 sampled stations.
{
  const otp = await otpStations();
  const withPos = [...latest.statuses.values()].filter(
    (s): s is StoredBikeStatus & { lat: number; lon: number } => s.lat !== null && s.lon !== null,
  );
  const ids = sampleIds(
    withPos.map((s) => s.station_id),
    10,
  );
  const ours = ids.map((id) => {
    const s = latest.statuses.get(id) as StoredBikeStatus & { lat: number; lon: number };
    return { id, lat: s.lat, lon: s.lon };
  });
  const m = locationsMatch(ours, otp);
  report({
    gate: 2,
    name: 'station locations',
    ok: m.ok,
    detail: `10 sampled of ${otp.size} OTP stations; worst ${m.worstM.toFixed(1)} m apart${m.missing.length ? `; missing in OTP: ${m.missing.join(', ')}` : ''}`,
  });
}

// Gates 3 to 5: plan real bike trips now and check what would be shown.
{
  const statuses = [...latest.statuses.values()].filter((s) => s.lat !== null && s.lon !== null);
  const usable = statuses.filter((s) => s.is_renting && (s.bikes ?? 0) > 0);
  const empty = statuses.find((s) => s.is_installed && s.is_renting && s.bikes === 0);
  const full = statuses.find((s) => s.is_installed && s.is_returning && s.docks === 0);
  const notRenting = statuses.find((s) => s.is_renting === false);
  const pick = sampleIds(
    usable.map((s) => s.station_id),
    12,
  ).map((id) => latest.statuses.get(id) as StoredBikeStatus);
  // Trips between sampled stations about a few km apart, plus trips that start
  // next to an empty or non-renting station and end next to a full one.
  const at = (s: StoredBikeStatus) => ({ lon: s.lon as number, lat: s.lat as number });
  const pairs: [StoredBikeStatus, StoredBikeStatus][] = [];
  for (let i = 0; i + 6 < pick.length && pairs.length < 6; i++)
    pairs.push([pick[i] as StoredBikeStatus, pick[i + 6] as StoredBikeStatus]);
  for (const special of [empty, notRenting]) if (special && pick[0]) pairs.push([special, pick[0]]);
  if (full && pick[1]) pairs.push([pick[1], full]);

  const plan = otpPlanner(otpUrl);
  const departAt = new Date().toISOString();
  let proposed = 0;
  let shown = 0;
  let droppedByUs = 0;
  let broken = 0;
  let staleLeft = 0;
  const reasons = new Map<string, number>();
  for (const [a, b] of pairs) {
    const r = await plan({ from: at(a), to: at(b), departAt, bikes: true });
    const bikeIts = r.itineraries.filter((it) => it.legs.some((l) => l.rented_bike));
    proposed += bikeIts.length;
    for (const it of bikeIts)
      for (const l of it.legs)
        if (l.rented_bike) {
          const why = bikeLegProblem(l, latest.statuses);
          if (why) reasons.set(why, (reasons.get(why) ?? 0) + 1);
        }
    const checked = checkBikeItineraries(r.itineraries, latest, new Date());
    droppedByUs += checked.dropped;
    // Independently re-check every bike leg that would be shown.
    for (const it of checked.itineraries)
      for (const l of it.legs) {
        if (!l.rented_bike) continue;
        shown++;
        const p = latest.statuses.get(l.from.bike_station_id ?? '');
        const d = latest.statuses.get(l.to.bike_station_id ?? '');
        const ok =
          p?.is_installed === true &&
          p.is_renting === true &&
          (p.bikes ?? 0) >= 1 &&
          d?.is_installed === true &&
          d.is_returning === true &&
          (d.docks ?? 0) >= 1;
        if (!ok) broken++;
      }
    // Gate 5: the same answer with our copy 15 minutes and a second old.
    const old = {
      statuses: latest.statuses,
      checkedAt: new Date(Date.now() - BIKE_STALE_MS - 1000).toISOString(),
    };
    staleLeft += checkBikeItineraries(r.itineraries, old, new Date()).itineraries.filter((it) =>
      it.legs.some((l) => l.rented_bike),
    ).length;
  }
  const why = [...reasons].map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const base = `${pairs.length} trips planned now, ${proposed} bike options from OTP, ${shown} bike legs would be shown, ${droppedByUs} dropped by our check (OTP legs failing our status: ${why})`;
  report({
    gate: 3,
    name: 'no pickup at an empty station, no drop-off at a full one',
    ok: shown > 0 && broken === 0,
    detail: `${base}; shown legs breaking the rule: ${broken}${empty ? '' : '; no empty renting station right now'}`,
  });
  report({
    gate: 4,
    name: 'is_renting / is_returning respected',
    ok: shown > 0 && broken === 0,
    detail: `${base}; ${notRenting ? 'one trip starts beside a non-renting station' : 'no non-renting station right now'}`,
  });
  report({
    gate: 5,
    name: 'stale feed removes bike options',
    ok: proposed > 0 && staleLeft === 0,
    detail: `with our copy over 15 min old, ${staleLeft} of ${proposed} bike options would remain`,
  });
}

// Gate 6: OTP's counts and ours within one refresh cycle (OTP and we both refresh every minute).
{
  const ids = sampleIds(
    [...latest.statuses.values()].filter((s) => s.bikes !== null).map((s) => s.station_id),
    20,
  );
  const before = new Map(ids.map((id) => [id, latest.statuses.get(id)?.bikes ?? null]));
  const otpNow = await otpStations();
  const firstCheck = latest.checkedAt;
  // Wait until our copy refreshes once more (up to 3 minutes).
  for (let i = 0; i < 36; i++) {
    await new Promise((r) => setTimeout(r, 5_000));
    latest = await readLatest(redis);
    if (latest.checkedAt !== firstCheck) break;
  }
  await new Promise((r) => setTimeout(r, 65_000)); // and OTP's next minute
  const otpAfter = await otpStations();
  const after = await readLatest(redis);
  const bad = ids.filter(
    (id) =>
      !countWithinOneCycle(
        before.get(id) ?? null,
        after.statuses.get(id)?.bikes ?? null,
        otpNow.get(id)?.availableVehicles?.total ?? null,
        otpAfter.get(id)?.availableVehicles?.total ?? null,
      ),
  );
  report({
    gate: 6,
    name: 'OTP and our counts within one refresh cycle',
    ok: latest.checkedAt !== firstCheck && bad.length === 0,
    detail: `${ids.length} sampled stations; ${bad.length} disagree beyond one cycle${latest.checkedAt === firstCheck ? '; our copy did not refresh (is make bikes running?)' : ''}`,
  });
}

await redis.quit();
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} gate(s) failed` : 'All six Bluebikes gates passed.');
process.exit(failed ? 1 : 0);
