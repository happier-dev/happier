import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { waitFor } from '../timing.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';

const config = databaseWorkbenchConfiguration();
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
        const [profile, navigation] = await Promise.all([
            page.waitForResponse(response => response.ok() && new URL(response.url()).origin === resources.home
                && new URL(response.url()).pathname === '/v1/account/profile'),
            open(workbench()),
        ]);
        assert(navigation?.ok() && (await profile.json()).id === resources.accountId);
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        await button('Console').waitFor();
        report('workbench-open');

        await open(workbench({ mode: 'data', relation: { schema: 'main', name: 'invoices' } }));
        await page.getByText(selected, { exact: true }).waitFor();
        await page.getByText(neighbor, { exact: true }).waitFor();
        report('workbench-browse-native-rows');

        await open(workbench({ mode: 'console' }));
        const editor = page.locator('.monaco-editor, .cm-editor').filter({ visible: true }).last();
        await editor.locator('.cm-line, .view-line').first().click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(sql);
        await button('Run').click();
        const result = page.getByTestId('database-result');
        await result.getByText(selected, { exact: true }).waitFor();
        assert.equal(await result.getByText(neighbor, { exact: true }).count(), 0);
        report('workbench-console-native-result');

        if (!(await button('History').isVisible())) await button('More actions').click();
        await button('History').click();
        await page.getByText(sql, { exact: true }).filter({ visible: true }).last().waitFor();
        report('workbench-history-shows-executed-statement');
    });
}

if (config.values['check-config']) report('configuration-ok');
else await withDatabaseWorkbenchAccount(config, replay);
