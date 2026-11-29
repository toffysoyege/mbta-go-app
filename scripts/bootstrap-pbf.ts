// Writes otp/bootstrap/bootstrap.pbf: two short footpaths, one at Park Street
// and one at Harvard, so OTP 2.10.0 can link the bootstrap GTFS stops to
// streets. OTP 2.10.0 reads OSM only as PBF, and no OSM tool is installed, so
// this is a minimal OSM PBF encoder (DenseNodes and Ways, zlib blobs).
//
// Usage: tsx scripts/bootstrap-pbf.ts   (the output is committed; a test checks it is current)

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

export interface OsmNode {
  id: number;
  lat: number;
  lon: number;
}
export interface OsmWay {
  id: number;
  refs: number[];
  tags: Record<string, string>;
}

export const bootstrapNodes: OsmNode[] = [
  // Park Street, on Tremont Street by the station.
  { id: 1, lat: 42.356, lon: -71.063 },
  { id: 2, lat: 42.35639, lon: -71.0624 },
  { id: 3, lat: 42.3568, lon: -71.0618 },
  // Harvard, on Massachusetts Avenue by the station.
  { id: 11, lat: 42.3729, lon: -71.1195 },
  { id: 12, lat: 42.373362, lon: -71.118956 },
  { id: 13, lat: 42.3738, lon: -71.1184 },
];
export const bootstrapWays: OsmWay[] = [
  { id: 1, refs: [1, 2, 3], tags: { highway: 'footway' } },
  { id: 2, refs: [11, 12, 13], tags: { highway: 'footway' } },
];

// --- protobuf primitives -------------------------------------------------

/** Unsigned varint. Uses arithmetic, so it is exact for any safe integer. */
export function varint(n: number): number[] {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error(`varint needs a non-negative integer: ${n}`);
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n % 0x80) + 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
  return out;
}

/** ZigZag encoding for sint64 fields. */
export function zigzag(n: number): number {
  return n >= 0 ? n * 2 : -n * 2 - 1;
}

const key = (field: number, wireType: 0 | 2) => varint(field * 8 + wireType);
const uintField = (field: number, n: number) => [...key(field, 0), ...varint(n)];
const bytesField = (field: number, bytes: Uint8Array | number[]) => [
  ...key(field, 2),
  ...varint(bytes.length),
  ...bytes,
];
const stringField = (field: number, s: string) => bytesField(field, [...Buffer.from(s, 'utf8')]);
const packed = (field: number, values: number[]) => bytesField(field, values.flatMap(varint));
const deltas = (values: number[]) => values.map((v, i) => v - (i === 0 ? 0 : (values[i - 1] ?? 0)));

// --- OSM PBF ---------------------------------------------------------------

function fileBlock(type: 'OSMHeader' | 'OSMData', message: number[]): Buffer {
  const raw = Buffer.from(message);
  const blob = Buffer.from([...uintField(2, raw.length), ...bytesField(3, deflateSync(raw))]);
  const header = Buffer.from([...stringField(1, type), ...uintField(3, blob.length)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([length, header, blob]);
}

export function encodeOsmPbf(nodes: OsmNode[], ways: OsmWay[]): Buffer {
  const headerBlock = [
    ...stringField(4, 'OsmSchema-V0.6'),
    ...stringField(4, 'DenseNodes'),
    ...stringField(16, 'live-t-map bootstrap'),
  ];

  // String table: index 0 must be the empty string.
  const strings = [''];
  const index = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const wayMessages = ways.map((w) => {
    const tags = Object.entries(w.tags);
    return bytesField(3, [
      ...uintField(1, w.id),
      ...packed(
        2,
        tags.map(([k]) => index(k)),
      ),
      ...packed(
        3,
        tags.map(([, v]) => index(v)),
      ),
      ...packed(8, deltas(w.refs).map(zigzag)),
    ]);
  });

  // Granularity 100 nanodegrees (the default), so units are 1e-7 degrees.
  const lat = nodes.map((n) => Math.round(n.lat * 1e7));
  const lon = nodes.map((n) => Math.round(n.lon * 1e7));
  const dense = [
    ...packed(1, deltas(nodes.map((n) => n.id)).map(zigzag)),
    ...packed(8, deltas(lat).map(zigzag)),
    ...packed(9, deltas(lon).map(zigzag)),
  ];
  const nodeGroup = bytesField(2, bytesField(2, dense));
  const wayGroup = bytesField(2, wayMessages.flat());
  const stringTable = bytesField(
    1,
    strings.flatMap((s) => stringField(1, s)),
  );
  const primitiveBlock = [...stringTable, ...nodeGroup, ...wayGroup];

  return Buffer.concat([fileBlock('OSMHeader', headerBlock), fileBlock('OSMData', primitiveBlock)]);
}

export const bootstrapPbfPath = fileURLToPath(
  new URL('../otp/bootstrap/bootstrap.pbf', import.meta.url),
);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(bootstrapPbfPath, encodeOsmPbf(bootstrapNodes, bootstrapWays));
  console.log(`Wrote ${bootstrapPbfPath}`);
}
