import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { browserSandbox } from '../../scripts/playwrightRunnerTestApi.mjs';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { enableDirectSessionsFeature } from '../../src/testkit/uiE2e/enableDirectSessionsFeature';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';

// This suite also runs via --browser webkit, which does not use Chromium's media setup.
test.use({ launchOptions: { ...browserSandbox, args: [] }, permissions: [] });

const run = createRunDirs({ runLabel: 'ui-e2e' });
const tableText = '| A | B |\n| ---: | --- |\n| 界 | <& |\n| 👩‍💻 | x |';
const alignedText = ' A  B\n界  <&\n👩‍💻  x';

async function observeClipboardBoundary(page: Page) {
  await page.evaluate(() => {
    const write = navigator.clipboard.write.bind(navigator.clipboard);
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    document.body.dataset.tableClipboardWrites = '0';
    document.body.dataset.tableClipboardPlainWrites = '0';
    navigator.clipboard.writeText = text => {
      const { dataset } = document.body;
      dataset.tableClipboardPlainWrites = String(Number(dataset.tableClipboardPlainWrites) + 1);
      return writeText(text);
    };
    navigator.clipboard.write = items => {
      const { dataset } = document.body;
      dataset.tableClipboardWrites = String(Number(dataset.tableClipboardWrites) + 1);
      if (navigator.userActivation) dataset.tableClipboardUserActivation = String(navigator.userActivation.isActive);
      if (dataset.tableClipboardRefuse === 'true') return Promise.reject(new DOMException('Refused in fixture', 'NotAllowedError'));
      return write(items);
    };
    const recipient = document.createElement('div');
    recipient.contentEditable = 'true';
    recipient.dataset.testid = 'table-clipboard-recipient';
    recipient.addEventListener('paste', event => {
      event.preventDefault();
      recipient.dataset.pasted = JSON.stringify({
        plain: event.clipboardData?.getData('text/plain'),
        html: event.clipboardData?.getData('text/html'),
      });
    });
    document.body.appendChild(recipient);
  });
}

async function pasteIntoRecipient(page: Page): Promise<{ plain: string; html: string }> {
  const recipient = page.getByTestId('table-clipboard-recipient');
  await recipient.evaluate(element => delete element.dataset.pasted);
  await recipient.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await expect(recipient).toHaveAttribute('data-pasted', /"plain"/);
  return JSON.parse((await recipient.getAttribute('data-pasted'))!);
}

async function pasteAtSelection(page: Page, editor: Locator, payload: string, start: number, end: number) {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.evaluate(() => {
    const source = document.createElement('textarea');
    source.dataset.testid = 'composer-paste-source';
    source.style.position = 'fixed';
    source.style.top = '0';
    source.style.left = '0';
    document.body.appendChild(source);
  });
  const source = page.getByTestId('composer-paste-source');
  await source.fill(payload);
  await source.press(`${mod}+A`);
  await source.press(`${mod}+C`);
  await source.evaluate(element => element.remove());
  await editor.focus();
  await editor.evaluate((element, range) => {
    const text = element.querySelector('p')?.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error('Expected the mounted composer text node');
    window.getSelection()!.setBaseAndExtent(text, range.start, text, range.end);
  }, { start, end });
  await page.keyboard.press(`${mod}+V`);
}

async function assertEditablePastedFile(page: Page, editor: Locator, reloadSession: () => Promise<void>): Promise<string> {
  const content = '👩\u200d💻'.repeat(3200) + '\nLast line';
  const overlay = page.getByTestId('pasted-text-attachment-editor');
  const body = overlay.getByTestId('pasted-text-attachment-content');
  const chip = editor.getByRole('button', { name: 'Pasted text #1' });
  const tray = page.getByRole('button', { name: 'Pasted text #1', exact: true })
    .and(page.locator(':not([data-composer-chip])'));
  const draft = 'Before selected after';
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const undo = () => editor.press(`${mod}+z`);
  const redo = () => editor.press(`${mod}+Shift+z`);
  async function expectPastedContent(expected: string) {
    await expect(chip).toHaveCount(1);
    await expect(tray).toHaveCount(1);
    await tray.click();
    await expect(body).toHaveValue(expected);
    await body.press('Escape');
    await expect(overlay).toBeHidden();
  }

  await editor.fill(draft);
  await pasteAtSelection(page, editor, '\u200b\ufeff', 7, 15);
  await expect(page.getByTestId('pasted-text-notice')).toHaveText('Clipboard has no visible text');
  await expect(editor).toHaveText(draft);
  await pasteAtSelection(page, editor, `\u200b${content}\ufeff`, 7, 15);
  await expect(chip).toBeVisible();
  await expect(tray).toBeVisible();
  await expect(editor).toHaveText('Before Pasted text #1 after');
  await chip.focus();
  await chip.press('Enter');
  await expect(body).toHaveValue(content);
  await expect(overlay).toContainText('2 lines');
  await overlay.getByTestId('pasted-text-attachment-save').click();
  await expect(overlay).toBeHidden();
  await expect(chip).toBeFocused();

  const edited = 'Edited file e\u0301\u2060👩\u200d💻\n';
  await tray.click();
  await body.fill(edited);
  await overlay.getByTestId('pasted-text-attachment-save').click();
  await expect(overlay).toBeHidden();
  await expect(tray).toBeFocused();
  await undo();
  await expectPastedContent(content);
  await redo();
  await expectPastedContent(edited);
  await reloadSession();
  await expect(chip).toHaveCount(1);
  await tray.click();
  await expect(body).toHaveValue(edited);
  await overlay.getByTestId('pasted-text-attachment-inline').click();
  await expect(chip).toHaveCount(0);
  await expect(tray).toHaveCount(0);
  await expect(editor).toContainText(edited.trimEnd());
  await undo();
  await expectPastedContent(edited);
  await redo();
  await expect(chip).toHaveCount(0);
  await expect(tray).toHaveCount(0);
  await expect(editor).toContainText(edited.trimEnd());

  await editor.fill(draft);
  await pasteAtSelection(page, editor, content, 7, 15);
  await page.getByTestId('pasted-text-inline-instead').click();
  await expect(chip).toHaveCount(0);
  await expect(editor).toContainText('Last line after');

  await editor.fill(draft);
  await pasteAtSelection(page, editor, content, 7, 15);
  await chip.click();
  await overlay.getByTestId('pasted-text-attachment-remove').click();
  await expect(chip).toHaveCount(0);
  await expect(tray).toHaveCount(0);
  await expect(editor).toHaveText('Before  after');
  await undo();
  await expectPastedContent(content);
  await redo();
  await expect(chip).toHaveCount(0);
  await expect(tray).toHaveCount(0);
  await expect(editor).toHaveText('Before  after');

  await editor.fill(draft);
  await pasteAtSelection(page, editor, content, 7, 15);
  await chip.click();
  await body.fill(edited);
  await overlay.getByTestId('pasted-text-attachment-save').click();
  await expect(chip).toHaveCount(1);
  return edited;
}

test.describe('Composer refinements', () => {
  const suiteDir = run.testDir('composer-refinements');
  let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  let server: StartedServer | undefined;
  let ui: StartedUiWeb | undefined;
  let daemon: Awaited<ReturnType<typeof authenticateAndStartDaemon>> | undefined;

  test.beforeAll(async () => {
    const env = { ...process.env, HAPPIER_E2E_UI_WEB_MODE: 'metro' };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(env));
    postgres = await startDatabaseWorkbenchPostgres();
    server = await startServerLight({ testDir: suiteDir, dbProvider: 'postgres', extraEnv: {
      DATABASE_URL: postgres.homeDatabaseUrl,
      HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
    } });
    ui = await startUiWeb({ testDir: suiteDir, env: {
      ...env,
      EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-composer-refinements`,
    } });
  });

  test.afterAll(async () => {
    const results = await Promise.allSettled([ui?.stop(), server?.stop()]);
    results.push(...await Promise.allSettled([postgres?.stop()]));
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length > 0) throw new AggregateError(errors, 'Composer refinements fixture cleanup failed');
  });

  test('reviews linked prompts against retained New Session and Session drafts before explicit Send', async ({ page }) => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs({ ...process.env, HAPPIER_E2E_UI_WEB_MODE: 'metro' }));
    if (!server || !ui) throw new Error('Missing composer refinements Home and web fixtures');
    const testDir = join(suiteDir, 'prompt-links');
    const cliHomeDir = join(testDir, 'cli-home');
    const cwd = join(testDir, 'workspace');
    const reviewCheckout = join(testDir, 'review-42');
    const requestLogPath = join(testDir, 'provider-requests.jsonl');
    await mkdir(cliHomeDir, { recursive: true });
    await initGitRepo({ repoDir: cwd });
    execGit(cwd, ['commit', '--allow-empty', '-m', 'Fixture baseline']);
    execGit(cwd, ['remote', 'add', 'origin', 'https://code.example.test/fixture/workspace.git']);
    execGit(cwd, ['worktree', 'add', '-b', 'review-42', reviewCheckout]);
    const fakeCodexPath = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath });
    const uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    await page.setViewportSize({ width: 1440, height: 900 });
    const daemon = await authenticateAndStartDaemon({
      page, testDir, cliHomeDir, serverUrl: server.baseUrl, uiBaseUrl,
      extraEnv: { HOME: cliHomeDir, HAPPIER_CODEX_APP_SERVER_BIN: fakeCodexPath },
    });
    try {
      const sessionId = await spawnSessionFromDaemon({
        daemon, directory: cwd, agent: 'codex', browserAccess: { page, serverUrl: server.baseUrl },
      });
      const sessionPath = `/session/${encodeURIComponent(sessionId)}`;
      const countProviderTurns = async () => (await readFakeCodexAppServerRequestLog(requestLogPath))
        .filter(request => request.method === 'turn/start').length;
      const beforeLink = await countProviderTurns();
      const draftId = randomUUID();
      const newQuery = new URLSearchParams({ draftId });
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new?${newQuery}`);
      const newEditor = page.getByTestId('new-session-composer-input');
      await expect(newEditor).toBeEditable();
      await newEditor.fill('My New Session draft');
      await expect(page.getByTestId('new-session-draft-delete')).toBeVisible();
      newQuery.set('prompt', 'Linked 👩\u200d💻\u200b draft');
      newQuery.set('engine', 'codex');
      newQuery.set('model', 'model-from-link');
      newQuery.set('project', 'example/project');
      newQuery.set('pr', '#42');
      newQuery.set('permissionMode', 'yolo');
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new?${newQuery}`);
      const offer = page.getByTestId('prompt-link-composer-banner');
      await expect(offer).toContainText('My New Session draft');
      await expect(offer).toContainText('Linked 👩\u200d💻 draft');
      await expect(offer).toContainText('example/project');
      await expect(offer).toContainText('#42');
      await offer.getByTestId('prompt-link-target-model').click();
      await expect(page.getByTestId('agent-input-chip-picker')).toBeVisible();
      await page.keyboard.press('Escape');
      await offer.getByTestId('prompt-link-target-project-clone').click();
      const clone = page.getByTestId('projects.open.dialog');
      await expect(clone.getByTestId('projects.open.subject.addressField')).toHaveValue('example/project');
      await page.keyboard.press('Escape');
      await expect(offer).toContainText('My New Session draft');
      await expect(offer).toContainText('Removed 1 hidden character');
      expect(await countProviderTurns()).toBe(beforeLink);
      await page.getByTestId('prompt-link-apply').click();
      await expect(offer).toHaveCount(0);
      await expect.poll(() => newEditor.evaluate(element => element instanceof HTMLTextAreaElement ? element.value : element.textContent))
        .toContain('Linked 👩\u200d💻 draft');
      expect(await countProviderTurns()).toBe(beforeLink);

      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}${sessionPath}`);
      const sessionEditor = page.getByTestId('session-composer-input');
      await expect(sessionEditor).toBeEditable();
      await sessionEditor.fill('My Session draft');
      const sessionQuery = new URLSearchParams({ prompt: 'Session link text', permissionMode: 'yolo', engine: 'irrelevant' });
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}${sessionPath}?${sessionQuery}`);
      await expect(offer).toContainText('My Session draft');
      await expect(offer).toContainText('Session link text');
      await expect(offer).not.toContainText('irrelevant');
      await page.getByTestId('prompt-link-keep').click();
      await expect(offer).toHaveCount(0);
      await expect.poll(() => sessionEditor.evaluate(element => element instanceof HTMLTextAreaElement ? element.value : element.textContent))
        .toBe('My Session draft');
      expect(await countProviderTurns()).toBe(beforeLink);
      await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}${sessionPath}?${sessionQuery}`);
      await page.getByTestId('prompt-link-apply').click();
      await expect(offer).toHaveCount(0);
      expect(await countProviderTurns()).toBe(beforeLink);
      await page.getByTestId('session-composer-send').click();
      await expect.poll(countProviderTurns).toBe(beforeLink + 1);
      await test.step('edits an OS paste and delivers the replacement file with its reference in order', async () => {
        const edited = await assertEditablePastedFile(page, sessionEditor, async () => {
          await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}${sessionPath}`);
        });
        expect(await countProviderTurns()).toBe(beforeLink + 1);
        const uploadDir = join(cwd, '.happier', 'uploads');
        await mkdir(dirname(uploadDir), { recursive: true });
        // A regular file in place of the upload directory makes the fixture Machine refuse the write.
        await writeFile(uploadDir, 'Fixture preventing upload', { flag: 'wx' });
        try {
          await page.getByTestId('session-composer-send').click();
          const dismissFailure = page.getByTestId('web-modal-button-0');
          await expect(dismissFailure).toBeVisible();
          await dismissFailure.click();
          expect(await countProviderTurns()).toBe(beforeLink + 1);
          await expect(sessionEditor.getByRole('button', { name: 'Pasted text #1' })).toBeVisible();
        } finally {
          await unlink(uploadDir);
        }
        await page.getByTestId('session-composer-send').click();
        await expect.poll(countProviderTurns).toBe(beforeLink + 2);
        const turns = (await readFakeCodexAppServerRequestLog(requestLogPath)).filter(request => request.method === 'turn/start');
        const providerInput = JSON.stringify(turns.at(-1)?.params?.input);
        expect(providerInput).toMatch(/Before \[[^\]]+\] after/);
        const uploads = (await readdir(uploadDir, { recursive: true })).filter(name => /pasted.text.*\.txt$/i.test(name));
        expect(uploads).toHaveLength(1);
        expect(await readFile(join(uploadDir, uploads[0]!), 'utf8')).toBe(edited);
      });

      await test.step('keeps the draft after an unavailable PR preview and explicitly starts in a chosen checkout', async () => {
        newQuery.set('path', cwd);
        newQuery.set('project', 'fixture/workspace');
        newQuery.set('model', 'gpt-5.4');
        newQuery.set('prompt', 'Inspect the existing checkout for review 42.');
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new?${newQuery}`);
        await expect(newEditor).toBeEditable();
        const review = offer.getByTestId('prompt-link-target-pr');
        await expect(review).toHaveAccessibleName('Select worktree');
        await review.click();
        const worktrees = page.getByTestId('agent-input-selection-list-popover');
        await expect(worktrees).toBeVisible();
        await expect(worktrees.getByText('This operation is not supported by the active source control backend.')).toBeVisible();
        expect(await countProviderTurns()).toBe(beforeLink + 2);
        await page.keyboard.press('Escape');
        await expect(worktrees).toBeHidden();
        await page.getByTestId('prompt-link-apply').click();
        await expect(offer).toHaveCount(0);
        await page.getByTestId('new-session-checkout-chip').click();
        await expect(worktrees).toBeVisible();
        await worktrees.getByText('review-42', { exact: true }).click();
        await expect(worktrees).toBeHidden();
        expect(await countProviderTurns()).toBe(beforeLink + 2);
        await page.getByTestId('new-session-composer-send').click();
        await expect.poll(countProviderTurns).toBe(beforeLink + 3);
        const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
        expect(requests.filter(request => request.method === 'thread/start').at(-1)?.params?.cwd).toBe(reviewCheckout);
        expect(JSON.stringify(requests.filter(request => request.method === 'turn/start').at(-1)?.params?.input))
          .toContain('Inspect the existing checkout for review 42.');
      });
    } finally {
      await daemon.stop();
    }
  });

  test.afterEach(async () => {
    const completedDaemon = daemon;
    daemon = undefined;
    await completedDaemon?.stop();
  });

  test('copies table formats through the transcript and viewer into a real paste recipient', async ({ browserName, page }) => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs({ ...process.env, HAPPIER_E2E_UI_WEB_MODE: 'metro' }));
    if (!server || !ui) throw new Error('Missing composer refinements Home and web fixtures');
    const testDir = join(suiteDir, browserName);
    const codexHome = join(testDir, '.codex');
    const remoteSessionId = '11111111-1111-1111-1111-111111111111';
    const rollout = join(codexHome, 'sessions', '2026', '03', '06', `rollout-2026-03-06T00-00-00-${remoteSessionId}.jsonl`);
    await mkdir(dirname(rollout), { recursive: true });
    await writeFile(rollout, [
      { type: 'session_meta', payload: { id: remoteSessionId, timestamp: '2026-03-06T00:00:00.000Z', cwd: testDir } },
      { type: 'response_item', timestamp: '2026-03-06T00:00:01.000Z', payload: {
        type: 'message', role: 'user', content: [{ type: 'text', text: 'Show the table copy fixture' }],
      } },
      { type: 'response_item', timestamp: '2026-03-06T00:00:02.000Z', payload: {
        type: 'message', role: 'assistant', content: [{ type: 'text', text: tableText }],
      } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');

    const uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    const cliHomeDir = join(testDir, 'cli-home');
    await mkdir(cliHomeDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    daemon = await authenticateAndStartDaemon({
      page, testDir, cliHomeDir, serverUrl: server.baseUrl, uiBaseUrl,
      extraEnv: { HOME: cliHomeDir, CODEX_HOME: codexHome },
    });
    await enableDirectSessionsFeature(page, uiBaseUrl);
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
    const directTab = page.getByTestId('sessions-list-storage-tab:direct');
    await expect(directTab).toBeVisible({ timeout: 120_000 });
    await directTab.click();
    const browse = page.getByTestId('direct-sessions-browse-button');
    await expect(browse).toBeVisible({ timeout: 60_000 });
    await browse.click();
    await page.getByTestId('direct-session-candidates-search-input').fill('Show the table copy fixture');
    const candidate = page.getByTestId(`direct-session-candidate:${remoteSessionId}`);
    await expect(candidate).toContainText('Show the table copy fixture', { timeout: 120_000 });
    await candidate.click();
    const transcript = page.getByTestId('transcript-chat-list');
    await expect(transcript.getByTestId('markdown-table-scroll')).toBeVisible({ timeout: 120_000 });
    await observeClipboardBoundary(page);

    await transcript.getByTestId('markdown-table-copy').click();
    await expect(transcript.getByTestId('markdown-table-copy-feedback')).toBeVisible();
    expect((await pasteIntoRecipient(page)).plain).toBe(tableText);

    const menu = transcript.getByTestId('markdown-table-copy-menu');
    const body = page.locator('body');
    await menu.click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(body).toHaveAttribute('data-table-clipboard-writes', '0');
    await expect(body).toHaveAttribute('data-table-clipboard-plain-writes', '1');
    expect((await pasteIntoRecipient(page)).plain).toBe(tableText);

    await menu.click();
    await page.getByTestId('markdown-table-copy-csv').click();
    await expect(transcript.getByTestId('markdown-table-copy-feedback')).toHaveText('Copied as CSV');
    expect((await pasteIntoRecipient(page)).plain).toBe('A,B\n界,<&\n👩‍💻,x');

    await menu.click();
    await page.getByTestId('markdown-table-copy-aligned').click();
    await expect(transcript.getByTestId('markdown-table-copy-feedback')).toHaveText('Copied as aligned text');
    expect((await pasteIntoRecipient(page)).plain).toBe(alignedText);

    await transcript.getByTestId('markdown-table-open').click();
    const viewer = page.getByTestId('markdown-table-viewer');
    await viewer.getByTestId('markdown-table-copy-menu').click();
    await page.getByTestId('markdown-table-copy-html').click();
    await expect(viewer.getByTestId('markdown-table-copy-feedback')).toHaveText('Copied as HTML');
    await viewer.getByTestId('modal-card-close').click();
    await expect(viewer).toBeHidden();
    const rich = await pasteIntoRecipient(page);
    expect(rich.plain).toBe(alignedText);
    expect(rich.html).toContain('<table');
    expect(rich.html).toContain('&lt;&amp;');
    await expect(body).toHaveAttribute('data-table-clipboard-writes', '1');
    if (await page.evaluate(() => Boolean(navigator.userActivation))) {
      await expect(body).toHaveAttribute('data-table-clipboard-user-activation', 'true');
    }

    await transcript.getByTestId('markdown-table-copy').click();
    expect((await pasteIntoRecipient(page)).plain).toBe(tableText);
    await page.evaluate(() => { document.body.dataset.tableClipboardRefuse = 'true'; });
    await menu.click();
    await page.getByTestId('markdown-table-copy-html').click();
    await expect(page.getByText('Failed to copy', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(body).toHaveAttribute('data-table-clipboard-writes', '2');
    await expect(body).toHaveAttribute('data-table-clipboard-plain-writes', '4');
    expect((await pasteIntoRecipient(page)).plain).toBe(tableText);

    await menu.click();
    await page.getByTestId('markdown-table-copy-html').click();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await page.evaluate(() => { delete document.body.dataset.tableClipboardRefuse; });
    await retry.click();
    await expect(transcript.getByTestId('markdown-table-copy-feedback')).toHaveText('Copied as HTML');
    await expect(body).toHaveAttribute('data-table-clipboard-writes', '4');
    if (await page.evaluate(() => Boolean(navigator.userActivation))) {
      await expect(body).toHaveAttribute('data-table-clipboard-user-activation', 'true');
    }
    expect(await pasteIntoRecipient(page)).toEqual(rich);
  });
});
