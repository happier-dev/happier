/**
 * Live signed Connection and Universal Search replay on a paired DBW bed.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/worker/stack-state node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.namedConnection.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --loaded-sha=OBSERVED_SHA \
 *   --home-stack=APP_SEAT_STACK --daemon-stack=/worker/daemon-stack \
 *   --app-asset=/path/to/served-entry.js --app-asset-sri=sha256-BASE64
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import {
    DATABASE_PLUGIN_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
    UI_DATABASE_OPEN_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PluginAccountAvailabilityMaterializationsReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { decodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

function actionResult(value) {
    return value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
}

async function openSignedPalette(fixture, page, open, restoreAccount) {
    if (restoreAccount) {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
    } else {
        const [profile, document] = await Promise.all([
            page.waitForResponse(response => response.ok() && new URL(response.url()).origin === fixture.home
                && new URL(response.url()).pathname === '/v1/account/profile'),
            open('/'),
        ]);
        if (document) assert.ok(document.ok());
        assert.equal(new URL(page.url()).origin, fixture.app);
        assert.equal((await profile.json()).id, fixture.accountId);
        await page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).first().waitFor();
    }
    await page.keyboard.press('ControlOrMeta+k');
    return page.getByTestId('universal-search-host').filter({ visible: true });
}

async function observeCatalogue(search, option) {
    const sectionId = `plugin-search:${DATABASE_PLUGIN_ID_V1}:${databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)}`;
    const section = suffix => search.locator(`[data-testid$=":section:${sectionId}:${suffix}"]:visible`);
    const markers = ['header', 'loading', 'error', 'notFound', 'emptyHint', 'resultHint'];
    return {
        scopeControl: await search.getByTestId('universal-search:scope').isVisible(),
        exactTargetOption: await option.count(),
        visibleOptionCount: await search.getByRole('option').filter({ visible: true }).count(),
        ...Object.fromEntries(await Promise.all(markers.map(async marker => [marker, await section(marker).count()]))),
    };
}

async function verifySavedViewOnBoard(page, open) {
    const title = 'DBW native PostgreSQL saved View';
    const marker = 'dbw_selected';
    const visible = locator => locator.filter({ visible: true }).last();
    const text = value => visible(page.getByText(value, { exact: true }));
    const button = name => visible(page.getByRole('button', { name, exact: true }));
    const sql = 'SELECT target FROM public.sentinel WHERE id = 1';
    const result = page.getByTestId('database-result').getByText(marker, { exact: true }).first();

    await button('Console').click();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(sql);
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText(sql);
    await button('Run').click();
    await result.waitFor();
    await button('Save query').click();
    await visible(page.getByRole('textbox', { name: 'Name', exact: true })).fill(title);
    await button('Save query').click();
    const draft = text('Draft · revision 1');
    const confirm = visible(page.getByRole('dialog').getByRole('button', { name: /^(Save query|Approve)$/u }));
    await draft.or(confirm).first().waitFor();
    if (await confirm.isVisible()) await confirm.click();
    await draft.waitFor();
    await button('Run').click();
    await result.waitFor();
    const create = button('Create Data View');
    const menus = page.getByRole('button', { name: 'More', exact: true }).filter({ visible: true });
    for (let index = await menus.count() - 1; !(await create.isVisible()) && index >= 0; index--) {
        await menus.nth(index).click();
        if (!(await create.isVisible())) await page.keyboard.press('Escape');
    }
    await create.click();
    await button('Save Data View').click();
    const created = visible(page.getByText(/Data View created/u));
    const approve = visible(page.getByRole('dialog', { name: 'Create this analytics view?', exact: true })
        .getByRole('button', { name: 'Create analytics view', exact: true }));
    await created.or(approve).first().waitFor();
    if (await approve.isVisible()) await approve.click();
    await created.waitFor();

    assert((await open('/boards'))?.ok());
    await visible(page.getByTestId(/boards-column:new|boards-index.*:new/u)).click();
    await visible(page.getByTestId('board-header.settings')).click();
    const name = visible(page.getByTestId('board-settings.name'));
    await name.fill(`${title} Board`);
    await name.press('Enter');
    const boardPath = new URL(page.url()).pathname;
    assert.match(boardPath, /^\/boards\/[0-9a-f-]{36}$/u);
    await button('Add to board').press('Enter');
    const viewType = /^(Analytics|Data) view/i;
    await visible(page.getByRole('option', { name: viewType }).or(button(viewType))).press('Enter');
    const choice = visible(page.getByRole('option', { name: title, exact: true }).or(text(title)));
    if (!(await choice.isVisible())) await button(/Saved view|Choose a view/u).click();
    await choice.click();
    await button(/^Add to /u).press('Enter');
    await visible(page.getByRole('status').filter({ hasText: 'Analytics view added' })).waitFor();

    assert((await open(boardPath))?.ok());
    const native = text(marker);
    const openView = visible(button('Open saved view').or(page.getByRole('link', { name: 'Open saved view', exact: true })));
    await native.or(openView).first().waitFor();
    if (await openView.isVisible()) await openView.click();
    await native.waitFor();
}

function observeWorkbenchInventory(page, home) {
    let inventory;
    page.on('response', async response => {
        const url = new URL(response.url());
        if (url.origin !== home || url.pathname !== '/v1/plugins/availability/materializations/read'
            || response.request().method() !== 'POST') return;
        const parsed = PluginAccountAvailabilityMaterializationsReadResponseV1Schema.safeParse(await response.json().catch(() => null));
        inventory = {
            status: response.status(),
            parsed: parsed.success,
            complete: parsed.success && parsed.data.inventoryComplete,
            workbenchRows: parsed.success ? parsed.data.snapshots.flatMap(snapshot => snapshot.materializations)
                .filter(row => row.pluginId === DATABASE_PLUGIN_ID_V1).length : null,
        };
    });
    return () => inventory;
}

const config = databaseWorkbenchConfiguration({ journey: { type: 'string', default: 'named-connection' } });
const { journey } = config.values;
assert.ok(['named-connection', 'open-database-catalogue', 'native-console-saved-view'].includes(journey), 'Unknown Palette journey');
if (config.values['check-config']) {
    console.log(JSON.stringify({ journey, configuration: 'ok' }));
} else {
    await withDatabaseWorkbenchAccount(config, async fixture => {
        const action = async (id, input, options) => actionResult(await fixture.action(id, input, options));
        const postgres = await startDatabaseWorkbenchPostgres();
        let failed = false;
        try {
            const password = randomUUID();
            await postgres.sql('dbw_selected', `CREATE ROLE dbw_reader LOGIN PASSWORD '${password}';
                GRANT SELECT ON public.sentinel TO dbw_reader;`);
            const address = new URL(postgres.selectedDatabaseUrl);
            address.username = 'dbw_reader';
            address.password = password;
            const { accountId, homeId, installationId, signed } = fixture;
            const opened = OpenProjectResultV1Schema.parse(await action('projects.open', {
                serverId: homeId, machineId: signed.machineId, source: { kind: 'folder', path: fixture.testDir },
                materialization: { kind: 'attach' },
            }, { change: true }));
            assert(opened.kind === 'opened' && opened.facts);
            await action('actions.policy.set', { actionId: 'secrets.create', audience: 'cli', mode: 'allowed' },
                { onMachine: false, change: true });
            const label = 'DBW Own PostgreSQL read Connection';
            const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
                actionResult(await fixture.cli('create-read-secret', ['secrets', 'create', label, '--kind', 'other', '--server-id', signed.serverId], address.href + '\n')));
            const { target } = DatabaseDescriptorV1Schema.parse(await action(DATABASE_TARGETS_CONNECT_ACTION_ID_V1, {
                label, savedSecretRef: secretRef, scope: { kind: 'worktree', accountId, installationId,
                    projectKey: opened.facts.projectKey, workspace: opened.workspace },
            }, { change: true }));
            assert(target.kind === 'connection');
            assert.equal(target.ownerAccountId, accountId);
            const result = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT target FROM public.sentinel WHERE id = 1', parameters: [] },
            }, { change: true }));
            assert(result.ok && result.operation === 'statement.run');
            const selectedCell = result.results[0]?.rows[0]?.cells[0];
            assert.equal(selectedCell?.type, 'text');
            assert.equal(selectedCell.value, 'dbw_selected');
            const catalogue = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'catalog' } });
            const catalogueMatches = catalogue.targets.filter(descriptor => descriptor.target.connectionId === target.connectionId);
            assert.equal(catalogueMatches.length, 1);
            assert.equal(catalogueMatches[0].label, label);

            const pageIdentity = { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID };
            const workbenchPath = buildPluginAppPageRoutePath(pageIdentity);
            const machinePath = buildPluginAppPageRoutePath({
                ...pageIdentity, machine: { serverId: homeId, machineId: signed.machineId, installationId },
            });
            const restoreAccount = journey !== 'open-database-catalogue';
            await fixture.browserStep(async (page, open) => {
                const readInventoryObservation = observeWorkbenchInventory(page, fixture.home);
                const search = await openSignedPalette(fixture, page, open, restoreAccount);
                const query = search.getByPlaceholder('Search or run a command…', { exact: true });
                if (journey === 'open-database-catalogue') {
                    await query.fill('Open database');
                    const commandId = `${DATABASE_PLUGIN_ID_V1}/${databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1)}`;
                    const command = search.getByTestId(`command-palette:option:plugin-action:${commandId}`);
                    await command.getByText('Open database', { exact: true }).click();
                    const cataloguePaths = new Set([workbenchPath, machinePath]);
                    await page.waitForURL(url => cataloguePaths.has(url.pathname.replace(/\/$/u, '')));
                    await expect(page.getByText(label, { exact: true }).filter({ visible: true }).first()).toBeVisible();
                    console.log(JSON.stringify({ journey, result: 'pass' }));
                    return;
                }
                await query.fill(label);
                assert.match(target.connectionId, /^[A-Za-z0-9_-]+$/u);
                const exactOption = search.locator(`[data-testid*=":option:"][data-testid*="${target.connectionId}"]:visible`);
                try {
                    await exactOption.getByText(label, { exact: true }).click();
                } catch (error) {
                    console.error(JSON.stringify({ stage: 'palette-catalogue',
                        signedCatalogueExposesDisplayName: (catalogueMatches[0].databaseName ?? label) === label,
                        workbenchInventory: readInventoryObservation(),
                        ...(await observeCatalogue(search, exactOption).catch(() => ({ selectionListObservationUnavailable: true }))),
                    }));
                    throw error;
                }
                const prefix = `${machinePath}/`;
                await page.waitForURL(url => {
                    if (!url.pathname.startsWith(prefix)) return false;
                    const selected = decodeWorkbenchSubPath(url.pathname.slice(prefix.length)).target;
                    return selected?.kind === 'connection' && selected.connectionId === target.connectionId
                        && selected.ownerAccountId === accountId;
                });
                if (journey === 'native-console-saved-view') {
                    await verifySavedViewOnBoard(page, open);
                } else {
                    await page.getByRole('button', { name: 'sentinel', exact: true }).filter({ visible: true }).last().click();
                    await expect(page.getByTestId('database-data').getByText('dbw_selected', { exact: true }).first()).toBeVisible();
                }
                console.log(JSON.stringify({ journey, result: 'pass' }));
            }, { restoreAccount });
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            try { await postgres.stop(); }
            catch (error) {
                if (!failed) throw error;
                console.error('The named Connection PostgreSQL fixture did not retire');
            }
        }
    });
}
