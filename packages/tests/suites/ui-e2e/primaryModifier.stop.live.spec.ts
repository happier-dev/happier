import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import type { StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { attachRelayMachineRpcTap } from '../../src/testkit/uiE2e/desktopSetup/relayMachineRpcTap';

const run = createRunDirs({ runLabel: 'ui-e2e-primary-modifier-stop-live' });

test.describe('ui e2e: stop session modifier bypass', () => {
  const suiteDir = run.testDir('primary-modifier-stop-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(600_000);

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET: '1',
        EXPO_PUBLIC_HAPPIER_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-primary-modifier-stop-${run.runId}`,
        EXPO_PUBLIC_POSTHOG_KEY: '',
        EXPO_PUBLIC_POSTHOG_API_KEY: '',
        HAPPIER_E2E_UI_WEB_MODE: 'export',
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

  test('keeps modifier bypass and ordinary prompts distinct on header, row and info controls', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');
    const diagnostics = collectBrowserDiagnostics({ page });
    const rpcTap = await attachRelayMachineRpcTap(page);
    const primaryModifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const modifierLabel = process.platform === 'darwin' ? 'CMD' : 'CTRL';
    const nonLocalResponses: string[] = [];
    const isLocal = (url: string) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);
    page.on('response', response => {
      if (!isLocal(response.url())) nonLocalResponses.push(new URL(response.url()).origin);
    });
    await page.routeWebSocket(url => !isLocal(url.toString()), route => route.close());
    await page.route('**/*', route => (
      isLocal(route.request().url()) ? route.continue() : route.abort()
    ));
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const testDir = resolve(join(suiteDir, 'stop-flow'));
      const cliHome = resolve(join(testDir, 'cli-home'));
      await mkdir(cliHome, { recursive: true });
      await writeFile(resolve(join(cliHome, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');
      daemon = await authenticateAndStartDaemon({ page, testDir, cliHomeDir: cliHome,
        serverUrl: server.baseUrl, uiBaseUrl, extraEnv: {
          HAPPIER_PUBLIC_SERVER_URL: server.baseUrl, HAPPIER_LOCAL_SERVER_URL: server.baseUrl, HOME: cliHome,
          HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir, HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
          HAPPIER_E2E_FAKE_CLAUDE_LOG: resolve(join(testDir, 'fake-claude.jsonl')),
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-stop-${run.runId}`,
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-stop-invocation-${run.runId}`,
        } });
      const repoDir = resolve(join(testDir, 'repo'));
      await mkdir(repoDir, { recursive: true });
      const sessionId = await spawnSessionFromDaemon({ daemon, directory: repoDir });
      await page.goto(`${uiBaseUrl}/session/${sessionId}?happier_hmr=0`, { waitUntil: 'domcontentloaded' });
      const menu = page.getByTestId('session-header-action-menu-trigger');
      await expect(menu).toBeVisible({ timeout: 120_000 });
      const stopItem = page.getByTestId('dropdown-option-ui_session_stop');
      const stopCalls = () => rpcTap.calls().filter(call => call.method.endsWith(':stop-session') || call.method.endsWith(':killSession'));
      const warningBody = `Holding ${modifierLabel} while clicking this control will bypass confirmation. You only need to acknowledge this once on this device. It applies to stopping sessions, removing messages, and sending messages now.`;
      const ordinaryStopConfirm = 'Are you sure you want to stop this session?';
      await menu.click();
      await expect(stopItem).toBeVisible({ timeout: 30_000 });
      await stopItem.click({ modifiers: [primaryModifier] });
      await expect(page.getByRole('heading', { name: 'Warning', exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(warningBody, { exact: true })).toBeVisible();
      await expect(page.getByTestId('web-modal-cancel')).toHaveText('Cancel');
      await expect(page.getByTestId('web-modal-confirm')).toHaveText('Acknowledge');
      await page.screenshot({ path: testInfo.outputPath('primary-modifier-stop-warning.png') });
      const before = stopCalls().length;
      await page.getByTestId('web-modal-cancel').click();
      await expect(page.getByTestId('web-modal-cancel')).toHaveCount(0);
      expect(stopCalls()).toHaveLength(before);
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toHaveCount(0);
      await menu.click();
      await expect(stopItem).toBeVisible({ timeout: 30_000 });
      await stopItem.click({ modifiers: [primaryModifier] });
      await expect(page.getByRole('heading', { name: 'Warning', exact: true })).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('web-modal-confirm').click();
      await expect(page.getByTestId('web-modal-confirm')).toHaveCount(0);
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toHaveCount(0);
      await expect.poll(() => stopCalls().length, { timeout: 60_000 }).toBe(before + 1);
      await expect.poll(() => stopCalls().at(-1)?.ack !== null, { timeout: 60_000 }).toBe(true);
      expect(stopCalls().at(-1)?.ack?.ok).toBe(true);
      const nextSession = await spawnSessionFromDaemon({ daemon: daemon!, directory: repoDir });
      await page.goto(`${uiBaseUrl}/session/${nextSession}?happier_hmr=0`, { waitUntil: 'domcontentloaded' });
      await expect(menu).toBeVisible({ timeout: 120_000 });
      await menu.click();
      await expect(stopItem).toBeVisible({ timeout: 30_000 });
      await stopItem.click();
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('web-modal-cancel').click();
      expect(stopCalls()).toHaveLength(before + 1);
      await menu.click();
      await expect(stopItem).toBeVisible({ timeout: 30_000 });
      await stopItem.click({ modifiers: [primaryModifier] });
      await expect(page.getByRole('heading', { name: 'Warning', exact: true })).toHaveCount(0);
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toHaveCount(0);
      await expect.poll(() => stopCalls().length, { timeout: 60_000 }).toBe(before + 2);
      await expect.poll(() => stopCalls().at(-1)?.ack !== null, { timeout: 60_000 }).toBe(true);
      expect(stopCalls().at(-1)?.ack?.ok).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('primary-modifier-stop-complete.png') });

      const rowSession = await spawnSessionFromDaemon({ daemon: daemon!, directory: repoDir });
      await page.goto(`${uiBaseUrl}/session/${rowSession}?happier_hmr=0`, { waitUntil: 'domcontentloaded' });
      const sessionRow = page.getByTestId(`session-list-item-${rowSession}`);
      await expect(sessionRow).toBeVisible({ timeout: 120_000 });
      await sessionRow.hover();
      const rowMoreMenu = sessionRow.getByTestId('session-item-more-menu');
      await expect(rowMoreMenu).toBeVisible({ timeout: 30_000 });
      await rowMoreMenu.click();
      await expect(stopItem).toBeVisible();
      await stopItem.click();
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toBeVisible();
      await page.getByTestId('web-modal-cancel').click();
      expect(stopCalls()).toHaveLength(before + 2);
      await sessionRow.hover();
      await rowMoreMenu.click();
      await stopItem.click({ modifiers: [primaryModifier] });
      await expect(page.getByRole('heading', { name: 'Warning', exact: true })).toHaveCount(0);
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toHaveCount(0);
      await expect.poll(() => stopCalls().length, { timeout: 60_000 }).toBe(before + 3);
      await expect.poll(() => stopCalls().at(-1)?.ack?.ok, { timeout: 60_000 }).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('primary-modifier-row-stop-complete.png') });

      const infoSession = await spawnSessionFromDaemon({ daemon: daemon!, directory: repoDir });
      await page.goto(`${uiBaseUrl}/session/${infoSession}?happier_hmr=0`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('session-header-info-button')).toBeVisible({ timeout: 120_000 });
      await page.getByTestId('session-header-info-button').click();
      await expect(page.getByTestId('session-info-screen')).toBeVisible();
      const infoStop = page.getByTestId('sessionInfo.stopSession');
      await expect(infoStop).toBeVisible({ timeout: 30_000 });
      await infoStop.click();
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toBeVisible();
      await page.getByTestId('web-modal-cancel').click();
      expect(stopCalls()).toHaveLength(before + 3);
      await infoStop.click({ modifiers: [primaryModifier] });
      await expect(page.getByRole('heading', { name: 'Warning', exact: true })).toHaveCount(0);
      await expect(page.getByText(ordinaryStopConfirm, { exact: true })).toHaveCount(0);
      await expect.poll(() => stopCalls().length, { timeout: 60_000 }).toBe(before + 4);
      await expect.poll(() => stopCalls().at(-1)?.ack?.ok, { timeout: 60_000 }).toBe(true);
      expect(nonLocalResponses).toEqual([]);
    } catch (error) { throw appendBrowserDiagnostics(error, diagnostics()); }
  });
});
