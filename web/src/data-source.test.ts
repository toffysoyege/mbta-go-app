import { afterEach, describe, expect, it } from 'vitest';
import {
  currentDataSource,
  isOutOfDate,
  noteDataSource,
  resetDataSource,
  subscribeDataSource,
} from './data-source';

const answer = (source: string | null, ok = true) => ({
  ok,
  headers: new Headers(source ? { 'x-data-source': source } : {}),
});

describe('data source tracking (6.1d-3, 6.1e)', () => {
  afterEach(() => resetDataSource());

  it('is out of date while a path last answered from memory, until it answers from the database', () => {
    expect(isOutOfDate()).toBe(false);
    noteDataSource('/api/places?q=harv', answer('memory'));
    expect(currentDataSource()).toBe('memory');
    noteDataSource('/api/map/lines', answer(null));
    expect(isOutOfDate()).toBe(true); // another path does not clear it
    noteDataSource('/api/places?q=common', answer(null));
    expect(currentDataSource()).toBe('db'); // same path, any query
  });

  it('treats every place page as one path', () => {
    noteDataSource('/api/places/osm-node-1', answer('memory'));
    noteDataSource('/api/places/osm-node-2', answer(null));
    expect(isOutOfDate()).toBe(false);
  });

  it('ignores plain errors, which say nothing about the age of data', () => {
    noteDataSource('/api/map/lines', answer('memory'));
    noteDataSource('/api/map/lines', answer(null, false));
    expect(currentDataSource()).toBe('memory');
  });

  it('says none for a 503 with no data at all, which outranks memory', () => {
    noteDataSource('/api/map/lines', answer('memory'));
    noteDataSource('/api/places?q=harv', answer('none', false));
    expect(currentDataSource()).toBe('none');
    noteDataSource('/api/places?q=harv', answer(null));
    expect(currentDataSource()).toBe('memory');
  });

  it('tells listeners only when the answer changes', () => {
    let calls = 0;
    const off = subscribeDataSource(() => calls++);
    noteDataSource('/api/plan', answer('memory'));
    noteDataSource('/api/plan', answer('memory'));
    noteDataSource('/api/plan', answer(null));
    off();
    expect(calls).toBe(2);
  });
});
