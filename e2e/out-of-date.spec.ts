// PLAN 6.1d-3: when an answer comes from the API's in-memory copy (PostgreSQL
// down with the API running, header x-data-source: memory), the map says
// "Some information may be out of date"; a fresh answer from the database for
// the same path clears it. The real API answers; the test only adds the header
// the API sends during an outage (the outage itself is checked by
// api/src/places-memory.test.ts and `make failure-drill DRILL=postgres`).

import { expect, test } from '@playwright/test';

const MESSAGE = 'Some information may be out of date';
const LIMITED = 'Search is limited to addresses and map pins. Fares unavailable';

test('says information may be out of date while answers come from memory, and clears after a fresh answer', async ({
  page,
}) => {
  let memory = true;
  await page.route('**/api/places?*', async (route) => {
    const res = await route.fetch();
    const headers = { ...res.headers() };
    if (memory) headers['x-data-source'] = 'memory';
    await route.fulfill({ response: res, headers });
  });
  await page.goto('/');

  const banner = page.getByRole('status').filter({ hasText: MESSAGE });
  await expect(banner).toBeVisible();
  // The list itself still shows the copy's answers.
  await expect(
    page.getByRole('list', { name: 'Places' }).getByRole('listitem').first(),
  ).toBeVisible();

  // PostgreSQL is back: the next place search answers from the database.
  memory = false;
  await page
    .getByRole('group', { name: 'Categories' })
    .getByRole('button', { name: 'Museums' })
    .click();
  await expect(banner).toBeHidden();
});

test("the map's lines from memory show the message too", async ({ page }) => {
  await page.route('**/api/map/lines', async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      headers: { ...res.headers(), 'x-data-source': 'memory' },
    });
  });
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: MESSAGE })).toBeVisible();
});

// PLAN 6.1e: PostgreSQL down since the API started. The API answers place
// searches 503 with x-data-source: none (api/src/places-memory.test.ts); the
// test returns that answer so the interface can be checked without stopping
// PostgreSQL under the other tests.
test('says search is limited when the API has no data at all', async ({ page }) => {
  await page.route('**/api/places?*', (route) =>
    route.fulfill({
      status: 503,
      headers: { 'content-type': 'application/json', 'x-data-source': 'none' },
      body: JSON.stringify({ error: LIMITED }),
    }),
  );
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: LIMITED })).toBeVisible();
  await expect(page.getByText(/^Places are unavailable right now\./)).toBeVisible();
  // The out-of-date message gives way to the stronger one.
  await expect(page.getByRole('status').filter({ hasText: MESSAGE })).toHaveCount(0);
});
