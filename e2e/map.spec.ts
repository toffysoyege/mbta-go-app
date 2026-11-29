// PLAN 2.2: the app loads, the MapLibre map renders the self-hosted Boston
// basemap, and the browser never contacts anything but our own origin.

import { expect, test } from '@playwright/test';

test('renders the Boston basemap from our own server only', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  const foreign: string[] = [];
  const tileRanges: string[] = [];
  const glyphs: { url: string; status: number }[] = [];
  page.on('response', (res) => {
    if (new URL(res.url()).pathname.startsWith('/fonts/'))
      glyphs.push({ url: res.url(), status: res.status() });
  });
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return;
    if (url.origin !== origin) foreign.push(req.url());
    if (url.pathname === '/tiles/boston.pmtiles') tileRanges.push(req.headers()['range'] ?? '');
  });

  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Live T map' })).toBeVisible();
  await expect(page.getByTestId('map').locator('canvas')).toBeVisible();

  // Wait until MapLibre has loaded the style and every visible tile.
  await page.waitForFunction(
    () => {
      const map = (
        window as unknown as { __liveTMap?: { loaded(): boolean; areTilesLoaded(): boolean } }
      ).__liveTMap;
      return map?.loaded() === true && map.areTilesLoaded();
    },
    undefined,
    { timeout: 30_000 },
  );

  expect(tileRanges.length).toBeGreaterThan(0);
  expect(tileRanges.every((r) => r.startsWith('bytes='))).toBe(true);
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
  // PLAN 6.8: labels draw with the self-hosted fonts, every range from our origin.
  expect(glyphs.length).toBeGreaterThan(0);
  for (const g of glyphs) {
    expect(new URL(g.url).origin).toBe(origin);
    expect(g.status, g.url).toBe(200);
  }
  const labels = await page.evaluate(() => {
    const map = (
      window as unknown as {
        __liveTMap: { queryRenderedFeatures(o: { layers: string[] }): unknown[] };
      }
    ).__liveTMap;
    return map.queryRenderedFeatures({ layers: ['places_subplace', 'places_locality'] }).length;
  });
  expect(labels).toBeGreaterThan(0);

  // The light-only theme: the page background is the spec's #FAFAFA.
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe('rgb(250, 250, 250)');
  const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(font).toMatch(/Geist/);

  await page.screenshot({ path: 'test-results/map.png' });
});
