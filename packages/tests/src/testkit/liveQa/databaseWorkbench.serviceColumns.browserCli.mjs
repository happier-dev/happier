/**
 * F20, F21, CT19 and CT20 against a live Database Workbench QA bed.
 *
 * ./apps/stack/bin/hstack-exec --heavyweight-admission --class=playwright-ui -- node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.serviceColumns.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --loaded-sha=OBSERVED_SHA --daemon-stack=/absolute/daemon-stack \
 *   --home-stack=APP_SEAT_STACK --app-asset=/path/to/the/served/entry.js
 *
 * Select the loaded origin revision and the matching prepared daemon on the worker.
 * Run on the Home worker with HAPPIER_STACK_STORAGE_DIR pointing at the seat's Stack state.
 * Supply the observed App entry for the same run.
 * For an entry without a content-addressed filename, include --app-asset-sri=sha256-BASE64.
 * The replay creates and retires its own Account, plugin, Machine and Environment.
 * Add --check-config to validate arguments without contacting the bed.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from '@playwright/test';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { databaseWorkbenchConfiguration, retireDatabaseWorkbenchEnvironment, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';

const pluginId = 'cedar-qa.dispatch-column';
const fields = ['dispatches', 'latency', 'errors'];
const menus = 'all-deployments.columns';

async function replay(resources) {
    const { action, reviewed, cli, browserStep, signed, accountId, homeId, installationId, testDir } = resources;
    const { machineId, serverId: binding } = signed;
    const requestKey = randomUUID();
    const machine = { serverId: homeId, machineId };
    const sourcePath = join(testDir, 'dispatch-column');
    const template = new URL('./fixtures/dbwDispatchColumn/', import.meta.url);
    const capacityFile = join(testDir, 'dispatch-capacity');
    const demandFile = join(testDir, 'dispatch-demand.jsonl');
    const invokeChange = { change: true };
    const placement = ['--machine-id', machineId, '--server-id', binding];
    let installed = false;
    let owned;
    let failed = false;

    const install = async () => {
        const applied = await reviewed('plugins.install', cli('install dispatch plugin', [
            'plugins', 'install', sourcePath, '--dev', ...placement,
        ]), input => input?.path === sourcePath && input?.dev === true);
        installed = applied?.outcome === 'applied' || applied?.change?.kind === 'committed';
        assert.ok(installed, 'The daemon committed the public SDK plugin');
    };
    const uninstall = async deleteData => {
        await reviewed('plugins.uninstall', cli('uninstall dispatch plugin', [
            'plugins', 'uninstall', pluginId, ...placement, '--yes', ...(deleteData ? ['--delete-data'] : []),
        ]), input => input?.pluginId === pluginId);
        installed = false;
    };

    try {
        const created = await action('deployments.environments.create', DeploymentActionInputSchemasV1['deployments.environments.create'].parse({
            serverId: homeId, requestKey, name: 'DBW Services Apps replay',
            newProject: { name: 'DBW Services Apps replay', requestKey: requestKey + '-project', owner: { kind: 'account', accountId } },
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId, buildMachineId: machineId,
            retainPreviousDeployments: 2,
            definition: { from: 'compose', document: JSON.stringify({ services: { dispatch: { image: 'nginx:alpine', ports: ['8080:80'] } } }),
                profiles: [], services: ['dispatch'] },
            firstTargetLink: { machines: [{ machineId, installationId }] },
        }), invokeChange);
        const { environmentId, projectSourceId: sourceId, runtimeTargetLinkId: linkId } = created;
        assert.ok(environmentId && sourceId && linkId);
        owned = { environmentId, sourceId, linkId };
        const address = { serverId: homeId, environmentId };
        const roles = await action('machines.roles.get', machine);
        assert.equal(roles.status, 'ready');
        if (!roles.policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) {
            const changed = await reviewed('machines.roles.set', action('machines.roles.set', { ...machine,
                expectedPolicy: roles.policy, expectedMetadataVersion: roles.metadataVersion,
                policy: { active: [...roles.policy.active, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] },
            }, invokeChange), input => input?.machineId === machineId);
            assert.ok(changed.policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1));
        }
        const current = await action('deployments.environments.get', address);
        const telemetry = DeploymentActionInputSchemasV1['deployments.environments.telemetry.set'].parse({
            ...address, expectedRevision: current.environment.revision, collector: { machineId },
            capabilities: { metrics: true, appLlmCost: false, exceptions: false },
        });
        await reviewed('deployments.environments.telemetry.set',
            action('deployments.environments.telemetry.set', telemetry, invokeChange), input => input?.environmentId === environmentId);
        await mkdir(join(sourcePath, 'src'), { recursive: true });
        await copyFile(new URL('plugin-package.json', template), join(sourcePath, 'package.json'));
        await copyFile(new URL('src/plugin.ts.txt', template), join(sourcePath, 'src', 'index.ts'));
        await writeFile(join(sourcePath, 'src', 'binding.ts'),
            'export const environmentId = ' + JSON.stringify(environmentId) + ';\nexport const fixturePath = ' + JSON.stringify(testDir) + ';\n');
        await writeFile(capacityFile, '7');
        await writeFile(demandFile, '');
        await install();

        const phase = async (label, check) => {
            await browserStep(async (page, open) => {
                const rowId = 'all-deployments.row.' + environmentId;
                const visible = id => page.getByTestId(id).filter({ visible: true });
                const row = visible(rowId);
                const cell = field => visible(rowId + ':column:' + pluginId + '/' + field);
                const byline = field => visible(rowId + ':byline:' + pluginId + '/' + field);
                const choice = field => visible(menus + '.column:' + pluginId + '/' + field);
                const paths = field => cell(field).locator('svg path');
                const menu = async () => {
                    await visible(menus).click();
                    await expect(visible(menus + '.menu')).toBeVisible();
                };
                const choices = async checked => {
                    await menu();
                    for (const field of fields) await expect(choice(field)).toHaveAttribute('aria-checked', String(checked));
                    await visible(menus).click();
                };
                const wide = async capacity => {
                    await expect(cell('dispatches')).toHaveText(new RegExp(capacity + '\\s+\\{dispatch\\}'));
                    await expect(cell('latency')).toHaveText(/120\s+ms/u);
                    await expect(cell('errors')).toHaveText(/3\s+\{error\}/u);
                    await expect(paths('dispatches')).toHaveCount(0);
                    await expect(paths('latency').first()).toBeVisible();
                    await expect(paths('errors').first()).toBeVisible();
                    const plots = await Promise.all(['latency', 'errors'].map(field =>
                        paths(field).evaluateAll(elements => elements.map(element => element.getAttribute('d')).filter(Boolean))));
                    assert.ok(plots.every(plot => plot.length > 0));
                    assert.notDeepEqual(plots[0], plots[1]);
                };
                await open('/projects/deployments');
                await expect(row).toBeVisible();
                await check({ page, row, cell, byline, choice, menu, choices, wide, visible });
            });
            console.log('PASS ' + label);
        };
        await phase('F20 keyed trends, live scalar and folded demand', async ({ page, cell, byline, choice, menu, wide, visible }) => {
            await menu();
            for (const field of fields) {
                await expect(choice(field)).toHaveAttribute('aria-checked', 'false');
                await choice(field).click();
                await expect(choice(field)).toHaveAttribute('aria-checked', 'true');
            }
            await visible(menus).click();
            await wide(7);
            await writeFile(capacityFile, '8');
            await wide(8);
            const demandBefore = (await readFile(demandFile, 'utf8')).length;
            await page.setViewportSize({ width: 390, height: 844 });
            for (const field of fields) await expect(cell(field)).toBeHidden();
            await expect(byline('latency')).toHaveText(/^Dispatch latency\s+120\s+ms$/u);
            await expect.poll(async () => (await readFile(demandFile, 'utf8')).slice(demandBefore).split('\n').includes('[]'),
                { timeout: 65_000 }).toBe(true);
            await page.setViewportSize({ width: 1600, height: 1000 });
            await wide(8);
        });
        await phase('CT19 saved choices survive browser restart', async ({ choices, wide }) => {
            await wide(8);
            await choices(true);
        });
        await phase('F21 a dual fact moves between the byline and its visible column', async ({
            page, cell, byline, choice, menu, visible,
        }) => {
            const field = 'latency';
            const value = /^120\s+ms$/u;
            const bylineValue = /^Dispatch latency\s+120\s+ms$/u;
            await expect(cell(field)).toHaveText(value);
            await expect(byline(field)).toHaveCount(0);
            await menu();
            await choice(field).click();
            await expect(choice(field)).toHaveAttribute('aria-checked', 'false');
            await visible(menus).click();
            await expect(cell(field)).toHaveCount(0);
            await expect(byline(field)).toHaveText(bylineValue);
            await menu();
            await choice(field).click();
            await expect(choice(field)).toHaveAttribute('aria-checked', 'true');
            await visible(menus).click();
            await expect(cell(field)).toHaveText(value);
            await expect(byline(field)).toHaveCount(0);
            await page.setViewportSize({ width: 820, height: 900 });
            await expect(visible('all-deployments.row.' + environmentId + ':column:state')).toBeVisible();
            await expect(cell(field)).toHaveCount(0);
            await expect(byline(field)).toHaveText(bylineValue);
            await page.setViewportSize({ width: 390, height: 844 });
            await expect(cell(field)).toHaveCount(0);
            await expect(byline(field)).toHaveText(bylineValue);
            await page.setViewportSize({ width: 1600, height: 1000 });
            await expect(cell(field)).toHaveText(value);
            await expect(byline(field)).toHaveCount(0);
        });
        await uninstall(false);
        await phase('CT20 retired plugin leaves delivery and menu', async ({ menu, choice, cell }) => {
            await menu();
            for (const field of fields) {
                await expect(cell(field)).toBeHidden();
                await expect(choice(field)).toBeHidden();
            }
        });
        await install();
        await phase('CT20 reinstall restores the same saved choices', async ({ choices, wide }) => {
            await wide(8);
            await choices(true);
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        const cleanup = [];
        if (installed) await uninstall(true).catch(error => cleanup.push(error));
        if (owned) await retireDatabaseWorkbenchEnvironment(resources, owned).catch(error => cleanup.push(error));
        if (cleanup.length > 0) {
            for (const error of cleanup) console.error('Services Apps cleanup failed: ' + error.message);
            if (!failed) process.exitCode = 1;
        }
    }
}

const config = databaseWorkbenchConfiguration();
if (config.values['check-config']) console.log('Database Workbench service-column replay configuration valid');
else await withDatabaseWorkbenchAccount(config, replay);
