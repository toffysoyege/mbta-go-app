// PLAN 5.4c: rerouting in the interface, on the real OTP graph and the dev
// database's schedule. Vehicles are seeded in Redis under the e2e: prefix.
// Skipped when OTP is not running.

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

interface Leg {
  transit: boolean;
  trip_id: string | null;
  route_id: string | null;
  from: { stop_id: string | null; lon: number; lat: number };
  to: { stop_id: string | null };
}
interface Plan {
  options: { itinerary: { itinerary_id: string; legs: Leg[] } }[];
  orders: { fastest: string[] };
}
interface PlanBody {
  from: { lon: number; lat: number };
  depart_at?: string;
}

const TAPS = /^(I'm here|I'm on the train|I'm on the bus|I got off)$/;

/** Plans From to To with suggestions and returns the plan the API answered. */
async function plan(page: Page, from: [string, RegExp], to: [string, RegExp]): Promise<Plan> {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill(from[0]);
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: from[1] })
    .first()
    .click();
  const answer = page.waitForResponse((r) => r.url().endsWith('/api/plan'));
  await page.getByLabel('To', { exact: true }).fill(to[0]);
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: to[1] })
    .first()
    .click();
  return (await (await answer).json()) as Plan;
}

const cardOrder = (p: Plan) =>
  p.orders.fastest
    .slice(0, 5)
    .map((id) => p.options.find((o) => o.itinerary.itinerary_id === id)?.itinerary)
    .filter((i): i is Plan['options'][number]['itinerary'] => i !== undefined);

async function start(page: Page, cardIndex: number) {
  await page
    .getByRole('list', { name: 'Trip options' })
    .getByRole('listitem')
    .nth(cardIndex)
    .getByRole('button')
    .click();
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
}

const prompt = (page: Page) => page.getByRole('region', { name: 'Trip prompt' });
const title = (page: Page) => prompt(page).getByTestId('prompt-title');

/** Taps the state's main button until the title matches. */
async function tapUntil(page: Page, want: RegExp) {
  for (let i = 0; i < 10 && !want.test((await title(page).textContent()) ?? ''); i++) {
    await prompt(page).getByRole('button', { name: TAPS }).click();
  }
  await expect(title(page)).toHaveText(want);
}

const vehicle = (tripId: string, stopId: string): Vehicle => ({
  vehicleId: 'e2e-mine',
  routeId: 'Red',
  tripId,
  stopId,
  label: null,
  directionId: 1,
  currentStatus: 'STOPPED_AT',
  currentStopSequence: null,
  bearing: null,
  speed: null,
  lon: -71.1189,
  lat: 42.3734,
  updatedAt: new Date().toISOString(),
  receivedAt: new Date().toISOString(),
});

test('I missed it while riding plans from the next stop, after a failed try and Try again', async ({
  page,
}) => {
  const p = await plan(page, ['park st', /^Park Street/], ['harvard', /^Harvard\s*Station/]);
  const ride = cardOrder(p)[0]?.legs.find((l) => l.transit);
  if (!ride?.trip_id || !ride.to.stop_id) throw new Error('no Red Line ride');
  // The rider's train is standing at Harvard, the exit stop they missed.
  await store.apply({ type: 'reset', vehicles: [vehicle(ride.trip_id, ride.to.stop_id)] });

  await start(page, 0);
  await tapUntil(page, /^Ride to /);

  // OTP down for the first try: the rider keeps the ride and can try again.
  await page.route('**/api/plan', (r) =>
    r.fulfill({ status: 503, body: '{"error":"Trip planning is temporarily unavailable"}' }),
  );
  await prompt(page).getByRole('button', { name: 'I missed it' }).click();
  await expect(page.getByRole('region', { name: 'Navigation' })).toContainText(
    "Can't reroute right now. You keep your current route.",
  );
  await expect(title(page)).toHaveText(/^Ride to Harvard/);

  await page.unroute('**/api/plan');
  const replan = page.waitForRequest((r) => r.url().endsWith('/api/plan'));
  await prompt(page).getByRole('button', { name: 'Try again' }).click();
  const body = (await replan).postDataJSON() as PlanBody;
  // From Porter, the stop after Harvard, not from Harvard or the start.
  expect(body.from.lat).toBeCloseTo(42.3884, 2);
  expect(body.from.lon).toBeCloseTo(-71.1191, 2);
  await expect(title(page)).toHaveText('Ride to Porter', { timeout: 45_000 });

  // Getting off at Porter starts the new plan back to Harvard.
  await prompt(page).getByRole('button', { name: 'I got off' }).click();
  await expect(title(page)).toHaveText(/^(Wait for the|Walk to|Change at)/);
});

test('a missed transfer returns to Waiting with a new vehicle', async ({ page }) => {
  await store.apply({ type: 'reset', vehicles: [] });
  const p = await plan(page, ['forest hills', /^Forest Hills/], ['kendall', /^Kendall/]);
  const cards = cardOrder(p);
  const index = cards.findIndex((i) => i.legs.filter((l) => l.transit).length === 2);
  test.skip(index < 0, 'no option with a transfer at the fixed test time');
  const legs = cards[index]?.legs ?? [];
  const second = legs.filter((l) => l.transit)[1];
  if (!second?.trip_id) throw new Error('no second ride');

  await start(page, index);
  // Through the first ride and the change, to Waiting for the second ride.
  await tapUntil(page, /^Change at /);
  await prompt(page).getByRole('button', { name: "I'm here" }).click();
  await expect(title(page)).toHaveText(/^Wait for the /);

  const replanned = page.waitForResponse((r) => r.url().endsWith('/api/plan'));
  await prompt(page).getByRole('button', { name: 'Next one' }).click();
  const res = await replanned;
  const body = res.request().postDataJSON() as PlanBody;
  // From the transfer stop, a minute after the missed departure.
  expect(body.from.lat).toBeCloseTo(second.from.lat, 3);
  expect(body.from.lon).toBeCloseTo(second.from.lon, 3);
  expect(body.depart_at).toBeTruthy();
  const next = (await res.json()) as Plan;
  const chosen = cardOrder(next).find((i) => !i.legs.some((l) => l.trip_id === second.trip_id));
  const firstRide = chosen?.legs.find((l) => l.transit);
  expect(firstRide?.trip_id).toBeTruthy();
  expect(firstRide?.trip_id).not.toBe(second.trip_id);
  await expect(title(page)).toHaveText(/^Wait for the /, { timeout: 45_000 });
});
