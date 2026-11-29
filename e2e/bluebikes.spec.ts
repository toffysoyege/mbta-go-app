// PLAN 7.1: the Bluebikes toggle and bike legs in route details. The API under
// test has BLUEBIKES_ENABLED and reads statuses under the e2e: prefix; this
// spec fills them from the running OTP's own station list (OTP reads the live
// Bluebikes feed), so a bike trip on the real OTP passes our check. Skipped
// when OTP is not running or has no Bluebikes stations.

import { expect, test, type Page } from '@playwright/test';
import { createClient } from 'redis';
import { redisUrl } from '../workers/src/vehicles/redis-store.js';
import { bikeKeys, writeLatest } from '../workers/src/bikes/store.js';
import type { BikeStatus } from '../workers/src/bikes/gbfs.js';

interface OtpStation {
  stationId: string;
  name: string;
  lat: number;
  lon: number;
  allowPickup: boolean;
  allowDropoff: boolean;
  availableVehicles: { total: number } | null;
  availableSpaces: { total: number } | null;
}
const stations: OtpStation[] = await fetch('http://127.0.0.1:8080/otp/gtfs/v1', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    query:
      '{ vehicleRentalStations { stationId name lat lon allowPickup allowDropoff availableVehicles { total } availableSpaces { total } } }',
  }),
  signal: AbortSignal.timeout(5000),
})
  .then(
    async (r) =>
      ((await r.json()) as { data: { vehicleRentalStations: OtpStation[] } }).data
        .vehicleRentalStations,
  )
  .catch(() => []);
test.skip(stations.length === 0, 'OTP is not running with the Bluebikes updater');

const keys = bikeKeys('e2e:');
const redis = createClient({ url: redisUrl() });
test.beforeAll(async () => {
  await redis.connect();
});
test.afterAll(async () => {
  await redis.del([keys.status, keys.checkedAt, keys.version]);
  await redis.quit();
});

/** Our statuses, as OTP sees the stations right now, checked at `checkedAt`. */
async function seed(checkedAt: Date) {
  const statuses: BikeStatus[] = stations.map((s) => ({
    station_id: s.stationId.replace(/^bluebikes:/, ''),
    bikes: s.availableVehicles?.total ?? null,
    ebikes: null,
    docks: s.availableSpaces?.total ?? null,
    is_installed: true,
    is_renting: s.allowPickup,
    is_returning: s.allowDropoff,
    last_reported: checkedAt.toISOString(),
  }));
  const byId = new Map(
    stations.map((s) => [
      s.stationId.replace(/^bluebikes:/, ''),
      { station_id: s.stationId, name: s.name, lat: s.lat, lon: s.lon, capacity: null },
    ]),
  );
  await writeLatest(redis, statuses, byId, '2.3', checkedAt, keys);
}

async function planHarvardToKendall(page: Page) {
  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill('harvard');
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: /^Harvard\s*Station/ })
    .click();
  await page.getByLabel('To', { exact: true }).fill('kendall');
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: /^Kendall/ })
    .first()
    .click();
}

test('the Bluebikes toggle plans bike trips and route details show the bike leg', async ({
  page,
}) => {
  await seed(new Date());
  const bodies: { bikes?: boolean }[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/plan') && r.method() === 'POST')
      bodies.push((r.postDataJSON() ?? {}) as { bikes?: boolean });
  });
  await page.goto('/');
  await planHarvardToKendall(page);
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  // Off by default: no bikes asked for.
  expect(bodies.at(-1)?.bikes).toBeUndefined();

  const toggle = page.getByRole('button', { name: 'Bluebikes', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => bodies.at(-1)?.bikes).toBe(true);

  // A bike option appears; open it and read the bike leg.
  const bikeCard = cards.filter({ has: page.getByLabel('Modes').getByText('Bluebikes') }).first();
  await expect(bikeCard).toBeVisible({ timeout: 30_000 });
  await bikeCard.getByRole('button').click();
  const details = page.getByRole('list', { name: 'Route details' });
  await expect(details).toContainText(/Bluebikes to /);
  const bikeLeg = details.getByTestId('bike-leg').first();
  await expect(bikeLeg).toContainText(/Pick up a bike at /);
  await expect(bikeLeg).toContainText(/Dock it at /);
  await expect(bikeLeg).toContainText(/\d+ bikes? .*at pickup · \d+ docks? at drop-off, updated/);
  // On the map: a dashed Bluebikes-blue ride.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const map = (
          window as unknown as {
            __liveTMap: {
              getSource(id: string):
                | {
                    serialize(): {
                      data: { features: { properties: { bike: boolean; color: string } }[] };
                    };
                  }
                | undefined;
            };
          }
        ).__liveTMap;
        return (map.getSource('trip-route')?.serialize().data.features ?? []).some(
          (f) => f.properties.bike && f.properties.color === '#0EA5E9',
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: 'test-results/bluebikes.png' });
});

test('says bike options are unavailable when our copy of the feed is stale', async ({ page }) => {
  await seed(new Date(Date.now() - 16 * 60_000));
  await page.goto('/');
  await planHarvardToKendall(page);
  await page.getByRole('button', { name: 'Bluebikes', exact: true }).click();
  await expect(page.getByTestId('bikes-unavailable')).toHaveText(
    'Bike options unavailable right now',
    { timeout: 30_000 },
  );
  await expect(
    page.getByRole('list', { name: 'Trip options' }).getByLabel('Modes').getByText('Bluebikes'),
  ).toHaveCount(0);
});
