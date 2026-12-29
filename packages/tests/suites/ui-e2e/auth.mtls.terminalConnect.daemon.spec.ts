import { test as base, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { acknowledgeTerminalConnectSuccessIfPresent } from '../../src/testkit/uiE2e/acknowledgeTerminalConnectSuccessIfPresent';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { legacyCertificateGatewayHomeEnv, startLegacyCertificateGateway } from '../../src/testkit/uiE2e/legacyCertificateGateway';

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

test.describe('ui e2e: mTLS login + terminal connect', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('auth-mtls-terminal-connect-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;

  async function waitForWelcomeAuthenticated(page: Page, baseUrl: string, authResponse: Promise<unknown>): Promise<void> {
    await gotoDomContentLoadedWithRetries(page, baseUrl, undefined, { exactOrigin: true });
    await waitForInitialAppUi({ page, timeoutMs: 120_000 });
    await authResponse;
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/');
    await expect(page.getByTestId('welcome-create-account')).toHaveCount(0, { timeout: 120_000 });
    const home = page.getByTestId('home-hub').or(page.getByTestId('session-getting-started-kind-connect_machine'));
    await expect(home.filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
  }

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS:
        process.env.HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS ?? '600000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(cliHomeDir, { recursive: true });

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
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',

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

    ui = await startUiWeb({
      testDir: suiteDir,
      port: uiPort,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: origin,
      },
    });
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await gateway?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('logs in via mTLS, approves terminal connect, and daemon becomes online', async ({ certificatePage: page }) => {
    test.setTimeout(600_000);
    if (!server) throw new Error('missing server fixture');
    if (!gateway) throw new Error('missing certificate gateway');
    const uiBaseUrl = gateway.origin;

    const mtlsOk = page.waitForResponse(
      (resp) => resp.url().startsWith(`${uiBaseUrl}/v1/auth/mtls`) && resp.request().method() === 'POST' && resp.status() === 200,
      { timeout: 120_000 },
    );

    await waitForWelcomeAuthenticated(page, uiBaseUrl, mtlsOk);

    const testDir = resolve(join(suiteDir, 't1-mtls-terminal-connect'));
    await mkdir(testDir, { recursive: true });

    let cliLogin: StartedCliTerminalConnect | null = null;
    try {
      cliLogin = await startCliAuthLoginForTerminalConnect({
        testDir,
        cliHomeDir,
        serverUrl: gateway.origin,
        webappUrl: uiBaseUrl,
        // The signed-in browser already reached this gateway with its fixture CA.
        waitForConnectUrlReady: false,
        env: {
          ...process.env,
          CI: '1',
          NODE_EXTRA_CA_CERTS: gateway.serverCaPath,
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          HAPPIER_VARIANT: 'dev',
        },
      });

      await page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('terminal-connect-approve').click();
      await cliLogin.waitForSuccess();
      await acknowledgeTerminalConnectSuccessIfPresent(page);

      const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
      const fakeClaudePath = fakeClaudeFixturePath();

      daemon = await startTestDaemon({
        testDir,
        happyHomeDir: cliHomeDir,
        env: {
          ...process.env,
          CI: '1',
          NODE_EXTRA_CA_CERTS: gateway.serverCaPath,
          HAPPIER_HOME_DIR: cliHomeDir,
          HAPPIER_SERVER_URL: gateway.origin,
          HAPPIER_WEBAPP_URL: uiBaseUrl,
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          HAPPIER_VARIANT: 'dev',
          HAPPIER_CLAUDE_PATH: fakeClaudePath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}`,
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}`,
        },
      });

      await gotoDomContentLoadedWithRetries(page, uiBaseUrl, undefined, { exactOrigin: true });
      await expect
        .poll(
          async () => {
            const createCount = await page.getByTestId('session-getting-started-kind-create_session').count();
            const selectCount = await page.getByTestId('session-getting-started-kind-select_session').count();
            return createCount > 0 || selectCount > 0;
          },
          { timeout: 180_000 },
        )
        .toBe(true);
    } finally {
      await cliLogin?.stop().catch(() => {});
    }
  });
});
