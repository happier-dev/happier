import { playwrightRunnerTestApi } from '../../scripts/playwrightRunnerTestApi.mjs';
import { createRunDirs } from '../../src/testkit/runDir';
import { startDatabaseWorkbenchBrowser } from '../../src/testkit/uiE2e/databaseWorkbenchBrowser';
import { focusMonacoEditor } from '../../src/testkit/uiE2e/focusMonacoEditor';

const { expect, test } = playwrightRunnerTestApi();
const run = createRunDirs({ runLabel: 'dbw-ship-journey' });

test('a Workbench journey joins Worktree edits, a Capture repair and deployed access in one Session', async ({ page }) => {
  test.setTimeout(0);
  const fixture = await startDatabaseWorkbenchBrowser({ page, testDir: run.testDir('worktree'),
    storageScope: run.runId, launchPostgres: true });
  try {
    const service = fixture.postgresService;
    if (!service) throw new Error('The fixture did not declare the Project PostgreSQL service');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await fixture.openProjectServices();
    const panel = page.getByTestId('project-services-page').filter({ visible: true });
    const rowId = `project-services-page-row:${service.id}`;
    await panel.getByTestId(rowId).getByTestId(`${rowId}-start`).click();
    const running = panel.getByTestId('project-services-page-section-running').getByTestId(rowId);
    const approve = page.getByTestId('project-services-page-effect-review-approve');
    await expect(running.or(approve).first()).toBeVisible();
    if (await approve.isVisible()) await approve.click();
    await expect(running).toBeVisible();
    await fixture.waitForWorktreePostgres();
    await fixture.worktreeSql("INSERT INTO sentinel VALUES (2, 'second row')");

    await panel.getByText(`${service.title} · DATABASE_URL`, { exact: true }).click();
    await page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('sentinel', { exact: true }).click();
    await expect(page.getByText('dbw_started', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: 'Structure', exact: true }).click();
    await expect(page.getByText('target', { exact: true }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Console', exact: true }).click();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.insertText('SELECT target FROM sentinel WHERE id = 1');
    await page.getByRole('button', { name: 'Explain', exact: true }).click();
    await expect(page.getByText(/Index Scan|Seq Scan/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('dbw_started', { exact: true }).first()).toBeVisible();

    await page.getByRole('button', { name: 'sentinel', exact: true }).first().click();
    for (const [before, after] of [['dbw_started', 'first edited row'], ['second row', 'second edited row']] as const) {
      await page.getByText(before, { exact: true }).click();
      const cell = page.getByRole('textbox', { name: 'target', exact: true });
      await cell.fill(after);
      await cell.press('Enter');
    }
    const nativeRows = () => fixture.worktreeSql("SELECT string_agg(target, ',' ORDER BY id) FROM sentinel");
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review 2 changes', exact: true })).toBeVisible();
    expect(await nativeRows()).toBe('dbw_started,second row');
    await page.getByRole('button', { name: 'Apply 2 changes', exact: true }).click();
    await expect.poll(nativeRows).toBe('first edited row,second edited row');
    await fixture.captureAndOpenDeployment();
    await page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('ship_orders', { exact: true }).click();
    await expect(page.getByText('chosen editor', { exact: true })).toBeVisible();

    const uiEntryScripts = await page.locator('script[src]').evaluateAll(scripts =>
      scripts.map(script => new URL((script as HTMLScriptElement).src).pathname).filter(path => path.endsWith('.bundle')));
    console.info('dbw-ship-journey-runtime', { ...fixture.runtime, uiMode: fixture.ui.mode,
      uiPid: fixture.ui.proc?.child.pid, uiEntryScripts });
  } catch (error) {
    try { await fixture.stop(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'DBW ship journey and cleanup failed');
    }
    throw error;
  }
  await fixture.stop();
});
