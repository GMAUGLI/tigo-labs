import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);

/**
 * End-to-end tests run the production bundle (dist/) against a throw-away
 * Postgres database and the real IKEA Israel API. Build first: npm run build.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'mobile', use: { ...devices['iPhone 13'], browserName: 'chromium' } },
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 } } },
  ],
  webServer: {
    command: 'node --enable-source-maps tests/e2e/server.mjs',
    url: `http://127.0.0.1:${PORT}/api/ready`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      LOG_LEVEL: 'warn',
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://tigo:tigo_dev_only@127.0.0.1:5432/tigo_labs_e2e',
      BOOTSTRAP_ADMIN_EMAIL: 'admin@e2e.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'e2e-admin-password',
      LOGIN_RATE_LIMIT_PER_15MIN: '100',
      INTAKE_RATE_LIMIT_PER_HOUR: '100',
      COOKIE_SECURE: 'false',
    },
  },
});
