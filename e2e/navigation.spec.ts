// PLAN 5.2: a whole trip by taps only, with location never granted, against
// the real OTP graph. Skipped when OTP is not running (make otp-graph).

import { expect, test, type Page } from '@playwright/test';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);

test.skip(!otpUp, 'OTP is not running');

const TAPS = /^(I'm here|I'm on the train|I'm on the bus|I got off|Arrived)$/;

/** Location permission denied, counting every request for it. */
async function watchGeolocation(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __geoCalls: number };
    w.__geoCalls = 0;
    const deny = (_ok: unknown, err?: (e: { code: number; message: string }) => void) => {
      w.__geoCalls++;
      err?.({ code: 1, message: 'denied' });
      return 0;
    };
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition: deny, watchPosition: deny, clearWatch: () => undefined },
    });
  });
}

async function openParkToHarvard(page: Page) {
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
  await expect(page.getByRole('list', { name: 'Route details' })).toBeVisible();
}

test('completes Park Street to Harvard by taps only, pausing and resuming in every state', async ({
  page,
}) => {
  await watchGeolocation(page);
  await openParkToHarvard(page);
  const geoCalls = () =>
    page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls);
  // Location is asked for only after Start (SPEC-DETAILED), never on page load or planning.
  expect(await geoCalls()).toBe(0);
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();

  const prompt = page.getByRole('region', { name: 'Trip prompt' });
  const title = prompt.getByTestId('prompt-title');
  await expect(prompt).toBeVisible();
  // Denied: the badge says so and the trip goes on by taps.
  await expect.poll(geoCalls).toBeGreaterThan(0);
  await expect(page.getByTestId('location-badge')).toHaveText('Location unavailable');
  await expect(page.getByRole('region', { name: 'Navigation' })).toBeVisible();
  // The planning tabs are hidden while a trip is active.
  await expect(page.getByRole('tab', { name: 'Directions' })).toBeHidden();

  const seen: string[] = [];
  let rodeRed = false;
  for (let step = 0; step < 12; step++) {
    const text = (await title.textContent()) ?? '';
    if (text === 'You have arrived') break;
    seen.push(text);
    if (text.startsWith('Ride to')) {
      rodeRed ||=
        (await page.getByRole('region', { name: 'Navigation' }).textContent())?.includes(
          'Red Line toward Alewife',
        ) ?? false;
    }

    // Pause and Resume work here and come back to the same prompt.
    await prompt.getByRole('button', { name: 'Pause' }).click();
    await expect(title).toHaveText('Trip paused');
    await expect(prompt.getByRole('button', { name: TAPS })).toHaveCount(0);
    await prompt.getByRole('button', { name: 'Resume' }).click();
    await expect(title).toHaveText(text);

    await prompt.getByRole('button', { name: TAPS }).click();
  }
  await expect(title).toHaveText('You have arrived');
  expect(seen.some((t) => t.startsWith('Wait for the Red Line'))).toBe(true);
  expect(rodeRed).toBe(true);
  // Every segment of the progress bar is done.
  const segments = page.getByRole('list', { name: 'Trip progress' }).getByRole('listitem');
  expect(await segments.count()).toBeGreaterThan(0);
  for (const s of await segments.all()) await expect(s).toHaveAttribute('data-state', 'done');
  // Arrived offers no Pause or End trip.
  await expect(prompt.getByRole('button', { name: 'Pause' })).toHaveCount(0);

  await prompt.getByRole('button', { name: 'Plan a new trip' }).click();
  await expect(page.getByRole('tab', { name: 'Directions' })).toBeVisible();
});

test('End trip from riding, and from paused, returns to planning', async ({ page }) => {
  await watchGeolocation(page);
  await openParkToHarvard(page);
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
  const prompt = page.getByRole('region', { name: 'Trip prompt' });
  const title = prompt.getByTestId('prompt-title');

  // Tap through to riding.
  while (!((await title.textContent()) ?? '').startsWith('Ride to')) {
    await prompt.getByRole('button', { name: TAPS }).click();
  }
  await prompt.getByRole('button', { name: 'End trip' }).click();
  await expect(prompt).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Directions' })).toBeVisible();

  // Start again, pause, and end from paused.
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  await cards.first().getByRole('button').click();
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
  await prompt.getByRole('button', { name: 'Pause' }).click();
  await expect(title).toHaveText('Trip paused');
  await prompt.getByRole('button', { name: 'End trip' }).click();
  await expect(prompt).toBeHidden();
});
