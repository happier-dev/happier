import { test as base, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { legacyCertificateGatewayHomeEnv, startLegacyCertificateGateway } from '../../src/testkit/uiE2e/legacyCertificateGateway';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

let gateway: Awaited<ReturnType<typeof startLegacyCertificateGateway>> | null = null;
const test = base.extend<{ certificatePage: Page }>({
  certificatePage: async ({ browser, viewport }, use) => {
    if (!gateway) throw new Error('missing certificate gateway');
    const context = await browser.newContext({
      clientCertificates: gateway.clientCertificates,
      ignoreHTTPSErrors: true,
      viewport,
    });
    try {
      await use(await context.newPage());
    } finally {
      await context.close();
    }
  },
});
test.use(secretBearingBrowserCapturePolicy);

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.describe('ui e2e: mTLS auto-redirect', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('auth-mtls-auto-redirect-suite');
  const uiWebEnv = {
    ...process.env,
    EXPO_PUBLIC_DEBUG: '1',
    EXPO_PUBLIC_HAPPY_SERVER_URL: '',
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
    HAPPIER_E2E_UI_WEB_MODE: process.env.HAPPIER_E2E_UI_WEB_MODE ?? 'metro',
    HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
    HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS:
      process.env.HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS ?? '600000',
    HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
    HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
  };

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;

  function resolveServerLightSqliteDbPath(params: { server: StartedServer }): string {
    return resolve(join(params.server.dataDir, 'happier-server-light.sqlite'));
  }

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(suiteDir, { recursive: true });

    const [homePort, uiPort] = await Promise.all([reserveAvailablePort(), reserveAvailablePort()]);
    gateway = await startLegacyCertificateGateway(`http://127.0.0.1:${homePort}`, uiPort);
    const origin = gateway.origin;
    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      port: homePort,
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: origin,
        HAPPIER_CANONICAL_SERVER_URL: origin,
        HAPPIER_WEBAPP_URL: origin,
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
        AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
        AUTH_SIGNUP_PROVIDERS: '',

        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',

        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
        ...legacyCertificateGatewayHomeEnv,
        HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',

        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '1',
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: 'mtls',
      },
    });

    expect(await gateway.enrollAccount(), 'the gateway can enroll the fixture certificate before the browser journey').toBe(200);

    uiWebEnv.EXPO_PUBLIC_HAPPY_SERVER_URL = origin;
    ui = await startUiWeb({
      testDir: suiteDir,
      port: uiPort,
      env: uiWebEnv,
    });
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await gateway?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('auto-redirects and logs in via forwarded mTLS', async ({ certificatePage: page }) => {
    test.setTimeout(300_000);
    if (!server) throw new Error('missing server');
    if (!gateway) throw new Error('missing certificate gateway');
    const uiBaseUrl = gateway.origin;

    const mtlsOk = page.waitForResponse(
      (resp) => resp.url().startsWith(`${uiBaseUrl}/v1/auth/mtls`) && resp.status() === 200,
      { timeout: 120_000 },
    );

    await gotoDomContentLoadedWithRetries(page, uiBaseUrl, undefined, { exactOrigin: true });
    await waitForInitialAppUi({ page, timeoutMs: 120_000 });
    await mtlsOk;

    await expect(page.getByTestId('welcome-create-account')).toHaveCount(0, { timeout: 120_000 });
    const home = page.getByTestId('home-hub').or(page.getByTestId('session-getting-started-kind-connect_machine'));
    await expect(home.filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/');

    const dbPath = resolveServerLightSqliteDbPath({ server });
    const raw = execFileSync(
      'sqlite3',
      ['-json', dbPath, "select count(1) as n from AccountIdentity where provider = 'mtls';"],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(raw) as Array<{ n?: unknown }>;
    const n = parsed?.[0]?.n;
    expect(n === 1 || n === '1').toBe(true);
  });
});
