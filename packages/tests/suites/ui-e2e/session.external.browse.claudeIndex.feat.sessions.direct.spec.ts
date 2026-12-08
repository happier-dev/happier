import { expect, test, type Page } from '@playwright/test';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import {
  resolveUiWebBeforeAllTimeoutMs,
  startUiWeb,
  type StartedUiWeb,
} from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import {
  startCliAuthLoginForTerminalConnect,
  type StartedCliTerminalConnect,
} from '../../src/testkit/uiE2e/cliTerminalConnect';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { enableDirectSessionsFeature } from '../../src/testkit/uiE2e/enableDirectSessionsFeature';
import {
  createAccountAndReachConnectMachineState,
  gotoDomContentLoadedWithRetries,
  normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const corpusSize = 10_000;
const candidatePageSize = 50;
const corpusWriteConcurrency = 128;

function candidateId(index: number): string {
  return `e10-session-${String(index).padStart(5, '0')}`;
}

function candidateTitle(index: number): string {
  return `E10 candidate ${String(index).padStart(5, '0')}`;
}

function initialExpectedOrder(): number[] {
  const order: number[] = [];
  for (let pair = (corpusSize / 2) - 1; pair >= 0; pair -= 1) {
    order.push(pair * 2, (pair * 2) + 1);
  }
  return order;
}

async function mapWithConcurrency(
  count: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (nextIndex < count) {
      const index = nextIndex;
      nextIndex += 1;
      await worker(index);
    }
  }));
}

async function writeClaudeCandidate(params: Readonly<{
  claudeConfigDir: string;
  index: number;
  projectIndex: number;
  updatedAtMs: number;
}>): Promise<void> {
  const projectId = `project-${String(params.projectIndex).padStart(3, '0')}`;
  const filePath = join(params.claudeConfigDir, 'projects', projectId, `${candidateId(params.index)}.jsonl`);
  await writeFile(filePath, `${JSON.stringify({
    type: 'user',
    uuid: `e10-user-${params.index}`,
    cwd: `/tmp/e10-project-${projectId}`,
    message: { content: candidateTitle(params.index) },
  })}\n`, 'utf8');
  const updatedAt = new Date(params.updatedAtMs);
  await utimes(filePath, updatedAt, updatedAt);
}

async function createClaudeCandidateCorpus(params: Readonly<{
  claudeConfigDir: string;
  baseMtimeMs: number;
}>): Promise<void> {
  const projectsDir = join(params.claudeConfigDir, 'projects');
  await Promise.all(Array.from({ length: corpusSize / 100 }, (_, projectIndex) => (
    mkdir(join(projectsDir, `project-${String(projectIndex).padStart(3, '0')}`), {
      recursive: true,
    })
  )));

  await mapWithConcurrency(corpusSize, corpusWriteConcurrency, async (index) => {
    await writeClaudeCandidate({
      claudeConfigDir: params.claudeConfigDir,
      index,
      projectIndex: Math.floor(index / 100),
      // Equal-timestamp pairs exercise the native remoteSessionId tie-breaker.
      updatedAtMs: params.baseMtimeMs + Math.floor(index / 2) * 1_000,
    });
  });
}

async function openClaudeBrowse(page: Page): Promise<void> {
  const browseAction = page.getByTestId('external-sessions-browse-button');
  await expect(browseAction).toHaveCount(1, { timeout: 120_000 });
  await browseAction.click();
  await expect(page.getByTestId('direct-sessions-browse-modal')).toHaveCount(1, {
    timeout: 60_000,
  });

  const agentPicker = page.getByTestId('direct-session-provider-picker-trigger');
  await expect(agentPicker).toHaveCount(1, { timeout: 60_000 });
  await agentPicker.focus();
  await agentPicker.press('Enter');
  const claudeOption = page.getByTestId('dropdown-option-claude');
  await expect(claudeOption).toHaveCount(1, { timeout: 60_000 });
  await claudeOption.click();
}

async function closeBrowse(page: Page): Promise<void> {
  const close = page.getByTestId('external-sessions-browse-close');
  await expect(close).toHaveCount(1, { timeout: 60_000 });
  await close.click();
  await expect(page.getByTestId('direct-sessions-browse-modal')).toHaveCount(0, {
    timeout: 60_000,
  });
}

async function expectOrderedBrowsePages(page: Page, expectedOrder: readonly number[]): Promise<void> {
  const rows = page.locator('[data-testid^="direct-session-candidate:"]');
  const firstCandidate = rows.getByText(candidateTitle(expectedOrder[0]!), { exact: true });
  const searchInput = page.getByTestId('direct-session-candidates-search-input');
  const scrollOwner = page.getByTestId('direct-session-candidates:bodyVirtualizedList');

  await expect(firstCandidate, 'the first native page is visible').toBeVisible({ timeout: 180_000 });
  await expect(searchInput).toBeVisible();
  await expect(scrollOwner).toBeVisible();
  await searchInput.focus();

  const readActiveCandidate = () => searchInput.evaluate((input) => {
    const activeId = input.getAttribute('aria-activedescendant');
    const active = activeId ? document.getElementById(activeId) : null;
    const match = active?.textContent?.match(/E10 candidate (\d{5})/);
    return {
      ordinal: match ? Number(match[1]) : null,
      setSize: Number(active?.getAttribute('aria-setsize') ?? '0'),
    };
  });

  // Keyboard navigation exercises the actual visible order and the virtualized
  // window. Crossing into the next page must preserve focus and scroll.
  for (const [index, ordinal] of expectedOrder.entries()) {
    if (index === candidatePageSize) {
      await expect.poll(async () => (await readActiveCandidate()).setSize, {
        message: 'the next native page is appended',
        timeout: 120_000,
      }).toBe(candidatePageSize * 2);
    }

    const scrollBefore = index === candidatePageSize
      ? await scrollOwner.evaluate((node) => node.scrollTop)
      : null;
    await searchInput.press('ArrowDown');
    await expect.poll(async () => (await readActiveCandidate()).ordinal, {
      message: `keyboard row ${index + 1} matches native Browse order`,
    }).toBe(ordinal);

    if (index === 0) {
      expect((await readActiveCandidate()).setSize).toBe(candidatePageSize);
    }
    if (scrollBefore !== null) {
      expect(await scrollOwner.evaluate((node) => node.scrollTop)).toBeGreaterThanOrEqual(scrollBefore);
    }
  }

  await expect(searchInput).toBeFocused();
  expect(await scrollOwner.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await rows.count()).toBeLessThan(candidatePageSize * 2);
}

test.describe('ui e2e: authenticated Claude Browse ordered pages', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-external-browse-claude-order-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));
  const claudeConfigDir = resolve(join(suiteDir, 'synthetic-claude-home'));
  const corpusBaseMtimeMs = Date.UTC(2026, 0, 1);

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;
  let cliLogin: StartedCliTerminalConnect | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-external-claude-order-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'metro',
    };
    test.setTimeout(Math.max(resolveUiWebBeforeAllTimeoutMs(uiWebEnv), 720_000));
    await mkdir(cliHomeDir, { recursive: true });
    await createClaudeCandidateCorpus({
      claudeConfigDir,
      baseMtimeMs: corpusBaseMtimeMs,
    });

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
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
      },
      skipWorkspacePrebuild: true,
    });
    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await cliLogin?.stop().catch(() => {});
    cliLogin = null;
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('shows exact ordered pages and reads the native source again after daemon restart', async ({
    page,
  }) => {
    test.setTimeout(900_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/UI fixtures');

    const testDir = resolve(join(suiteDir, 'authenticated-claude-order'));
    await mkdir(testDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl, 180_000);
    await createAccountAndReachConnectMachineState({ page });

    cliLogin = await startCliAuthLoginForTerminalConnect({
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: uiBaseUrl,
      waitForConnectUrlReady: false,
      env: {
        ...process.env,
        HOME: cliHomeDir,
        CI: '1',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink',
      },
    });
    await gotoDomContentLoadedWithRetries(page, cliLogin.connectUrl, 180_000);
    await approveTerminalConnect({ page });
    await cliLogin.waitForSuccess();
    await cliLogin.stop().catch(() => {});
    cliLogin = null;

    const startDaemon = async (): Promise<StartedDaemon> => await startTestDaemon({
      testDir,
      happyHomeDir: cliHomeDir,
      snapshotDir: resolve(join(testDir, 'cli-dist')),
      startupTimeoutMs: 120_000,
      env: {
        ...process.env,
        HOME: cliHomeDir,
        CI: '1',
        HAPPIER_HOME_DIR: cliHomeDir,
        HAPPIER_SERVER_URL: server!.baseUrl,
        HAPPIER_WEBAPP_URL: uiBaseUrl!,
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink',
      },
    });
    daemon = await startDaemon();
    await enableDirectSessionsFeature(page, uiBaseUrl);
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/`, 180_000);

    const readDiagnostics = collectBrowserDiagnostics({ page });
    const expectedOrder = initialExpectedOrder();
    try {
      await test.step('Browse the first page and continue in exact native order', async () => {
        await openClaudeBrowse(page);
        await expectOrderedBrowsePages(page, expectedOrder.slice(0, candidatePageSize + 1));
      });

      await test.step('Replace the daemon after adding a native Session to the same source', async () => {
        await closeBrowse(page);
        if (!daemon) throw new Error('missing running daemon fixture');
        const originalDaemonPid = daemon.state.pid;
        await daemon.stop();
        daemon = null;

        await writeClaudeCandidate({
          claudeConfigDir,
          index: corpusSize,
          projectIndex: (corpusSize / 100) - 1,
          updatedAtMs: corpusBaseMtimeMs + corpusSize * 1_000,
        });
        daemon = await startDaemon();
        expect(daemon.state.pid).not.toBe(originalDaemonPid);
      });

      await test.step('Reopen Browse and see the new native head followed by the same ordered Sessions', async () => {
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/`, 180_000);
        await openClaudeBrowse(page);
        await expectOrderedBrowsePages(page, [
          corpusSize,
          ...expectedOrder.slice(0, candidatePageSize + 1),
        ]);
      });
    } catch (error) {
      throw appendBrowserDiagnostics(error, readDiagnostics());
    }
  });
});
