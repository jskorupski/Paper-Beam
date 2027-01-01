import { test as base, expect, type Page, type Request } from '@playwright/test';

export interface StudioGuardOptions {
  allowOffline?: boolean;
  allowConsoleErrors?: boolean;
}

export interface StudioPageGuards {
  assertClean: () => void;
  detach: () => void;
}

function isAllowedLocalUrl(urlStr: string): boolean {
  if (
    !urlStr.startsWith('http://') &&
    !urlStr.startsWith('https://') &&
    !urlStr.startsWith('ws://') &&
    !urlStr.startsWith('wss://')
  ) {
    return true;
  }
  return (
    urlStr.startsWith('http://127.0.0.1') ||
    urlStr.startsWith('http://localhost') ||
    urlStr.startsWith('https://127.0.0.1') ||
    urlStr.startsWith('https://localhost')
  );
}

/**
 * Attaches COPPA zero-network and runtime error guards to a Playwright Page:
 * zero uncaught `pageerror`, zero `console.error`, zero external requests, and zero `requestfailed`.
 */
export function attachStudioPageGuards(page: Page, opts: StudioGuardOptions = {}): StudioPageGuards {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const requestFailures: string[] = [];

  const onPageError = (err: Error): void => {
    pageErrors.push(err.message);
  };
  const onConsole = (msg: { type: () => string; text: () => string }): void => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  };
  const onRequest = (req: Request): void => {
    const urlStr = req.url();
    if (!isAllowedLocalUrl(urlStr)) {
      externalRequests.push(urlStr);
    }
  };
  const onRequestFailed = (req: Request): void => {
    const urlStr = req.url();
    const errText = req.failure()?.errorText ?? 'unknown';
    if (isAllowedLocalUrl(urlStr) && errText === 'net::ERR_ABORTED') return;
    requestFailures.push(`${req.method()} ${urlStr} (${errText})`);
  };

  page.on('pageerror', onPageError);
  page.on('console', onConsole);
  page.on('request', onRequest);
  page.on('requestfailed', onRequestFailed);

  return {
    detach: () => {
      page.off('pageerror', onPageError);
      page.off('console', onConsole);
      page.off('request', onRequest);
      page.off('requestfailed', onRequestFailed);
    },
    assertClean: () => {
      expect(pageErrors, 'Zero uncaught pageerror exceptions').toEqual([]);
      expect(externalRequests, 'Zero external network requests (COPPA-ZERO-NET-01)').toEqual([]);
      if (!opts.allowOffline && !opts.allowConsoleErrors) {
        expect(consoleErrors, 'Zero console.error messages').toEqual([]);
      }
      if (!opts.allowOffline) {
        expect(requestFailures, 'Zero failed requests').toEqual([]);
      }
    },
  };
}

export interface StudioFixtureOptions {
  allowOffline: boolean;
  allowConsoleErrors: boolean;
}

export const test = base.extend<StudioFixtureOptions>({
  allowOffline: [false, { option: true }],
  allowConsoleErrors: [false, { option: true }],
  page: async ({ page, allowOffline, allowConsoleErrors }, use, testInfo) => {
    const guards = attachStudioPageGuards(page, { allowOffline, allowConsoleErrors });
    try {
      await use(page);
    } finally {
      guards.detach();
    }
    if (testInfo.status !== 'skipped') {
      guards.assertClean();
    }
  },
});

export type { CDPSession, Locator, Page } from '@playwright/test';
export { expect };
