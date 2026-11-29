// make places: load searchable places from the clipped OpenStreetMap extract
// (made by make otp-inputs) into public.places, with osmium.

import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import pg from 'pg';
import { dbSettings } from '../../../db/connection.js';
import { CLIPPED_OSM_FILE } from '../otp/clip.js';
import { loadPlaces } from './load.js';
import {
  osmiumExportArgs,
  osmiumFilterArgs,
  parseFeatureLine,
  type OsmFeature,
} from './osm-places.js';

const statewide = 'data/osm/massachusetts-latest.osm.pbf';
const clipped = `data/osm/${CLIPPED_OSM_FILE}`;
const work = 'data/places';

function osmium(args: string[], capture = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('osmium', args, {
      stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    });
    let out = '';
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', (e) => reject(new Error(`could not run osmium: ${e.message}`)));
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`osmium ${args[0] ?? ''} exited with ${code}`)),
    );
  });
}

if (!existsSync(clipped)) {
  console.error(`${clipped} is missing; run make otp-inputs first`);
  process.exit(1);
}
await mkdir(work, { recursive: true });

// The statewide extract's header carries Geofabrik's data timestamp.
let updatedAt: Date | null = null;
if (existsSync(statewide)) {
  const ts = (
    await osmium(['fileinfo', '-g', 'header.option.osmosis_replication_timestamp', statewide], true)
  ).trim();
  updatedAt = ts ? new Date(ts) : null;
}

await osmium(osmiumFilterArgs(clipped, `${work}/filtered.osm.pbf`));
await osmium(osmiumExportArgs(`${work}/filtered.osm.pbf`, `${work}/places.geojsonseq`));

const features: OsmFeature[] = [];
const lines = createInterface({ input: createReadStream(`${work}/places.geojsonseq`) });
for await (const line of lines) {
  const f = parseFeatureLine(line);
  if (f) features.push(f);
}

const client = new pg.Client(dbSettings());
await client.connect();
try {
  const result = await loadPlaces(client, features, { name: 'openstreetmap', updatedAt });
  console.log(
    `Loaded ${result.loaded} places (OpenStreetMap data from ${updatedAt?.toISOString() ?? 'an unknown date'}):`,
  );
  for (const [category, n] of Object.entries(result.byCategory)) {
    console.log(`  ${category.padEnd(14)} ${String(n).padStart(6)}`);
  }
} finally {
  await client.end();
}
