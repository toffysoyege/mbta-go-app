// PLAN 6.3: a finished trip sends one anonymous metric, with nothing in it
// that could locate the rider. Plans Park Street to Harvard on the real OTP at
// the fixed test time, starts, and ends the trip. The row it writes to the dev
// database is removed afterwards. Skipped when OTP is not running.

import { expect, test } from '@playwright/test';
import pg from 'pg';
import { dbSettings } from '../db/connection.js';
import { pinDeparture } from './fixed-departure.js';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');

const db = new pg.Pool({ ...dbSettings(), max: 1 });
let maxBefore = 0;
test.beforeAll(async () => {
  const r = await db.query<{ m: string | null }>(
    'SELECT max(trip_metric_id)::text AS m FROM public.trip_metrics',
  );
  maxBefore = Number(r.rows[0]?.m ?? 0);
});
test.afterAll(async () => {
  await db.query('DELETE FROM public.trip_metrics WHERE trip_metric_id > $1', [maxBefore]);
  await db.end();
});

test('ending a trip sends one metric with only the anonymous fields', async ({ page }) => {
  await pinDeparture(page);
  const sent: { body: Record<string, unknown>; stored: unknown }[] = [];
  page.on('response', async (res) => {
    if (!res.url().endsWith('/api/metrics/trip')) return;
    sent.push({
      body: res.request().postDataJSON() as Record<string, unknown>,
      stored: ((await res.json()) as { stored?: unknown }).stored,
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
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  const optionCount = await cards.count();
  await cards.first().getByRole('button').click();
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();

  const prompt = page.getByRole('region', { name: 'Trip prompt' });
  await prompt.getByRole('button', { name: 'End trip' }).click();
  await expect.poll(() => sent.length).toBe(1);

  const [only] = sent;
  expect(Object.keys(only?.body ?? {}).sort()).toEqual([
    'duration_bucket',
    'final_state',
    'modes',
    'option_count',
    'preference',
    'rank_chosen',
    'reroute_count',
  ]);
  expect(only?.body).toMatchObject({
    preference: 'fastest',
    option_count: optionCount,
    rank_chosen: 1,
    reroute_count: 0,
    final_state: 'ended',
  });
  expect(only?.body['modes']).toContain('subway');
  // Nothing that looks like a coordinate or a place name.
  expect(JSON.stringify(only?.body)).not.toMatch(/\d+\.\d+|Park|Harvard/);
  expect(only?.stored).toBe(true);
});
