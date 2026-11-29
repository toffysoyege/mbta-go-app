// PLAN 6.1d-3 and 6.1e: where our API's answers came from. The API sends
// x-data-source: memory (its in-memory copy, PostgreSQL down with the API
// running) or none (no copy, PostgreSQL down since the API started). Each API
// path keeps its latest answer's source. The map shows "Search is limited to
// addresses and map pins. Fares unavailable" while any path says none, else
// "Some information may be out of date" while any says memory. A fresh answer
// from the database for that path clears it.

import { useSyncExternalStore } from 'react';
import {
  DATA_SOURCE_HEADER,
  LIMITED_MESSAGE,
  OUT_OF_DATE_MESSAGE,
  type DataSource,
} from '../../shared/data-source';

export { LIMITED_MESSAGE, OUT_OF_DATE_MESSAGE };

const byPath = new Map<string, 'memory' | 'none'>();
const listeners = new Set<() => void>();
let snapshot: DataSource = 'db';

function emit() {
  const all = [...byPath.values()];
  const next: DataSource = all.includes('none') ? 'none' : all.length > 0 ? 'memory' : 'db';
  if (next === snapshot) return;
  snapshot = next;
  for (const l of listeners) l();
}

/** The path without its query, so /api/places?q=a and ?q=b count as one. */
function key(url: string): string {
  return new URL(url, 'http://local').pathname.replace(/^\/api\/places\/.+$/, '/api/places/:id');
}

/** Records where an API answer came from. */
export function noteDataSource(url: string, res: Pick<Response, 'ok' | 'headers'>): void {
  const source = res.headers.get(DATA_SOURCE_HEADER);
  const k = key(url);
  if (source === 'none') {
    byPath.set(k, 'none'); // a 503: no data at all
  } else if (res.ok) {
    if (source === 'memory') byPath.set(k, 'memory');
    else byPath.delete(k);
  } else {
    return; // any other error says nothing about the data's age
  }
  emit();
}

/** PLAN 6.2: /api/health's view of PostgreSQL counts like one more path. */
export function noteHealthDataSource(source: DataSource): void {
  if (source === 'db') byPath.delete('health');
  else byPath.set('health', source);
  emit();
}

export function currentDataSource(): DataSource {
  return snapshot;
}

/** Kept for callers that only care about "out of date". */
export function isOutOfDate(): boolean {
  return snapshot !== 'db';
}

export function subscribeDataSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** db, memory, or none: the worst source among the latest answers. */
export function useDataSource(): DataSource {
  return useSyncExternalStore(subscribeDataSource, currentDataSource);
}

/** For tests. */
export function resetDataSource(): void {
  byPath.clear();
  emit();
}
