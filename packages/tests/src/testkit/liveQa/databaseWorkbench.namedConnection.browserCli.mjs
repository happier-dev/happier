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
 * The supabase-named-console journey takes --supabase-reader-file=/private/disposable-reader-uri.
 * neon-insights takes --neon-reader-file=/private/disposable-reader-uri and --neon-schema=dbw_perf_EXACT.
 * Seed two rows in that schema's rows table (ids 1 and 2, labels dbw-perf-neon-first and dbw-perf-neon-second).
 * Add a nonunique dbw_perf_unused index on label and give the reader only USAGE and SELECT.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { expect } from '@playwright/test';
import {
    DATABASE_PLUGIN_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1,
    DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
    UI_DATABASE_OPEN_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema, DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PluginAccountAvailabilityMaterializationsReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { decodeWorkbenchSubPath, encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { createPqEnrolledTestAccount } from '../auth.ts';
import { setUsername } from '../socialFriends.ts';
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

async function openNativeConsole(page, sql, markers) {
    const editor = page.locator('.monaco-editor').filter({ visible: true }).last();
    const consoleTab = page.getByRole('button', { name: 'Console', exact: true }).filter({ visible: true }).last();
    await editor.or(consoleTab).first().waitFor();
    if (!await editor.isVisible()) await consoleTab.click();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(sql);
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText(sql);
    await page.getByRole('button', { name: 'Run', exact: true }).filter({ visible: true }).last().click();
    const result = page.getByTestId('database-result');
    for (const marker of markers) await result.getByText(marker, { exact: true }).first().waitFor();
}

async function saveConsoleQuery(page, title, parameter) {
    const visible = locator => locator.filter({ visible: true }).last();
    const text = value => visible(page.getByText(value, { exact: true }));
    const button = name => visible(page.getByRole('button', { name, exact: true }));
    await button('Save query').click();
    await visible(page.getByRole('textbox', { name: 'Name', exact: true })).fill(title);
    if (parameter !== undefined) {
        await visible(page.getByRole('textbox', { name: 'Value of $1', exact: true })).fill(parameter);
    }
    await button('Save query').click();
    const draft = text('Draft · revision 1');
    const confirm = visible(page.getByRole('dialog').getByRole('button', { name: /^(Save query|Approve)$/u }));
    await draft.or(confirm).first().waitFor();
    if (await confirm.isVisible()) await confirm.click();
    await draft.waitFor();
}

async function verifySavedQueryReopen({ fixture, action, page, open, workbenchPath, connectionId }) {
    const title = 'Saved invoice by ID';
    const sql = 'SELECT target FROM public.sentinel WHERE id = $1::integer';
    const visible = locator => locator.filter({ visible: true }).last();
    const button = name => visible(page.getByRole('button', { name, exact: true }));

    await button('Console').click();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(sql);
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText(sql);
    await saveConsoleQuery(page, title, '1');

    const inventory = DatabaseTargetsListResultV1Schema.parse(await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, {
        scope: { kind: 'catalog', content: 'savedQueries' },
    }));
    const saved = inventory.savedQueries?.filter(query => query.label === title);
    assert.equal(saved?.length, 1);
    const [query] = saved;
    assert.equal(query.ownerAccountId, fixture.accountId);
    assert.equal(query.connectionRef.connectionId, connectionId);
    assert.equal(query.parameters[0]?.name, '$1');
    assert.equal(query.parameters[0]?.defaultValue?.type, 'text');
    assert.equal(query.parameters[0]?.defaultValue?.value, '1');

    const document = await open(workbenchPath);
    assert.ok(document?.ok());
    await visible(page.getByText(title, { exact: true })).click();
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText(sql);
    await expect(visible(page.getByText('Draft · revision 1', { exact: true }))).toBeVisible();
    await expect(visible(page.getByRole('textbox', { name: 'Value of $1', exact: true }))).toHaveValue('');
    const result = page.getByTestId('database-result').getByText('dbw_selected', { exact: true }).first();
    await expect(result).toBeHidden();
    await button('Run').click();
    await expect(result).toBeVisible();
}

async function placeSavedViewOnBoard(page, open) {
    const title = 'DBW native PostgreSQL saved View';
    const marker = 'dbw_selected';
    const visible = locator => locator.filter({ visible: true }).last();
    const text = value => visible(page.getByText(value, { exact: true }));
    const button = name => visible(page.getByRole('button', { name, exact: true }));
    await openNativeConsole(page, 'SELECT target FROM public.sentinel WHERE id = 1', [marker]);
    const result = page.getByTestId('database-result').getByText(marker, { exact: true }).first();
    await saveConsoleQuery(page, title);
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

    return { boardPath, title, marker };
}

async function verifyOwnerViewOnBoard(page, open, { boardPath, marker }) {
    assert((await open(boardPath))?.ok());
    const native = page.getByText(marker, { exact: true }).filter({ visible: true }).last();
    const openView = page.getByRole('button', { name: 'Open saved view', exact: true })
        .or(page.getByRole('link', { name: 'Open saved view', exact: true })).filter({ visible: true }).last();
    await native.or(openView).first().waitFor();
    if (await openView.isVisible()) await openView.click();
    await native.waitFor();
}

async function verifyRecipientViewOnBoard(fixture, ownerPage, ownerOpen, { boardPath, title }) {
    const { home, homeId, accountId } = fixture;
    const boardId = boardPath.split('/').at(-1);
    const action = (id, input, change = false) => fixture.reviewed(id,
        fixture.action(id, input, { onMachine: false, change }).then(actionResult),
        args => Object.entries(input).every(([key, value]) => isDeepStrictEqual(args?.[key], value)));
    const { items } = await action('artifact.list', { kind: 'analytics-view.v1', search: title, limit: 10 });
    const exact = items.filter(row => row.header?.title === title);
    assert.equal(exact.length, 1);
    const viewId = exact[0].id ?? exact[0].artifactId;
    assert.match(viewId, /^[0-9a-f-]{36}$/u);
    assert(JSON.stringify(await action('artifact.get', { artifactId: boardId })).includes(viewId));

    const { auth: recipient } = await createPqEnrolledTestAccount(home, homeId);
    const request = (path, token, body) => fetch(new URL(path, home), { headers: {
        authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const matchesRoster = (request, artifactId) => {
        const url = new URL(request.url());
        return request.method() === 'GET' && url.origin === home && url.pathname === `/v1/artifacts/${artifactId}/access/grants`;
    };
    let failed = false;
    try {
        const profile = await request('/v1/account/profile', recipient.token);
        assert.equal(profile.status, 200);
        const { id } = await profile.json();
        assert(id && id !== accountId);
        const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
        await setUsername(home, fixture.auth.token, 'perfowner_' + suffix);
        await setUsername(home, recipient.token, 'perfpeer_' + suffix);
        for (const [signer, uid] of [[fixture.auth, id], [recipient, accountId]]) {
            const added = await request('/v1/friends/add', signer.token, { uid });
            assert.equal(added.status, 200);
        }
        const principal = { kind: 'account', accountId: id };
        for (const artifactId of [viewId, boardId]) {
            await action('artifact.access.grants.set', { artifactId, principal, accessLevel: 'view' }, true);
        }
        const signedRead = await request('/v1/artifacts/read', recipient.token, { artifactIds: [boardId, viewId] });
        assert.equal(signedRead.status, 200);
        const projection = ArtifactReadBatchResponseV1Schema.parse(await signedRead.json());
        for (const artifactId of [boardId, viewId]) {
            const selected = projection.items.find(row => row.artifactId === artifactId);
            assert(selected?.ok);
            assert.equal(selected.artifact.access, 'view');
        }
        await fixture.browserStep(async (page, open) => {
            const roster = [];
            page.on('request', request => {
                if ([boardId, viewId].some(artifactId => matchesRoster(request, artifactId))) roster.push(request);
            });
            assert((await open(boardPath))?.ok());
            await expect(page.getByTestId('board-header').getByText(`${title} Board`, { exact: true })).toBeVisible();
            const [selected] = await Promise.all([
                page.waitForResponse(async response => {
                    const url = new URL(response.url());
                    if (url.origin !== home || url.pathname !== '/v1/artifacts/read' || !response.ok()
                        || response.request().method() !== 'POST' || !response.request().postDataJSON()?.artifactIds?.includes(viewId)) return false;
                    const result = ArtifactReadBatchResponseV1Schema.parse(await response.json());
                    return result.items.some(item => item.artifactId === viewId && item.ok);
                }),
                open(`/artifacts/${viewId}`),
            ]);
            assert.equal(selected.status(), 200);
            await expect(page.getByText(title, { exact: true }).filter({ visible: true }).last()).toBeVisible();
            assert.equal(roster.length, 0);
        }, { bootstrapAccount: { mode: 'dataKey', auth: recipient } });

        assert((await ownerOpen(`/artifacts/${viewId}`))?.ok());
        const seen = [];
        ownerPage.on('request', request => { if (matchesRoster(request, viewId)) seen.push(request); });
        const [roster] = await Promise.all([
            ownerPage.waitForResponse(response => matchesRoster(response.request(), viewId)),
            ownerPage.getByTestId('artifact:share').filter({ visible: true }).last().click(),
        ]);
        assert.equal(roster.status(), 200);
        assert.equal(seen.length, 1);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            const erased = await request('/v1/auth/account/delete', recipient.token, { confirmation: 'DELETE' });
            assert.equal(erased.status, 200);
            assert.equal((await request('/v1/account/profile', recipient.token)).status, 401);
        } catch (error) {
            if (!failed) throw error;
            console.error('The disposable Board recipient did not retire');
        }
    }
}

async function checkNeonInsights(page, open, pageIdentity, descriptor, schema) {
    const path = mode => buildPluginAppPageRoutePath({
        ...pageIdentity, subPath: encodeWorkbenchPageSubPath(descriptor, { mode }),
    });
    assert((await open(path('overview')))?.ok());
    await expect(page.getByLabel(/^Size: \d/u)).toBeVisible();
    await expect(page.getByLabel(/^Statement statistics: (?:On|Off)(?:,|$)/u)).toBeVisible();
    assert((await open(path('insights')))?.ok());
    await expect(page.getByTestId('database.insights.header')).toBeVisible();
    await page.getByRole('tab', { name: 'Tables and indexes' }).click();
    const index = page.getByText('dbw_perf_unused', { exact: true }).filter({ visible: true }).last();
    const schemaButton = page.getByRole('button', { name: /^Schema(?:: |$)/u }).filter({ visible: true }).last();
    await index.or(schemaButton).first().waitFor();
    if (!await index.isVisible()) {
        await schemaButton.click();
        await page.getByRole('menuitemradio', { name: schema, exact: true })
            .or(page.getByText(schema, { exact: true })).filter({ visible: true }).last().click();
    }
    await expect(index).toBeVisible();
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

const config = databaseWorkbenchConfiguration({
    journey: { type: 'string', default: 'named-connection' },
    'supabase-reader-file': { type: 'string' },
    'neon-reader-file': { type: 'string' },
    'neon-schema': { type: 'string' },
});
const { journey } = config.values;
const supabase = journey === 'supabase-named-console';
const neonInsights = journey === 'neon-insights';
const neonSchema = config.values['neon-schema'];
assert.ok(['named-connection', 'open-database-catalogue', 'native-console-saved-view', 'shared-board-view-roster',
    'supabase-named-console', 'neon-insights', 'saved-query'].includes(journey), 'Unknown Palette journey');
assert.equal(Boolean(config.values['neon-reader-file']), neonInsights, 'Only the Neon Insights journey takes a Neon reader file');
assert.equal(Boolean(neonSchema), neonInsights, 'Only the Neon Insights journey takes a seeded schema');
if (neonInsights) assert.match(neonSchema, /^dbw_perf_[0-9a-f]{12}$/u);
assert.equal(Boolean(config.values['supabase-reader-file']), supabase, 'Only the Supabase journey takes a reader file');
if (config.values['check-config']) {
    console.log(JSON.stringify({ journey, configuration: 'ok' }));
} else {
    await withDatabaseWorkbenchAccount(config, async fixture => {
        const action = async (id, input, options) => actionResult(await fixture.action(id, input, options));
        const postgres = supabase || neonInsights ? null : await startDatabaseWorkbenchPostgres();
        let failed = false;
        try {
            let address, label, sql, markers;
            if (postgres) {
                const password = randomUUID();
                await postgres.sql('dbw_selected', `CREATE ROLE dbw_reader LOGIN PASSWORD '${password}';
                    GRANT SELECT ON public.sentinel TO dbw_reader;`);
                address = new URL(postgres.selectedDatabaseUrl);
                address.username = 'dbw_reader';
                address.password = password;
                label = 'DBW Own PostgreSQL read Connection';
                sql = 'SELECT target FROM public.sentinel WHERE id = 1';
                markers = ['dbw_selected'];
            } else if (supabase) {
                address = new URL((await readFile(config.values['supabase-reader-file'], 'utf8')).trim());
                assert(address.protocol === 'postgresql:' && ['.supabase.co', '.supabase.com'].some(suffix => address.hostname.endsWith(suffix)),
                    'Expected the disposable Supabase PostgreSQL address');
                const { SUPABASE_DATABASE_ROOT_CA } = await import('../../../../plugins/deployment-supabase/src/data/databaseRootCa.ts');
                const root = join(fixture.testDir, 'supabase-database-ca.pem');
                await writeFile(root, SUPABASE_DATABASE_ROOT_CA, { mode: 0o600, flag: 'wx' });
                address.searchParams.set('sslmode', 'verify-full');
                address.searchParams.delete('uselibpqcompat');
                address.searchParams.set('sslrootcert', root);
                label = 'DBW perf supabase reader';
                sql = 'SELECT label FROM public.dbw_invoices WHERE id IN (1, 2) ORDER BY id';
                markers = ['supabase-selected-1214', 'supabase-omitted-1214'];
            } else {
                address = new URL((await readFile(config.values['neon-reader-file'], 'utf8')).trim());
                assert(address.protocol === 'postgresql:' && address.hostname.endsWith('.neon.tech'),
                    'Expected the disposable Neon PostgreSQL address');
                address.searchParams.set('sslmode', 'verify-full');
                address.searchParams.delete('uselibpqcompat');
                label = 'DBW perf neon reader';
                sql = `SELECT label FROM ${neonSchema}.rows WHERE id IN (1, 2) ORDER BY id`;
                markers = ['dbw-perf-neon-first', 'dbw-perf-neon-second'];
            }
            const { accountId, homeId, installationId, signed } = fixture;
            const opened = OpenProjectResultV1Schema.parse(await action('projects.open', {
                serverId: homeId, machineId: signed.machineId, source: { kind: 'folder', path: fixture.testDir },
                materialization: { kind: 'attach' },
            }, { change: true }));
            assert(opened.kind === 'opened' && opened.facts);
            await action('actions.policy.set', { actionId: 'secrets.create', audience: 'cli', mode: 'allowed' },
                { onMachine: false, change: true });
            const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
                actionResult(await fixture.cli('create-read-secret', ['secrets', 'create', label, '--kind', 'other', '--server-id', signed.serverId], address.href + '\n')));
            const descriptor = DatabaseDescriptorV1Schema.parse(await action(DATABASE_TARGETS_CONNECT_ACTION_ID_V1, {
                label, savedSecretRef: secretRef, scope: { kind: 'worktree', accountId, installationId,
                    projectKey: opened.facts.projectKey, workspace: opened.workspace },
            }, { change: true }));
            const { target } = descriptor;
            assert(target.kind === 'connection');
            assert.equal(target.ownerAccountId, accountId);
            const result = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', target, mode: 'read',
                statement: { sql, parameters: [] },
            }, { change: true }));
            assert(result.ok && result.operation === 'statement.run');
            assert.deepEqual(result.results[0]?.rows.map(row => [row.cells[0]?.type, row.cells[0]?.value]),
                markers.map(marker => ['text', marker]));
            const catalogue = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'catalog' } });
            const catalogueMatches = catalogue.targets.filter(descriptor => descriptor.target.connectionId === target.connectionId);
            assert.equal(catalogueMatches.length, 1);
            assert.equal(catalogueMatches[0].label, label);

            const pageIdentity = { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID };
            if (neonInsights) {
                const read = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATS_READ_ACTION_ID_V1, {
                    operation: 'stats.read', target,
                    request: { kind: 'stats.read', group: 'indexes', selection: { relation: { schema: neonSchema, name: 'rows' } } },
                }));
                assert(read.ok && read.operation === 'stats.read' && read.observation.status === 'available' && read.observation.group === 'indexes');
                assert(read.observation.data.some(row => row.name === 'dbw_perf_unused' && row.scans === '0'
                    && !row.primary && !row.constraint));
                await fixture.browserStep(async (page, open) => {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
                    await checkNeonInsights(page, open, pageIdentity, descriptor, neonSchema);
                }, { restoreAccount: true });
                console.log(JSON.stringify({ journey, result: 'pass' }));
                return;
            }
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
                if (journey === 'native-console-saved-view' || journey === 'shared-board-view-roster') {
                    const placement = await placeSavedViewOnBoard(page, open);
                    if (journey === 'shared-board-view-roster') await verifyRecipientViewOnBoard(fixture, page, open, placement);
                    else await verifyOwnerViewOnBoard(page, open, placement);
                } else if (journey === 'saved-query') {
                    await verifySavedQueryReopen({ fixture, action, page, open, workbenchPath, connectionId: target.connectionId });
                } else if (supabase) {
                    await openNativeConsole(page, sql, markers);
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
            try { await postgres?.stop(); }
            catch (error) {
                if (!failed) throw error;
                console.error('The named Connection PostgreSQL fixture did not retire');
            }
        }
    });
}
