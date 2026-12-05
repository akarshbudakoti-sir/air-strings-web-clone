import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);
const runSoak = process.env.CAMSTRINGS_SOAK === '1';
const fakeVideoPath = process.env.CAMSTRINGS_FAKE_VIDEO?.trim();

const fakeMediaArgs = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  ...(fakeVideoPath ? [`--use-file-for-fake-video-capture=${fakeVideoPath}`] : []),
];

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 12_000,
  },
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4175',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: 'pnpm dev --host 127.0.0.1 --port 4175 --strictPort --mode test',
    url: 'http://127.0.0.1:4175',
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      testMatch: /app\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'chromium-mediapipe',
      testMatch: /mediapipe-smoke\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        permissions: ['camera'],
        launchOptions: {
          args: fakeMediaArgs,
        },
      },
    },
    ...(runSoak
      ? [
          {
            name: 'chromium-soak',
            testMatch: /soak\.spec\.ts/,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 1440, height: 900 },
              permissions: ['camera'],
              launchOptions: {
                args: [...fakeMediaArgs, '--enable-precise-memory-info'],
              },
            },
          },
        ]
      : []),
  ],
});
