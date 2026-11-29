// PLAN 6.7 and the map's focus mode: while a trip option is open, the map shows
// only that option's routes' vehicles, the rest of the network fades, and the
// ride gets its casing and stop markers; Clear route brings everything back.
// After Start, only the rider's vehicle shows (e2e/rider-vehicle.spec.ts).
// Vehicles are seeded in Redis under the e2e: prefix. Skipped without OTP.

import { expect, test, type Page } from '@playwright/test';
import { createClient } from 'redis';
import type { Vehicle } from '../workers/src/vehicles/normalize.js';
import { redisUrl, RedisVehicleStore } from '../workers/src/vehicles/redis-store.js';
import { pinDeparture } from './fixed-departure.js';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');
test.beforeEach(async ({ page }) => {
  await pinDeparture(page);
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

const vehicle = (id: string, routeId: string, lon: number): Vehicle => ({
  vehicleId: id,
  routeId,
  tripId: `e2e-${id}`,
  stopId: null,
  label: id,
  directionId: 0,
  currentStatus: 'IN_TRANSIT_TO',
  currentStopSequence: null,
  bearing: 90,
  speed: null,
  lon,
  lat: 42.3564,
  updatedAt: new Date().toISOString(),
  receivedAt: new Date().toISOString(),
});

type MapLike = {
  getSource(
    id: string,
  ): { serialize(): { data: { features: { properties: Record<string, unknown> }[] } } } | undefined;
  getPaintProperty(layer: string, prop: string): unknown;
};

const drawnRoutes = (page: Page) =>
  page.evaluate(() => {
    const map = (window as unknown as { __liveTMap: MapLike }).__liveTMap;
    return (map.getSource('vehicles')?.serialize().data.features ?? [])
      .map((f) => `${String(f.properties['vehicle_id'])}:${String(f.properties['route_id'])}`)
      .sort();
  });

const railOpacity = (page: Page) =>
  page.evaluate(() => {
    const map = (window as unknown as { __liveTMap: MapLike }).__liveTMap;
    return map.getPaintProperty('rail-lines', 'line-opacity') ?? 1;
  });

const stopMarkers = (page: Page) =>
  page.evaluate(() => {
    const map = (window as unknown as { __liveTMap: MapLike }).__liveTMap;
    return map.getSource('trip-route-stops')?.serialize().data.features.length ?? -1;
  });

interface Leg {
  transit: boolean;
  route_id: string | null;
}

test("an open option shows only its routes' vehicles and fades the network", async ({ page }) => {
  // A Red Line train, an Orange Line train, and a route 1 bus near Park Street.
  await store.apply({
    type: 'reset',
    vehicles: [
      vehicle('red', 'Red', -71.0624),
      vehicle('orange', 'Orange', -71.0605),
      vehicle('bus', '1', -71.064),
    ],
  });
  await page.goto('/');
  const everyone = ['bus:1', 'orange:Orange', 'red:Red'];
  await expect.poll(() => drawnRoutes(page), { timeout: 15_000 }).toEqual(everyone);
  expect(await railOpacity(page)).toBe(1);

  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill('park st');
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: /^Park Street/ })
    .first()
    .click();
  const planned = page.waitForResponse((r) => r.url().endsWith('/api/plan'));
  await page.getByLabel('To', { exact: true }).fill('harvard');
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: /^Harvard\s*Station/ })
    .click();
  const plan = (await (await planned).json()) as {
    options: { itinerary: { itinerary_id: string; legs: Leg[] } }[];
    orders: { fastest: string[] };
  };
  const first = plan.options.find((o) => o.itinerary.itinerary_id === plan.orders.fastest[0]);
  const routes = new Set(
    first?.itinerary.legs.flatMap((l) => (l.transit && l.route_id ? [l.route_id] : [])),
  );
  expect(routes.has('Red')).toBe(true);

  await page
    .getByRole('list', { name: 'Trip options' })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .click();
  await expect(page.getByRole('list', { name: 'Route details' })).toBeVisible();

  // Only the option's own routes' vehicles; the Orange train and the bus are gone.
  await expect
    .poll(() => drawnRoutes(page))
    .toEqual(everyone.filter((v) => routes.has(v.split(':')[1] ?? '')));
  // The network fades behind the trip, and each ride's two stops are marked.
  await expect.poll(() => railOpacity(page)).toBeLessThanOrEqual(0.3);
  expect(await stopMarkers(page)).toBe(
    2 * (first?.itinerary.legs.filter((l) => l.transit).length ?? 0),
  );

  // Clear route: every vehicle in view again, and the network at full strength.
  await page.getByRole('button', { name: 'Clear route' }).click();
  await expect.poll(() => drawnRoutes(page)).toEqual(everyone);
  await expect.poll(() => railOpacity(page)).toBe(1);
  expect(await stopMarkers(page)).toBe(0);
});
