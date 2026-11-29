import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import { alertsUrl, normalizeAlert, pollAlerts, replaceAlerts, type Alert } from './alerts.js';

const v3Alert = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'alert',
  id,
  attributes: {
    effect: 'SHUTTLE',
    cause: 'MAINTENANCE',
    severity: 7,
    lifecycle: 'NEW',
    header: 'Shuttle buses replace Red Line service between JFK/UMass and Ashmont',
    description: null,
    url: 'https://www.mbta.com/alerts',
    updated_at: '2026-11-27T05:00:00-05:00',
    active_period: [{ start: '2026-11-28T03:00:00-05:00', end: null }],
    informed_entity: [
      { route: 'Red', route_type: 1, stop: 'place-asmnl', activities: ['BOARD', 'EXIT'] },
    ],
    ...over,
  },
});

describe('normalizeAlert', () => {
  it('keeps the fields we filter on and leaves unknowns null', () => {
    expect(normalizeAlert(v3Alert('a1'))).toEqual({
      alertId: 'a1',
      effect: 'SHUTTLE',
      cause: 'MAINTENANCE',
      severity: 7,
      lifecycle: 'NEW',
      activePeriods: [{ start: '2026-11-28T08:00:00.000Z', end: null }],
      informedEntities: [{ route: 'Red', route_type: 1, stop: 'place-asmnl' }],
      header: 'Shuttle buses replace Red Line service between JFK/UMass and Ashmont',
      description: null,
      url: 'https://www.mbta.com/alerts',
      updatedAt: '2026-11-27T10:00:00.000Z',
    });
    expect(normalizeAlert({ attributes: {} })).toBeNull();
    expect(normalizeAlert({ id: 'x' })?.severity).toBeNull();
  });
});

describe('pollAlerts', () => {
  it('asks for the MVP modes and sends If-Modified-Since and the key', async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string> };
      return new Response(JSON.stringify({ data: [v3Alert('a1')] }), {
        headers: { 'last-modified': 'Fri, 27 Nov 2026 12:00:00 GMT' },
      });
    }) as unknown as typeof fetch;
    const r = await pollAlerts({
      url: alertsUrl('http://v3'),
      apiKey: 'k',
      lastModified: 'Fri, 27 Nov 2026 11:59:00 GMT',
      fetchFn,
    });
    expect(seen).toEqual({
      url: 'http://v3/alerts?filter[route_type]=0,1,3',
      headers: {
        accept: 'application/vnd.api+json',
        'x-api-key': 'k',
        'if-modified-since': 'Fri, 27 Nov 2026 11:59:00 GMT',
      },
    });
    expect(r.status === 'ok' && r.lastModified).toBe('Fri, 27 Nov 2026 12:00:00 GMT');
    expect(r.status === 'ok' && r.alerts.map((a) => a.alertId)).toEqual(['a1']);
  });

  it('reports 304 as not modified, and failures as errors', async () => {
    const answer = (status: number, body = '') =>
      (async () => new Response(body || null, { status })) as unknown as typeof fetch;
    expect(await pollAlerts({ url: 'u', lastModified: 'x', fetchFn: answer(304) })).toEqual({
      status: 'not_modified',
    });
    expect(await pollAlerts({ url: 'u', lastModified: null, fetchFn: answer(429) })).toEqual({
      status: 'error',
      reason: 'V3 alerts answered HTTP 429',
    });
    expect(await pollAlerts({ url: 'u', lastModified: null, fetchFn: answer(200, '{') })).toEqual({
      status: 'error',
      reason: 'V3 alerts sent invalid JSON',
    });
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await pollAlerts({ url: 'u', lastModified: null, fetchFn: down })).toEqual({
      status: 'error',
      reason: 'fetch failed',
    });
  });
});

describe('replaceAlerts', () => {
  let db: TestDatabase;
  const alert = (id: string, over: Record<string, unknown> = {}) =>
    normalizeAlert(v3Alert(id, over)) as Alert;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('stores the full set and finds alerts by route', async () => {
    const at = new Date('2026-11-27T12:00:05Z');
    expect(
      await replaceAlerts(
        db.client,
        [alert('a1'), alert('a2', { informed_entity: [{ route: '1' }] })],
        at,
      ),
    ).toEqual({
      upserted: 2,
      removed: 0,
    });
    const red = await db.client.query(
      `SELECT alert_id, alert_severity, alert_received_at FROM alerts
        WHERE alert_informed_entities @> '[{"route": "Red"}]'`,
    );
    expect(red.rows).toEqual([{ alert_id: 'a1', alert_severity: 7, alert_received_at: at }]);
  });

  it('updates alerts that changed and removes ones that ended', async () => {
    const r = await replaceAlerts(
      db.client,
      [alert('a1', { lifecycle: 'ONGOING' })],
      new Date('2026-11-27T12:01:05Z'),
    );
    expect(r).toEqual({ upserted: 1, removed: 1 });
    const rows = await db.client.query(`SELECT alert_id, alert_lifecycle FROM alerts`);
    expect(rows.rows).toEqual([{ alert_id: 'a1', alert_lifecycle: 'ONGOING' }]);
  });

  it('keeps the previous alerts when a write fails', async () => {
    const bad = { ...alert('a3'), updatedAt: 'not a time' };
    await expect(replaceAlerts(db.client, [bad], new Date())).rejects.toThrow();
    const rows = await db.client.query(`SELECT alert_id FROM alerts`);
    expect(rows.rows).toEqual([{ alert_id: 'a1' }]);
  });
});
