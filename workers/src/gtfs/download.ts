// Downloads public data files (MBTA GTFS, the OSM extract). Writes to a
// temporary file first, so a failed download never replaces a good file.

import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

export const MBTA_GTFS_URL = 'https://cdn.mbta.com/MBTA_GTFS.zip';

export interface DownloadResult {
  path: string;
  bytes: number;
  /** The server's Last-Modified header, or null if it sent none. */
  sourceLastModified: string | null;
  /** When we finished receiving the file. */
  receivedAt: string;
}

export async function downloadFile(
  dest: string,
  url: string,
  fetchFn: typeof fetch = fetch,
  label = 'Download',
): Promise<DownloadResult> {
  const response = await fetchFn(url);
  if (!response.ok || response.body === null) {
    throw new Error(`${label} failed: HTTP ${response.status}`);
  }
  await mkdir(dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  try {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
      createWriteStream(tmp),
    );
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return {
    path: dest,
    bytes: (await stat(dest)).size,
    sourceLastModified: response.headers.get('last-modified'),
    receivedAt: new Date().toISOString(),
  };
}

export function downloadGtfs(
  dest: string,
  url: string = MBTA_GTFS_URL,
  fetchFn: typeof fetch = fetch,
): Promise<DownloadResult> {
  return downloadFile(dest, url, fetchFn, 'GTFS download');
}
