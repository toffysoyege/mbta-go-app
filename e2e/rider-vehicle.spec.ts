// PLAN 5.3c: the rider's vehicle, matched by trip_id. Vehicles are seeded in
// Redis under the e2e: prefix. Skipped when OTP is not running.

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
// Plan at the fixed test time, so the trip has service whatever the hour.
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

const vehicle = (id: string, tripId: string, stopId: string | null, status: string): Vehicle => ({
  vehicleId: id,
  routeId: 'Red',
  tripId,
  stopId,
  label: id,
  directionId: 0,
  currentStatus: status as Vehicle['currentStatus'],
  currentStopSequence: null,
  bearing: null,
  speed: null,
  lon: -71.0624,
  lat: 42.3564,
  updatedAt: new Date().toISOString(),
  receivedAt: new Date().toISOString(),
});

const drawn = (page: Page) =>
  page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: {
          getSource(id: string):
            | {
                serialize(): {
                  data: { features: { properties: { vehicle_id: string; mine: boolean } }[] };
                };
              }
            | undefined;
        };
      }
    ).__liveTMap;
    return (map.getSource('vehicles')?.serialize().data.features ?? []).map((f) => f.properties);
  });

interface Leg {
  transit: boolean;
  trip_id: string | null;
  from: { stop_id: string | null };
}

test('boards from the vehicle on the planned trip_id, shows only that vehicle, and says when it is missing', async ({
  page,
}) => {
  // Another Red Line train, on a different trip, is in view.
  await store.apply({
    type: 'reset',
    vehicles: [vehicle('other', 'e2e-other-trip', null, 'IN_TRANSIT_TO')],
  });
  await page.goto('/');
  // The first load compiles the app and loads the map's lines first: allow 20 s.
  await expect
    .poll(async () => (await drawn(page)).map((v) => v.vehicle_id), { timeout: 20_000 })
    .toEqual(['other']);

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
  const ride = first?.itinerary.legs.find((l) => l.transit);
  if (!ride?.trip_id || !ride.from.stop_id) throw new Error('no ride with a trip and stop');

  await page
    .getByRole('list', { name: 'Trip options' })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .click();
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
  const prompt = page.getByRole('region', { name: 'Trip prompt' });
  const title = prompt.getByTestId('prompt-title');
  if (await prompt.getByRole('button', { name: "I'm here" }).isVisible()) {
    await prompt.getByRole('button', { name: "I'm here" }).click();
  }
  await expect(title).toHaveText(/^Wait for the Red Line/);

  // Following the trip: only the rider's vehicle is drawn, and there is none yet.
  await expect.poll(() => drawn(page)).toEqual([]);
  await expect(page.getByTestId('vehicle-unavailable')).toHaveText('Vehicle position unavailable');

  // A train on the planned trip, still arriving: nothing changes but the map.
  await store.apply({
    type: 'upsert',
    vehicle: vehicle('mine', ride.trip_id, ride.from.stop_id, 'INCOMING_AT'),
  });
  await expect
    .poll(() => drawn(page))
    .toEqual([{ vehicle_id: 'mine', mine: true }].map((v) => expect.objectContaining(v)));
  await expect(page.getByTestId('vehicle-unavailable')).toBeHidden();
  await expect(title).toHaveText(/^Wait for the Red Line/);

  // Stopped at the boarding platform: Boarding asks; it never rides by itself.
  await store.apply({
    type: 'upsert',
    vehicle: vehicle('mine', ride.trip_id, ride.from.stop_id, 'STOPPED_AT'),
  });
  await expect(title).toHaveText(/^Your Red Line train is at .+\. Are you on it\?$/);
  await page.waitForTimeout(1500);
  await expect(title).toHaveText(/Are you on it\?$/);
  await prompt.getByRole('button', { name: "I'm on the train" }).click();
  await expect(title).toHaveText(/^Ride to /);

  // End trip: every vehicle in view again.
  await prompt.getByRole('button', { name: 'End trip' }).click();
  await expect
    .poll(async () => (await drawn(page)).map((v) => v.vehicle_id).sort())
    .toEqual(['mine', 'other']);
});
