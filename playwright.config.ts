// Browser tests (tests/e2e). Run with  npm run test:e2e  - the runner
// (tests/integration/run.ts --e2e) prepares the test databases and starts the
// app on port 3100, exactly as for the integration tests.
//
// Locally Playwright drives your installed Google Chrome (no browser
// download); CI installs Playwright's own Chromium.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  // The dev server compiles each page on its first visit.
  timeout: process.env.TEST_SERVER_MODE === 'dev' ? 300_000 : 90_000,
  expect: { timeout: process.env.TEST_SERVER_MODE === 'dev' ? 120_000 : 20_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: '.next-test/playwright-report' }]] : 'list',
  outputDir: '.next-test/playwright-results',
  use: {
    baseURL: 'http://alpha.localhost:3100',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(process.env.CI ? {} : { channel: 'chrome' }) },
    },
  ],
});
