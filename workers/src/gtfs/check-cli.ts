// make gtfs-check: download MBTA_GTFS.zip, validate it, and write a report.
//
// Usage: tsx workers/src/gtfs/check-cli.ts [--no-download] [zip path]
// Default zip path: data/gtfs/MBTA_GTFS.zip. The report goes next to it as
// gtfs-check.json. Exits 1 if the feed fails validation.

import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { downloadGtfs, type DownloadResult } from './download.js';
import { checkGtfsZip } from './validate.js';

const args = process.argv.slice(2);
const skipDownload = args.includes('--no-download');
const zipPath = args.find((a) => !a.startsWith('--')) ?? 'data/gtfs/MBTA_GTFS.zip';

let download: DownloadResult | null = null;
if (!skipDownload) {
  console.log('Downloading MBTA_GTFS.zip ...');
  download = await downloadGtfs(zipPath);
  console.log(`Downloaded ${(download.bytes / 1e6).toFixed(1)} MB`);
}

const check = await checkGtfsZip(zipPath);
const report = { checkedAt: new Date().toISOString(), zipPath, download, ...check };
const reportPath = join(dirname(zipPath), 'gtfs-check.json');
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

const columnAnswer =
  check.tripsHasRoutePatternId === null
    ? 'unknown (trips.txt missing)'
    : check.tripsHasRoutePatternId
      ? 'yes'
      : 'no';
console.log(`Feed version: ${check.feedInfo?.feedVersion ?? 'not given'}`);
console.log(`Source Last-Modified: ${download?.sourceLastModified ?? 'not checked'}`);
console.log(`Files: ${check.files.length}`);
console.log(`trips.txt has route_pattern_id: ${columnAnswer}`);
console.log(
  check.ok ? 'GTFS check passed.' : `GTFS check FAILED:\n- ${check.problems.join('\n- ')}`,
);
console.log(`Report: ${reportPath}`);
process.exitCode = check.ok ? 0 : 1;
