// Plans on the real OTP depend on the hour: late at night some trips have no
// service. Specs that plan through the interface ("Leave now") call this so
// every /api/plan request without its own depart_at leaves at the fixed test
// time instead: 10:00 Boston time on the next weekday (owner decision
// 2026-11-27, the same time `make test-trips` uses). A request that already
// names a time (a reroute after a missed vehicle) keeps it.
//
// The route matches by a function, not the '**/api/plan' glob, so a spec's own
// page.unroute('**/api/plan') leaves it in place; handlers a spec adds later
// still run first.

import type { Page } from '@playwright/test';
import { nextWeekdayMorning } from '../workers/src/otp/check.js';

export async function pinDeparture(page: Page): Promise<string> {
  const at = nextWeekdayMorning(new Date());
  await page.route(
    (url) => url.pathname === '/api/plan',
    async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const body = (req.postDataJSON() ?? {}) as { depart_at?: string };
      if (body.depart_at) return route.continue();
      await route.continue({ postData: JSON.stringify({ ...body, depart_at: at }) });
    },
  );
  return at;
}
