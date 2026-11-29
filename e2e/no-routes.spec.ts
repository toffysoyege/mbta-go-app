// PLAN 6.1b: No routes found shows OTP's reason and the change-the-time
// suggestion. The plan answer is stubbed: the real OTP finds a trip for any
// two points in the area at most times, if only a walk.

import { expect, test } from '@playwright/test';

test('No routes found gives the reason, suggests another time, and re-plans an hour later', async ({
  page,
}) => {
  const bodies: { depart_at?: string }[] = [];
  await page.route('**/api/plan', async (route) => {
    bodies.push(route.request().postDataJSON() as { depart_at?: string });
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        depart_at: new Date().toISOString(),
        routing_errors: ['NO_TRANSIT_CONNECTION'],
        fares_available: true,
        options: [],
        orders: {
          fastest: [],
          cheapest: [],
          least_walking: [],
          fewest_transfers: [],
          balanced: [],
        },
        not_available: [],
      }),
    });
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

  const none = page.getByRole('status', { name: 'No trips' });
  await expect(none).toContainText('No transit connects these places at this time.');
  await expect(none).toContainText('Try another departure time.');
  await expect(none).not.toContainText(/bike/i);
  expect(bodies[0]?.depart_at).toBeUndefined();

  const before = Date.now();
  await none.getByRole('button', { name: 'Leave in 1 hour' }).click();
  await expect.poll(() => bodies.length).toBe(2);
  const later = Date.parse(bodies[1]?.depart_at ?? '');
  expect(later - before).toBeGreaterThan(55 * 60_000);
  expect(later - before).toBeLessThan(65 * 60_000);
  await expect(page.getByTestId('depart-at')).toContainText(/^Leaving at \d+:\d\d/);

  await page.getByRole('button', { name: 'Leave now' }).click();
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2]?.depart_at).toBeUndefined();
});
