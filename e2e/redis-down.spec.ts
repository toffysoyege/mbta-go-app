// PLAN 6.1c: with Redis down on the server, the map polls the PostgreSQL copy
// and says "Live map updates delayed"; when Redis is back it re-subscribes for
// a fresh snapshot. The live socket is mocked (page.routeWebSocket) to say
// the store is down; the fallback comes from the real API and database. One
// test row is added to vehicles_current and removed afterwards.

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { dbSettings } from '../db/connection.js';

const ID = 'e2e-redis-down-1';
const db = new pg.Pool({ ...dbSettings(), max: 1 });

test.beforeAll(async () => {
  await db.query(
    `INSERT INTO vehicles_current (vehicle_id, route_id, trip_id, stop_id, vehicle_label,
       vehicle_direction_id, vehicle_current_status, vehicle_current_stop_sequence,
       vehicle_bearing, vehicle_speed, vehicle_geom, vehicle_updated_at, vehicle_received_at)
     VALUES ($1, 'Red', 'e2e-trip', NULL, 'e2e', 0, 'IN_TRANSIT_TO', NULL, NULL, NULL,
       ST_SetSRID(ST_MakePoint(-71.0624, 42.3564), 4326)::geography, now(), now())
     ON CONFLICT (vehicle_id) DO UPDATE SET vehicle_updated_at = now(), vehicle_received_at = now()`,
    [ID],
  );
});
test.afterAll(async () => {
  await db.query('DELETE FROM vehicles_current WHERE vehicle_id = $1', [ID]);
  await db.end();
});

const drawnIds = (page: Page) =>
  page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: {
          getSource(
            id: string,
          ):
            | { serialize(): { data: { features: { properties: { vehicle_id: string } }[] } } }
            | undefined;
        };
      }
    ).__liveTMap;
    return (map.getSource('vehicles')?.serialize().data.features ?? []).map(
      (f) => f.properties.vehicle_id,
    );
  });

test('falls back to PostgreSQL every 15 s with the delayed banner, and recovers with a fresh snapshot', async ({
  page,
}) => {
  let store: 'ok' | 'down' = 'ok';
  let subscribes = 0;
  const polls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/vehicles?')) polls.push(r.url());
  });
  await page.routeWebSocket('**/api/live', (ws) => {
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as { type: string };
      if (msg.type !== 'subscribe') return;
      subscribes++;
      if (store === 'ok') {
        ws.send(
          JSON.stringify({ type: 'snapshot', as_of: new Date().toISOString(), vehicles: [] }),
        );
      } else {
        ws.send(JSON.stringify({ type: 'error', error: 'live data unavailable' }));
      }
    });
    const beat = setInterval(() => {
      const now = new Date().toISOString();
      ws.send(
        JSON.stringify({ type: 'heartbeat', at: now, as_of: store === 'ok' ? now : null, store }),
      );
    }, 500);
    ws.onClose(() => clearInterval(beat));
  });

  await page.goto('/');
  const delayed = page.getByText('Live map updates delayed');
  await expect.poll(() => subscribes).toBeGreaterThan(0);
  await expect(delayed).toHaveCount(0);
  expect(await drawnIds(page)).not.toContain(ID);

  // Redis goes down on the server.
  store = 'down';
  await expect(delayed).toBeVisible();
  await expect.poll(() => drawnIds(page), { timeout: 15_000 }).toContain(ID);
  await expect(page.getByText('Live times unavailable, showing schedules.')).toHaveCount(0);
  // It keeps polling every 15 s.
  const first = polls.length;
  await expect.poll(() => polls.length, { timeout: 20_000 }).toBeGreaterThan(first);

  // Redis is back: the banner goes, the client asks for a fresh snapshot, and
  // the map shows the socket's vehicles again (none here).
  const before = subscribes;
  store = 'ok';
  await expect(delayed).toHaveCount(0);
  await expect.poll(() => subscribes).toBeGreaterThan(before);
  await expect.poll(() => drawnIds(page)).not.toContain(ID);
});
