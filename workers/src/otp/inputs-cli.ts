// make otp-inputs: download the Massachusetts OSM extract (once, or again with
// --refresh-osm), clip it to the MBTA area with osmium when the clip is missing
// or older, check the GTFS zip is the active import, and fill otp/graph/.

import { existsSync } from 'node:fs';
import pg from 'pg';
import { dbSettings } from '../../../db/connection.js';
import { downloadFile } from '../gtfs/download.js';
import { stat } from 'node:fs/promises';
import { CLIPPED_OSM_FILE, clipIsStale, clipOsm, MBTA_BBOX } from './clip.js';
import { gtfsMatchesActive, OSM_URL, prepareOtpInputs } from './inputs.js';

const args = process.argv.slice(2);
const statewidePath = 'data/osm/massachusetts-latest.osm.pbf';
const osmPath = `data/osm/${CLIPPED_OSM_FILE}`;
const gtfsPath = 'data/gtfs/MBTA_GTFS.zip';

if (args.includes('--refresh-osm') || !existsSync(statewidePath)) {
  console.log(`Downloading ${OSM_URL} ...`);
  const d = await downloadFile(statewidePath, OSM_URL, fetch, 'OSM download');
  console.log(
    `Downloaded ${(d.bytes / 1e6).toFixed(0)} MB (Last-Modified ${d.sourceLastModified ?? 'not given'})`,
  );
} else {
  console.log(`Using existing ${statewidePath} (pass --refresh-osm to download again)`);
}

if (await clipIsStale(statewidePath, osmPath)) {
  const b = MBTA_BBOX;
  console.log(`Clipping to ${b.minLon},${b.minLat},${b.maxLon},${b.maxLat} with osmium ...`);
  await clipOsm(statewidePath, osmPath);
  console.log(`Clipped extract: ${((await stat(osmPath)).size / 1e6).toFixed(0)} MB`);
} else {
  console.log(`Using existing ${osmPath} (newer than the statewide extract)`);
}

const client = new pg.Client(dbSettings());
await client.connect();
let problem: string | null;
try {
  problem = await gtfsMatchesActive(client, gtfsPath);
} finally {
  await client.end();
}
if (problem !== null) {
  console.error(`OTP inputs not prepared: ${problem}`);
  process.exit(1);
}

const files = await prepareOtpInputs({
  osmPath,
  gtfsPath,
  configDir: 'otp/config',
  outDir: 'otp/graph',
});
console.log('otp/graph/ now holds:');
for (const f of files) {
  console.log(`  ${f.name.padEnd(32)} ${(f.bytes / 1e6).toFixed(1).padStart(8)} MB`);
}
