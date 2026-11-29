// PLAN 6.6: the Leave at picker plans a trip at a chosen Boston time, and Now
// goes back to leaving now. Skipped when OTP is not running.

import { expect, test } from '@playwright/test';
import { nextWeekdayMorning } from '../workers/src/otp/check.js';
import { bostonInputValue } from '../web/src/directions/depart-time.js';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');

test('plans a trip at a chosen time, then leaves now again', async ({ page }) => {
  const bodies: { depart_at?: string }[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/plan') && r.method() === 'POST')
      bodies.push((r.postDataJSON() ?? {}) as { depart_at?: string });
  });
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
  // Leave now: no depart_at.
  expect(bodies.at(-1)?.depart_at).toBeUndefined();

  // 10:00 Boston time on the next weekday, picked as the rider would.
  const at = new Date(nextWeekdayMorning(new Date()));
  const value = bostonInputValue(at);
  expect(value).toMatch(/T10:00$/);
  const planned = page.waitForRequest(
    (r) => r.url().endsWith('/api/plan') && r.postData()?.includes('depart_at') === true,
  );
  await page.getByLabel('Leave at').fill(value);
  const sent = (await planned).postDataJSON() as { depart_at: string };
  // Sent as Boston local time with that day's offset, the same instant.
  expect(sent.depart_at).toMatch(/^\d{4}-\d{2}-\d{2}T10:00:00-0[45]:00$/);
  expect(new Date(sent.depart_at).getTime()).toBe(at.getTime());

  await expect(page.getByTestId('depart-at')).toHaveText(/^Leaving at 10:00/);
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  // The options leave at or after 10:00 and arrive before noon.
  await expect(cards.first()).toContainText(/Leave 1[01]:\d\d, arrive 1[01]:\d\d/);

  // Now: back to leaving now, with no depart_at.
  const again = page.waitForRequest(
    (r) => r.url().endsWith('/api/plan') && !(r.postData() ?? '').includes('depart_at'),
  );
  await page.getByRole('button', { name: 'Now', exact: true }).click();
  await again;
  await expect(page.getByLabel('Leave at')).toHaveValue('');
  await expect(page.getByTestId('depart-at')).toHaveCount(0);
});
