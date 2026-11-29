// MBTA V3 alerts poller (PLAN 3.8, SPEC 12): every 60 s with If-Modified-Since.
// A 304 changes nothing (and does not count against the key). A 200 replaces
// the alerts table in one transaction: the endpoint returns every current
// alert, so alerts missing from it have ended. A failure keeps what we had.

import type { ClientBase } from 'pg';

export const ALERTS_INTERVAL_MS = 60_000;
export const V3_BASE = 'https://api-v3.mbta.com';

export function alertsUrl(base: string = V3_BASE): string {
  // Alerts for light rail, subway, and bus, the MVP's modes.
  return `${base}/alerts?filter[route_type]=0,1,3`;
}

export interface Alert {
  alertId: string;
  effect: string | null;
  cause: string | null;
  severity: number | null;
  lifecycle: string | null;
  activePeriods: { start: string | null; end: string | null }[];
  informedEntities: Record<string, string | number>[];
  header: string | null;
  description: string | null;
  url: string | null;
  updatedAt: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const iso = (v: unknown): string | null => {
  const s = str(v);
  return s !== null && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

/** V3 alert resource (JSON:API) to our record. Unknown fields stay null. */
export function normalizeAlert(r: {
  id?: unknown;
  attributes?: Record<string, unknown>;
}): Alert | null {
  const id = str(r.id);
  if (id === null) return null;
  const a = r.attributes ?? {};
  const periods = Array.isArray(a['active_period']) ? (a['active_period'] as unknown[]) : [];
  const entities = Array.isArray(a['informed_entity']) ? (a['informed_entity'] as unknown[]) : [];
  return {
    alertId: id,
    effect: str(a['effect']),
    cause: str(a['cause']),
    severity: typeof a['severity'] === 'number' ? a['severity'] : null,
    lifecycle: str(a['lifecycle']),
    activePeriods: periods.map((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      return { start: iso(o['start']), end: iso(o['end']) };
    }),
    // Keep only the plain keys we filter on (route, stop, trip, route_type, ...).
    informedEntities: entities.map((e) =>
      Object.fromEntries(
        Object.entries((e ?? {}) as Record<string, unknown>).filter(
          (kv): kv is [string, string | number] =>
            typeof kv[1] === 'string' || typeof kv[1] === 'number',
        ),
      ),
    ),
    header: str(a['header']),
    description: str(a['description']),
    url: str(a['url']),
    updatedAt: iso(a['updated_at']),
  };
}

export type PollResult =
  | { status: 'ok'; alerts: Alert[]; lastModified: string | null }
  | { status: 'not_modified' }
  | { status: 'error'; reason: string };

export async function pollAlerts(opts: {
  url: string;
  apiKey?: string | undefined;
  lastModified: string | null;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<PollResult> {
  const headers: Record<string, string> = { accept: 'application/vnd.api+json' };
  if (opts.apiKey) headers['x-api-key'] = opts.apiKey;
  if (opts.lastModified) headers['if-modified-since'] = opts.lastModified;
  let res: Response;
  try {
    res = await (opts.fetchFn ?? fetch)(opts.url, {
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch (err) {
    return { status: 'error', reason: err instanceof Error ? err.message : String(err) };
  }
  if (res.status === 304) return { status: 'not_modified' };
  if (!res.ok) return { status: 'error', reason: `V3 alerts answered HTTP ${res.status}` };
  let body: { data?: unknown };
  try {
    body = (await res.json()) as { data?: unknown };
  } catch {
    return { status: 'error', reason: 'V3 alerts sent invalid JSON' };
  }
  if (!Array.isArray(body.data)) return { status: 'error', reason: 'V3 alerts sent no data' };
  const alerts = (body.data as { id?: unknown; attributes?: Record<string, unknown> }[])
    .map(normalizeAlert)
    .filter((a): a is Alert => a !== null);
  return { status: 'ok', alerts, lastModified: res.headers.get('last-modified') };
}

/** Replaces the alerts table with this full set, in one transaction. */
export async function replaceAlerts(
  client: ClientBase,
  alerts: Alert[],
  receivedAt: Date,
): Promise<{ upserted: number; removed: number }> {
  try {
    await client.query('BEGIN');
    const res = await client.query(
      `INSERT INTO alerts (alert_id, alert_effect, alert_cause, alert_severity, alert_lifecycle,
         alert_active_periods, alert_informed_entities, alert_header, alert_description,
         alert_url, alert_updated_at, alert_received_at)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::smallint[], $5::text[],
                            $6::jsonb[], $7::jsonb[], $8::text[], $9::text[], $10::text[],
                            $11::timestamptz[], $12::timestamptz[])
       ON CONFLICT (alert_id) DO UPDATE SET
         alert_effect = excluded.alert_effect, alert_cause = excluded.alert_cause,
         alert_severity = excluded.alert_severity, alert_lifecycle = excluded.alert_lifecycle,
         alert_active_periods = excluded.alert_active_periods,
         alert_informed_entities = excluded.alert_informed_entities,
         alert_header = excluded.alert_header, alert_description = excluded.alert_description,
         alert_url = excluded.alert_url, alert_updated_at = excluded.alert_updated_at,
         alert_received_at = excluded.alert_received_at`,
      [
        alerts.map((a) => a.alertId),
        alerts.map((a) => a.effect),
        alerts.map((a) => a.cause),
        alerts.map((a) => a.severity),
        alerts.map((a) => a.lifecycle),
        alerts.map((a) => JSON.stringify(a.activePeriods)),
        alerts.map((a) => JSON.stringify(a.informedEntities)),
        alerts.map((a) => a.header),
        alerts.map((a) => a.description),
        alerts.map((a) => a.url),
        alerts.map((a) => a.updatedAt),
        alerts.map(() => receivedAt.toISOString()),
      ],
    );
    const removed = await client.query(
      `DELETE FROM alerts WHERE NOT (alert_id = ANY($1::text[]))`,
      [alerts.map((a) => a.alertId)],
    );
    await client.query('COMMIT');
    return { upserted: res.rowCount ?? 0, removed: removed.rowCount ?? 0 };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}
