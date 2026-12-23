/** Verify signed Account cadence changes while the PostgreSQL Activity pane remains mounted. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { PluginSettingsAdministrationActionOutputV1Schema } from '@happier-dev/protocol/plugins/settingsAdministration';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres.ts';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';

const config = databaseWorkbenchConfiguration();
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
const report = step => console.log(JSON.stringify({ step, observedAt: new Date().toISOString() }));
let stage = 'signed fixture';

async function replay(resources) {
    const { accountId, home, homeId, signed, testDir, action, reviewed, browserStep } = resources;
    stage = 'signed Project Open';
    const workspace = join(testDir, 'project');
    await mkdir(workspace);
    const openProject = { serverId: homeId, machineId: signed.machineId, source: { kind: 'folder', path: workspace },
        materialization: { kind: 'attach' } };
    const opened = OpenProjectResultV1Schema.parse(await reviewed('projects.open',
        action('projects.open', openProject, { change: true }).then(unwrap), args => args?.machineId === signed.machineId));
    assert.equal(opened.kind, 'opened');
    const projectPath = '/projects/' + encodeURIComponent(opened.workspace.workspaceId) + '/services';
    stage = 'native PostgreSQL startup';
    const postgres = await startDatabaseWorkbenchPostgres();
    let failed = false;
    try {
        await browserStep(async (page, open) => {
            stage = 'signed App Profile';
            const id = name => page.getByTestId(name).filter({ visible: true }).last();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const connect = id('database.panel.connect');
            const availabilityUnknown = id('project-services-page-availability-unknown');
            const routeReady = () => connect.or(availabilityUnknown).first().waitFor();
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile', { timeout: 420_000 }),
                open(projectPath, {}, routeReady),
            ]);
            assert.equal((await profile.json()).id, accountId);
            report('signed browser Profile confirmed on exact Home');
            stage = 'one-time PostgreSQL Connect';
            if (await availabilityUnknown.isVisible() && !await connect.isVisible()) {
                await availabilityUnknown.getByRole('button', { name: 'Check again', exact: true }).click();
            }
            try {
                await connect.click();
                await id('database-connect-source:once').click();
            } catch (error) {
                console.log(JSON.stringify({ step: 'Dev servers readiness', visibleTestIds: await page
                    .locator('[data-testid^="project-services-page"]:visible')
                    .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid'))) }));
                throw error;
            }
            stage = 'one-time PostgreSQL connection string';
            await fillSecretField(page.getByLabel('Connection string', { exact: true }), postgres.selectedDatabaseUrl, 'the connection string');
            stage = 'one-time PostgreSQL submit';
            await button('Connect once').click();
            stage = 'native marker read';
            const table = page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('sentinel', { exact: true });
            const data = id('database-data');
            await table.click();
            await data.getByText('dbw_selected', { exact: true }).waitFor();
            report('selected native PostgreSQL marker confirmed');
            stage = 'mounted Activity cadence';
            await replayActivityCadence({ page, action, reviewed,
                pluginId: DATABASE_PLUGIN_ID_V1, schema: PluginSettingsAdministrationActionOutputV1Schema });
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try { await postgres.stop(); } catch (error) {
            if (!failed) throw error;
            console.error('Disposable PostgreSQL cleanup failed for %s', postgres.containerId);
        }
    }
}

async function replayActivityCadence({ page, action, reviewed, pluginId, schema }) {
    const buttons = name => page.getByRole('button', { name, exact: true });
    await buttons('Insights').or(page.getByRole('tab', { name: 'Insights', exact: true }))
        .filter({ visible: true }).last().click();
    await page.getByRole('tab', { name: 'Activity', exact: true }).click();
    const header = page.getByTestId('database.insights.header');
    const live = header.getByText('refreshing while this is open', { exact: true });
    const refresh = header.getByRole('button', { name: 'Refresh', exact: true });
    await live.waitFor({ state: 'visible' });

    const setting = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'activityRefreshIntervalMs' };
    const read = async () => {
        const result = schema.parse(await action('plugins.settings.get', setting, { onMachine: false }).then(unwrap));
        assert(result.ok && result.kind === 'plugins.settings.get');
        return result.data;
    };
    const change = async (value, { revision: expectedRevision }) => {
        const input = { ...setting, expectedRevision, value };
        const result = schema.parse(await reviewed('plugins.settings.set',
            action('plugins.settings.set', input, { onMachine: false, change: true }).then(unwrap),
            args => args?.pluginId === pluginId && args?.localId === setting.localId && args?.value === value));
        assert(result.ok && result.kind === 'plugins.settings.set');
    };
    const before = await read();
    assert.equal(before.value, 5_000);
    await change(0, before);
    const manual = await read();
    assert.equal(manual.value, 0);
    await live.waitFor({ state: 'hidden' });
    await refresh.click();
    await change(before.value, manual);
    await live.waitFor({ state: 'visible' });
    console.log(JSON.stringify({ step: 'Mounted Activity switched to manual and back through the signed Account setting while open' }));
}


if (config.values['check-config']) {
    report('config parsed');
} else {
    try {
        await withDatabaseWorkbenchAccount(config, replay);
        report('Activity replay passed');
    } catch (error) {
        const code = typeof error?.code === 'string' && /^[a-zA-Z0-9._-]{1,120}$/u.test(error.code)
            ? error.code : undefined;
        console.error(JSON.stringify({ status: 'failed', stage, name: error?.name, code }));
        process.exitCode = 1;
    }
}
