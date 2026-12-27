import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { test, expect, type Page } from '@playwright/test';
import { appendFile, mkdir, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { attachRelayMachineRpcTap } from '../../src/testkit/uiE2e/desktopSetup/relayMachineRpcTap';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { enableDirectSessionsFeature } from '../../src/testkit/uiE2e/enableDirectSessionsFeature';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';

const run = createRunDirs({ runLabel: 'ui-e2e' });

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

test.describe('ui e2e: direct sessions browse/open/tail', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-direct-browse-open-tail-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));
  const directFixturesDir = resolve(join(suiteDir, 'direct-fixtures'));
  const claudeConfigDir = resolve(join(directFixturesDir, '.claude'));
  const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', 'proj-direct-ui', 'sess-ui-direct.jsonl'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(540_000);
    await mkdir(cliHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', 'proj-direct-ui'), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'direct-u1', cwd: '/tmp/direct-ui-project', message: { content: 'older direct fixture message' } }),
        jsonlLine({ type: 'assistant', uuid: 'direct-a1', cwd: '/tmp/direct-ui-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'older direct fixture reply' }] } }),
        jsonlLine({ type: 'user', uuid: 'direct-u2', cwd: '/tmp/direct-ui-project', message: { content: 'latest direct fixture message' } }),
        jsonlLine({ type: 'assistant', uuid: 'direct-a2', cwd: '/tmp/direct-ui-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'latest direct fixture reply' }] } }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  async function openBrowse(page: Page, testDir: string, provider: 'claude' | 'pi') {
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');
    const cliHomeDir = join(testDir, 'cli-home');
    await mkdir(cliHomeDir, { recursive: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(uiBaseUrl, { waitUntil: 'domcontentloaded' });
    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: uiBaseUrl,
      env: {
        ...process.env,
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
        HAPPIER_VARIANT: 'dev',
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        PI_CODING_AGENT_DIR: join(testDir, 'pi'),
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: resolve(join(testDir, 'fake-claude.jsonl')),
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}-browse`,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    await enableDirectSessionsFeature(page, uiBaseUrl);

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/`);
    await expect(page.getByTestId('sessions-list-storage-tab:direct')).toHaveCount(1, { timeout: 120_000 });
    await page.getByTestId('sessions-list-storage-tab:direct').click();

    await expect(page.getByTestId('direct-sessions-browse-button')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('direct-sessions-browse-button').click();
    await expect(page.getByTestId('direct-sessions-browse-modal')).toHaveCount(1, { timeout: 60_000 });

    await expect(page.getByTestId('direct-session-provider-picker-trigger')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('direct-session-provider-picker-trigger').focus();
    await page.getByTestId('direct-session-provider-picker-trigger').press('Enter');
    const option = page.getByTestId(`dropdown-option-${provider}`);
    await expect(option).toHaveCount(1, { timeout: 60_000 });
    await option.click();
  }

  test('keeps Direct pagination available after a search change during load more', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const diagnostics = collectBrowserDiagnostics({ page });
    const tap = await attachRelayMachineRpcTap(page);
    const testDir = join(suiteDir, 'pi-search-change-during-page');
    // Only s0 matches by directory in fast search. All 52 titles match full search.
    await Promise.all(Array.from({ length: 52 }, async (_, index) => {
      const dir = join(testDir, 'pi', 'sessions', index === 0 ? 'needle' : 'project');
      await mkdir(dir, { recursive: true });
      const id = `s${index}`;
      const file = join(dir, `${id}.jsonl`);
      await writeFile(file,
        jsonlLine({ type: 'session', id, cwd: '/tmp/direct-ui-project', version: 3 }) +
        jsonlLine({ type: 'message', id: 'm1', message: { role: 'user', content: `needle ${id}` } }),
      );
      const time = 1_700_000_000 + index;
      await utimes(file, time, time);
    }));

    try {
      await openBrowse(page, testDir, 'pi');
      const loadMore = page.getByTestId('direct-session-candidates-load-more');
      await expect(page.getByTestId('direct-session-candidate:s2')).toBeVisible();
      const listMethod = RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST;
      const oldPage = tap.holdNextResponse(listMethod);
      await loadMore.click();
      const releaseOldPage = await oldPage;
      await page.getByTestId('direct-session-candidates-search-input').fill('needle');
      await expect(page.getByTestId('direct-session-candidate:s0')).toBeVisible();
      await expect(page.getByTestId('direct-session-candidates-search-augmenting')).toHaveCount(0);
      await expect(loadMore).toBeVisible();
      releaseOldPage();
      await loadMore.screenshot({ path: testInfo.outputPath('search-load-more.png') });
      await expect(loadMore).toBeEnabled();
      const nextPage = tap.holdNextResponse(listMethod);
      await loadMore.click();
      const releaseNextPage = await nextPage;
      const remaining = page.getByTestId('direct-session-candidate:s1');
      await expect(remaining).toHaveCount(0);
      releaseNextPage();
      await expect(remaining).toBeVisible();
      await expect(loadMore).toHaveCount(0);
      await remaining.screenshot({ path: testInfo.outputPath('search-loaded-session.png') });
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });

  test('keeps one Pi directory match across full search pages and opens its transcript', async ({ page }) => {
    test.setTimeout(180_000);
    const testDir = join(suiteDir, 'pi-search-page-overlap');
    for (let i = 0; i <= 50; i++) {
      const dir = join(testDir, 'pi', 'sessions', i === 0 ? '--needle--' : '--project--');
      await mkdir(dir, { recursive: true });
      const id = `s${i}`;
      const file = join(dir, `${id}.jsonl`);
      const timestamp = new Date(1_700_000_000_000 + i * 1000);
      await writeFile(file,
        jsonlLine({ type: 'session', version: 3, id, timestamp, cwd: '/project' })
        + jsonlLine({ type: 'message', id: 'm1', parentId: null, timestamp,
          message: { role: 'user', content: i === 0 ? 'Original Pi message' : `needle ${i}` } }),
      );
      await utimes(file, timestamp, timestamp);
    }

    const diagnostics = collectBrowserDiagnostics({ page });
    await openBrowse(page, testDir, 'pi');
    const rows = page.getByTestId(/^direct-session-candidate:/);
    await expect(rows).toHaveCount(50);
    await page.getByTestId('direct-session-candidates-search-input').fill('needle');
    await expect(rows).toHaveCount(51);
    const oldest = page.getByTestId('direct-session-candidate:s0');
    await expect(oldest).toHaveCount(1);
    const more = page.getByTestId('direct-session-candidates-load-more');
    await more.click();
    await expect(more).toHaveCount(0);
    await expect(rows).toHaveCount(51);
    await expect(oldest).toHaveCount(1);
    expect(diagnostics()).not.toMatch(/two children with the same key/i);
    await test.info().attach('Pi search last page', { body: await page.screenshot(), contentType: 'image/png' });
    await oldest.click();
    await expect(page.getByTestId('transcript-chat-list').getByText('Original Pi message')).toBeVisible();
  });

  test('links a provider-backed direct session and follows appended provider log lines', async ({ page }) => {
    test.setTimeout(180_000);
    await openBrowse(page, resolve(join(suiteDir, 't1-direct-browse-open-tail')), 'claude');

    await expect(page.getByText('older direct fixture message')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId('direct-session-candidate:sess-ui-direct')).toHaveCount(1, { timeout: 120_000 });
    await page.getByTestId('direct-session-candidate:sess-ui-direct').click();

    await expect(page.getByTestId('transcript-chat-list')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByText('latest direct fixture message')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByText('latest direct fixture reply')).toHaveCount(1, { timeout: 60_000 });

    await appendFile(
      claudeSessionFile,
      jsonlLine({
        type: 'user',
        uuid: 'direct-u3',
        cwd: '/tmp/direct-ui-project',
        message: { content: 'tail appended direct fixture message' },
      }),
      'utf8',
    );

    await expect(page.getByText('tail appended direct fixture message')).toHaveCount(1, { timeout: 60_000 });
  });

  test('takes over + persists a linked direct session from the send intercept and moves it to the persisted tab', async ({ page }) => {
    test.setTimeout(180_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    const testDir = resolve(join(suiteDir, 't2-direct-browse-takeover-persist'));
    const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
    await mkdir(testDir, { recursive: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(uiBaseUrl, { waitUntil: 'domcontentloaded' });
    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: uiBaseUrl,
      env: {
        ...process.env,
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
        HAPPIER_VARIANT: 'dev',
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}-persist`,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    await enableDirectSessionsFeature(page, uiBaseUrl);

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/`);
    await expect(page.getByTestId('sessions-list-storage-tab:direct')).toHaveCount(1, { timeout: 120_000 });
    await page.getByTestId('sessions-list-storage-tab:direct').click();
    await page.getByTestId('direct-sessions-browse-button').click();
    await expect(page.getByTestId('direct-sessions-browse-modal')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId('direct-session-provider-picker-trigger')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('direct-session-provider-picker-trigger').focus();
    await page.getByTestId('direct-session-provider-picker-trigger').press('Enter');
    await expect(page.getByTestId('dropdown-option-claude')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('dropdown-option-claude').click();
    await expect(page.getByTestId('direct-session-candidate:sess-ui-direct')).toHaveCount(1, { timeout: 120_000 });
    await page.getByTestId('direct-session-candidate:sess-ui-direct').click();

    await expect(page.locator('textarea[data-testid="session-composer-input"]:visible')).toHaveCount(1, { timeout: 120_000 });
    const sessionUrl = new URL(page.url());
    const sessionIdMatch = sessionUrl.pathname.match(/\/session\/([^/]+)/);
    if (!sessionIdMatch?.[1]) {
      throw new Error(`expected session route after linking direct session, got ${page.url()}`);
    }
    const sessionId = decodeURIComponent(sessionIdMatch[1]);

    await page.locator('textarea[data-testid="session-composer-input"]:visible').fill('persist this direct session from ui');
    await page.locator('textarea[data-testid="session-composer-input"]:visible').press('Enter');

    await expect(page.getByTestId('direct-session-takeover-dialog-persist')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('direct-session-takeover-dialog-persist').click();

    await expect(page.getByTestId('direct-session-takeover-dialog-persist')).toHaveCount(0, { timeout: 120_000 });
    await expect(page.getByTestId('session-chatFooter-takeOverPersist')).toHaveCount(0, { timeout: 120_000 });

    await page.getByTestId('sessions-list-storage-tab:direct').click();
    await expect(page.getByTestId(`session-list-item-${sessionId}`)).toHaveCount(0, { timeout: 120_000 });

    await page.getByTestId('sessions-list-storage-tab:persisted').click();
    await expect(page.getByTestId(`session-list-item-${sessionId}`)).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByText('persist this direct session from ui')).toHaveCount(1, { timeout: 120_000 });
  });
});
