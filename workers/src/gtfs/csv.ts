// Streams rows from a CSV file inside a GTFS zip.

import { parse } from 'csv-parse';
import type { GtfsZip } from './zip.js';

export type CsvRow = Record<string, string>;

export async function* readCsv(zip: GtfsZip, name: string): AsyncGenerator<CsvRow> {
  const stream = await zip.open(name);
  const parser = stream.pipe(
    parse({
      columns: true,
      bom: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    }),
  );
  for await (const row of parser as AsyncIterable<CsvRow>) yield row;
}

/** Empty or missing values become null, never "" or 0. */
export function text(row: CsvRow, key: string): string | null {
  const v = row[key];
  return v === undefined || v === '' ? null : v;
}

export function requiredText(row: CsvRow, key: string, file: string): string {
  const v = text(row, key);
  if (v === null) throw new Error(`${file}: a row has an empty ${key}`);
  return v;
}

export function int(row: CsvRow, key: string, file: string): number | null {
  const v = text(row, key);
  if (v === null) return null;
  if (!/^-?\d+$/.test(v)) throw new Error(`${file}: ${key} is not an integer: ${v}`);
  return Number(v);
}

export function requiredInt(row: CsvRow, key: string, file: string): number {
  const v = int(row, key, file);
  if (v === null) throw new Error(`${file}: empty ${key}`);
  return v;
}

export function coordinate(row: CsvRow, key: string, file: string): number | null {
  const v = text(row, key);
  if (v === null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${file}: ${key} is not a number: ${v}`);
  return n;
}
