// make vehicles-route-types: PLAN 3.3. Opens the worker's one V3 stream
// (filter[route_type]=0,1,3) for --seconds N (default 30), keeps the state in
// memory only, then counts the vehicles by GTFS route_type from the active
// import. Exits 0 only when light rail, subway, and bus all arrived and no
// other type leaked through. Prints counts only, never positions.

import pg from 'pg';
import { dbSettings } from '../../../db/connection.js';
import { routeTypeCoverage } from './route-types.js';
import { VehicleState } from './state.js';
import { runVehicleStream, VEHICLE_ROUTE_TYPES, vehiclesUrl } from './stream.js';

const NAMES = new Map([
  [0, 'light rail'],
  [1, 'subway'],
  [3, 'bus'],
]);

const args = process.argv.slice(2);
const secondsArg = args.indexOf('--seconds');
const seconds = secondsArg >= 0 ? Number(args[secondsArg + 1]) : 30;
const apiKey = process.env['MBTA_API_KEY'] || undefined;
if (!apiKey) {
  console.error('MBTA_API_KEY is not set; V3 refuses keyless streams.');
  process.exit(1);
}

const state = new VehicleState();
const abort = new AbortController();
setTimeout(() => abort.abort(), seconds * 1000);
const url = vehiclesUrl();
console.log(
  `One stream: ${new URL(url).pathname}${decodeURI(new URL(url).search)} for ${seconds} s`,
);
await runVehicleStream({
  url,
  apiKey,
  state,
  signal: abort.signal,
  onStatus: (m) => console.log(`${new Date().toISOString()} ${m}`),
});

const client = new pg.Client(dbSettings());
await client.connect();
const { rows } = await client.query<{ route_id: string; route_type: number }>(
  'SELECT route_id, route_type FROM gtfs.routes',
);
await client.end();
const typeById = new Map(rows.map((r) => [r.route_id, Number(r.route_type)]));

const r = routeTypeCoverage(
  state.all().map((v) => v.routeId),
  typeById,
  VEHICLE_ROUTE_TYPES,
);
for (const [type, n] of r.counts) {
  console.log(`route_type ${type} (${NAMES.get(type) ?? 'other'}): ${n} vehicles`);
}
console.log(`not in the active GTFS import: ${r.unknownRoute}; other route types: ${r.unexpected}`);
const ok = r.missing.length === 0 && r.unexpected === 0;
console.log(
  ok
    ? 'PASS: one stream carries every asked-for route type.'
    : `FAIL: missing ${r.missing.join(', ') || 'none'}, unexpected ${r.unexpected}.`,
);
process.exit(ok ? 0 : 1);
