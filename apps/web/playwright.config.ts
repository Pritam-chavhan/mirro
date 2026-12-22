import { defineConfig } from '@playwright/test';

// Browser tests drive the real app: two or three people on one board at once.
// Locally they expect `npm run dev` for both server and web; CI starts them.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: process.env.E2E_URL ?? 'http://localhost:5173',
    viewport: { width: 1280, height: 800 },
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {},
    trace: 'retain-on-failure',
  },
});
