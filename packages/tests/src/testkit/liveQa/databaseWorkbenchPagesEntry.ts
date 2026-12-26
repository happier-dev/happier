import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseOperationResultV1Schema, DatabaseStatementRunInputV1Schema, DatabaseWorktreeTargetV1Schema,
    type DatabaseCellV1, type DatabaseOperationResultV1, type DatabaseStatementRunInputV1,
    type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor';

const SENTINEL_SQL = 'SELECT target FROM public.sentinel WHERE id = 1';

type PagesEntryFixture = {
    home: string;
    serverId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    testDir: string;
    reviewed: (id: ActionId, input: object) => Promise<unknown>;
    action: (id: typeof DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: object) => Promise<unknown>;
    openSession: (root: string, title: string) => Promise<{ sessionId: string; stop: () => Promise<void> }>;
    report: (step: string, fields: object) => void;
};

type PagesEntryKind = 'workspace' | 'session';

export async function withPagesEntryFixture(
    fixture: PagesEntryFixture,
    { entry, includeNeighbor, onNativeRead }: { entry: PagesEntryKind; includeNeighbor: boolean; onNativeRead: (database: string) => void },
    run: (mounted: {
        path: string;
        sessionTitle: string | undefined;
        databases: readonly { variable: string; name: string; target: DatabaseWorktreeTargetV1 }[];
        sql: (database: string, statement: string) => Promise<string>;
    }) => Promise<void>,
) {
    const { serverId, accountId, machineId, installationId, testDir, reviewed, action, openSession, report } = fixture;
    const checkout = join(testDir, `pages-${entry}`);
    await mkdir(join(checkout, '.happier'), { recursive: true });
    const postgres = await startDatabaseWorkbenchPostgres();
    let session: Awaited<ReturnType<PagesEntryFixture['openSession']>> | undefined;
    let failed = false;
    try {
        const path = '.env.local';
        const sources = [{ variable: 'DATABASE_URL', url: postgres.selectedDatabaseUrl }];
        if (includeNeighbor) sources.push({ variable: 'NEIGHBOR_DATABASE_URL', url: postgres.neighborDatabaseUrl });
        await writeFile(join(checkout, path), sources.map(({ variable, url }) => `${variable}=${url}\n`).join(''), { mode: 0o600 });
        await writeFile(join(checkout, '.happier/project.json'), JSON.stringify({
            version: 1, environmentVariables: sources.map(({ variable }) => ({ name: variable, kind: 'config', required: true })),
        }));
        const opened = OpenProjectResultV1Schema.parse(await reviewed('projects.open', {
            serverId, machineId, source: { kind: 'folder', path: checkout }, materialization: { kind: 'attach' },
        }));
        assert(opened.kind === 'opened' && opened.facts);
        const databases: { variable: string; name: string; target: DatabaseWorktreeTargetV1 }[] = [];
        for (const { variable, url } of sources) {
            const target: DatabaseWorktreeTargetV1 = DatabaseWorktreeTargetV1Schema.parse({
                kind: 'worktree', accountId, installationId, projectKey: opened.facts.projectKey,
                workspace: opened.workspace, source: { kind: 'env_file', path, variable },
            });
            const input: DatabaseStatementRunInputV1 = DatabaseStatementRunInputV1Schema.parse({
                operation: 'statement.run', target, mode: 'read',
                statement: { sql: SENTINEL_SQL, parameters: [] },
            });
            const outcome: DatabaseOperationResultV1 = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, input));
            assert(outcome.ok && outcome.operation === 'statement.run');
            const name = new URL(url).pathname.slice(1);
            const cell: DatabaseCellV1 | undefined = outcome.results[0]?.rows[0]?.cells[0];
            assert(cell?.type === 'text', 'Expected a text cell');
            assert.equal(cell.value, name);
            databases.push({ variable, name, target });
            onNativeRead(name);
        }
        const sessionTitle = 'Pages retained Worktree fixture';
        if (entry === 'session') session = await openSession(checkout, sessionTitle);
        await run({
            path: session
                ? `/session/${encodeURIComponent(session.sessionId)}`
                : `/projects/${encodeURIComponent(opened.workspace.workspaceId)}/services`,
            sessionTitle: session ? sessionTitle : undefined,
            databases,
            sql: postgres.sql,
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        await session?.stop();
        try { await postgres.stop(); }
        catch (error) {
            report('pages-entry-postgres-cleanup-failed', { entry });
            if (!failed) throw error;
        }
    }
}

export async function replayPagesEntry(fixture: PagesEntryFixture & {
    mounted: (step: (page: Page, open: (path: string, params: Record<string, string> | undefined, ready: () => Promise<void>) => Promise<void>) => Promise<void>) => Promise<void>;
}, entry: PagesEntryKind) {
    const { home, accountId, mounted, report } = fixture;
    await withPagesEntryFixture(fixture, {
        entry, includeNeighbor: false, onNativeRead: database => report('pages-entry-signed-native-read', { entry, database }),
    }, async ({ path, sessionTitle, databases }) => {
        const [database] = databases;
        assert(database);
        const { name, variable } = database;
        await mounted(async (page, open) => {
            const visible = (locator: Locator) => locator.filter({ visible: true }).first();
            const button = (label: string) => visible(page.getByRole('button', { name: label, exact: true }));
            const text = (value: string) => visible(page.getByText(value, { exact: true }));
            const databases = visible(page.getByRole('group', { name: 'Databases', exact: true }));
            const services = visible(page.getByTestId('session-rightpanel-services'));
            const paneTab = visible(page.getByTestId('session-rightpanel-tab:services'));
            const rail = visible(page.getByTestId('session-action-rail:services')
                .or(page.getByTestId('session-action-rail:overflow:services'))
                .or(page.getByRole('menuitem', { name: 'Local services', exact: true }))
                .or(page.getByRole('tab', { name: 'Local services', exact: true })));
            const workbench = visible(page.getByRole('region', { name: 'Show Database', exact: true }));
            const console = visible(workbench.getByRole('button', { name: 'Console', exact: true }));
            const editor = visible(page.locator('.monaco-editor'));
            const result = visible(page.getByTestId('database-result'));
            let attested = false;
            const openSigned = async (path: string, params: Record<string, string> | undefined, ready: () => Promise<void>) => {
                if (attested) {
                    await open(path, params, ready);
                    return;
                }
                const [profile] = await Promise.all([
                    page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                        && new URL(response.url()).pathname === '/v1/account/profile'),
                    open(path, params, ready),
                ]);
                assert.equal((await profile.json()).id, accountId);
                attested = true;
            };
            for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
                const phone = viewport.width === 390;
                await page.setViewportSize(viewport);
                for (const colorScheme of ['light', 'dark'] as const) {
                    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                    if (sessionTitle) {
                        await openSigned(path, phone ? { right: 'services' } : undefined,
                            () => text(sessionTitle).waitFor());
                        if (!phone && !(await services.isVisible())) {
                            const sidebar = button('Open right sidebar');
                            const more = visible(page.getByTestId('session-action-rail:more'));
                            await services.or(paneTab).or(rail).or(sidebar).or(more).first().waitFor();
                            if (!(await services.isVisible()) && !(await paneTab.or(rail).isVisible()) && await sidebar.isVisible()) await sidebar.click();
                            if (!(await services.isVisible()) && !(await paneTab.or(rail).isVisible()) && await more.isVisible()) await more.click();
                            await services.or(paneTab).or(rail).first().waitFor();
                            if (!(await services.isVisible())) await paneTab.or(rail).first().click();
                        }
                    } else {
                        await openSigned(path, undefined,
                            () => databases.waitFor());
                    }
                    const database = visible(databases.getByRole('button').filter({ has: page.getByText(name, { exact: true }) })
                        .filter({ hasText: variable }));
                    await database.click();
                    const destination = phone ? text(name) : button(`Open ${name}`).or(visible(page.getByTestId(/^workspace-tab-(?!close-)/).filter({ hasText: name }))).first();
                    await expect(destination).toBeVisible();
                    await console.or(editor).first().waitFor();
                    if (!await editor.isVisible()) await console.click();
                    await editor.waitFor();
                    await focusMonacoEditor(page.locator('body'));
                    await page.keyboard.press('ControlOrMeta+a');
                    await page.keyboard.insertText(SENTINEL_SQL);
                    await button('Run').click();
                    await expect(result.getByText(name, { exact: true })).toBeVisible();
                    report('pages-entry-database-opened', { entry, viewport, colorScheme, database: name, signedWorktreeRead: true, mountedConsoleRead: true });
                }
            }
        });
    });
}
