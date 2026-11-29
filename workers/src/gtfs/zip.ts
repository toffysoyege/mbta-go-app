// Small promise wrapper around yauzl for reading GTFS zip files.

import type { Readable } from 'node:stream';
import yauzl from 'yauzl';

export interface GtfsZip {
  /** File names in the zip, as stored (GTFS files sit at the root). */
  names: string[];
  /** Opens one file as a stream. Throws if the file is missing. */
  open(name: string): Promise<Readable>;
  close(): void;
}

/** Opens a zip and reads its central directory. Rejects if the file is not a valid zip. */
export function openZip(path: string): Promise<GtfsZip> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) {
        reject(err);
        return;
      }
      const entries = new Map<string, yauzl.Entry>();
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!entry.fileName.endsWith('/')) entries.set(entry.fileName, entry);
        zip.readEntry();
      });
      zip.on('error', reject);
      zip.on('end', () => {
        resolve({
          names: [...entries.keys()],
          open: (name) =>
            new Promise((res, rej) => {
              const entry = entries.get(name);
              if (entry === undefined) {
                rej(new Error(`${name} is not in the zip`));
                return;
              }
              zip.openReadStream(entry, (e, stream) => (e ? rej(e) : res(stream)));
            }),
          close: () => zip.close(),
        });
      });
      zip.readEntry();
    });
  });
}

/** Byte-order mark some CSV exporters put at the start of a file. */
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

/** Reads the first line of a file in the zip and splits it into column names. */
export async function readHeader(zip: GtfsZip, name: string): Promise<string[]> {
  const stream = await zip.open(name);
  let text = '';
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    text += chunk.toString('utf8');
    if (text.includes('\n')) break;
  }
  stream.destroy();
  const line = (text.split(/\r?\n/)[0] ?? '').replace(BOM, '');
  return line.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
}
