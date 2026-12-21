import assert from 'node:assert/strict';
import { expect as playwrightExpect, type Page } from '@playwright/test';

import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';

import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { databaseWorkbenchHistoryMenu } from './databaseWorkbenchHistoryMenu.ts';

const expect = playwrightExpect.configure({ timeout: 35_000 });
const missingTable = 'dbw_qa_history_missing_table';
const failedSql = `SELECT * FROM ${missingTable}`;

export function assertHistoryMarker(output: unknown, marker: string) {
    const signed = DatabaseOperationResultV1Schema.parse(output);
    assert(signed.ok && signed.operation === 'statement.run', 'The signed CLI read must succeed');
    assert.deepEqual(signed.results[0]?.rows.map(row => row.cells.map(cell => ({ ...cell }))), [[{ type: 'text', value: marker }]]);
}

export async function replayWorkbenchHistory(page: Page, fixture: {
    primarySql: string; draftSql: string; primary: string; adjacent: string; recoveryOnly?: boolean;
}) {
    const { primarySql, draftSql, primary, adjacent, recoveryOnly = false } = fixture;
    const button = (name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
    const monaco = page.locator('.monaco-editor').filter({ visible: true });
    const editor = monaco.or(page.locator('.cm-editor').filter({ visible: true })).last();
    const lines = editor.locator('.cm-line, .view-line');
    const { statement: entry, clear } = databaseWorkbenchHistoryMenu(page);
    const result = page.getByTestId('database-result');
    const exactSql = (sql: string) => expect.poll(async () =>
        (await lines.allTextContents()).map(line => line.replaceAll('\u00a0', ' '))).toEqual([sql]);
    async function enter(sql: string) {
        if (await monaco.isVisible()) await focusMonacoEditor(page.locator('body'), expect);
        else await lines.first().click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(sql);
        await exactSql(sql);
    }
    async function read(marker: string) {
        await button('Run').click();
        await expect(result.getByText(marker, { exact: true })).toBeVisible();
    }
    async function history() {
        if (!(await button('History').isVisible())) await button('More actions').click();
        await button('History').click();
        await expect(clear).toBeVisible();
    }

    if (!(await editor.isVisible())) {
        await expect(button('Console').or(editor).first()).toBeVisible();
        if (!(await editor.isVisible())) await button('Console').click();
    }
    await enter(primarySql);
    await read(primary);
    await enter(failedSql);
    await button('Run').click();
    const nativeError = page.getByText(/does not exist|doesn.t exist|no such table|unknown table|not found/iu)
        .and(page.getByText(missingTable)).filter({ visible: true }).last();
    await expect(nativeError).toBeVisible();
    await expect(result.getByText(primary, { exact: true })).toBeHidden();
    await enter("SELECT 'discarded draft' AS label");
    await history();
    await entry(primarySql).click();
    await exactSql(primarySql);
    await expect(clear).toBeHidden();
    await expect(result.getByText(primary, { exact: true })).toBeHidden();
    await read(primary);
    if (recoveryOnly) return;

    await enter("SELECT 'second discarded draft' AS label");
    await history();
    await entry(failedSql).click();
    await exactSql(failedSql);
    await expect(clear).toBeHidden();

    await enter(draftSql);
    await history();
    await expect(entry(primarySql)).toBeVisible();
    await expect(entry(failedSql)).toBeVisible();
    await clear.click();
    const confirmation = page.getByRole('dialog', { name: 'Clear database history?', exact: true });
    await confirmation.getByTestId('app-shell-confirmation-confirm').press('Enter');
    await expect(confirmation).toBeHidden();
    await expect(clear).toBeHidden();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await exactSql(draftSql);
    if (await button('History').isVisible()) await expect(button('History')).toBeDisabled();
    await read(adjacent);
    await history();
    await expect(entry(draftSql)).toBeVisible();
    await expect(entry(primarySql)).toHaveCount(0);
    await expect(entry(failedSql)).toHaveCount(0);
}
