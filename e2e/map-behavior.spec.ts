// PLAN 2.7: map behavior from SPEC section 8.

import { expect, test, type Page } from '@playwright/test';

interface MapHandle {
  loaded(): boolean;
  getZoom(): number;
  getCenter(): { lng: number; lat: number };
  isMoving(): boolean;
  scrollZoom: { isEnabled(): boolean };
  dragPan: { isEnabled(): boolean };
  touchZoomRotate: { isEnabled(): boolean };
  doubleClickZoom: { isEnabled(): boolean };
  keyboard: { isEnabled(): boolean };
}

const state = (page: Page) =>
  page.evaluate(() => {
    const m = (window as unknown as { __liveTMap: MapHandle }).__liveTMap;
    return { zoom: m.getZoom(), center: m.getCenter(), moving: m.isMoving() };
  });

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => {
    const m = (window as unknown as { __liveTMap?: MapHandle }).__liveTMap;
    return m?.loaded() === true;
  });
}

async function settled(page: Page) {
  await expect.poll(async () => (await state(page)).moving, { timeout: 10_000 }).toBe(false);
  return state(page);
}

test('pans, zooms with the wheel, double-click, and keys; pinch is on', async ({ page }) => {
  await ready(page);
  const map = page.getByTestId('map');
  const box = await map.boundingBox();
  if (!box) throw new Error('map has no box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  const handlers = await page.evaluate(() => {
    const m = (window as unknown as { __liveTMap: MapHandle }).__liveTMap;
    return [m.dragPan, m.scrollZoom, m.touchZoomRotate, m.doubleClickZoom, m.keyboard].map((h) =>
      h.isEnabled(),
    );
  });
  expect(handlers).toEqual([true, true, true, true, true]);

  const start = await settled(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 200, cy + 100, { steps: 10 });
  await page.mouse.up();
  const panned = await settled(page);
  expect(panned.center.lng).toBeLessThan(start.center.lng);
  expect(panned.center.lat).toBeGreaterThan(start.center.lat);

  // Zooms ease in over a few frames: wait for the zoom to change, then settle.
  const zoom = async () => (await state(page)).zoom;

  await page.mouse.wheel(0, -600);
  await expect.poll(zoom).toBeGreaterThan(panned.zoom);
  const wheeled = await settled(page);

  await page.mouse.dblclick(cx, cy);
  await expect.poll(zoom).toBeGreaterThan(wheeled.zoom + 0.5);
  const dbl = await settled(page);

  await page.keyboard.press('Minus');
  await expect.poll(zoom).toBeLessThan(dbl.zoom);
});

test('Re-center appears after panning away and brings the map back', async ({ page }) => {
  await ready(page);
  await expect(page.getByRole('button', { name: 'Re-center' })).toHaveCount(0);
  const start = await settled(page);
  const box = await page.getByTestId('map').boundingBox();
  if (!box) throw new Error('map has no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 300, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Re-center' }).click();
  const back = await settled(page);
  expect(back.center.lng).toBeCloseTo(start.center.lng, 3);
  expect(back.center.lat).toBeCloseTo(start.center.lat, 3);
  await expect(page.getByRole('button', { name: 'Re-center' })).toHaveCount(0);
});

test('Expand fills the screen and Escape exits; Hide list shows the full map', async ({ page }) => {
  await ready(page);
  const list = page.getByRole('complementary', { name: 'List' });
  const mapWidth = async () => (await page.getByTestId('map').boundingBox())?.width ?? 0;
  await expect(list).toBeVisible();
  const normal = await mapWidth();

  await page.getByRole('button', { name: 'Expand' }).click();
  await expect(list).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Live T map' })).toBeHidden();
  await expect.poll(mapWidth).toBe(1280);
  await page.keyboard.press('Escape');
  await expect(list).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand' })).toBeVisible();

  await page.getByRole('button', { name: 'Hide list' }).click();
  await expect(list).toBeHidden();
  await expect.poll(mapWidth).toBeGreaterThan(normal);
  await page.getByRole('button', { name: 'Show list' }).click();
  await expect(list).toBeVisible();
});

test('a dropped pin becomes the destination and shows as B', async ({ page }) => {
  await ready(page);
  const box = await page.getByTestId('map').boundingBox();
  if (!box) throw new Error('map has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.getByRole('button', { name: 'To here' }).click();
  await expect(page.getByRole('tab', { name: 'Directions' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('To', { exact: true })).toHaveValue('Dropped pin');
  // Polled: on a busy machine the map can draw the marker a moment after the field fills.
  const ends = () =>
    page.evaluate(() => {
      const map = (
        window as unknown as {
          __liveTMap: {
            getSource(id: string):
              | {
                  serialize(): {
                    data: { features: { properties: { role: string; color: string } }[] };
                  };
                }
              | undefined;
          };
        }
      ).__liveTMap;
      return map
        .getSource('trip-ends')
        ?.serialize()
        .data.features.map((f) => f.properties);
    });
  await expect.poll(ends).toEqual([{ role: 'to', color: '#DC2626' }]);
});

test.describe('phone, 375 px wide', () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });

  test('puts the list below the map and opens it as a sheet', async ({ page }) => {
    await ready(page);
    const list = page.getByRole('complementary', { name: 'List' });
    const map = page.getByTestId('map');
    const mapBox = await map.boundingBox();
    const listBox = await list.boundingBox();
    expect(mapBox?.width).toBe(375);
    expect(listBox?.width).toBe(375);
    expect(listBox?.y ?? 0).toBeGreaterThanOrEqual((mapBox?.y ?? 0) + (mapBox?.height ?? 0) - 1);

    await page.getByRole('button', { name: 'Expand list' }).click();
    const sheet = await list.boundingBox();
    expect(sheet?.height ?? 0).toBeGreaterThan((listBox?.height ?? 0) * 1.5);
    // The sheet covers the lower part of the map.
    expect(sheet?.y ?? 0).toBeLessThan((mapBox?.y ?? 0) + (mapBox?.height ?? 0));
    await page.getByRole('button', { name: 'Collapse list' }).click();
    await expect(page.getByRole('button', { name: 'Expand list' })).toBeVisible();

    // Nothing spills sideways at 375 px.
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
    await page.screenshot({ path: 'test-results/phone.png' });
  });
});
