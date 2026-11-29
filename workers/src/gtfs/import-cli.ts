// make import: download MBTA_GTFS.zip, check it, load it into staging, swap it
// into the active `gtfs` schema, and print row counts per table. A failure
// leaves the previous version active.
//
// Usage: tsx workers/src/gtfs/import-cli.ts [--no-download] [zip path]

import pg from 'pg';
import { dbSettings } from '../../../db/connection.js';
import { downloadGtfs } from './download.js';
import { activeImport, importGtfs } from './import.js';

const args = process.argv.slice(2);
const zipPath = args.find((a) => !a.startsWith('--')) ?? 'data/gtfs/MBTA_GTFS.zip';

if (!args.includes('--no-download')) {
  console.log('Downloading MBTA_GTFS.zip ...');
  const d = await downloadGtfs(zipPath);
  console.log(
    `Downloaded ${(d.bytes / 1e6).toFixed(1)} MB (Last-Modified ${d.sourceLastModified ?? 'not given'})`,
  );
}

const client = new pg.Client(dbSettings());
await client.connect();
try {
  const started = Date.now();
  const result = await importGtfs(client, zipPath);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `Imported feed version "${result.feedVersion ?? 'not given'}" as gtfs_import_id ${result.gtfsImportId} in ${seconds} s.`,
  );
  console.log('Row counts in the active gtfs schema:');
  for (const [table, n] of Object.entries(result.counts)) {
    console.log(`  ${table.padEnd(20)} ${n.toLocaleString('en-US').padStart(9)}`);
  }
} catch (err) {
  console.error(`GTFS import failed: ${err instanceof Error ? err.message : String(err)}`);
  const active = await activeImport(client);
  console.error(
    active
      ? `The previous version stays active: gtfs_import_id ${active.gtfs_import_id} ("${active.gtfs_import_feed_version ?? 'not given'}").`
      : 'No version is active yet.',
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
