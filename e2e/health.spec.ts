// PLAN 6.2: the interface polls /api/health and shows the failure table's
// banners from it. The first test reads the real endpoint through the web
// server; the second answers it with a degraded report to see every banner.

import { expect, test } from '@playwright/test';

test('the real /api/health answers with every service and feed', async ({ page }) => {
  const res = await page.request.get('/api/health');
  expect(res.status()).toBe(200);
  const h = (await res.json()) as {
    services: Record<string, string>;
    feeds: Record<string, { status: string }>;
    data_source: string;
  };
  expect(Object.keys(h.services).sort()).toEqual(['geocoder', 'otp', 'postgres', 'redis']);
  expect(h.services['postgres']).toBe('ok');
  expect(h.services['redis']).toBe('ok');
  expect(Object.keys(h.feeds).sort()).toEqual(['alerts', 'vehicles']);
  expect(h.data_source).toBe('db');
});

test('shows the banners a degraded health report calls for, and drops them when it recovers', async ({
  page,
}) => {
  let degraded = true;
  let polls = 0;
  await page.route('**/api/health', async (route) => {
    polls++;
    const res = await route.fetch();
    const h = (await res.json()) as Record<string, unknown>;
    const body = degraded
      ? {
          ...h,
          status: 'degraded',
          services: { postgres: 'down', redis: 'ok', otp: 'down', geocoder: 'down' },
          feeds: {
            vehicles: { received_at: null, age_s: null, status: 'unknown' },
            alerts: { received_at: null, age_s: 2400, status: 'stale' },
          },
          data_source: 'memory',
        }
      : {
          ...h,
          services: { postgres: 'ok', redis: 'ok', otp: 'ok', geocoder: 'ok' },
          feeds: {
            vehicles: { received_at: null, age_s: 1, status: 'live' },
            alerts: { received_at: null, age_s: 1, status: 'live' },
          },
          data_source: 'db',
        };
    await route.fulfill({ response: res, json: body });
  });
  await page.clock.install();
  await page.goto('/');

  const status = page.getByRole('status');
  for (const text of [
    'Trip planning is temporarily unavailable',
    'Address search unavailable. Pick a place, station, or drop a pin',
    'Alerts may be out of date',
    'Some information may be out of date',
  ]) {
    await expect(status.filter({ hasText: text })).toBeVisible();
  }

  // The next poll, 60 s later, finds everything back.
  degraded = false;
  const before = polls;
  await page.clock.runFor(61_000);
  await expect.poll(() => polls).toBeGreaterThan(before);
  await expect(status.filter({ hasText: 'Trip planning is temporarily unavailable' })).toBeHidden();
  await expect(status.filter({ hasText: 'Alerts may be out of date' })).toBeHidden();
  await expect(status.filter({ hasText: 'Some information may be out of date' })).toBeHidden();
});
