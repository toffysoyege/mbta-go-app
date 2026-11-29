// PLAN 2.6: the Places tab. Needs the GTFS import and `make places` in the
// local database; place pages ask the local OTP for walks when it is running.

import { expect, test, type Page } from '@playwright/test';
import { MAX_PINS } from '../web/src/map/pins.js';

const distances = async (page: Page) =>
  (
    await page
      .getByRole('list', { name: 'Places' })
      .locator('li button > span:last-child')
      .allTextContents()
  ).map((t) => (t.endsWith(' km') ? parseFloat(t) * 1000 : parseFloat(t)));

const pinCount = (page: Page) =>
  page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: {
          getSource(id: string): { serialize(): { data: { features: unknown[] } } } | undefined;
        };
      }
    ).__liveTMap;
    return map.getSource('place-pins')?.serialize().data.features.length ?? -1;
  });

test('lists places nearest first and filters list and pins together', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  await expect(page.getByRole('tab', { name: 'Places' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('distance-origin')).toHaveText(
    'Sorted by distance from Park Street',
  );
  const cards = page.getByRole('list', { name: 'Places' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible();
  const all = await distances(page);
  expect(all.length).toBeGreaterThan(10);
  expect([...all].sort((a, b) => a - b)).toEqual(all);

  await page
    .getByRole('group', { name: 'Categories' })
    .getByRole('button', { name: 'Museums' })
    .click();
  await expect(
    page.getByRole('group', { name: 'Categories' }).getByRole('button', { name: 'Museums' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(async () => {
      const kinds = await cards.locator('span span:last-child').allTextContents();
      return kinds.length > 0 && kinds.every((k) => k === 'Museum');
    })
    .toBe(true);
  // Pins for the first MAX_PINS places only (nearest first).
  await expect.poll(() => pinCount(page)).toBe(Math.min(MAX_PINS, await cards.count()));

  await page
    .getByRole('group', { name: 'Categories' })
    .getByRole('button', { name: 'Museums' })
    .click();
  await page.getByLabel('Search places').fill('fenway park');
  await expect(cards.filter({ hasText: 'Fenway Park' }).first()).toBeVisible();
  // Pins for the first MAX_PINS places only (nearest first).
  await expect.poll(() => pinCount(page)).toBe(Math.min(MAX_PINS, await cards.count()));
  expect(errors).toEqual([]);
});

test('a place page shows the nearest station, the walk, the lines, and Directions', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Search places').fill('fenway park');
  await page
    .getByRole('list', { name: 'Places' })
    .getByRole('button', { name: /Fenway Park/ })
    .first()
    .click();

  await expect(page.getByRole('heading', { name: 'Fenway Park' })).toBeVisible();
  const station = page.getByRole('region', { name: 'Nearest station' });
  await expect(station.getByTestId('walk')).toHaveText(/^(\d+ min walk|Walk time unknown) · /);
  await expect(
    station.getByRole('list', { name: 'Lines' }).getByRole('listitem').first(),
  ).toBeVisible();

  await page.screenshot({ path: 'test-results/place-page.png' });
  await page.getByRole('button', { name: 'Directions' }).click();
  await expect(page.getByRole('tab', { name: 'Directions' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('To', { exact: true })).toHaveValue('Fenway Park');
  await expect(page.getByLabel('From', { exact: true })).toHaveValue('');
  await page.screenshot({ path: 'test-results/directions-handoff.png' });
});
