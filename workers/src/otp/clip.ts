// Clips the Massachusetts OSM extract to the MBTA subway and bus service area
// with osmium (PLAN item 1.8c), so the OTP graph build fits in a few GB of RAM.

import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';

export interface BBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/**
 * Greater Boston: every subway, light rail, and non-shuttle bus stop in the
 * Fall 2026 feed (lon -71.291 to -70.845, lat 42.107 to 42.587) plus about
 * 2.5 km of margin for walking legs. Commuter rail and rail-replacement
 * shuttles reach further (Worcester, Providence, Newburyport); those stops
 * fall outside and OTP leaves them without street links, which is fine
 * because the MVP covers subway and buses only.
 */
export const MBTA_BBOX: BBox = { minLon: -71.33, minLat: 42.08, maxLon: -70.81, maxLat: 42.62 };

export const CLIPPED_OSM_FILE = 'boston-mbta.osm.pbf';

export function insideBBox(b: BBox, lon: number, lat: number): boolean {
  return lon >= b.minLon && lon <= b.maxLon && lat >= b.minLat && lat <= b.maxLat;
}

export function osmiumExtractArgs(b: BBox, input: string, output: string): string[] {
  return [
    'extract',
    '--bbox',
    `${b.minLon},${b.minLat},${b.maxLon},${b.maxLat}`,
    // complete_ways keeps every way that enters the box whole, so streets
    // crossing the edge are not cut into stubs.
    '--strategy',
    'complete_ways',
    '--set-bounds',
    '--overwrite',
    '--output',
    output,
    input,
  ];
}

/** True when the clipped file is missing or older than its source. */
export async function clipIsStale(source: string, clipped: string): Promise<boolean> {
  try {
    const [s, c] = await Promise.all([stat(source), stat(clipped)]);
    return c.mtimeMs < s.mtimeMs;
  } catch {
    return true;
  }
}

export async function clipOsm(
  input: string,
  output: string,
  bbox: BBox = MBTA_BBOX,
  osmium = 'osmium',
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(osmium, osmiumExtractArgs(bbox, input, output), {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.on('error', (err) =>
      reject(new Error(`could not run ${osmium} (is osmium-tool installed?): ${err.message}`)),
    );
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${osmium} extract exited with code ${code}`)),
    );
  });
}
