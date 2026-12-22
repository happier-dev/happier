import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema, type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath';
import { encodeWorkbenchPageSubPath, encodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor';

export async function waitForCompactServicesAppsRow(page: Page, row: Locator) {
    const apps = page.getByTestId('services.view:apps').filter({ visible: true }).first();
    await row.or(apps).first().waitFor();
    if (!await row.isVisible() && await apps.getAttribute('aria-selected') !== 'true') {
        await apps.click();
    }
    await row.waitFor();
}

type PagesFixture = {
    serverId: string;
    machineId: string;
    accountId: string;
    installationId: string;
    testDir: string;
    reviewed: (id: ActionId, input: object) => Promise<unknown>;
    mounted: (exercise: (page: Page, open: (path: string) => Promise<void>) => Promise<void>) => Promise<void>;
    report: (step: string, fields?: object) => void;
};

async function openPagesWorkbench(fixture: PagesFixture, seed?: (database: ReturnType<typeof openSqliteDatabaseSync>) => void) {
    const checkout = join(fixture.testDir, 'pages-console');
    await mkdir(checkout);
    const databasePath = join(checkout, 'workbench.sqlite');
    const sqlite = openSqliteDatabaseSync(databasePath);
    try {
        seed?.(sqlite);
    } finally {
        sqlite.close();
    }
    const opened = OpenProjectResultV1Schema.parse(await fixture.reviewed('projects.open', {
        serverId: fixture.serverId, machineId: fixture.machineId,
        source: { kind: 'folder', path: checkout }, materialization: { kind: 'attach' },
    }));
    assert(opened.kind === 'opened' && opened.facts, 'Signed Project Open did not return workspace facts');
    return DatabaseWorktreeTargetV1Schema.parse({
        kind: 'worktree', accountId: fixture.accountId, installationId: fixture.installationId, projectKey: opened.facts.projectKey,
        workspace: opened.workspace, source: { kind: 'sqlite_file', path: databasePath },
    });
}

export async function replayPagesConsole(fixture: PagesFixture) {
    const target = await openPagesWorkbench(fixture);
    await fixture.mounted(async (page, open) => {
        const subPath = encodeWorkbenchPageSubPath(target, { mode: 'console' });
        await open(`/plugins/${DATABASE_PLUGIN_ID_V1}/${WORKBENCH_PAGE_VIEW_ID}/${subPath}`);
        const editor = page.locator('.monaco-editor').filter({ visible: true });
        const body = page.locator('body');
        const draft = '-- Open invoices that the dunning job should chase in production\n'
            + 'SELECT title\nFROM qa_invoice\nWHERE id = $1\nORDER BY id;';
        await focusMonacoEditor(body, expect);
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(draft);
        const center = async (line: Locator) => {
            const box = await line.boundingBox();
            assert(box, 'The Monaco line is visible');
            return box.y + box.height / 2;
        };
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport);
            for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                const themedEditor = editor.and(page.locator(colorScheme === 'dark' ? '.vs-dark' : '.vs'));
                await expect(themedEditor).toBeVisible();
                const viewLines = editor.locator('.view-lines .view-line');
                if (viewport.width === 390) {
                    await expect.poll(() => viewLines.count()).toBeGreaterThan(draft.split('\n').length);
                }
                const aligned = [];
                for (const [number, label] of [[4, 'WHERE'], [5, 'ORDER BY']] as const) {
                    const gutter = editor.locator('.margin-view-overlays .line-numbers').filter({ hasText: new RegExp(`^${number}$`) });
                    const code = viewLines.filter({ hasText: label });
                    await expect.poll(async () => {
                        const [gutterY, codeY] = await Promise.all([center(gutter), center(code)]);
                        return Math.abs(gutterY - codeY);
                    }, { message: `Monaco line ${number} is offset from its gutter` }).toBeLessThanOrEqual(2);
                    const [gutterY, codeY] = await Promise.all([center(gutter), center(code)]);
                    aligned.push({ number, gutterY, codeY });
                }
                fixture.report('pages-monaco-gutter', { viewport, colorScheme, aligned });
            }
        }
    });
}

function invoicePath(fixture: PagesFixture, target: DatabaseWorktreeTargetV1) {
    const subPath = encodeWorkbenchSubPath({ mode: 'data', relation: { schema: 'main', name: 'qa_invoice' } }, target);
    return buildPluginAppPageRoutePath({
        pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID, subPath,
        machine: { serverId: fixture.serverId, machineId: fixture.machineId, installationId: fixture.installationId },
    });
}

export async function replayPagesRowDetail(fixture: PagesFixture) {
    const tail = 'DBW invoice payload end';
    const target = await openPagesWorkbench(fixture, database => {
        database.exec('CREATE TABLE qa_invoice (id integer PRIMARY KEY, title text NOT NULL, payload_preview text NOT NULL)');
        const payload = '\u001e'.repeat(5 * 1024 * 1024 - tail.length) + tail;
        database.prepare('INSERT INTO qa_invoice VALUES (?, ?, ?)').run(1, 'DBW QA invoice', payload);
    });
    await fixture.mounted(async (page, open) => {
        const path = invoicePath(fixture, target);
        await open(path);
        const row = page.getByTestId(/^database-data-row:/)
            .and(page.getByRole('button', { name: '1', exact: true }))
            .filter({ visible: true, hasText: 'DBW QA invoice' });
        await row.click();
        const partial = page.getByText(/^Partial · 5\sMiB$/u).filter({ visible: true });
        const show = page.getByRole('button', { name: 'Show full value for payload_preview', exact: true }).filter({ visible: true });
        const hide = page.getByRole('button', { name: 'Hide full value for payload_preview', exact: true }).filter({ visible: true });
        const copy = page.getByRole('button', { name: 'Copy value', exact: true }).filter({ visible: true });
        await expect(partial).toBeVisible();
        await expect(show).toBeVisible();
        await expect(hide).toBeHidden();
        await show.click();
        await expect(hide).toBeVisible();
        await expect(partial).toBeHidden({ timeout: 65_000 });
        await expect(copy).toBeVisible();
        await expect(page.getByText(tail, { exact: false }).filter({ visible: true }).last()).toBeVisible();
        await hide.click();
        await expect(partial).toBeVisible();
        await expect(show).toBeVisible();
        fixture.report('pages-row-detail-disclosed', { previewBeforeDisclosure: true, completeOnDemand: true });
    });
}

export async function replayPagesUnavailable(fixture: PagesFixture, stopMachine: () => Promise<void>) {
    const target = await openPagesWorkbench(fixture, database => {
        database.exec('CREATE TABLE qa_invoice (id integer PRIMARY KEY, title text NOT NULL)');
    });
    const path = invoicePath(fixture, target);
    await stopMachine();
    await fixture.mounted(async (page, open) => {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport);
            for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                await open(path);
                // The page names its Machine and the database once; the host's own offline line stays away.
                const offline = page.getByText(/ is offline$/u).filter({ visible: true });
                await expect(offline).toBeVisible({ timeout: 65_000 });
                await expect(offline).toHaveCount(1);
                await expect(page.getByText(/ is reached through this Machine/u).filter({ visible: true })).toBeVisible();
                await expect(page.getByText('Offline · nothing cached yet', { exact: true }).filter({ visible: true })).toHaveCount(0);
                await expect(page.getByRole('button', { name: 'Retry', exact: true }).filter({ visible: true })).toBeVisible();
                assert.equal(new URL(page.url()).pathname, path);
                fixture.report('pages-machine-offline', { viewport, colorScheme });
            }
        }
    });
}
