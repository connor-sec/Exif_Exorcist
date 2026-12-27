import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testMatch: 'page.spec.js',
  timeout: 20000,
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } }
  ]
});
