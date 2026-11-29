// PLAN 4.5: the Directions tab against the real OTP graph. Skipped when OTP
// is not running (make otp-graph).

import { expect, test } from '@playwright/test';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);

test.skip(!otpUp, 'OTP is not running');

/** The open option as drawn on the map: one entry per leg with geometry. */
const drawnRoute = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: {
          getSource(id: string):
            | {
                serialize(): {
                  data: { features: { properties: { walk: boolean; color: string } }[] };
                };
              }
            | undefined;
        };
      }
    ).__liveTMap;
    return (map.getSource('trip-route')?.serialize().data.features ?? []).map((f) => f.properties);
  });

test('plans with suggestions, compares options, re-sorts without a request, and shows details', async ({
  page,
}) => {
  const planRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/plan')) planRequests.push(r.postData() ?? '');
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
  expect(await cards.count()).toBeLessThanOrEqual(5);
  const first = cards.first();
  await expect(first.getByTestId('total-time')).toHaveText(/^\d+ min$/);
  await expect(first).toContainText(/Leave \d+:\d\d, arrive \d+:\d\d · Scheduled/);
  await expect(first.getByTestId('fare')).toHaveText(
    /^(\$\d+\.\d\d|About \$\d+\.\d\d|Fare unknown|No fare \(walk only\))$/,
  );
  await expect(first.getByTestId('reason')).toHaveText(/^Fastest: \d+ min$/);
  await expect(first.getByLabel('Modes')).toContainText('Red Line');

  // Switching preference re-sorts without a new request.
  expect(planRequests).toHaveLength(1);
  await page
    .getByRole('group', { name: 'Sort by' })
    .getByRole('button', { name: 'Fewest transfers' })
    .click();
  await expect(cards.first().getByTestId('reason')).toHaveText(/^Fewest transfers: /);
  expect(planRequests).toHaveLength(1);

  // A LinkPass rider sees the trip covered: a new request, carrying the profile.
  await page.getByLabel('Fare').selectOption('linkpass_monthly');
  await page
    .getByRole('group', { name: 'Sort by' })
    .getByRole('button', { name: 'Fastest' })
    .click();
  await expect(cards.first().getByTestId('fare')).toHaveText('Covered by your LinkPass');
  expect(planRequests.at(-1)).toContain('"pass":"linkpass_monthly"');

  await cards.first().click();
  const details = page.getByRole('list', { name: 'Route details' });
  await expect(details).toContainText('Red Line toward Alewife');
  await expect(details).toContainText(/Board at Park Street, \d+:\d\d \(Scheduled\)/);
  await expect(details).toContainText(/Get off at Harvard/);
  // Park Street to Harvard rides 4 stops; walk legs list OTP's steps.
  await expect(details).toContainText('4 stops');
  await expect(details.getByRole('list', { name: 'Walking steps' }).first()).toBeVisible();
  // The open option is drawn on the map: the Red Line in its color, walks dotted.
  await expect
    .poll(async () => (await drawnRoute(page)).some((p) => !p.walk && p.color === '#DA291C'))
    .toBe(true);
  expect((await drawnRoute(page)).some((p) => p.walk)).toBe(true);
  await page.screenshot({ path: 'test-results/directions.png' });

  await page.getByRole('button', { name: '← Options' }).click();
  await page.getByRole('button', { name: 'Clear route' }).click();
  await expect(page.getByLabel('From', { exact: true })).toHaveValue('');
  await expect(cards).toHaveCount(0);
  // Clearing the route takes it off the map too.
  await expect.poll(() => drawnRoute(page)).toEqual([]);
});
