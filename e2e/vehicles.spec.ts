// PLAN 3.7: live vehicles on the map with freshness, and the Live times
// unavailable banner. Vehicles are seeded straight into Redis under the e2e:
// prefix that playwright.config.ts gives the API server.

import { expect, test, type Page } from '@playwright/test';
import { createClient } from 'redis';
import type { Vehicle } from '../workers/src/vehicles/normalize.js';
import { redisUrl, RedisVehicleStore } from '../workers/src/vehicles/redis-store.js';

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const vehicle = (id: string, ageS: number, lon: number, routeId = 'Red'): Vehicle => ({
  vehicleId: id,
  routeId,
  tripId: `e2e-${id}`,
  stopId: null,
  label: id,
  directionId: 0,
  currentStatus: 'IN_TRANSIT_TO',
  currentStopSequence: null,
  bearing: null,
  speed: null,
  lon,
  lat: 42.3564,
  updatedAt: ago(ageS),
  receivedAt: ago(Math.max(0, ageS - 1)),
});

const redis = createClient({ url: redisUrl() });
const store = new RedisVehicleStore(redis, 'e2e:');

test.beforeAll(async () => {
  await redis.connect();
});
test.afterAll(async () => {
  const keys = await redis.keys('e2e:*');
  if (keys.length) await redis.del(keys);
  await redis.quit();
});

interface Drawn {
  vehicle_id: string;
  stale: boolean;
  color: string;
}
const drawn = (page: Page) =>
  page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: {
          getSource(
            id: string,
          ): { serialize(): { data: { features: { properties: Drawn }[] } } } | undefined;
        };
      }
    ).__liveTMap;
    return (map.getSource('vehicles')?.serialize().data.features ?? [])
      .map((f) => f.properties)
      .sort((a, b) => a.vehicle_id.localeCompare(b.vehicle_id));
  });

test('draws live vehicles, fades old ones with Last seen, and hides expired ones', async ({
  page,
}) => {
  // A fresh reset: as_of is the newest received time, a second ago.
  await store.apply({
    type: 'reset',
    vehicles: [
      vehicle('fresh', 5, -71.0624),
      vehicle('old', 150, -71.0585),
      vehicle('gone', 600, -71.06),
      vehicle('bus', 10, -71.065, '1'),
    ],
  });
  await page.goto('/');
  await expect
    .poll(() => drawn(page), { timeout: 15_000 })
    .toEqual([
      {
        vehicle_id: 'bus',
        stale: false,
        color: '#FFC72C',
        route_id: '1',
        route_name: 'Route 1',
        age_s: expect.any(Number),
        mine: false,
        selected: false,
        bus: true,
        bearing: null,
        // A bus car in its line color; no bearing in the feed, so drawn facing east.
        rotate: 0,
        icon: 'veh|#FFC72C|bus|other',
        mine_label: 'Your bus',
        // Its route number, drawn on a pill above the bus.
        route_number: '1',
        silver: false,
      },
      {
        vehicle_id: 'fresh',
        stale: false,
        color: '#DA291C',
        route_id: 'Red',
        route_name: 'Red Line',
        age_s: expect.any(Number),
        mine: false,
        selected: false,
        bus: false,
        bearing: null,
        // A train car in its line color; no bearing in the feed, so drawn facing east.
        rotate: 0,
        icon: 'veh|#DA291C|train|other',
        mine_label: 'Your train',
      },
      {
        vehicle_id: 'old',
        stale: true,
        color: '#DA291C',
        route_id: 'Red',
        route_name: 'Red Line',
        age_s: expect.any(Number),
        mine: false,
        selected: false,
        bus: false,
        bearing: null,
        // A train car in its line color; no bearing in the feed, so drawn facing east.
        rotate: 0,
        icon: 'veh|#DA291C|train|other',
        mine_label: 'Your train',
      },
    ]);
  await expect(page.getByText('Live times unavailable, showing schedules.')).toHaveCount(0);

  // Clicking the faded vehicle says how old its position is.
  const point = await page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: { project(ll: [number, number]): { x: number; y: number } };
      }
    ).__liveTMap;
    return map.project([-71.0585, 42.3564]);
  });
  const box = await page.getByTestId('map').boundingBox();
  await page.mouse.click((box?.x ?? 0) + point.x, (box?.y ?? 0) + point.y);
  // The info panel shows the vehicle and how old its position is.
  const panel = page.getByTestId('info-panel');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Red Line');
  await expect(panel).toContainText('Last seen 2 min ago');

  // A live update moves the vehicle on screen within a second or two.
  await store.apply({ type: 'upsert', vehicle: vehicle('fresh', 0, -71.061) });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __liveTMapLive: { vehicles: Map<string, { lon: number }> } }
          ).__liveTMapLive.vehicles.get('fresh')?.lon,
      ),
    )
    .toBe(-71.061);
});

test('shows Live times unavailable when the feed stops', async ({ page }) => {
  // The worker last received anything 3 minutes ago.
  await store.apply({ type: 'reset', vehicles: [vehicle('fresh', 181, -71.0624)] });
  await page.goto('/');
  await expect(page.getByText('Live times unavailable, showing schedules.')).toBeVisible({
    timeout: 10_000,
  });
  // That vehicle is past 60 s, so it is faded, not shown as current.
  await expect
    .poll(() => drawn(page))
    .toEqual([expect.objectContaining({ vehicle_id: 'fresh', stale: true })]);
  // The feed comes back: the banner goes away with the next heartbeat.
  await store.apply({ type: 'upsert', vehicle: vehicle('fresh', 0, -71.0624) });
  await expect(page.getByText('Live times unavailable, showing schedules.')).toHaveCount(0, {
    timeout: 10_000,
  });
});

// PLAN 6.5 (MVP acceptance): panning loads vehicles for the new area, and
// vehicles far outside the view are not sent.
test('sends only vehicles near the view, and loads the new area after a pan', async ({ page }) => {
  // One train at Park Street, one about 15 km west (outside the first view).
  await store.apply({
    type: 'reset',
    vehicles: [vehicle('near', 1, -71.0624), vehicle('far', 1, -71.25)],
  });
  await page.goto('/');
  await expect.poll(async () => (await drawn(page)).map((v) => v.vehicle_id)).toEqual(['near']);

  await page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: { jumpTo(o: { center: [number, number]; zoom: number }): void };
      }
    ).__liveTMap;
    map.jumpTo({ center: [-71.25, 42.3564], zoom: 14 });
  });
  await expect.poll(async () => (await drawn(page)).map((v) => v.vehicle_id)).toContain('far');
});
