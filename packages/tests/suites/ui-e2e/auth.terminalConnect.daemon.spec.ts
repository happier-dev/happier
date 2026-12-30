import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import {
  createSessionFromNewSessionComposer,
  reloadCreatedSessionFromNewSessionComposer,
  type CreatedSessionFromNewSessionComposer,
} from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';

import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { sessionListRowTestId } from '../../src/testkit/uiE2e/sessionListRowTestId';

let rowServerId: string;
const rowTestId = (sessionId: string) => sessionListRowTestId(rowServerId, sessionId);

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.use(secretBearingBrowserCapturePolicy);

test.describe('ui e2e: auth + terminal connect', () => {
  test.describe.configure({ mode: 'serial', timeout: 420_000 });

  const suiteDir = run.testDir('auth-terminal-connect-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;
  let accountSecretKeyFormatted: string | null = null;
  let fakeClaudeLogPath: string | null = null;
  let createdSessionId: string | null = null;
  let createdSession: CreatedSessionFromNewSessionComposer | null = null;
  let fakeClaudePath: string | null = null;

  async function readAccountSecretKeyFromSettings(page: Page, baseUrl: string): Promise<string> {
    await page.goto(`${baseUrl}/settings/account`, { waitUntil: 'domcontentloaded' });
    const reveal = page.getByTestId('settings-account-recovery-key-reveal');
    await expect(reveal).toBeVisible({ timeout: 60_000 });
    await reveal.press('Enter');
    await expect(reveal).toHaveAttribute('aria-label', 'Hide recovery key');
    const value = (await page.getByTestId('settings-account-recovery-key-value').innerText()).trim();
    await reveal.press('Enter');
    if (!value) throw new Error('settings-account-recovery-key-value is empty');
    return value.replace(/\s+/g, ' ');
  }

  async function restoreAccountUsingSecretKey(
    page: Page,
    baseUrl: string,
    secretKeyFormatted: string,
    options?: { postRestorePath?: string | null },
  ): Promise<void> {
    await gotoDomContentLoadedWithRetries(page, baseUrl);
    const welcomeRestore = page.getByTestId('welcome-restore');
    if ((await welcomeRestore.count()) > 0) {
      await welcomeRestore.click();
    } else {
      // New welcome variants may omit a dedicated restore CTA; manual restore route remains the stable contract.
      await gotoDomContentLoadedWithRetries(page, `${baseUrl}/restore/manual`);
    }

    const openManual = page.getByTestId('restore-open-manual');
    if ((await openManual.count()) > 0) {
      await openManual.click();
    }

    await page.getByTestId('restore-manual-secret-input').fill(secretKeyFormatted);
    const authOk = page.waitForResponse((resp) => resp.url().endsWith('/v1/auth') && resp.status() === 200, { timeout: 60_000 });
    await page.getByTestId('restore-manual-submit').click();
    await authOk;

    // Restore screen calls router.back() after auth; wait for that navigation to complete before forcing our post-restore path.
    await page.waitForURL((url) => !url.pathname.endsWith('/restore/manual'), { timeout: 60_000 });

    const postRestorePath = options?.postRestorePath;
    if (postRestorePath === null) return;

    const path = postRestorePath ?? '/';
    await gotoDomContentLoadedWithRetries(page, `${baseUrl}${path}`);
  }

  /** Signs in from the page the link opened, without another address, so what follows is the App's own return. */
  async function signInFromTerminalLink(page: Page, secretKeyFormatted: string): Promise<void> {
    const visible = (testId: string) => page.getByTestId(testId).filter({ visible: true }).last();
    await visible('terminal-connect-sign-in').click({ timeout: 120_000 });
    await visible('welcome-scan-existing-home').click({ timeout: 60_000 });
    await visible('restore-open-manual').click({ timeout: 60_000 });
    await visible('restore-manual-secret-input').fill(secretKeyFormatted, { timeout: 60_000 });
    await visible('restore-manual-submit').click({ timeout: 60_000 });
  }

  async function ensureAuthenticatedAccount(page: Page, baseUrl: string): Promise<void> {
    if (accountSecretKeyFormatted) {
      await restoreAccountUsingSecretKey(page, baseUrl, accountSecretKeyFormatted, { postRestorePath: null });
      return;
    }

    await gotoDomContentLoadedWithRetries(page, baseUrl);
    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });
    accountSecretKeyFormatted = await readAccountSecretKeyFromSettings(page, baseUrl);
  }

  function transcriptMessageLocator(page: Page) {
    return page.locator('[data-testid^="transcript-message-"]');
  }

  function getVisibleSessionComposer(page: Page) {
    return page.locator('[data-testid="session-composer-input"]:visible');
  }

  function resolveServerLightSqliteDbPath(params: { suiteDir: string }): string {
    return resolve(join(params.suiteDir, 'server-light-data', 'happier-server-light.sqlite'));
  }

  function readLatestMachineIdFromServerLightDb(params: { suiteDir: string }): string {
    const dbPath = resolveServerLightSqliteDbPath({ suiteDir: params.suiteDir });
    try {
      const raw = execFileSync('sqlite3', ['-json', dbPath, 'select id from Machine order by createdAt desc limit 1;'], {
        encoding: 'utf8',
      });
      const parsed = JSON.parse(raw) as Array<{ id?: unknown }>;
      const id = parsed?.[0]?.id;
      if (typeof id === 'string' && id.trim()) return id.trim();
    } catch {
      // ignore - pollers can retry
    }
    throw new Error(`Failed to read machine id from server light sqlite db: ${dbPath}`);
  }

  async function waitForLatestMachineId(params: { suiteDir: string; timeoutMs?: number }): Promise<string> {
    const timeoutMs = params.timeoutMs ?? 60_000;
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      try {
        return readLatestMachineIdFromServerLightDb({ suiteDir: params.suiteDir });
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    return readLatestMachineIdFromServerLightDb({ suiteDir: params.suiteDir });
  }

  function readMachineActiveFromServerLightDb(params: { suiteDir: string; machineId: string }): boolean | null {
    const dbPath = resolveServerLightSqliteDbPath({ suiteDir: params.suiteDir });
    try {
      const query = `select active from Machine where id = '${params.machineId.replaceAll("'", "''")}' limit 1;`;
      const raw = execFileSync('sqlite3', ['-json', dbPath, query], { encoding: 'utf8' });
      const parsed = JSON.parse(raw) as Array<{ active?: unknown }>;
      const active = parsed?.[0]?.active;
      if (active === 1 || active === true) return true;
      if (active === 0 || active === false) return false;
      return null;
    } catch {
      return null;
    }
  }

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'export',
      HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(cliHomeDir, { recursive: true });

    try {
      server = await startServerLight({
        testDir: suiteDir,
        dbProvider: 'sqlite',
        extraEnv: {
          // UI web E2E currently relies on anonymous create-account, which is blocked when
          // content-keys binding is enabled but web crypto can't produce the binding signature reliably.
          // Keep this test focused on the auth + terminal-connect + daemon flow first.
          HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
          HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
          // This scenario exercises machine offline → online after expiry.
          HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: '60000',
          HAPPIER_PRESENCE_TIMEOUT_TICK_MS: '1000',
        },
      });
      rowServerId = await resolveCanonicalServerIdForUi(server.baseUrl);
      ui = await startUiWeb({
        testDir: suiteDir,
        env: {
          ...uiWebEnv,
          EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        },
      });
      uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    } catch (error) {
      throw error;
    }
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('creates an account, approves terminal connect, then daemon becomes online', async ({ page }) => {
    test.setTimeout(420_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    const testDir = resolve(join(suiteDir, 't1-create-connect-daemon'));
    await mkdir(testDir, { recursive: true });

    let cliLogin: StartedCliTerminalConnect | null = null;
    let stage = 'opening the fixture Account';
    try {
      await page.goto(uiBaseUrl, { waitUntil: 'domcontentloaded' });
      await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

      stage = 'starting CLI sign-in';
      cliLogin = await startCliAuthLoginForTerminalConnect({
        testDir,
        cliHomeDir,
        serverUrl: server.baseUrl,
        webappUrl: uiBaseUrl,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          HAPPIER_VARIANT: 'dev',
        },
      });

      stage = 'opening and approving the terminal link';
      await page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('terminal-connect-approve').click();
      await cliLogin.waitForSuccess();

      await page.goto(`${uiBaseUrl}/`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('session-getting-started-kind-start_daemon')).toHaveCount(0, { timeout: 120_000 });

      fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
      fakeClaudePath = fakeClaudeFixturePath();

      stage = 'starting the paired daemon';
      daemon = await startTestDaemon({
        testDir,
        happyHomeDir: cliHomeDir,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_HOME_DIR: cliHomeDir,
          HAPPIER_SERVER_URL: server.baseUrl,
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

      stage = 'reading the fixture recovery key';
      accountSecretKeyFormatted = await readAccountSecretKeyFromSettings(page, uiBaseUrl);
    } catch {
      throw new Error(`Terminal Connect witness stopped while ${stage}`);
    } finally {
      await cliLogin?.stop().catch(() => {});
    }
  });

  test('restores the same account using secret key', async ({ page }) => {
    test.setTimeout(300_000);
    if (!ui) throw new Error('missing ui fixture');
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!accountSecretKeyFormatted) throw new Error('missing account secret key from prior test');

    let stage = 'restoring the fixture Account';
    try {
      await restoreAccountUsingSecretKey(page, uiBaseUrl, accountSecretKeyFormatted, { postRestorePath: '/new' });

      stage = 'creating the first Session';
      const prompt = `UI_E2E_MESSAGE_${run.runId}`;
      const machineId = await waitForLatestMachineId({ suiteDir, timeoutMs: 120_000 });
      createdSession = await createSessionFromNewSessionComposer({
        page,
        uiBaseUrl,
        machineId,
        prompt,
        readiness: 'first-turn-reload-safe',
      });
      createdSessionId = createdSession.sessionId;

      await expect(getVisibleSessionComposer(page)).toHaveCount(1, { timeout: 180_000 });
      await expect.poll(async () => transcriptMessageLocator(page).count(), { timeout: 180_000 }).toBeGreaterThan(1);
    } catch {
      throw new Error(`Terminal Connect witness stopped while ${stage}`);
    }
  });

  test('defaults codex backend mode to ACP in account settings', async ({ page }) => {
    test.setTimeout(240_000);
    if (!server) throw new Error('missing server fixture');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    try {
      await ensureAuthenticatedAccount(page, uiBaseUrl);
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/agents/codex`);
      const backendModeRow = page.getByTestId('settings-provider-field-codexBackendMode');
      await expect(backendModeRow).toHaveCount(1, { timeout: 60_000 });
      await expect(backendModeRow).toContainText('ACP', { timeout: 60_000 });
    } catch {
      throw new Error('Terminal Connect witness stopped while checking the default Codex backend');
    }
  });

  test('daemon can reconnect and UI preserves a queued follow-up', async ({ page }) => {
    test.setTimeout(420_000);
    if (!ui) throw new Error('missing ui fixture');
    if (!server) throw new Error('missing server fixture');
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!accountSecretKeyFormatted) throw new Error('missing account secret key from prior test');
    if (!createdSessionId) throw new Error('missing session id from prior test');
    if (!createdSession) throw new Error('missing created session from prior test');
    if (!daemon) throw new Error('missing daemon from prior test');
    if (!fakeClaudePath) throw new Error('missing fake Claude path from prior test');

    const testDir = resolve(join(suiteDir, 't3-daemon-reconnect'));
    await mkdir(testDir, { recursive: true });

    let stage = 'restoring the fixture Account and reopening its Session';
    try {
      await restoreAccountUsingSecretKey(page, uiBaseUrl, accountSecretKeyFormatted);
      await reloadCreatedSessionFromNewSessionComposer({ page, session: createdSession });

      stage = 'restarting the paired daemon';
      const machineId = readLatestMachineIdFromServerLightDb({ suiteDir });
      await daemon.stop();
      daemon = null;

      await expect
        .poll(async () => {
          return readMachineActiveFromServerLightDb({ suiteDir, machineId });
        }, { timeout: 180_000 })
        .toBe(false);

      fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
      daemon = await startTestDaemon({
        testDir,
        happyHomeDir: cliHomeDir,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_HOME_DIR: cliHomeDir,
          HAPPIER_SERVER_URL: server.baseUrl,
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

      await expect
        .poll(async () => {
          return readMachineActiveFromServerLightDb({ suiteDir, machineId });
        }, { timeout: 180_000 })
        .toBe(true);

      await reloadCreatedSessionFromNewSessionComposer({ page, session: createdSession });
      await expect(getVisibleSessionComposer(page)).toHaveCount(1, { timeout: 120_000 });

      stage = 'checking the queued follow-up';
      const followup = `UI_E2E_MESSAGE_RECONNECT_${run.runId}`;
      const composer = getVisibleSessionComposer(page);
      await expect(composer).toHaveCount(1, { timeout: 120_000 });
      await composer.fill(followup);
      await page.getByTestId('session-composer-send').click();
      // Reconnecting the daemon restores machine presence, not the stopped agent
      // process. Keep the follow-up visible until the session is resumed.
      await expect(page.locator('[data-testid^="pendingMessages.message:"]', { hasText: followup })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole('button', { name: 'Pending messages · Queued' })).toBeVisible({ timeout: 60_000 });
    } catch {
      throw new Error(`Terminal Connect witness stopped while ${stage}`);
    }
  });

  test('selects the existing session from the list', async ({ page }) => {
    test.setTimeout(420_000);
    if (!ui) throw new Error('missing ui fixture');
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!accountSecretKeyFormatted) throw new Error('missing account secret key from prior test');
    if (!createdSessionId) throw new Error('missing session id from prior test');

    let stage = 'restoring the fixture Account';
    try {
      await restoreAccountUsingSecretKey(page, uiBaseUrl, accountSecretKeyFormatted);

      await page.goto(`${uiBaseUrl}/`, { waitUntil: 'domcontentloaded' });
      stage = 'opening the existing Session';
      const sessionItem = page.getByTestId(rowTestId(createdSessionId));
      await expect(sessionItem).toHaveCount(1, { timeout: 120_000 });
      await sessionItem.click();
      await expect(getVisibleSessionComposer(page)).toHaveCount(1, { timeout: 120_000 });
      await expect
        .poll(async () => {
          const url = new URL(page.url());
          return `${url.pathname}${url.search}`;
        }, { timeout: 60_000 })
        .toMatch(new RegExp(`^/session/${createdSessionId}(?:\\?.*)?$`));
    } catch {
      throw new Error(`Terminal Connect witness stopped while ${stage}`);
    }
  });

  test('firstOpen.03.F13 | a signed-out terminal link returns to its question after sign-in and reads and answers the request once', async ({ page, browser }) => {
    test.setTimeout(420_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');
    let ctx: Awaited<ReturnType<typeof browser.newContext>> | undefined;

    const testDir = resolve(join(suiteDir, 't5-terminal-connect-unauth'));
    await mkdir(testDir, { recursive: true });

    let cliLogin: StartedCliTerminalConnect | null = null;
    let stage = 'preparing the fresh browser for recovery';
    try {
      if (!accountSecretKeyFormatted) {
        await ensureAuthenticatedAccount(page, uiBaseUrl);
        if (!accountSecretKeyFormatted) throw new Error('missing account recovery key');
      }
      ctx = await browser.newContext();
      const loggedOutPage = await ctx.newPage();
      const connectRequests: string[] = [];
      loggedOutPage.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (request.method() !== 'OPTIONS' && /^\/v1\/auth\/(?:request|response)(?:\/|$)/.test(pathname)) {
          connectRequests.push(`${request.method()} ${pathname}`);
        }
      });

      stage = 'starting CLI sign-in';
      cliLogin = await startCliAuthLoginForTerminalConnect({
        testDir,
        // A computer of its own that never starts its service, so it stays joining.
        cliHomeDir: resolve(join(testDir, 'cli-home')),
        serverUrl: server.baseUrl,
        webappUrl: uiBaseUrl,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_VARIANT: 'dev',
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        },
      });

      stage = 'opening the terminal link while signed out';
      const connectUrl = cliLogin.connectUrl;
      await loggedOutPage.goto(connectUrl, { waitUntil: 'domcontentloaded' });

      stage = 'signing in from the terminal link';
      await signInFromTerminalLink(loggedOutPage, accountSecretKeyFormatted);

      stage = 'returning to the terminal question';
      const approve = loggedOutPage.getByTestId('terminal-connect-approve');
      await expect(approve).toHaveCount(1, { timeout: 120_000 });
      await expect(loggedOutPage).toHaveURL(/\/terminal\/connect(?:[?#]|$)/);
      stage = 'reading the request once';
      expect(connectRequests).toEqual(['GET /v1/auth/request/status']);

      stage = 'approving and returning from Connect';
      await approve.click({ timeout: 60_000 });
      await cliLogin.waitForSuccess();
      await expect(loggedOutPage).not.toHaveURL(/\/terminal(?:\/connect)?(?:\?|$)/);
      stage = 'answering the request once';
      expect(connectRequests).toEqual(['GET /v1/auth/request/status', 'POST /v1/auth/response']);
      stage = 'naming the joining computer on Home';
      await expect(loggedOutPage.getByText('Joining', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });

      stage = 'opening the used link again';
      await gotoDomContentLoadedWithRetries(loggedOutPage, connectUrl, 120_000);
      await expect(loggedOutPage.getByText('This link was already used', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    } catch {
      throw new Error(`Terminal Connect witness stopped while ${stage}`);
    } finally {
      await cliLogin?.stop().catch(() => {});
      await ctx?.close().catch(() => {});
    }
  });
});
