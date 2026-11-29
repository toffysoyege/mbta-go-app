// PLAN 6.4: mobile polish at 375 px. On every screen (Places, a place page,
// Directions with options, route details, navigation, and with banners
// showing): nothing scrolls sideways, every control of ours is at least 44 px
// tall and wide (a thumb, Apple's guideline; WCAG 2.5.8 asks 24), and text
// fields use 16 px text so phones do not zoom in on focus. MapLibre's own zoom
// buttons are left out (pinch zooms). Skipped without OTP (it plans a trip).

import { expect, test, type Page } from '@playwright/test';
import { pinDeparture } from './fixed-departure.js';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');

test.use({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });

const MIN_TAP = 44;

/** Our visible controls that are too small, the page's width, and small text fields. */
async function measure(page: Page) {
  return page.evaluate((min) => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const label = (el: Element) =>
      (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 40);
    const controls = [
      ...Array.from(document.querySelectorAll('button, input, select, [role="button"], a[href]')),
    ].filter((el) => visible(el) && !el.closest('.maplibregl-ctrl, .maplibregl-popup'));
    const small = controls
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.height < min - 0.5 || r.width < min - 0.5)
      .map(({ el, r }) => `${label(el)} (${Math.round(r.width)}x${Math.round(r.height)})`);
    const tinyText = Array.from(document.querySelectorAll('input, select, textarea'))
      .filter((el) => visible(el) && parseFloat(getComputedStyle(el).fontSize) < 16)
      .map(label);
    return { scrollWidth: document.documentElement.scrollWidth, small, tinyText };
  }, MIN_TAP);
}

async function expectPolished(page: Page, screen: string) {
  const m = await measure(page);
  expect(m.scrollWidth, `${screen}: scroll width`).toBeLessThanOrEqual(375);
  expect(m.small, `${screen}: controls under ${MIN_TAP} px`).toEqual([]);
  expect(m.tinyText, `${screen}: text fields under 16 px`).toEqual([]);
  await page.screenshot({ path: `test-results/phone-${screen}.png` });
}

test('every screen fits 375 px with thumb-sized controls', async ({ page }) => {
  await pinDeparture(page);
  // A degraded health report, so the banners show too.
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const h = (await res.json()) as Record<string, unknown>;
    await route.fulfill({
      response: res,
      json: {
        ...h,
        services: { postgres: 'ok', redis: 'ok', otp: 'ok', geocoder: 'down' },
        feeds: {
          vehicles: { received_at: null, age_s: null, status: 'unknown' },
          alerts: { received_at: null, age_s: null, status: 'unknown' },
        },
      },
    });
  });
  await page.goto('/');
  const list = page.getByRole('complementary', { name: 'List' });
  await expect(
    list.getByRole('list', { name: 'Places' }).getByRole('listitem').first(),
  ).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Alerts may be out of date' }),
  ).toBeVisible();
  await expectPolished(page, 'places');

  await list
    .getByRole('list', { name: 'Places' })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .click();
  // On a phone the info panel opens as a collapsed sheet; expand it.
  await page.getByRole('button', { name: 'Expand details' }).click();
  await expect(page.getByRole('button', { name: 'Directions' })).toBeVisible();
  await expectPolished(page, 'place-page');

  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill('park st');
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: /^Park Street/ })
    .first()
    .click();
  await page.getByLabel('To', { exact: true }).fill('harvard');
  await expectPolished(page, 'suggestions');
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: /^Harvard\s*Station/ })
    .click();
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  await expectPolished(page, 'directions');

  await cards.first().getByRole('button').click();
  await expect(page.getByRole('list', { name: 'Route details' })).toBeVisible();
  await expectPolished(page, 'route-details');

  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
  await expect(page.getByRole('region', { name: 'Trip prompt' })).toBeVisible();
  await expectPolished(page, 'navigation');
});
