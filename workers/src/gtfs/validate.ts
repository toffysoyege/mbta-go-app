// Checks that a GTFS zip opens and has the files and columns the importer needs,
// and records whether trips.txt carries the MBTA's route_pattern_id column.

import { parse } from 'csv-parse/sync';
import { openZip, readHeader, type GtfsZip } from './zip.js';

/** Files the importer reads, with the columns it cannot do without. */
export const requiredColumns: Readonly<Record<string, readonly string[]>> = {
  'agency.txt': ['agency_name', 'agency_url', 'agency_timezone'],
  'routes.txt': ['route_id', 'route_type'],
  'route_patterns.txt': [
    'route_pattern_id',
    'route_id',
    'direction_id',
    'canonical_route_pattern',
    'representative_trip_id',
  ],
  'trips.txt': ['route_id', 'service_id', 'trip_id'],
  'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
  'stop_times.txt': ['trip_id', 'stop_id', 'stop_sequence'],
  'shapes.txt': ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'],
};

/** GTFS needs at least one of these to define service days. */
export const serviceCalendarFiles = ['calendar.txt', 'calendar_dates.txt'] as const;

export interface FeedInfo {
  feedVersion: string | null;
  feedStartDate: string | null;
  feedEndDate: string | null;
}

export interface GtfsCheck {
  ok: boolean;
  problems: string[];
  files: string[];
  /** null when trips.txt is missing, so the answer is unknown, not "no". */
  tripsHasRoutePatternId: boolean | null;
  feedInfo: FeedInfo | null;
}

export async function checkGtfsZip(path: string): Promise<GtfsCheck> {
  let zip: GtfsZip;
  try {
    zip = await openZip(path);
  } catch (err) {
    return {
      ok: false,
      problems: [`zip does not open: ${(err as Error).message}`],
      files: [],
      tripsHasRoutePatternId: null,
      feedInfo: null,
    };
  }

  try {
    const problems: string[] = [];
    const files = [...zip.names].sort();
    let tripsHasRoutePatternId: boolean | null = null;

    for (const [file, columns] of Object.entries(requiredColumns)) {
      if (!files.includes(file)) {
        problems.push(`missing file ${file}`);
        continue;
      }
      const header = await readHeader(zip, file);
      const missing = columns.filter((c) => !header.includes(c));
      if (missing.length > 0) problems.push(`${file} is missing columns: ${missing.join(', ')}`);
      if (file === 'trips.txt') tripsHasRoutePatternId = header.includes('route_pattern_id');
    }

    if (!serviceCalendarFiles.some((f) => files.includes(f))) {
      problems.push(`missing both ${serviceCalendarFiles.join(' and ')}`);
    }

    const feedInfo = files.includes('feed_info.txt') ? await readFeedInfo(zip) : null;
    return { ok: problems.length === 0, problems, files, tripsHasRoutePatternId, feedInfo };
  } finally {
    zip.close();
  }
}

async function readFeedInfo(zip: GtfsZip): Promise<FeedInfo> {
  const stream = await zip.open('feed_info.txt');
  let text = '';
  for await (const chunk of stream as AsyncIterable<Buffer>) text += chunk.toString('utf8');
  const rows = parse(text, { columns: true, bom: true, skip_empty_lines: true }) as Record<
    string,
    string
  >[];
  const row = rows[0] ?? {};
  const value = (key: string) => {
    const v = row[key];
    return v === undefined || v === '' ? null : v;
  };
  return {
    feedVersion: value('feed_version'),
    feedStartDate: value('feed_start_date'),
    feedEndDate: value('feed_end_date'),
  };
}
