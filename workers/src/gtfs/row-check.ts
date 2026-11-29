// Previous-import row-count check (PLAN item 1.9). Before staging is swapped
// in, each table's staged row count is compared with the active import. A
// table that comes in empty, or drops by more than MAX_ROW_DROP, fails the
// import and the previous version stays active. The first import, with no
// previous version, always passes.

import type { RowCounts, StagedTable } from './staging.js';

/** Largest allowed drop per table, as a fraction of the previous count. */
export const MAX_ROW_DROP = 0.2;

export function rowCountProblems(
  previous: RowCounts | null,
  next: RowCounts,
  maxDrop: number = MAX_ROW_DROP,
): string[] {
  if (previous === null) return [];
  const problems: string[] = [];
  for (const table of Object.keys(next) as StagedTable[]) {
    const before = previous[table];
    const after = next[table];
    if (after === 0) {
      problems.push(`${table} is empty (the active import has ${before})`);
    } else if (before > 0 && (before - after) / before > maxDrop) {
      const pct = Math.round(((before - after) / before) * 100);
      problems.push(`${table} dropped ${pct}% from ${before} to ${after}`);
    }
  }
  return problems;
}
