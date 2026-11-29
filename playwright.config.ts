// Playwright UI flows (make e2e). Starts the API and the Vite dev server on
// their own ports so a running `make api` / `make web` is not disturbed.

import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const apiPort = 3100;
const webPort = 5180;
// Use the system Chromium when there is one, so no browser download is needed.
const systemChromium = ['/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) =>
  existsSync(p),
);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  // The full make test runs DB tests in parallel first; give UI checks room on a busy machine.
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    viewport: { width: 1280, height: 800 },
    launchOptions: systemChromium ? { executablePath: systemChromium } : {},
  },
  webServer: [
    {
      command: 'npx tsx api/src/server.ts',
      // Live vehicles under their own Redis prefix, with fast heartbeats, so tests
      // can seed them without touching a running make vehicles.
      env: {
        API_PORT: String(apiPort),
        LIVE_REDIS_PREFIX: 'e2e:',
        LIVE_HEARTBEAT_MS: '500',
        // The Bluebikes gates passed (PLAN Phase 7); e2e/bluebikes.spec.ts seeds e2e: statuses.
        BLUEBIKES_ENABLED: 'true',
      },
      url: `http://127.0.0.1:${apiPort}/tiles/boston.pmtiles`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'npm run dev -w web',
      env: { API_PORT: String(apiPort), WEB_PORT: String(webPort) },
      url: `http://127.0.0.1:${webPort}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
