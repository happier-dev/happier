import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { expect } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { DATABASE_STATS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { waitFor } from '../timing.ts';
import { observeBrowserMachineRpcCalls } from '../uiE2e/browserMachineRpcObservation.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchFrameBasis, databaseWorkbenchFrames } from './databaseWorkbenchFrames.ts';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchHistoryMenu } from './databaseWorkbenchHistoryMenu.ts';

const config = databaseWorkbenchConfiguration({
    'history-only': { type: 'boolean' },
    'binary-row-demand': { type: 'boolean' },
    'sqlite-index-performance': { type: 'boolean' },
    'wide-text-row': { type: 'boolean' },
});
const report = (step, fields = {}) => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'], ...fields }));

async function replaySqliteIndexPaging(resources, databasePath, target, route) {
    const relation = { schema: 'main', name: 'paged_indexes' };
    const names = Array.from({ length: 60 }, (_, index) => `paged_index_${String(index + 10).padStart(2, '0')}`);
    function defineIndexes(sql) {
        const sqlite = openSqliteDatabaseSync(databasePath);
        try { sqlite.exec(sql); }
        finally { sqlite.close(); }
    }
    defineIndexes(`CREATE TABLE ${relation.name} (id INTEGER PRIMARY KEY, label TEXT);
        ${names.map(name => `CREATE INDEX ${name} ON ${relation.name} (label)`).join('; ')};`);
    const offset = 12;
    const read = async expected => {
        const input = { operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'indexes', selection: { schema: relation.schema, search: relation.name, page: { rows: 2, offset } },
        } };
        const response = await resources.action(DATABASE_STATS_READ_ACTION_ID_V1, input);
        const result = response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
        assert.equal(result?.ok, true);
        assert.equal(result.observation?.status, 'available');
        assert.deepEqual(result.observation.data.map(row => ({ name: row.name, columns: row.columns })),
            expected.map(name => ({ name, columns: ['label'] })));
    };
    await read(names.slice(offset, offset + 2));
    await read(names.slice(offset, offset + 2));
    defineIndexes(`CREATE INDEX paged_index_00 ON ${relation.name} (label);`);
    await read(names.slice(offset - 1, offset + 1));
    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        await open(route);
        const control = name => page.getByRole('button', { name, exact: true })
            .or(page.getByRole('tab', { name, exact: true })).or(page.getByRole('radio', { name, exact: true }))
            .filter({ visible: true }).last();
        await control('Findings').click();
        await control('Indexes').click();
        await expect(page.getByTestId('database-insights-findings').getByText('paged_index_00', { exact: true }).last()).toBeVisible();
    }, { restoreAccount: true, managedSession: `dbw-sqlite-index-${randomUUID()}` });
    report('sqlite-index-paging-reflects-external-ddl-and-mounted-findings');
}

async function replay(resources) {
    const checkout = join(resources.testDir, 'native-reads');
    await mkdir(checkout);
    execFileSync('git', ['init', '-q', checkout]);
    const databasePath = join(checkout, 'workbench.sqlite');
    const sqlite = openSqliteDatabaseSync(databasePath);
    const selected = 'DBW native selected invoice';
    const neighbor = 'DBW native neighboring invoice';
    const wideText = config.values['wide-text-row'];
    const wideRow = wideText || config.values['binary-row-demand'];
    const valueEnd = 'DBW wide-text end ';
    const ordinaryName = 'Invoice reconciliation';
    const ordinarySummary = 'The billing team matched this invoice to the customer’s existing payment. ';
    const ordinaryNotes = ordinarySummary
        + 'The remittance covered the annual renewal and no adjustment is required. Finance will retain the receipt with the source record. '
            .repeat(80) + 'End of reconciliation notes.';
    try {
        sqlite.exec('CREATE TABLE invoices (id integer PRIMARY KEY, label text NOT NULL)');
        const insert = sqlite.prepare('INSERT INTO invoices VALUES (?, ?)');
        insert.run(1, selected);
        insert.run(2, neighbor);
        if (wideRow) {
            const columns = ['a', 'b', 'c', 'd', 'e', 'f'];
            sqlite.exec(`CREATE TABLE wide_values (id INTEGER PRIMARY KEY, label TEXT, ${columns.map(name => `${name} ${wideText ? 'TEXT' : 'BLOB'}`).join(', ')})`);
            if (wideText) {
                sqlite.prepare(`INSERT INTO wide_values VALUES (1, ?, ${columns.map(() => '?').join(', ')})`)
                    .run(selected, ...columns.map(name => `${name.repeat(5 * 1024 * 1024)} ${valueEnd}${name}`));
                sqlite.exec('CREATE TABLE invoice_reconciliation (id INTEGER PRIMARY KEY, title TEXT NOT NULL,'
                    + ' notes TEXT NOT NULL, status TEXT, customer TEXT, amount TEXT, due_date TEXT, assigned_to TEXT)');
                sqlite.prepare('INSERT INTO invoice_reconciliation VALUES (1, ?, ?, ?, ?, ?, ?, ?)')
                    .run(ordinaryName, ordinaryNotes, 'Open', 'Northwind Retail', 'USD 894.00', '2026-12-29', 'Finance');
            } else {
                sqlite.prepare(`INSERT INTO wide_values VALUES (1, ?, ${columns.map(() => 'zeroblob(5242880)').join(', ')})`)
                    .run(selected);
            }
        }
    } finally { sqlite.close(); }

    const input = {
        serverId: resources.homeId,
        machineId: resources.signed.machineId,
        source: { kind: 'folder', path: checkout },
        materialization: { kind: 'attach' },
    };
    await waitFor(async () => {
        const result = await resources.action('machines.list', { serverId: resources.homeId, refresh: true }, { onMachine: false });
        return result.items?.some(machine => (machine.id ?? machine.machineId) === input.machineId
            && machine.installationId === resources.installationId && machine.active) === true;
    }, { timeoutMs: 120000, context: 'the disposable Workbench Machine is reachable through Home' });
    const project = OpenProjectResultV1Schema.parse(await resources.reviewed('projects.open',
        resources.action('projects.open', input, { change: true, wait: true }),
        args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value)),
    ));
    assert(project.kind === 'opened' && project.facts);
    const target = DatabaseWorktreeTargetV1Schema.parse({
        kind: 'worktree', accountId: resources.accountId, installationId: resources.installationId,
        projectKey: project.facts.projectKey, workspace: project.workspace,
        source: { kind: 'sqlite_file', path: databasePath },
    });
    const root = `/plugins/${DATABASE_PLUGIN_ID_V1}/${WORKBENCH_PAGE_VIEW_ID}`;
    const workbench = place => `${root}/${encodeWorkbenchPageSubPath(target, place)}`;
    if (config.values['sqlite-index-performance']) {
        await replaySqliteIndexPaging(resources, databasePath, target, workbench({ mode: 'insights' }));
        return;
    }

    const sql = 'SELECT label FROM invoices WHERE id = 1';

    await resources.browserStep(async (page, open) => {
        if (wideText) {
            const entry = new URL(config.values['app-asset'], config.app).href;
            let document;
            const observeEntry = response => {
                const resource = response.request().resourceType();
                if (resource === 'document' && new URL(response.url()).origin === config.app) {
                    document = { status: response.status(), path: new URL(response.url()).pathname };
                }
                if (resource !== 'script' || response.url() !== entry) return;
                page.off('response', observeEntry);
                const headers = response.headers();
                console.log(JSON.stringify({ operation: 'dbw-pages-browser-app-entry',
                    at: new Date().toISOString(), document, asset: entry, status: response.status(),
                    lastModified: headers['last-modified'], contentLength: headers['content-length'],
                    contentEncoding: headers['content-encoding'] ?? 'identity' }));
            };
            page.on('response', observeEntry);
        }
        const methods = wideRow ? observeBrowserMachineRpcCalls(page) : null;
        if (wideText) {
            let firstPageError;
            const observeError = error => {
                firstPageError ??= /^[A-Za-z]+Error$/u.test(error.name) ? error.name : 'Error';
            };
            page.on('pageerror', observeError);
            try {
                await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
            } catch (error) {
                const landing = await page.evaluate(() => {
                    const frame = document.querySelector('[data-testid="restore-manual-wizard"]');
                    const field = document.querySelector('[data-testid="restore-manual-secret-input"]');
                    return { pathname: location.pathname, hasFrame: frame !== null, hasField: field !== null,
                        hasNestedField: frame?.contains(field) ?? false,
                        targetUnavailable: document.querySelector('[data-testid="restore-manual-target-unavailable"]') !== null };
                }).catch(() => undefined);
                report('wide-restore-before-workbench', { landing, firstPageError });
                throw error;
            } finally {
                page.off('pageerror', observeError);
            }
        } else {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        }
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        const body = page.locator('body');
        const renderedSql = body.locator('.monaco-editor .view-lines');
        const replaceSql = async text => {
            await focusMonacoEditor(body, expect);
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(text);
            await expect(renderedSql).toHaveText(text);
        };
        if (methods) {
            if (wideText) await page.setViewportSize({ width: 1440, height: 900 });
            await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'wide_values' } }));
            const data = page.getByTestId('database-data');
            await data.getByText(selected, { exact: true }).waitFor();
            const actionReads = () => methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE).length;
            const visited = actionReads();
            if (wideText) {
                const row = data.getByTestId(/^database-data-row:/)
                    .and(data.getByRole('button', { name: '1', exact: true }))
                    .filter({ visible: true, hasText: selected });
                const value = await row.evaluate((element, end) => ({
                    preview: /a{12}/u.test(element.textContent ?? ''),
                    full: element.textContent?.includes(end) === true,
                }), valueEnd);
                assert(value.preview && !value.full, 'Browse must give a text preview before the person opens the row');
                await row.press('Enter');
                const first = page.getByRole('button', { name: 'Show full value for a', exact: true });
                const loaded = page.getByRole('button', { name: 'Show full value for f', exact: true });
                await expect(first).toBeVisible();
                await expect(loaded).toBeVisible();
                const partial = page.getByText(/^Partial ·/u);
                const count = await partial.count();
                assert(count >= 1, 'The fixture must exercise a partial value');
                const hasEnd = name => body.evaluate((element, end) => element.textContent?.includes(end) === true
                    || Array.from(element.querySelectorAll('textarea')).some(field => field.value.endsWith(end)), `${valueEnd}${name}`);
                assert.equal(await hasEnd('f'), false, 'Opening Row Detail must keep loaded text in its preview');
                assert.equal(actionReads() - visited, 0, 'Opening Row Detail must not fetch full values');
                // The value is 5 MB. The page draws a part of it and stays usable; Copy takes the whole value.
                const openedAt = Date.now();
                await loaded.click();
                const part = page.getByText(/^First 200,000 of 5,\d{3},\d{3} characters$/u).filter({ visible: true });
                await expect(part).toHaveCount(1);
                report('workbench-wide-text-shown', { elapsedMs: Date.now() - openedAt });
                await expect(page.getByText(/Too long to edit here/u).filter({ visible: true }).first()).toBeVisible();
                assert.equal(await hasEnd('f'), false, 'The page must draw a part of a very long value');
                await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: config.app });
                await button('Copy value').click();
                await expect.poll(() => page.evaluate(end => navigator.clipboard.readText()
                    .then(text => [text.length, text.endsWith(end)]), `${valueEnd}f`)).toEqual([5 * 1024 * 1024 + 1 + valueEnd.length + 1, true]);
                await button('Show more').click();
                await expect(page.getByText(/^First 400,000 of/u).filter({ visible: true })).toHaveCount(1);
                assert.equal(actionReads() - visited, 0, 'Revealing an already loaded field must use its local value');
                await page.getByRole('button', { name: 'Hide full value for f', exact: true }).click();
                await expect(part).toHaveCount(0);
                const readAt = Date.now();
                await first.click();
                await expect(partial).toHaveCount(count - 1);
                assert.equal(actionReads() - visited, 1, 'Revealing one partial field must make one Action RPC');
                report('workbench-wide-text-keyboard-and-selective-disclosure', { fullReadMs: Date.now() - readAt });

                const consoleSql = 'SELECT id, substr(a, 1, 8192) || substr(a, -64) AS payload FROM wide_values WHERE id = 1';
                for (const [width, height] of [[1440, 900], [390, 844]]) {
                    await page.setViewportSize({ width, height });
                    await open(workbench({ mode: 'console' }));
                    await replaceSql(consoleSql);
                    await button('Run').click();
                    const result = page.getByTestId('database-result');
                    await expect(result.getByText(/^a{12}/u).filter({ visible: true })).toBeVisible();
                    assert.equal(await hasEnd('a'), false, 'The Console result must keep the original tail out of its resting grid');
                    const reads = actionReads();
                    const resultRow = result.getByRole('button', { name: '1', exact: true }).filter({ visible: true });
                    if (width === 1440) await resultRow.press('Enter');
                    else await resultRow.click();
                    const disclose = button('Show full value for payload');
                    await expect(disclose).toBeVisible();
                    assert.equal(await hasEnd('a'), false, 'Selecting a result must keep the original tail behind disclosure');
                    await disclose.click();
                    await expect.poll(() => hasEnd('a')).toBe(true);
                    await expect(button('Copy value')).toBeVisible();
                    assert.equal(actionReads() - reads, 0, 'Revealing returned SQL text must not issue another Action RPC');
                    await button('Hide full value for payload').click();
                    await expect.poll(() => hasEnd('a')).toBe(false);
                    report(`workbench-console-returned-text-disclosure-${width}px`);
                }

                const frames = databaseWorkbenchFrames(databaseWorkbenchFrameBasis(config, resources.capture));
                for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
                    await page.setViewportSize({ width, height });
                    for (const theme of ['light', 'dark']) {
                        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
                        await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'invoice_reconciliation' } }));
                        const ordinary = data.getByTestId(/^database-data-row:/)
                            .filter({ visible: true, hasText: ordinaryName });
                        await expect(ordinary).toBeVisible();
                        await ordinary.click();
                        await expect(button('Show full value for notes')).toBeVisible();
                        const preview = page.getByText(/^The billing team matched this invoice/u).filter({ visible: true }).last();
                        await expect(preview).toBeVisible();
                        assert.ok((await preview.textContent())?.includes(ordinarySummary.trim()));
                        await expect(page.getByText(/End of reconciliation notes/u).filter({ visible: true })).toHaveCount(0);
                        await expect(page.getByText('Finance', { exact: true }).filter({ visible: true }).last()).toBeVisible();
                        await frames.frame(page, 'row-detail', { size, theme }, { anchor: preview, observed: { readablePreview: true, fixtureColumns: 8 } });

                        await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'wide_values' } }));
                        await data.getByTestId(/^database-data-row:/).filter({ visible: true, hasText: selected }).click();
                        await button('Show full value for f').click();
                        await expect(part).toHaveCount(1);
                        await part.scrollIntoViewIfNeeded();
                        await frames.frame(page, 'long-value', { size, theme }, { anchor: part, observed: { part: await part.textContent() } });
                    }
                }
                return;
            }
            await data.getByRole('button', { name: '1', exact: true }).first().click();
            const partial = page.getByText(/^Partial ·/u);
            const firstReveal = page.getByRole('button', { name: /^Show full value for /u }).first();
            await expect(firstReveal).toBeVisible();
            const count = await partial.count();
            assert(count >= 2, 'The fixture must exercise independent partial values');
            assert.equal(actionReads() - visited, 0, 'Opening Row Detail must not fetch full values');
            await firstReveal.click();
            await expect(partial).toHaveCount(count - 1);
            assert.equal(actionReads() - visited, 1, 'Revealing one cell must make one Action RPC');
            report('workbench-row-detail-demands-only-the-revealed-value');
            return;
        }
        if (!config.values['history-only']) {
            assert((await open(workbench()))?.ok());
            await button('Console').waitFor();
            report('workbench-open');

            await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'invoices' } }));
            await page.getByText(selected, { exact: true }).waitFor();
            await page.getByText(neighbor, { exact: true }).waitFor();
            report('workbench-browse-native-rows');
        }

        await open(workbench({ mode: 'console' }));
        await replaceSql(sql);
        await button('Run').click();
        const result = page.getByTestId('database-result');
        await result.getByText(selected, { exact: true }).waitFor();
        if (!config.values['history-only']) {
            assert.equal(await result.getByText(neighbor, { exact: true }).count(), 0);
            report('workbench-console-native-result');
        }

        const unsent = 'SELECT label FROM invoices WHERE id = 2';
        await replaceSql(unsent);
        if (!(await button('History').isVisible())) await button('More actions').click();
        await button('History').click();
        const history = databaseWorkbenchHistoryMenu(page);
        const executed = history.statement(sql);
        await expect(executed).toBeVisible();
        await expect(history.statement(unsent)).toHaveCount(0);
        await executed.click();
        await expect(renderedSql).toHaveText(sql);
        report('workbench-history-shows-executed-statement');
    }, { restoreAccount: true });
}

if (config.values['check-config']) report('configuration-ok');
else await withDatabaseWorkbenchAccount(config, replay);
