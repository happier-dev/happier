import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';

const run = createRunDirs({ runLabel: 'ui-e2e' });

function sessionRouteHref(params: { sessionHref: string; suffix: string }): string {
  const url = new URL(params.sessionHref);
  url.pathname = `${url.pathname}${params.suffix}`;
  return url.toString();
}

test.describe('ui e2e: session subroutes', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-subroutes-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });
    await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('opens Session Info, Agents and Files on a phone', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);

    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const testDir = resolve(join(suiteDir, 't1-subroutes'));
    await mkdir(testDir, { recursive: true });

    const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: uiBaseUrl,
      env: {
        ...process.env,
        HOME: cliHomeDir,
        CI: '1',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    await page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('terminal-connect-approve').click();
    await cliLogin.waitForSuccess();
    await cliLogin.stop().catch(() => {});

    const fakeClaudePath = fakeClaudeFixturePath();
    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: cliHomeDir,
      env: {
        ...process.env,
        HOME: cliHomeDir,
        CI: '1',
        HAPPIER_HOME_DIR: cliHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: uiBaseUrl,
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}`,
      },
    });

    const sessionId = await spawnSessionFromDaemon({ daemon, directory: testDir });
    const sessionPath = `/session/${encodeURIComponent(sessionId)}`;
    const infoPath = `${sessionPath}/info`;

    await page.setViewportSize({ width: 390, height: 844 });
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}${sessionPath}`);
    const infoButton = page.getByTestId('session-header-info-button');
    await expect(infoButton).toBeVisible({ timeout: 60_000 });
    const sessionHref = page.url();
    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect(infoButton).toBeVisible({ timeout: 60_000 });
    await infoButton.click();
    await expect(page).toHaveURL((url) => url.pathname === infoPath);
    await expect(page.getByTestId('session-info-screen')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('session-info-execution-machine')).toBeVisible({ timeout: 60_000 });

    await page.goto(sessionRouteHref({ sessionHref, suffix: '/info' }), { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL((url) => url.pathname === infoPath);
    await expect(page.getByTestId('session-info-screen')).toBeVisible({ timeout: 60_000 });

    await page.goto(sessionRouteHref({ sessionHref, suffix: '/runs' }), { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('session-agents-screen')).toBeVisible({ timeout: 60_000 });
    await expect(page).toHaveURL((url) => url.pathname === sessionPath && url.searchParams.get('mobileSurface') === 'agents');

    await page.goto(sessionRouteHref({ sessionHref, suffix: '/files' }), { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('session-files-screen')).toBeVisible({ timeout: 60_000 });
    await expect(page).toHaveURL((url) => url.pathname === sessionPath && url.searchParams.get('mobileSurface') === 'browse');
  });
});
