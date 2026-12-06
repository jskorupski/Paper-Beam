import { defineConfig, devices } from '@playwright/test';

/**
 * Cross-platform E2E suite (`PORT 4178` — never run concurrently with `playwright.visual.config.ts`).
 * Deep functional specs run on `ipad-landscape` and `android-phone`; `responsive-cross-platform`
 * and `webkit-ipad` verify tablet/phone/desktop parity and real WebKit Canvas/IDB behavior.
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 2,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4178',
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    launchOptions: {
      args: ['--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'],
    },
    trace: 'off',
  },
  projects: [
    {
      name: 'ipad-landscape',
      use: {
        viewport: { width: 1024, height: 768 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'android-phone',
      use: {
        viewport: { width: 360, height: 800 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'android-tablet',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'iphone-pro',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        ...devices['iPhone 14 Pro'],
        defaultBrowserType: 'chromium',
        browserName: 'chromium',
        channel: 'chrome',
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 3,
      },
    },
    {
      name: 'iphone-13-pro',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 's24-ultra-portrait',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 412, height: 915 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'ipad-mini-portrait',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 744, height: 1133 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'ipad-pro-landscape',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 1366, height: 1024 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'desktop-chrome',
      testMatch: /responsive-cross-platform\.spec\.ts/,
      use: {
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        isMobile: false,
        hasTouch: false,
      },
    },
    {
      name: 'webkit-ipad',
      testMatch: /webkit-smoke\.spec\.ts/,
      use: {
        browserName: 'webkit',
        viewport: { width: 1024, height: 768 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: './node_modules/.bin/vite preview --host 127.0.0.1 --port 4178 --strictPort',
    url: 'http://127.0.0.1:4178',
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
