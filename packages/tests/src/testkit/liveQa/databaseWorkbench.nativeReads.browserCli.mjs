import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { expect } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { waitFor } from '../timing.ts';
import { observeBrowserMachineRpcCalls } from '../uiE2e/browserMachineRpcObservation.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchHistoryMenu } from './databaseWorkbenchHistoryMenu.ts';

const config = databaseWorkbenchConfiguration({
    'history-only': { type: 'boolean' },
    'binary-row-demand': { type: 'boolean' },
});
const report = step => console.log(JSON.stringify({ step, revision: config.values['loaded-sha'] }));

async function replay(resources) {
    const checkout = join(resources.testDir, 'native-reads');
    await mkdir(checkout);
    execFileSync('git', ['init', '-q', checkout]);
    const databasePath = join(checkout, 'workbench.sqlite');
    const sqlite = openSqliteDatabaseSync(databasePath);
    const selected = 'DBW native selected invoice';
    const neighbor = 'DBW native neighboring invoice';
    try {
        sqlite.exec('CREATE TABLE invoices (id integer PRIMARY KEY, label text NOT NULL)');
        const insert = sqlite.prepare('INSERT INTO invoices VALUES (?, ?)');
        insert.run(1, selected);
        insert.run(2, neighbor);
        if (config.values['binary-row-demand']) {
            const columns = ['a', 'b', 'c', 'd', 'e', 'f'];
            sqlite.exec(`CREATE TABLE wide_values (id INTEGER PRIMARY KEY, label TEXT, ${columns.map(name => `${name} BLOB`).join(', ')})`);
            sqlite.prepare(`INSERT INTO wide_values VALUES (1, ?, ${columns.map(() => 'zeroblob(5242880)').join(', ')})`)
                .run(selected);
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
    const sql = 'SELECT label FROM invoices WHERE id = 1';

    await resources.browserStep(async (page, open) => {
        const methods = config.values['binary-row-demand'] ? observeBrowserMachineRpcCalls(page) : null;
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        if (methods) {
            await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'wide_values' } }));
            const data = page.getByTestId('database-data');
            await data.getByText(selected, { exact: true }).waitFor();
            const actionReads = () => methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE).length;
            const visited = actionReads();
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
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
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
        const editor = page.locator('body');
        const renderedSql = editor.locator('.monaco-editor .view-lines');
        const replaceSql = async text => {
            await focusMonacoEditor(editor, expect);
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(text);
            await expect(renderedSql).toHaveText(text);
        };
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
