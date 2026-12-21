import { join } from 'node:path';

import { DATABASE_PLUGIN_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-key';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/plugin-sdk/actions';

import { playwrightRunnerTestApi } from '../../scripts/playwrightRunnerTestApi.mjs';
import { resolveUiWebExportSuiteTimeoutMs } from '../../src/testkit/process/uiWebEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { startDatabaseWorkbenchBrowser } from '../../src/testkit/uiE2e/databaseWorkbenchBrowser';
import { focusMonacoEditor } from '../../src/testkit/uiE2e/focusMonacoEditor';

const { expect, test } = playwrightRunnerTestApi();
test.describe.configure({ timeout: resolveUiWebExportSuiteTimeoutMs(process.env) });
const run = createRunDirs({ runLabel: 'dbw-phone' });

// The UI consumes real owner admission and a saved-secret target. Native SQL is
// used only to observe committed effects, never to replace a UI operation.
test('DBW-F13 phone_browse_console_insights_review_continuity', async ({ page }) => {
  const testDir = run.testDir('phone-workbench');
  const fixture = await startDatabaseWorkbenchBrowser({ page, testDir, storageScope: run.runId });
  const { ui } = fixture;
  try {
    const connectionName = 'Phone native database';
    await fixture.connectDatabase(connectionName);
    // Cross the real Action envelope boundary rather than inventing a UI cap.
    const fullValueBytes = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1;
    await fixture.sql('dbw_selected', `CREATE TABLE large_value (id bigint PRIMARY KEY, marker text, payload text);
      INSERT INTO large_value VALUES (1, 'large-sentinel', repeat('x', ${fullValueBytes}));
      CREATE TABLE filter_check (id bigint PRIMARY KEY, marker text NOT NULL, category text);
      INSERT INTO filter_check VALUES (1, 'empty category row', NULL), (2, 'filled category row', 'assigned');`);

    await page.setViewportSize({ width: 390, height: 844 });
    const home = new URL('/', ui.baseUrl);
    home.searchParams.set('happier_hmr', '0');
    const openPlacement = buildQualifiedPluginContributionKey({
      pluginId: DATABASE_PLUGIN_ID_V1,
      localId: databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1),
    });
    const openSavedConnection = async () => {
      await page.goto(home.href, { waitUntil: 'domcontentloaded' });
      const searchTab = page.getByTestId('tabbar-tab-search').filter({ visible: true });
      const more = page.getByTestId('phone-launcher-button').filter({ visible: true });
      await expect(searchTab.or(more).first()).toBeVisible();
      if (await searchTab.isVisible()) {
        await searchTab.click();
      } else {
        await more.click();
        await page.getByTestId('sessions-search-all-button').filter({ visible: true }).click();
      }
      const search = page.getByTestId('universal-search-host');
      await search.getByTestId('selection-list:header:input').filter({ visible: true }).fill('Open database');
      await search.getByTestId(`command-palette:option:plugin-action:${openPlacement}`).click();
      await expect(page.getByRole('heading', { name: 'Databases', exact: true })).toBeVisible();
      await page.getByText(connectionName, { exact: true }).filter({ visible: true }).click();
    };
    await openSavedConnection();
    const tables = page.getByRole('grid', { name: 'Tables', exact: true });
    const back = page.getByRole('button', { name: 'Back', exact: true }).filter({ visible: true });
    const openTable = async (name: string) => {
      await expect(tables).toBeVisible();
      await tables.getByLabel(name, { exact: true }).click();
      await expect(tables).toBeHidden();
    };
    const backToTables = async () => {
      await back.click();
      await expect(tables).toBeVisible();
    };
    await openTable('filter_check');
    const emptyCategory = page.getByText('empty category row', { exact: true });
    const filledCategory = page.getByText('filled category row', { exact: true });
    await expect(emptyCategory).toBeVisible();
    await expect(filledCategory).toBeVisible();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('menuitem', { name: /^category\b/ }).click();
    await page.getByRole('menuitem', { name: 'is empty', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove category filter', exact: true })).toBeVisible();
    await expect(emptyCategory).toBeVisible();
    await expect(filledCategory).toBeHidden();
    await openSavedConnection();
    await openTable('filter_check');
    await expect(emptyCategory).toBeVisible();
    await expect(filledCategory).toBeVisible();
    await backToTables();
    await openTable('sentinel');
    await expect(page.getByText('dbw_selected', { exact: true })).toBeVisible();

    // G1: complete an admitted phone edit before any error or refusal assertions.
    await page.getByText('dbw_selected', { exact: true }).click();
    await page.getByRole('textbox', { name: 'target', exact: true }).fill('phone-committed');
    await page.getByRole('textbox', { name: 'target', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    const reviewedChange = page.getByRole('group', { name: 'sentinel', exact: true }).locator('code');
    const expectReview = async () => {
      await expect(page.getByText('Review 1 change', { exact: true }).filter({ visible: true })).toBeVisible();
      await expect(reviewedChange).toBeVisible();
      await expect(reviewedChange).toContainText('dbw_selected');
      await expect(reviewedChange).toContainText('phone-committed');
    };
    await expectReview();
    await page.setViewportSize({ width: 1100, height: 844 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expectReview();
    await page.getByRole('button', { name: 'Apply 1 change', exact: true }).click();
    await expect.poll(() => fixture.sql('dbw_selected', 'SELECT target FROM sentinel WHERE id = 1'))
      .toBe('phone-committed');

    // The compact relation returns to the Tables rail and opens Console from it.
    await backToTables();
    await page.getByRole('button', { name: 'Console', exact: true }).click();
    const editorSurface = page.locator('body');
    const editor = editorSurface.locator('.monaco-editor');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const replaceSql = async (sql: string) => {
      await focusMonacoEditor(editorSurface, expect);
      await page.keyboard.press(`${modifier}+A`);
      await page.keyboard.insertText(sql);
    };
    const selectTarget = 'SELECT target FROM public.sentinel WHERE id = 1';
    await replaceSql(selectTarget);
    await page.setViewportSize({ width: 1100, height: 844 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(editor.locator('.view-lines')).toContainText(selectTarget);
    await expect(editor.getByRole('textbox')).toBeFocused();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('phone-committed', { exact: true })).toBeVisible();
    console.info('DBW-F13-known-good-phone-apply', { ...fixture.runtime, uiMode: ui.mode, uiPid: ui.proc?.child.pid });

    // A genuine native syntax error must reach the mounted UI with SQLSTATE;
    // the next valid run uses the same surface and proves visible recovery.
    await replaceSql('SELECT FROM');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(page.getByText('42601', { exact: true })).toBeVisible();
    await replaceSql(selectTarget);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByText('phone-committed', { exact: true })).toBeVisible();
    await backToTables();
    await openTable('sentinel');
    await page.getByRole('radio', { name: 'Structure', exact: true }).click();
    await expect(page.getByText('target', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: join(testDir, 'phone-structure.png'), fullPage: true });
    await backToTables();
    await page.getByRole('button', { name: 'Insights', exact: true }).click();
    await expect(page.getByText('Statements', { exact: true })).toBeVisible();

    // The producer's partial cell cannot become an editable truncated value.
    // Returning to the complete relation must leave ordinary editing usable.
    await backToTables();
    await openTable('large_value');
    await page.getByText('large-sentinel', { exact: true }).click();
    const payloadField = page.getByRole('listitem').filter({
      has: page.getByText('payload', { exact: true }),
    });
    await expect(payloadField).toBeVisible();
    // The field also renders its label and character count. Check the value's text in the browser.
    const hasPartialPreview = await payloadField.evaluate((field) => {
      const textNodes = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
      for (let text = textNodes.nextNode(); text; text = textNodes.nextNode()) {
        if (text.nodeValue?.endsWith('x…')) return true;
      }
      return false;
    });
    expect(hasPartialPreview).toBe(true);
    await expect(page.getByRole('textbox', { name: 'payload', exact: true })).toHaveCount(0);
    expect(await fixture.sql('dbw_selected', 'SELECT octet_length(payload) FROM large_value WHERE id = 1'))
      .toBe(String(fullValueBytes));
    await back.click();
    await expect(payloadField).toBeHidden();
    await expect(page.getByText('large-sentinel', { exact: true })).toBeVisible();
    await backToTables();
    await openTable('sentinel');
    await page.getByText('phone-committed', { exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'target', exact: true })).toHaveValue('phone-committed');
  } finally {
    await fixture.stop();
  }
});
