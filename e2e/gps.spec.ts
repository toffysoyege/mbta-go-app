// PLAN 5.5: GPS rules in the browser, with Chromium's emulated location.
// Readings come from setGeolocation, at least 5 s apart. Skipped when OTP is
// not running.

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');

const PARK = { latitude: 42.35639, longitude: -71.0624 };
// About 350 m east of Park Street, off the walk into the station.
const OFF = { latitude: 42.3562, longitude: -71.0581 };

test.use({ permissions: ['geolocation'], geolocation: { ...PARK, accuracy: 10 } });

/** Counts requests for location while still using the real (emulated) one. */
async function countGeolocation(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __geoCalls: number };
    w.__geoCalls = 0;
    const g = navigator.geolocation;
    const get = g.getCurrentPosition.bind(g);
    const watch = g.watchPosition.bind(g);
    g.getCurrentPosition = (...a) => {
      w.__geoCalls++;
      get(...a);
    };
    g.watchPosition = (...a) => {
      w.__geoCalls++;
      return watch(...a);
    };
  });
}
const geoCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls);

/** Four readings 5.5 s apart around a point: a 15 s consistency window. */
async function readings(
  context: BrowserContext,
  at: { latitude: number; longitude: number },
  accuracy: number,
) {
  for (let i = 0; i < 4; i++) {
    await context.setGeolocation({
      latitude: at.latitude + i * 0.000005,
      longitude: at.longitude,
      accuracy,
    });
    await new Promise((r) => setTimeout(r, 5_500));
  }
}

async function startParkToHarvard(page: Page) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill('park st');
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: /^Park Street/ })
    .first()
    .click();
  await page.getByLabel('To', { exact: true }).fill('harvard');
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: /^Harvard\s*Station/ })
    .click();
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  await cards.first().getByRole('button').click();
  expect(await geoCalls(page)).toBe(0);
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
}

const prompt = (page: Page) => page.getByRole('region', { name: 'Trip prompt' });

test('prompts at the stop only from good readings over 15 s, and never moves on by itself', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await countGeolocation(page);
  await startParkToHarvard(page);
  const title = prompt(page).getByTestId('prompt-title');
  await expect(title).toHaveText(/^(Walk to|Wait for)/);
  test.skip(
    !/^Walk to/.test((await title.textContent()) ?? ''),
    'this plan starts on the platform',
  );
  expect(await geoCalls(page)).toBeGreaterThan(0);
  await expect(page.getByTestId('location-badge')).toHaveText('Location in use');

  // 80 m accuracy at the stop: shown at most, never a prompt.
  await readings(context, PARK, 80);
  await expect(prompt(page).getByTestId('gps-hint')).toHaveCount(0);

  // Good readings at the stop for 15 s: a suggestion, but the rider still taps.
  await readings(context, PARK, 10);
  await expect(prompt(page).getByTestId('gps-hint')).toHaveText("Looks like you're at the stop.");
  await expect(title).toHaveText(/^Walk to/);
  await prompt(page).getByRole('button', { name: "I'm here" }).click();
  await expect(title).toHaveText(/^Wait for the Red Line/);

  // Pause stops using location.
  await prompt(page).getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByTestId('location-badge')).toHaveCount(0);
});

test('off the route while walking, Reroute plans from the latest accepted position', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await context.setGeolocation({ ...OFF, accuracy: 10 });
  await countGeolocation(page);
  await startParkToHarvard(page);
  const title = prompt(page).getByTestId('prompt-title');
  await expect(title).toHaveText(/^(Walk to|Wait for)/);
  test.skip(
    !/^Walk to/.test((await title.textContent()) ?? ''),
    'this plan starts on the platform',
  );

  await readings(context, OFF, 10);
  await expect(prompt(page).getByTestId('gps-hint')).toHaveText('You seem to be off the route.');
  const replan = page.waitForRequest((r) => r.url().endsWith('/api/plan'));
  await prompt(page).getByRole('button', { name: 'Reroute' }).click();
  const body = (await replan).postDataJSON() as { from: { lat: number; lon: number } };
  expect(body.from.lat).toBeCloseTo(OFF.latitude, 3);
  expect(body.from.lon).toBeCloseTo(OFF.longitude, 3);
  await expect(title).toHaveText(/^(Walk to|Wait for)/, { timeout: 45_000 });
});
