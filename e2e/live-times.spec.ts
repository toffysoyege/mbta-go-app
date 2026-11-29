// PLAN 5.3b: live times in the navigation view. Predictions for the trip OTP
// planned are seeded straight into Redis under the e2e: prefix (the API in
// Playwright reads that prefix), in place of `make predictions`. Skipped when
// OTP is not running.

import { expect, test } from '@playwright/test';
import { createClient } from 'redis';
import { storePredictions } from '../workers/src/predictions/predictions.js';
import { redisUrl } from '../workers/src/vehicles/redis-store.js';

const otpUp = await fetch('http://127.0.0.1:8080/otp/actuators/health', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false);
test.skip(!otpUp, 'OTP is not running');

const redis = createClient({ url: redisUrl() });
test.beforeAll(async () => {
  await redis.connect();
});
test.afterAll(async () => {
  const keys = await redis.keys('e2e:predictions:*');
  if (keys.length) await redis.del(keys);
  await redis.quit();
});

interface Leg {
  transit: boolean;
  trip_id: string | null;
  from: { stop_id: string | null };
  to: { stop_id: string | null };
  start_scheduled: string;
  end_scheduled: string;
}
interface Plan {
  options: { itinerary: { itinerary_id: string; legs: Leg[] } }[];
  orders: { fastest: string[] };
}

const seed = (leg: Leg, departDelayMin: number, sourceAgeS: number) =>
  storePredictions(
    redis,
    new Map([
      [
        leg.trip_id ?? '',
        [
          {
            stop_id: leg.from.stop_id,
            stop_sequence: 1,
            arrival_time: null,
            departure_time: new Date(
              Date.parse(leg.start_scheduled) + departDelayMin * 60_000,
            ).toISOString(),
            status: null,
            schedule_relationship: null,
            vehicle_id: null,
          },
        ],
      ],
    ]),
    new Date(Date.now() - sourceAgeS * 1000).toISOString(),
    new Date(),
    'e2e:',
  );

test('shows a late departure from V3, then falls back to the schedule when it goes stale', async ({
  page,
}) => {
  // The test waits ~45 s on purpose for live times to go stale; under load the
  // default 60 s left no margin (it timed out once on 2026-11-28, load 8).
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).fill('park st');
  await page
    .getByRole('listbox', { name: 'From suggestions' })
    .getByRole('button', { name: /^Park Street/ })
    .first()
    .click();
  const planned = page.waitForResponse((r) => r.url().endsWith('/api/plan'));
  await page.getByLabel('To', { exact: true }).fill('harvard');
  await page
    .getByRole('listbox', { name: 'To suggestions' })
    .getByRole('button', { name: /^Harvard\s*Station/ })
    .click();
  const plan = (await (await planned).json()) as Plan;
  const first = plan.options.find((o) => o.itinerary.itinerary_id === plan.orders.fastest[0]);
  const ride = first?.itinerary.legs.find((l) => l.transit);
  if (!ride?.trip_id) throw new Error('the first option has no transit leg with a trip_id');

  // V3 says 5 minutes late, from a source time 10 s ago: live.
  await seed(ride, 5, 10);
  const cards = page.getByRole('list', { name: 'Trip options' }).getByRole('listitem');
  await cards.first().getByRole('button').click();
  await page.getByRole('button', { name: /^Start (walking|riding)$/ }).click();
  const prompt = page.getByRole('region', { name: 'Trip prompt' });
  if (await prompt.getByRole('button', { name: "I'm here" }).isVisible()) {
    await prompt.getByRole('button', { name: "I'm here" }).click();
  }
  await expect(prompt.getByTestId('prompt-title')).toHaveText(/^Wait for the Red Line/);

  const live = page.getByRole('group', { name: 'Live times' });
  await expect(live.getByTestId('time-note')).toHaveText('Live, 5 min late');
  await expect(live.getByTestId('live-time')).toContainText(
    /^(Departs in \d+ min|Departing now|Departed), \d+:\d\d/,
  );
  await expect(live.getByTestId('arrival-estimate')).toContainText(/Live, updated \d+ s ago/);

  // Within 2 minutes of OTP: the schedule's time stays, noted as on time.
  await seed(ride, 1, 5);
  await expect(live.getByTestId('time-note')).toHaveText('On time (live)', { timeout: 25_000 });

  // The source time is now 2 minutes old: no longer live, so Scheduled.
  await seed(ride, 5, 120);
  await expect(live.getByTestId('time-note')).toHaveText('Scheduled', { timeout: 25_000 });
  await expect(live.getByTestId('arrival-estimate')).not.toContainText('Live, updated');

  // Paused: no live block at all; Resume brings it back.
  await prompt.getByRole('button', { name: 'Pause' }).click();
  await expect(live).toBeHidden();
  await prompt.getByRole('button', { name: 'Resume' }).click();
  await expect(live).toBeVisible();
});
