import { test, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { acknowledgeTerminalConnectSuccessIfPresent } from '../../src/testkit/uiE2e/acknowledgeTerminalConnectSuccessIfPresent';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';
import { createAccountAndReachConnectMachineState, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents, type FakeClaudeLogEvent } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const initialUiNavigationTimeoutMs = 240_000;

function includesUserGuidance(event: FakeClaudeLogEvent, guidance: string): boolean {
  return event.type === 'sdk_stdin' && event.messageType === 'user'
    && typeof event.userTextPreview === 'string'
    && event.userTextPreview.split('\n').includes(guidance);
}

test.describe('ui e2e: permission prompts (composer card)', () => {
  const suiteDir = run.testDir('permission-prompts-composer-card-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      HAPPIER_E2E_UI_WEB_MODE: 'metro',
      HAPPIER_E2E_UI_WEB_NO_DEV: '0',
      HAPPIER_E2E_UI_WEB_BASE_URL_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_BASE_URL_TIMEOUT_MS ?? '480000',
      HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        // Keep web create-account stable (binding signature is not reliably available on web).
        HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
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

  const cases = [
    { key: 'jump', scenario: 'permission-prompt-write', title: 'navigates from the composer permission card and settles the native runner approval' },
    { key: 'redirect', scenario: 'permission-redirect-write', title: 'declines the composer card occurrence and delivers drafted guidance once' },
    { key: 'plan-feedback', scenario: 'permission-redirect-plan', title: 'delivers draft guidance in the native plan denial and records it once' },
  ] as const;
  for (const flow of cases) test(flow.title, async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    const testDir = resolve(join(suiteDir, `composer-card-${flow.key}`));
    const cliHomeDir = resolve(join(testDir, 'cli-home'));
    await mkdir(cliHomeDir, { recursive: true });
    const permissionOutputPath = resolve(join(testDir, 'permission-approved.txt'));

    let cliLogin: StartedCliTerminalConnect | null = null;
    let thrown: unknown = null;
    try {
      await gotoDomContentLoadedWithRetries(page, uiBaseUrl, initialUiNavigationTimeoutMs);
      await createAccountAndReachConnectMachineState({ page });

      cliLogin = await startCliAuthLoginForTerminalConnect({
        testDir,
        cliHomeDir,
        serverUrl: server.baseUrl,
        webappUrl: uiBaseUrl,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_VARIANT: 'dev',
        },
      });

      await gotoDomContentLoadedWithRetries(page, cliLogin.connectUrl, 90_000);
      await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
      await page.getByTestId('terminal-connect-approve').click();
      await cliLogin.waitForSuccess();
      await acknowledgeTerminalConnectSuccessIfPresent(page);

      const fakeClaudePath = fakeClaudeFixturePath();
      const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
      const planGuidance = 'Please add failure coverage to the plan';
      const fixtureEnvironment = {
        CLAUDE_CONFIG_DIR: resolve(join(testDir, 'claude-config')),
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}-${flow.key}`,
        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}-${flow.key}`,
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: flow.scenario,
        HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: permissionOutputPath,
        ...(flow.key === 'plan-feedback' ? { HAPPIER_E2E_FAKE_CLAUDE_EXPECTED_FEEDBACK: planGuidance } : {}),
      };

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
          ...fixtureEnvironment,
        },
      });

      await page.goto(`${uiBaseUrl}/`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('session-getting-started-kind-start_daemon')).toHaveCount(0, { timeout: 120_000 });

      if (!daemon) throw new Error('missing daemon fixture');
      const sessionId = await spawnSessionFromDaemon({
        daemon,
        directory: repoRootDir(),
        request: {
          terminal: { mode: 'plain' },
          environmentVariables: fixtureEnvironment,
        },
      });

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/session/${sessionId}`, 120_000);
      await expect(page.getByTestId('session-composer-input')).toHaveCount(1, { timeout: 120_000 });
      await page.getByTestId('session-composer-input').fill(`trigger permission prompt ${run.runId}`);
      await expect(page.getByTestId('session-composer-send')).toBeEnabled({ timeout: 60_000 });
      await page.getByTestId('session-composer-send').click();
      const card = page.getByTestId('permission-prompt-card');
      await expect(card).toHaveCount(1, { timeout: 180_000 });
      if (flow.key !== 'plan-feedback') {
        await expect(card.getByText('This file is outside the project directory.', { exact: true })).toBeVisible();
      }

      if (flow.key === 'plan-feedback') {
        await page.getByTestId('session-composer-input').fill(planGuidance);
        const submit = page.getByRole('button', { name: 'Decline and send', exact: true });
        await expect(submit).toBeEnabled();
        await submit.click();
        await expect(card).toHaveCount(0, { timeout: 120_000 });
        await expect(page.getByTestId('session-composer-input')).toHaveValue('');
        await expect(page.getByText(planGuidance, { exact: true })).toHaveCount(1, { timeout: 120_000 });
        await expect.poll(async () => {
          const events = await readFakeClaudeLogEvents(fakeClaudeLogPath);
          return events.flatMap(event => event.type === 'permission_plan_answer'
            ? [event.behavior === 'deny' && event.feedbackMatches === true ? 'native feedback' : 'different answer']
            : includesUserGuidance(event, planGuidance) ? ['follow-up'] : []);
        }, { timeout: 120_000 }).toEqual(['native feedback']);
        return;
      }

      if (flow.key === 'redirect') {
        const guidance = 'Please summarize the file instead';
        await page.getByTestId('session-composer-input').fill(guidance);
        const submit = page.getByRole('button', { name: 'Decline and send', exact: true });
        await expect(submit).toBeEnabled();
        await submit.click();
        await expect(card).toHaveCount(0, { timeout: 120_000 });
        await expect(page.getByText(guidance, { exact: true })).toHaveCount(1, { timeout: 120_000 });
        await expect.poll(async () => {
          const events = await readFakeClaudeLogEvents(fakeClaudeLogPath);
          return events.flatMap(event => event.type === 'permission_write_answer' ? [event.behavior]
            : includesUserGuidance(event, guidance) ? ['guidance'] : []);
        }, { timeout: 120_000 }).toEqual(['deny', 'guidance']);
        return;
      }

      await page.getByTestId('permission-prompt-view-tool').click();

      await page.waitForURL((url) => {
        const sid = `/session/${sessionId}`;
        const pathname = url.pathname;
        if (!pathname.startsWith(sid)) return false;
        if (pathname.includes('/message/')) return true;
        if (pathname === sid && url.searchParams.has('jumpSeq')) return true;
        return false;
      }, { timeout: 120_000 });

      expect(page.url()).toContain(`/session/${sessionId}`);

      await expect(page.getByTestId('permission-footer.allow')).toBeEnabled({ timeout: 60_000 });
      await page.getByTestId('permission-footer.allow').click();
      await expect(page.getByTestId('permission-prompt-card')).toHaveCount(0, { timeout: 120_000 });
      await expect(page.getByTestId('permission-footer.action-error')).toHaveCount(0);
      await expect.poll(
        async () => await readFile(permissionOutputPath, 'utf8').catch(() => null),
        { timeout: 120_000 },
      ).toBe('hello from ui e2e 1');
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      await cliLogin?.stop().catch(() => {});
      await daemon?.stop().catch(() => {});
      daemon = null;
      if (thrown) {
        await testInfo.attach('note.txt', { body: 'permission prompt composer card e2e failed', contentType: 'text/plain' });
      }
    }
  });
});
