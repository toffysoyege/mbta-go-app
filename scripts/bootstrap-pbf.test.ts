import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  bootstrapNodes,
  bootstrapPbfPath,
  bootstrapWays,
  encodeOsmPbf,
  varint,
  zigzag,
} from './bootstrap-pbf.js';

/** Minimal protobuf reader for the test: field number -> raw values. */
function readMessage(buf: Buffer): Map<number, (number | Buffer)[]> {
  const fields = new Map<number, (number | Buffer)[]>();
  let pos = 0;
  const readVarint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const b = buf[pos++];
      if (b === undefined) throw new Error('truncated varint');
      value += (b & 0x7f) * scale;
      scale *= 128;
      if (b < 0x80) return value;
    }
  };
  while (pos < buf.length) {
    const key = readVarint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    let value: number | Buffer;
    if (wire === 0) value = readVarint();
    else if (wire === 2) {
      const len = readVarint();
      value = buf.subarray(pos, pos + len);
      pos += len;
    } else throw new Error(`unexpected wire type ${wire}`);
    fields.set(field, [...(fields.get(field) ?? []), value]);
  }
  return fields;
}

describe('protobuf primitives', () => {
  it('encodes varints', () => {
    expect(varint(0)).toEqual([0]);
    expect(varint(1)).toEqual([1]);
    expect(varint(300)).toEqual([0xac, 0x02]);
    expect(varint(2 ** 32)).toEqual([0x80, 0x80, 0x80, 0x80, 0x10]);
    expect(() => varint(-1)).toThrow();
  });

  it('zigzag-encodes signed values', () => {
    expect([0, -1, 1, -2, 2].map(zigzag)).toEqual([0, 1, 2, 3, 4]);
    expect(zigzag(-710_624_242)).toBe(1_421_248_483);
  });
});

describe('bootstrap.pbf', () => {
  const pbf = encodeOsmPbf(bootstrapNodes, bootstrapWays);

  it('is committed and matches the generator (run `npx tsx scripts/bootstrap-pbf.ts` to refresh)', () => {
    expect(readFileSync(bootstrapPbfPath).equals(pbf)).toBe(true);
  });

  it('is a header block and a data block, each a zlib blob of the declared size', () => {
    const types: string[] = [];
    let offset = 0;
    while (offset < pbf.length) {
      const headerLength = pbf.readUInt32BE(offset);
      const header = readMessage(pbf.subarray(offset + 4, offset + 4 + headerLength));
      const type = (header.get(1)?.[0] as Buffer).toString('utf8');
      const size = header.get(3)?.[0] as number;
      types.push(type);
      const blobStart = offset + 4 + headerLength;
      const blob = readMessage(pbf.subarray(blobStart, blobStart + size));
      const raw = inflateSync(blob.get(3)?.[0] as Buffer);
      expect(raw.length).toBe(blob.get(2)?.[0]);
      if (type === 'OSMHeader') {
        const features = (readMessage(raw).get(4) ?? []).map((b) => (b as Buffer).toString());
        expect(features).toEqual(['OsmSchema-V0.6', 'DenseNodes']);
      }
      offset = blobStart + size;
    }
    expect(offset).toBe(pbf.length);
    expect(types).toEqual(['OSMHeader', 'OSMData']);
  });
});
