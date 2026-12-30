import type { Page } from '@playwright/test';
import { join } from 'node:path';

import { playwrightRunnerTestApi } from '../../scripts/playwrightRunnerTestApi.mjs';
import { resolveUiWebExportSuiteTimeoutMs } from '../../src/testkit/process/uiWebEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { startDatabaseWorkbenchBrowser } from '../../src/testkit/uiE2e/databaseWorkbenchBrowser';
import { focusMonacoEditor } from '../../src/testkit/uiE2e/focusMonacoEditor';

const { expect, test } = playwrightRunnerTestApi();
test.describe.configure({ timeout: resolveUiWebExportSuiteTimeoutMs(process.env) });

const run = createRunDirs({ runLabel: 'dbw-desktop' });

async function withWorkbench(page: Page, caseName: string,
  scenario: (fixture: Awaited<ReturnType<typeof startDatabaseWorkbenchBrowser>>) => Promise<void>) {
  const testDir = run.testDir(caseName);
  const fixture = await startDatabaseWorkbenchBrowser({ page, testDir, storageScope: `${run.runId}-${caseName}` });
  const { ui } = fixture;
  try {
    await fixture.sql('dbw_selected', `CREATE TABLE ui_stage (id text PRIMARY KEY, note text);
      INSERT INTO ui_stage VALUES ('first', 'before'), ('second', 'remove-me');`);
    await fixture.connectDatabase('Desktop native database');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await fixture.openDatabase('Desktop native database');
    await scenario(fixture);
    console.info(`${caseName}-loaded-runtime`, { ...fixture.runtime, uiMode: ui.mode, uiPid: ui.proc?.child.pid });
    await page.screenshot({ path: join(testDir, `${caseName}.png`), fullPage: true });
  } finally {
    await fixture.stop();
  }
}

test('F2 mounted Console stops native SQL, reviews writes and restores history', async ({ page }) => {
  await withWorkbench(page, 'f2-console', async fixture => {
    await page.getByRole('button', { name: 'Console', exact: true }).click();
    const editorSurface = page.locator('body');
    const visibleSql = editorSurface.locator('.monaco-editor .view-lines');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const replaceSql = async (sql: string) => {
      await focusMonacoEditor(editorSurface, expect);
      await page.keyboard.press(`${modifier}+A`);
      await page.keyboard.insertText(sql);
    };
    const controlSql = "SELECT 'desktop-control' AS result";
    await replaceSql(controlSql);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('desktop-control', { exact: true })).toBeVisible();
    console.info('P2-F2-known-good-mounted-console', fixture.runtime);

    await page.getByRole('radio', { name: 'Write', exact: true }).click();
    await replaceSql("UPDATE ui_stage SET note = $1 WHERE id = 'first'");
    const parameter = 'desktop-private-parameter';
    await page.getByRole('textbox', { name: 'Value of $1', exact: true }).fill(parameter);
    const readNative = () => fixture.sql('dbw_selected', "SELECT note FROM ui_stage WHERE id = 'first'");
    expect(await readNative()).toBe('before');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect.poll(readNative).toBe(parameter);
    await expect(page.getByRole('dialog', { name: /^(Run SQL|Run a plugin action)$/ })).toBeHidden();
    await expect(page.getByText('Offline · nothing cached yet', { exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
    await page.getByRole('radio', { name: 'Read', exact: true }).click();

    const activeQueryCount = () => fixture.sql('dbw_selected', `SELECT count(*) FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%DBW_DESKTOP_F2_STOP%'`);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    await expect(run).toBeEnabled();
    const runPosition = await run.boundingBox();
    if (!runPosition) throw new Error('Run must be in the Console viewport');
    await replaceSql('SELECT pg_sleep(600) /* DBW_DESKTOP_F2_STOP */');
    // Press the displayed control without waiting for a pending editor blur to move it.
    await page.mouse.click(runPosition.x + runPosition.width / 2, runPosition.y + runPosition.height / 2);
    await expect.poll(activeQueryCount).toBe('1');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(activeQueryCount).toBe('0');
    await expect(page.getByText('Stopped.', { exact: true })).toBeVisible();

    // A bad second statement must not run when only the first is selected.
    await replaceSql("SELECT 'selected-only' AS result;\nSELECT FROM");
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowLeft' : 'Shift+Home');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('selected-only', { exact: true })).toBeVisible();
    await replaceSql('SELECT FROM WHERE');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText(/syntax error at or near/i)).toBeVisible();
    await expect(visibleSql.locator('.happier-editor-diagnostic-error')).toHaveText('W');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByText(controlSql, { exact: true }).click();
    await expect(visibleSql).toContainText(controlSql);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('desktop-control', { exact: true })).toBeVisible();
  });
});

test('F3 mounted staged edits review old to new, insert and delete before Apply', async ({ page }) => {
  await withWorkbench(page, 'f3-staging', async fixture => {
    await page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('ui_stage', { exact: true }).click();
    await page.getByText('before', { exact: true }).click();
    const note = page.getByRole('textbox', { name: 'note', exact: true });
    await note.fill('after');
    await note.press('Enter');
    expect(await fixture.sql('dbw_selected', "SELECT note FROM ui_stage WHERE id='first'")).toBe('before');
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review 1 change', exact: true })).toBeVisible();
    await expect(page.getByText('before', { exact: true })).toBeVisible();
    await expect(page.getByText('after', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Apply 1 change', exact: true }).click();
    await expect.poll(() => fixture.sql('dbw_selected', "SELECT note FROM ui_stage WHERE id='first'"))
      .toBe('after');
    console.info('P2-F3-known-good-mounted-apply', fixture.runtime);

    await page.getByRole('button', { name: 'New row', exact: true }).click();
    await page.getByRole('textbox', { name: 'id', exact: true }).fill('third');
    const insertedNote = page.getByRole('textbox', { name: 'note', exact: true });
    await insertedNote.fill('inserted');
    await page.getByRole('button', { name: 'Stage row', exact: true }).click();
    await page.getByText('remove-me', { exact: true }).click();
    await page.getByRole('button', { name: 'Delete row', exact: true }).click();
    expect(await fixture.sql('dbw_selected', 'SELECT count(*) FROM ui_stage')).toBe('2');
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByText('New row', { exact: true })).toBeVisible();
    await expect(page.getByText('Delete row', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Apply 2 changes', exact: true }).click();
    await expect.poll(() => fixture.sql('dbw_selected',
      "SELECT string_agg(id || ':' || note, ',' ORDER BY id) FROM ui_stage"))
      .toBe('first:after,third:inserted');
  });
});

test('F3 stages Browse edits at 200,000, 1 million and 5 million characters', async ({ page }) => {
  await withWorkbench(page, 'f3-large-row-values', async fixture => {
    const sizes = [200_000, 1_000_000, 5_000_000];
    for (const size of sizes) {
      await fixture.sql('dbw_selected', `INSERT INTO ui_stage VALUES ('text-${size}', repeat('x', ${size}))`);
    }
    await page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('ui_stage', { exact: true }).click();
    for (const size of sizes) {
      await page.getByText(`text-${size}`, { exact: true }).click();
      await page.getByRole('button', { name: 'Show full value for note' }).click();
      await focusMonacoEditor(page.locator('body'), expect);
      await page.evaluate(() => performance.clearMeasures('browse-edit-frame'));
      for (let key = 0; key < 7; key++) {
        await page.evaluate(() => {
          document.addEventListener('keydown', () => {
            const start = performance.now();
            requestAnimationFrame(() => {
              performance.measure('browse-edit-frame', { start, end: performance.now() });
            });
          }, { capture: true, once: true });
        });
        await page.keyboard.press('a');
        await page.waitForFunction(count => performance.getEntriesByName('browse-edit-frame').length === count, key + 1);
      }
      const samples = await page.evaluate(() => performance.getEntriesByName('browse-edit-frame').map(entry => entry.duration));
      console.info('Browse keydown to next animation frame (ms)', { characters: size, samples });
      await expect(page.locator('.monaco-editor .view-lines')).toContainText('aaaaaaax');
      await page.getByRole('button', { name: 'Stage row', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review 3 changes', exact: true })).toBeVisible();
  });
});
