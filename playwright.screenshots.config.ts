import { defineConfig, devices } from '@playwright/test';

// Regenerates docs/screenshots/*.png from demo data (`npm run build && npm run screenshots`). /api is mocked.
export default defineConfig({
  testDir: 'scripts',
  testMatch: 'screenshots.spec.ts',
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4792', ...devices['Desktop Chrome'], colorScheme: 'dark' },
  webServer: {
    command: 'npx vite preview --config web/vite.config.ts --host 127.0.0.1 --port 4792 --strictPort',
    url: 'http://127.0.0.1:4792',
    reuseExistingServer: !process.env.CI,
  },
});
