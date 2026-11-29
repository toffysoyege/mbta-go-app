// Frontend refinement (2026-11-28): the Layers menu really changes the map,
// selecting a place highlights it in the list and on the map and opens its
// panel, Directions carries it into the To field, and Clear selection closes
// the panel. Vehicles are seeded in Redis under the e2e: prefix.

import { expect, test, type Page } from '@playwright/test';
import { createClient } from 'redis';
import type { Vehicle } from '../workers/src/vehicles/normalize.js';
import { redisUrl, RedisVehicleStore } from '../workers/src/vehicles/redis-store.js';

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
  getLayoutProperty(layer: string, prop: string): unknown;
  getLayer(id: string): unknown;
  getSource(
    id: string,
  ):
    { serialize(): { data: { features?: { properties: Record<string, unknown> }[] } } } | undefined;
};
const onMap = <T>(page: Page, fn: (map: MapLike) => T) =>
  page.evaluate((src) => {
    const map = (window as unknown as { __liveTMap: MapLike }).__liveTMap;
    return new Function('map', `return (${src})(map)`)(map) as T;
  }, fn.toString());
const drawnIds = (page: Page) =>
  onMap(page, (map) =>
    (map.getSource('vehicles')?.serialize().data.features ?? [])
      .map((f) => String(f.properties['vehicle_id']))
      .sort(),
  );

test('the Layers menu shows and hides map layers, and remembers the choice', async ({ page }) => {
  // Start from the defaults once; the reload below must keep the choice.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('layersReset')) {
      localStorage.removeItem('mapLayers');
      sessionStorage.setItem('layersReset', '1');
    }
  });
  await store.apply({
    type: 'reset',
    vehicles: [vehicle('train', 'Red', -71.0624), vehicle('bus', '1', -71.064)],
  });
  await page.goto('/');
  await expect.poll(() => drawnIds(page), { timeout: 15_000 }).toEqual(['bus', 'train']);
  await expect.poll(() => onMap(page, (map) => map.getLayer('stations') !== undefined)).toBe(true);

  await page.getByRole('button', { name: 'Layers' }).click();
  const menu = page.getByRole('group', { name: 'Map layers' });
  await expect(menu.getByRole('switch')).toHaveCount(6);
  // No parking data exists, so Parking cannot be turned on.
  await expect(menu.getByRole('switch').nth(4)).toBeDisabled();
  await expect(menu).toContainText('No parking data yet');

  await menu.getByText('Stations', { exact: true }).click();
  await expect
    .poll(() => onMap(page, (map) => map.getLayoutProperty('stations', 'visibility')))
    .toBe('none');
  await menu.getByText('Buses', { exact: true }).click();
  await expect.poll(() => drawnIds(page)).toEqual(['train']);

  // Remembered after a reload.
  await page.reload();
  await expect.poll(() => drawnIds(page), { timeout: 15_000 }).toEqual(['train']);
  await expect
    .poll(() => onMap(page, (map) => map.getLayoutProperty('stations', 'visibility')))
    .toBe('none');
});

test('selecting a place highlights it, and Directions carries it into the To field', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('mapLayers'));
  await page.goto('/');
  const row = page.getByRole('list', { name: 'Places' }).getByRole('listitem').nth(1);
  const name = (await row.locator('span span').first().textContent()) ?? '';
  await row.getByRole('button').click();

  // Highlighted in the list, ringed on the map, and shown in the panel.
  await expect(row.getByRole('button')).toHaveAttribute('aria-current', 'true');
  const panel = page.getByTestId('info-panel');
  await expect(panel.getByRole('heading', { name })).toBeVisible();
  await expect
    .poll(() => onMap(page, (map) => map.getSource('selection')?.serialize().data.features?.length))
    .toBe(1);

  // Directions: the place becomes the destination, and the rider picks the start.
  await panel.getByRole('button', { name: 'Directions' }).click();
  await expect(page.getByRole('tab', { name: 'Directions' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('To', { exact: true })).toHaveValue(name);
  await expect(page.getByLabel('From', { exact: true })).toHaveValue('');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Steps' })).toBeVisible();
});

test('Clear selection closes the panel and removes the ring', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('list', { name: 'Places' }).getByRole('button').first().click();
  await expect(page.getByTestId('info-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.getByTestId('info-panel')).toHaveCount(0);
  await expect
    .poll(() => onMap(page, (map) => map.getSource('selection')?.serialize().data.features?.length))
    .toBe(0);
});

test.describe('with location shared', () => {
  test.use({
    permissions: ['geolocation'],
    geolocation: { latitude: 42.3601, longitude: -71.0942, accuracy: 20 },
  });

  test('Use my location can be updated and reset back to Park Street', async ({ page }) => {
    await page.goto('/');
    const origin = page.getByTestId('distance-origin');
    await expect(origin).toHaveText('Sorted by distance from Park Street', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Use my location' }).first().click();
    await expect(page.getByTestId('location-shared')).toContainText('Using your location');
    await expect(origin).toHaveText('Sorted by distance from your location');
    await expect
      .poll(() =>
        onMap(page, (map) => map.getSource('my-location')?.serialize().data.features?.length),
      )
      .toBe(1);
    // Update asks again; Reset forgets the location and the dot.
    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByTestId('location-shared')).toBeVisible();
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(origin).toHaveText('Sorted by distance from Park Street');
    await expect(page.getByRole('button', { name: 'Use my location' }).first()).toBeVisible();
    await expect
      .poll(() =>
        onMap(page, (map) => map.getSource('my-location')?.serialize().data.features?.length),
      )
      .toBe(0);
  });
});
