import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{api,workers,scripts,db}/**/*.test.ts', 'web/src/**/*.test.ts'],
    environment: 'node',
    // Database tests create a fresh database and install PostGIS, which can take
    // several seconds when test files run in parallel.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
