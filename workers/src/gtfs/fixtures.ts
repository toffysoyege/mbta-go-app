// Test helpers: build small GTFS zip files on disk.

import { createWriteStream } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';

export type GtfsFiles = Record<string, string>;

/** A tiny but complete feed: one route, one pattern, one trip with two stops. */
export const minimalFeed: GtfsFiles = {
  'agency.txt':
    'agency_id,agency_name,agency_url,agency_timezone\n1,MBTA,https://www.mbta.com,America/New_York\n',
  'calendar.txt':
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20261101,20261231\n',
  'routes.txt':
    'route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color,route_sort_order\nRed,1,,Red Line,1,DA291C,FFFFFF,10010\n',
  'route_patterns.txt':
    'route_pattern_id,route_id,direction_id,route_pattern_name,representative_trip_id,canonical_route_pattern\nRed-1-0,Red,0,Alewife - Ashmont,T1,1\n',
  'trips.txt':
    'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id,route_pattern_id\nRed,WK,T1,Ashmont,0,S1,Red-1-0\n',
  'stops.txt':
    'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code,wheelchair_boarding\n' +
    'place-pktrm,Park Street,42.35639,-71.0624,1,,,1\n' +
    '70075,Park Street,42.35639,-71.0624,0,place-pktrm,,1\n' +
    'place-harsq,Harvard,42.373362,-71.118956,1,,,1\n' +
    '70068,Harvard,42.373362,-71.118956,0,place-harsq,,1\n',
  'stop_times.txt':
    'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,08:00:00,08:00:00,70068,1\nT1,08:09:00,08:09:00,70075,2\n',
  'shapes.txt':
    'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nS1,42.373362,-71.118956,1\nS1,42.35639,-71.0624,2\n',
  'feed_info.txt':
    'feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\nMBTA,https://www.mbta.com,EN,20261101,20261231,Test v1\n',
};

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'live-t-map-'));
}

/** Writes the given files into a zip and returns its path. */
export async function writeGtfsZip(files: GtfsFiles, dir?: string): Promise<string> {
  const path = join(dir ?? (await tempDir()), 'gtfs.zip');
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(path));
  return path;
}

/** Returns a copy of the feed with one file removed or replaced. */
export function withFile(files: GtfsFiles, name: string, content: string | null): GtfsFiles {
  const copy = Object.fromEntries(Object.entries(files).filter(([key]) => key !== name));
  if (content !== null) copy[name] = content;
  return copy;
}
