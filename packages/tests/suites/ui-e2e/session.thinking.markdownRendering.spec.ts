import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import {
  createSessionFromNewSessionComposer,
  reloadCreatedSessionFromNewSessionComposer,
} from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';

const run = createRunDirs({ runLabel: 'ui-e2e' });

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

async function readComputedStylesForLocator(locator: Locator): Promise<{ fontSize: string; color: string }> {
  return locator.evaluate((el) => {
    const node = el as unknown as HTMLElement;
    const cs = window.getComputedStyle(node);
    return { fontSize: cs.fontSize, color: cs.color };
  });
}

test.describe('ui e2e: thinking markdown rendering', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-thinking-markdown-suite');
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

  test('renders streamed thinking markdown with stable whitespace and inline-code styles', async ({ page }) => {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);

    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const testDir = resolve(join(suiteDir, 't1-thinking-markdown'));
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
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: `fake-claude-invocation-${run.runId}`,
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'thinking-markdown-stream',
      },
    });

    const machineId = await waitForLatestMachineId({ suiteDir, timeoutMs: 120_000 });
    const session = await createSessionFromNewSessionComposer({
      page,
      uiBaseUrl,
      machineId,
      prompt: `thinking markdown ${run.runId}`,
      readiness: 'first-turn-reload-safe',
    });

    await reloadCreatedSessionFromNewSessionComposer({ page, session });

    await expect(page.getByTestId('transcript-thinking-header').first()).toBeVisible({ timeout: 180_000 });
    await page.getByTestId('transcript-thinking-header').first().click();
    await expect(page.getByTestId('transcript-thinking-body-markdown').first()).toBeVisible({ timeout: 60_000 });

    const body = page.getByTestId('transcript-thinking-body-markdown').first();

    // Basic sanity: headings/text are present and markdown delimiters are not shown literally.
    await expect(body).toContainText('Considering Codex functionalities');
    await expect(body).toContainText('Exploring reasoning options');
    await expect(body).toContainText('Considering commands and tools');
    await expect(body).toContainText('git diff');
    await expect(body).toContainText('curl -I https://example.com');

    const text = (await body.innerText()).trim();
    expect(text).not.toContain('**');
    expect(text).not.toContain('```');

    // Guard against missing boundary whitespace from streamed thinking merges.
    expect(text).not.toContain('it.Exploring');
    expect(text).not.toContain('".Considering');
    expect(text).not.toContain('.Considering');

    // Inline code should not render at a different size/color than the surrounding thinking text.
    const inlineCode = body.getByText('git diff', { exact: true });
    const surrounding = body.getByText('In Codex, I can perform', { exact: false });
    await expect(inlineCode).toHaveCount(1, { timeout: 60_000 });
    await expect(surrounding).toHaveCount(1, { timeout: 60_000 });
    const codeStyle = await readComputedStylesForLocator(inlineCode);
    const surroundingStyle = await readComputedStylesForLocator(surrounding);
    expect(codeStyle.fontSize).toBe(surroundingStyle.fontSize);
    expect(codeStyle.color).toBe(surroundingStyle.color);

    await test.step('expand, zoom, pan, fit, and dismiss the Mermaid diagram', async () => {
      const expand = page.getByTestId('mermaid-expand-button');
      await expect(expand).toBeVisible();
      await expand.click();
      const viewer = page.getByTestId('mermaid-viewer');
      await expect(viewer).toBeVisible();
      const diagram = viewer.getByTestId('mermaid-viewer-diagram');
      await expect(diagram.frameLocator('iframe').getByText('Ready for release')).toBeVisible();
      const viewport = viewer.getByTestId('mermaid-viewer-viewport');
      const readDiagramLayout = async () => {
        const [viewportBox, diagramBox] = await Promise.all([viewport.boundingBox(), diagram.boundingBox()]);
        if (!viewportBox || !diagramBox) throw new Error('Mermaid viewer has no layout');
        const centerX = viewportBox.x + viewportBox.width / 2;
        return {
          centerX,
          centerY: viewportBox.y + viewportBox.height / 2,
          widthRatio: diagramBox.width / viewportBox.width,
          offsetX: diagramBox.x + diagramBox.width / 2 - centerX,
        };
      };
      // The wide fixture fits to the viewport width, even while the modal opens.
      await expect.poll(async () => (await readDiagramLayout()).widthRatio).toBeCloseTo(1);

      const zoomIn = viewer.getByTestId('mermaid-zoom-in');
      await expect(zoomIn).toBeEnabled();
      await zoomIn.click();
      await expect.poll(async () => (await readDiagramLayout()).widthRatio).toBeGreaterThan(1.2);

      const { centerX, centerY } = await readDiagramLayout();
      await page.mouse.move(centerX, centerY);
      await page.mouse.down();
      await page.mouse.move(centerX - 100, centerY, { steps: 10 });
      await page.mouse.up();
      await expect.poll(async () => (await readDiagramLayout()).offsetX).toBeLessThan(-20);

      await viewer.getByTestId('mermaid-fit').click();
      await expect.poll(async () => (await readDiagramLayout()).widthRatio).toBeCloseTo(1);
      await expect.poll(async () => Math.abs((await readDiagramLayout()).offsetX)).toBeLessThan(1);
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
      await expect(expand).toBeVisible();
    });
  });
});
