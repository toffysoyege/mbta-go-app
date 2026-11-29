// make tiles: cut the MBTA area out of the newest Protomaps daily basemap build
// (OpenStreetMap data, https://docs.protomaps.com/basemaps/downloads) into
// data/tiles/boston.pmtiles, using HTTP range requests, so the full planet
// file is never downloaded. Writes data/tiles/boston.json with the source.
//
// Usage: tsx workers/src/tiles/extract-cli.ts [--source URL] [--max-zoom N]

import { mkdir, rename, writeFile } from 'node:fs/promises';
import { FetchSource } from 'pmtiles';
import { MBTA_BBOX } from '../otp/clip.js';
import { extractPmtiles } from './extract.js';

export const BUILDS_URL = 'https://build.protomaps.com';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const maxZoom = Number(flag('--max-zoom') ?? 15);
const outDir = 'data/tiles';
const outPath = `${outDir}/boston.pmtiles`;

async function newestBuild(): Promise<{ url: string; lastModified: string | null }> {
  const day = new Date();
  for (let i = 0; i < 14; i++) {
    const name = day.toISOString().slice(0, 10).replaceAll('-', '');
    const url = `${BUILDS_URL}/${name}.pmtiles`;
    const res = await fetch(url, { method: 'HEAD' });
    if (res.ok) return { url, lastModified: res.headers.get('last-modified') };
    day.setUTCDate(day.getUTCDate() - 1);
  }
  throw new Error(`no Protomaps build found at ${BUILDS_URL} in the last 14 days`);
}

const given = flag('--source');
const build = given ? { url: given, lastModified: null } : await newestBuild();
console.log(`Extracting z0-${maxZoom} for the MBTA area from ${build.url} ...`);

await mkdir(outDir, { recursive: true });
const tmp = `${outPath}.partial`;
const started = Date.now();
let lastPct = -1;
const result = await extractPmtiles(new FetchSource(build.url), tmp, {
  bbox: MBTA_BBOX,
  maxZoom,
  extraMetadata: { live_t_map_source_url: build.url },
  onProgress: (done, total) => {
    const pct = Math.floor((done / total) * 10) * 10;
    if (pct !== lastPct) console.log(`  ${pct}% (${done} of ${total} tiles)`);
    lastPct = pct;
  },
});
await rename(tmp, outPath);
await writeFile(
  `${outDir}/boston.json`,
  JSON.stringify(
    {
      source_url: build.url,
      source_last_modified: build.lastModified,
      extracted_at: new Date().toISOString(),
      bbox: MBTA_BBOX,
      max_zoom: maxZoom,
      tiles: result.tiles,
      bytes: result.bytes,
    },
    null,
    2,
  ) + '\n',
);
console.log(
  `Wrote ${outPath}: ${result.tiles} tiles, ${(result.bytes / 1e6).toFixed(1)} MB, ` +
    `${result.requests} range requests, ${((Date.now() - started) / 1000).toFixed(0)} s`,
);
