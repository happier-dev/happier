import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { waitForDaemonMachineId } from '../../src/testkit/uiE2e/daemonMachineId';
import { ensureSessionReplayForkEnabled } from '../../src/testkit/uiE2e/ensureSessionReplayForkEnabled';
import {
  createSessionFromNewSessionComposer,
  reloadCreatedSessionFromNewSessionComposer,
} from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import {
  fakeClaudeEchoResponseText,
  fakeClaudeFixturePath,
  waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { createAccountAndReachConnectMachineState, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';

const run = createRunDirs({ runLabel: 'ui-e2e' });

function parseSessionIdFromUrl(url: string): string {
  const pathname = new URL(url).pathname;
  const parts = pathname.split('/').filter(Boolean);
  const sessionId = parts[0] === 'session' ? parts[1] : null;
  if (!sessionId) {
    throw new Error(`failed to parse session id from url: ${url}`);
  }
  return sessionId;
}

test.describe('ui e2e: session fork from message', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-fork-from-message-suite');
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

  test('forks from an assistant message and does not show replay seed as a transcript message', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);

    await createAccountAndReachConnectMachineState({ page });

    const testDir = resolve(join(suiteDir, 't1-fork-message'));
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
      },
    });

    await page.goto(cliLogin.connectUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('terminal-connect-approve').click();
    await cliLogin.waitForSuccess();
    await cliLogin.stop().catch(() => {});

    const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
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
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'echo-user-text',
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}`,
      },
    });

    const machineId = await waitForDaemonMachineId({ cliHomeDir });
    const parentPrompt = `fork-parent-1 ${run.runId}`;
    const parentSession = await createSessionFromNewSessionComposer({
      page,
      uiBaseUrl,
      machineId,
      prompt: parentPrompt,
      readiness: 'first-turn-reload-safe',
    });
    const parentSessionId = parentSession.sessionId;

    await reloadCreatedSessionFromNewSessionComposer({ page, session: parentSession });
    const parentInput = await waitForFakeClaudeUserText(fakeClaudeLogPath, text => text.endsWith(parentPrompt));
    const parentResponse = fakeClaudeEchoResponseText(parentInput);
    await expect(page.getByText(parentResponse)).toHaveCount(1, { timeout: 180_000 });

    const parentPrompt2 = `fork-parent-2 ${run.runId}`;
    await page.locator('[data-testid="session-composer-input"]:visible').fill(parentPrompt2);
    await page.locator('[data-testid="session-composer-input"]:visible').press('Enter');
    const secondParentInput = await waitForFakeClaudeUserText(fakeClaudeLogPath, text => text.endsWith(parentPrompt2));
    await expect(page.getByText(fakeClaudeEchoResponseText(secondParentInput))).toHaveCount(1, { timeout: 180_000 });

    await ensureSessionReplayForkEnabled({ page, uiBaseUrl });
    await reloadCreatedSessionFromNewSessionComposer({ page, session: parentSession });

    const targetWrapper = page.locator('[data-testid^="transcript-message-"]').filter({ hasText: parentResponse }).first();
    await expect(targetWrapper).toHaveCount(1, { timeout: 60_000 });
    await targetWrapper.hover();
    const wrapperTestId = await targetWrapper.getAttribute('data-testid');
    if (!wrapperTestId) throw new Error('missing wrapper test id');
    const messageId = wrapperTestId.replace(/^transcript-message-/, '');

    await page.getByTestId(`transcript-message-actions:${messageId}`).getByTestId('plugin-message-actions-overflow').click();
    await page.getByTestId(`transcript-message-fork:${messageId}`).click();
    await page.getByTestId('session-fork-strategy-replay').click();

    await page.waitForURL(
      (url) => {
        try {
          const nextSessionId = parseSessionIdFromUrl(url.toString());
          return nextSessionId !== parentSessionId;
        } catch {
          return false;
        }
      },
      { timeout: 60_000 },
    );
    const childSessionId = parseSessionIdFromUrl(page.url());
    expect(childSessionId).not.toBe(parentSessionId);

    {
      const transcript = page.locator('[data-testid="transcript-chat-list"]:visible').first();
      await expect(transcript.locator(`[data-testid="transcript-fork-divider:${parentSessionId}:${childSessionId}"]`)).toHaveCount(1, { timeout: 120_000 });
    }

    // Hard refresh: fork context should still render without relying on in-memory caches.
    // This matches deep-link scenarios where the child session is opened directly.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('transcript-chat-list')).toHaveCount(1, { timeout: 120_000 });
    {
      const transcript = page.locator('[data-testid="transcript-chat-list"]:visible').first();
      await expect(transcript.locator(`[data-testid="transcript-fork-divider:${parentSessionId}:${childSessionId}"]`)).toHaveCount(1, { timeout: 120_000 });
    }

    await page.waitForFunction(
      (prompt) =>
        Array.from(document.querySelectorAll('[data-testid^="transcript-message-"]')).some((n) =>
          (n.textContent ?? '').includes(String(prompt)),
        ),
      parentPrompt,
      { timeout: 60_000 },
    );

    const transcriptMessageNodes = await page.locator('[data-testid^="transcript-message-"]').evaluateAll((nodes) =>
      nodes.map((n) => {
        const style = window.getComputedStyle(n);
        const rect = n.getBoundingClientRect();
        const visible =
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0;
        return {
          testId: n.getAttribute('data-testid') ?? '',
          text: (n.textContent ?? '').slice(0, 400),
          visible,
        };
      }),
    );
    const visibleTranscriptMessages = transcriptMessageNodes.filter((n) => n.visible);
    expect(visibleTranscriptMessages.some((n) => n.text.includes(parentPrompt))).toBe(true);
    expect(visibleTranscriptMessages.some((n) => n.text.includes(parentPrompt2))).toBe(false);

    const childPrompt = `fork-child-1 ${run.runId}`;
    await page.locator('[data-testid="session-composer-input"]:visible').fill(childPrompt);
    await page.locator('[data-testid="session-composer-input"]:visible').press('Enter');

    await page.waitForFunction(
      (prompt) =>
        Array.from(document.querySelectorAll('[data-testid^="transcript-message-"]')).some((n) =>
          (n.textContent ?? '').includes(String(prompt)),
        ),
      childPrompt,
      { timeout: 60_000 },
    );

    const childInput = await waitForFakeClaudeUserText(fakeClaudeLogPath, text => text.endsWith(childPrompt), {
      timeoutMs: 30_000,
    });
    expect(childInput).toContain(parentPrompt);
    expect(childInput).toContain(parentResponse);
    expect(childInput).not.toContain(parentPrompt2);

    // The child response is prompt-correlated while the read-only ancestor response remains visible.
    await expect(page.getByText(fakeClaudeEchoResponseText(childInput)).first()).toBeVisible({ timeout: 180_000 });
    await expect(page.getByText(parentResponse).first()).toBeVisible({ timeout: 180_000 });

    await expect(
      page.getByText('This session is continuing from a previous Happy session that could not be vendor-resumed.'),
    ).toHaveCount(0, { timeout: 5_000 });

    // Fork-from-user-message semantics: fork before the committed user prompt and restore it as a draft.
    await reloadCreatedSessionFromNewSessionComposer({ page, session: parentSession });

    const userWrapper = page.locator('[data-testid^="transcript-message-"]').filter({ hasText: parentPrompt2 }).first();
    await expect(userWrapper).toHaveCount(1, { timeout: 60_000 });
    await userWrapper.hover();
    const userWrapperTestId = await userWrapper.getAttribute('data-testid');
    if (!userWrapperTestId) throw new Error('missing user wrapper test id');
    const userMessageId = userWrapperTestId.replace(/^transcript-message-/, '');

    await page.getByTestId(`transcript-message-actions:${userMessageId}`).getByTestId('plugin-message-actions-overflow').click();
    await page.getByTestId(`transcript-message-fork:${userMessageId}`).click();
    await page.getByTestId('session-fork-strategy-replay').click();

    await page.waitForURL(
      (url) => {
        try {
          const nextSessionId = parseSessionIdFromUrl(url.toString());
          return nextSessionId !== parentSessionId && nextSessionId !== childSessionId;
        } catch {
          return false;
        }
      },
      { timeout: 60_000 },
    );
    const child2SessionId = parseSessionIdFromUrl(page.url());

    await expect(page.locator('[data-testid="session-composer-input"]:visible')).toHaveText(parentPrompt2, { timeout: 120_000 });
    {
      const transcript = page.locator('[data-testid="transcript-chat-list"]:visible').first();
      await expect(transcript.locator(`[data-testid="transcript-fork-divider:${parentSessionId}:${child2SessionId}"]`)).toHaveCount(1, { timeout: 120_000 });
      await expect(transcript.getByText(parentPrompt2)).toHaveCount(0, { timeout: 60_000 });
    }
  });
});
