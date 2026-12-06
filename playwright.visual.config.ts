import { defineConfig } from '@playwright/test';

/**
 * Deterministic Visual Golden Regression Suite (`VISUAL-GOLDEN-01`).
 * Pins software SwiftShader (`--use-angle=swiftshader`) so Canvas 2D pixels stay reproducible
 * across macOS/driver updates. Uses strict port 4178 (never concurrent with `playwright.config.ts`).
 */
export default defineConfig({
  testDir: './tests/visual',
  snapshotPathTemplate: '{testDir}/__goldens__/{platform}/{projectName}/{arg}{ext}',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      maxDiffPixelRatio: 0.002,
      threshold: 0.15,
    },
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4178',
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    serviceWorkers: 'block',
    launchOptions: {
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
    },
    trace: 'off',
  },
  projects: [
    {
      name: 'golden-ipad-landscape',
      use: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-ipad-portrait',
      use: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-android-tablet',
      use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-iphone-pro',
      use: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-iphone-landscape',
      use: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-android-phone',
      use: { viewport: { width: 360, height: 800 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    },
    {
      name: 'golden-desktop',
      use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
    },
  ],
  webServer: {
    command: './node_modules/.bin/vite preview --host 127.0.0.1 --port 4178 --strictPort',
    url: 'http://127.0.0.1:4178',
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
