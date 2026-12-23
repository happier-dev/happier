/**
 * Live signed Connection and Universal Search replay on a paired DBW bed.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/worker/stack-state TSX_TSCONFIG_PATH=apps/cli/tsconfig.runtime.json node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.namedConnection.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --loaded-sha=OBSERVED_SHA \
 *   --home-stack=APP_SEAT_STACK --daemon-stack=/worker/daemon-stack \
 *   --app-asset=/path/to/served-entry.js --app-asset-sri=sha256-BASE64
 * The native-console-chart-editor journey uses a disposable SQLite database and takes no additional inputs.
 * The supabase-named-console journey takes --supabase-reader-file=/private/disposable-reader-uri.
 * neon-insights takes --neon-reader-file=/private/disposable-reader-uri and --neon-schema=dbw_perf_EXACT.
 * Seed two rows in that schema's rows table (ids 1 and 2, labels dbw-perf-neon-first and dbw-perf-neon-second).
 * Add a nonunique dbw_perf_unused index on label and give the reader only USAGE and SELECT.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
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
import { ANALYTICS_VIEW_DETAIL_SURFACE_V1, DATABASE_WORKBENCH_CHART_EDITOR_V1, openAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema, DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID, ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginAccountAvailabilityMaterializationsReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { decodeWorkbenchSubPath, encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { createPqEnrolledTestAccount } from '../auth.ts';
import { setUsername } from '../socialFriends.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres.ts';
import { waitFor } from '../timing.ts';
import { attestDatabaseWorkbenchRuntime, databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchFrameBasis, databaseWorkbenchFrames } from './databaseWorkbenchFrames.ts';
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

function nativeConsoleControls(page) {
    const editor = page.locator('.monaco-editor').filter({ visible: true }).last();
    const consoleTab = page.getByRole('button', { name: 'Console', exact: true }).filter({ visible: true }).last();
    return { editor, consoleTab, ready: editor.or(consoleTab).first() };
}

async function enterNativeConsoleSql(page, sql) {
    const { editor, consoleTab, ready } = nativeConsoleControls(page);
    await ready.waitFor();
    if (!await editor.isVisible()) await consoleTab.click();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(sql);
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText(sql);
}

async function openNativeConsole(page, sql, markers) {
    await enterNativeConsoleSql(page, sql);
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
    await openSavedQueryViewForm(page, button('Create Data View'));
    await button('Save Data View').click();
    const created = visible(page.getByText(/Data View created/u));
    const approve = visible(page.getByRole('dialog', { name: 'Create this analytics view?', exact: true })
        .getByRole('button', { name: 'Create analytics view', exact: true }));
    await created.or(approve).first().waitFor();
    if (await approve.isVisible()) await approve.click();
    await created.waitFor();

    assert((await open('/boards'))?.ok());
    const boardPath = await placeViewOnBoard(page, title);
    return { boardPath, title, marker };
}

async function openSavedQueryViewForm(page, create) {
    const menus = page.getByRole('button', { name: 'More', exact: true }).filter({ visible: true });
    for (let index = await menus.count() - 1; !(await create.isVisible()) && index >= 0; index--) {
        await menus.nth(index).click();
        if (!(await create.isVisible())) await page.keyboard.press('Escape');
    }
    await create.click();
}

function newBoardButton(page) {
    return page.getByTestId(/boards-column:new|boards-index.*:new/u).filter({ visible: true }).last();
}

async function placeViewOnBoard(page, title) {
    const visible = locator => locator.filter({ visible: true }).last();
    const text = value => visible(page.getByText(value, { exact: true }));
    const button = name => visible(page.getByRole('button', { name, exact: true }));
    await newBoardButton(page).click();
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

    return boardPath;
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

const chartViewPath = buildPluginAppPageRoutePath(ANALYTICS_VIEW_DETAIL_SURFACE_V1);
const chartEditorPath = buildPluginAppPageRoutePath(DATABASE_WORKBENCH_CHART_EDITOR_V1);

/** One window's View and chart editor. A phone shows its open tabs in a rail instead of the desktop strip. */
function chartEditorWindow(page, title, { phone = false } = {}) {
    const accountHost = page.getByTestId('plugin-app-page-host').filter({ visible: true }).last();
    const visible = locator => locator.filter({ visible: true }).last();
    const button = name => visible(page.getByRole('button', { name, exact: true }));
    const text = value => visible(page.getByText(value, { exact: true }));
    const parameter = visible(accountHost.getByRole('textbox', { name: 'Value of ?1', exact: true }));
    const preview = visible(accountHost.getByTestId('workbench-saved-query-view-preview'));
    const edit = button('Edit chart');
    const review = visible(page.getByTestId('actions.confirmation-review.decision-approve')
        .or(page.getByTestId('app-shell-confirmation-confirm')));
    const confirmUntil = async (ready, confirmation = review) => {
        await ready.or(confirmation).first().waitFor();
        if (await confirmation.isVisible()) await confirmation.click();
        await ready.waitFor();
    };
    const pathIs = path => url => url.pathname.replace(/\/$/u, '') === path;
    const openSavedView = visible(page.getByRole('button', { name: 'Open saved view', exact: true })
        .or(page.getByRole('link', { name: 'Open saved view', exact: true })));
    const readColumns = async () => {
        await button('Read columns').click();
        await confirmUntil(button(/^Period column(?:[: ].*)?$/u));
    };
    /** The desktop tab that shows a control: its id in the strip, and in the menu that also lists scrolled-out tabs. */
    const tabFor = async control => {
        const nativeId = await control.locator('xpath=ancestor::*[@role="tabpanel"][1]').getAttribute('aria-labelledby');
        assert(nativeId, 'The mounted Page must name its Workspace tab');
        const tab = page.locator(`[role="tab"][id=${JSON.stringify(nativeId)}]:visible`);
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        const testId = await tab.getAttribute('data-testid');
        const stripId = await tab.evaluate(element => element.closest('[data-testid^="workspace-tabs-"]')?.getAttribute('data-testid'));
        assert(testId?.startsWith('workspace-tab-') && stripId, 'The selected tab must belong to a Workspace group');
        return { testId, stripId, menuItemId: testId.replace(/^workspace-tab-/u, 'workspace-overflow-tab-') };
    };
    const readTabs = async stripId => {
        if (phone) {
            return (await page.locator('[role="tab"][data-testid^="phone-rail-tab-"]:visible')
                .evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-testid')))).sort();
        }
        const items = page.locator('[data-testid^="workspace-overflow-tab-"]:visible');
        await page.getByTestId(stripId.replace(/^workspace-tabs-/u, 'workspace-overflow-')).filter({ visible: true }).click();
        await items.first().waitFor();
        const ids = await items.evaluateAll(rows => rows.map(row => row.getAttribute('data-testid')).sort());
        await page.keyboard.press('Escape');
        await items.first().waitFor({ state: 'hidden' });
        return ids;
    };
    const openView = async () => {
        await openSavedView.click();
        await page.waitForURL(pathIs(chartViewPath));
        await edit.waitFor();
        await visible(accountHost.getByRole('group', { name: /^total\b/iu })).waitFor();
        await text(title).waitFor();
    };
    const openEditor = async expectedParameter => {
        const view = phone ? undefined : await tabFor(edit);
        const before = await readTabs(view?.stripId);
        await edit.click();
        await page.waitForURL(pathIs(chartEditorPath));
        await expect(parameter).toHaveValue(expectedParameter);
        const editor = phone ? undefined : await tabFor(parameter);
        if (editor) assert.deepEqual(await readTabs(editor.stripId), [...before, editor.menuItemId].sort(), 'The editor opens its own tab');
        return { view, editor, before };
    };
    const expectEditorClosed = async ({ view, before }) => {
        await expect(parameter).toBeHidden();
        await expect.poll(() => readTabs(view?.stripId), { message: 'Only the editor tab may close' }).toEqual(before);
        return { openTabs: before.length };
    };
    const expectBackOnView = async opened => {
        await page.waitForURL(pathIs(chartViewPath));
        await edit.waitFor();
        await text(title).waitFor();
        if (opened.view) assert.deepEqual(await tabFor(edit), opened.view, 'The editor returns to the View tab that opened it');
        return expectEditorClosed(opened);
    };
    const save = async value => {
        await parameter.fill(value);
        await readColumns();
        await button('Preview').click();
        await confirmUntil(preview);
        await button('Save changes').click();
        await confirmUntil(edit, button('Update analytics view').or(review).last());
    };
    /** Leaves without Save or Cancel: the tab's own close on a desktop, Back on a phone. The App asks first. */
    const leaveWithChange = async (value, opened) => {
        const leave = phone ? () => page.goBack() : async () => {
            const tab = page.getByTestId(opened.editor.testId);
            await tab.hover();
            await page.getByTestId(opened.editor.testId.replace(/^workspace-tab-/u, 'workspace-tab-close-')).click();
        };
        await parameter.fill(value);
        await leave();
        await button('Keep editing').click();
        await button('Keep editing').waitFor({ state: 'hidden' });
        await expect(parameter).toHaveValue(value);
        await leave();
        await button('Discard').click();
        return phone ? expectBackOnView(opened) : expectEditorClosed(opened);
    };
    return { visible, button, text, parameter, preview, review, confirmUntil, openSavedView,
        readColumns, openView, openEditor, expectBackOnView, save, leaveWithChange };
}

async function replayChartEditor(fixture, page, open, openIn, consolePath) {
    const title = `DBW chart editor ${randomUUID()}`;
    const { visible, button, text, parameter, preview, review, confirmUntil, readColumns } = chartEditorWindow(page, title);
    const signedRead = (id, input, onMachine = false) => fixture.reviewed(id,
        fixture.action(id, input, { onMachine }).then(actionResult),
        args => Object.entries(input).every(([key, value]) => isDeepStrictEqual(args?.[key], value)));
    const readView = async artifactId => openAnalyticsViewArtifact((await signedRead(ARTIFACT_GET_ACTION_ID_V1, { artifactId })).artifact);
    const select = async (label, option) => {
        await button(label).click();
        await visible(page.getByRole('menuitemradio', { name: option, exact: true })).click();
    };
    const report = (stage, evidence) => console.log(JSON.stringify({ journey: 'native-console-chart-editor', stage, ...evidence }));
    let stage = 'create parameterized saved query in mounted Console';
    try {
        await open(consolePath, {}, () => nativeConsoleControls(page).ready.waitFor());
        await enterNativeConsoleSql(page, 'SELECT day AS period, ?1 * 2 AS total FROM observations ORDER BY day');
        await select(/^Type of \?1:/u, 'integer');
        await parameter.fill('7');
        await button('Run').click();
        const totals = page.getByTestId('database-result').getByText('14', { exact: true });
        await confirmUntil(totals.first());
        await expect(totals).toHaveCount(2);
        await saveConsoleQuery(page, title);
        report('saved query', { parameter: '7' });

        stage = 'create chart through the Workbench form and read the exact View';
        await openSavedQueryViewForm(page, button('Create Data View'));
        await select(/^Presentation(?:: Table)?$/u, 'Chart');
        await expect(parameter).toHaveValue('7');
        await readColumns();
        await select(/^Period column(?:[: ].*)?$/u, 'period');
        await select(/^Measure column(?:[: ].*)?$/u, 'total');
        await button('Preview').click();
        await confirmUntil(preview);
        await button('Save Data View').and(page.locator('[data-testid^="plugin-surface-action-control:"]')).click();
        const approveCreate = visible(page.getByRole('dialog', { name: 'Create this analytics view?', exact: true })
            .or(page.getByRole('alertdialog', { name: 'Create this analytics view?', exact: true }))
            .getByRole('button', { name: 'Create analytics view', exact: true }));
        await confirmUntil(text('Data View created'), approveCreate.or(review).last());
        const { items } = await signedRead('artifact.list', { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, search: title, limit: 10 });
        const matches = items.filter(item => item.header?.title === title);
        assert.equal(matches.length, 1);
        const artifactId = matches[0].id ?? matches[0].artifactId;
        const original = await readView(artifactId);
        assert.equal(original.source.kind, 'database-query');
        assert.equal(original.source.savedQuery.ownerAccountId, fixture.accountId);
        assert.deepEqual(original.presentation, { kind: 'chart', series: { periodColumn: 'period', measureColumn: 'total', granularity: 'day' } });
        report('chart created', { viewRevision: original.revision });

        stage = 'place the View on a Board';
        await open('/boards', {}, () => newBoardButton(page).waitFor());
        const boardPath = await placeViewOnBoard(page, title);

        let current = original;
        let parameterValue = '7';
        /** Save, Cancel and leaving with a changed field, from a cold Board. Only Save may write. */
        const editIn = async (place, target, openTarget, { saved, viewport, phone = false }) => {
            const chart = chartEditorWindow(target, title, { phone });
            stage = `${place}: open the View from a cold Board`;
            await target.setViewportSize(viewport);
            await openTarget(boardPath, {}, () => chart.openSavedView.waitFor());
            await chart.openView();

            stage = `${place}: Save`;
            const saving = await chart.openEditor(parameterValue);
            await chart.save(saved);
            const savedExit = await chart.expectBackOnView(saving);
            const updated = await readView(artifactId);
            assert.deepEqual(updated.source, original.source);
            assert.deepEqual(updated.presentation, original.presentation);
            assert.equal(updated.revision.bodyVersion, current.revision.bodyVersion + 1);
            assert.deepEqual(updated.parameters, [{ type: 'integer', value: saved }]);
            current = updated;
            parameterValue = saved;
            report(stage, { viewport, ...savedExit, viewRevision: updated.revision });

            stage = `${place}: Cancel`;
            const cancelling = await chart.openEditor(saved);
            await chart.parameter.fill('98');
            await chart.button('Cancel').click();
            const cancelledExit = await chart.expectBackOnView(cancelling);
            assert.deepEqual(await readView(artifactId), updated);
            report(stage, { viewport, ...cancelledExit });

            stage = `${place}: leave with a changed field`;
            const left = await chart.leaveWithChange('99', await chart.openEditor(saved));
            assert.deepEqual(await readView(artifactId), updated);
            report(stage, { viewport, ...left });
        };
        const desktop = { width: 1440, height: 900 };
        await editIn('desktop', page, open, { viewport: desktop, saved: '6' });
        await editIn('phone', page, open, { viewport: { width: 390, height: 844 }, phone: true, saved: '5' });

        stage = 'second window: open beside the first';
        const first = chartEditorWindow(page, title);
        await page.setViewportSize(desktop);
        await open(boardPath, {}, () => first.openSavedView.waitFor());
        const firstPath = new URL(page.url()).pathname;
        const second = await page.context().newPage();
        second.setDefaultTimeout(65_000);
        try {
            await editIn('second window', second, openIn(second), { viewport: desktop, saved: '4' });
        } catch (error) {
            report('second window shown', { path: new URL(second.url()).pathname,
                shown: await second.locator('body').innerText().catch(() => 'page unavailable') });
            throw error;
        } finally {
            await second.close();
        }
        stage = 'second window: the first window stays on its Board';
        await first.openSavedView.waitFor();
        assert.equal(new URL(page.url()).pathname, firstPath);

        stage = 'read the saved chart rows';
        const readId = formatQualifiedPluginActionId({ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read });
        const result = DatabaseOperationResultV1Schema.parse((await signedRead(readId, { artifactId }, true)).result);
        assert(result.ok && result.operation === 'statement.run');
        assert.deepEqual(result.provenance?.savedQuery, original.source.savedQuery);
        assert.deepEqual(result.results[0].rows.map(row => [row.cells[1].type, row.cells[1].value]), [['integer', '8'], ['integer', '8']]);
        report(stage, { totals: [8, 8] });
    } catch (error) {
        report('first missing effect', { failedStage: stage, error: error.name });
        throw error;
    }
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

/** A saved query reopened from its connection, and Search naming that connection as a database. */
async function captureConnectionGallery({ fixture, page, open, target, label, pagePath }) {
    page.setDefaultTimeout(45_000);
    const frames = databaseWorkbenchFrames(databaseWorkbenchFrameBasis(config, fixture.capture));
    const visible = locator => locator.filter({ visible: true }).last();
    const title = 'Invoice by ID';
    assert((await open(pagePath('console')))?.ok());
    await visible(page.locator('.monaco-editor')).waitFor();
    await focusMonacoEditor(page.locator('body'), expect);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT target FROM public.sentinel WHERE id = $1::integer');
    await saveConsoleQuery(page, title, '1');
    await frames.scene(page, 'saved-query', async () => {
        assert((await open(pagePath('overview')))?.ok());
        await visible(page.getByText(title, { exact: true })).click();
        await visible(page.locator('.monaco-editor')).waitFor();
        const value = visible(page.getByRole('textbox', { name: 'Value of $1', exact: true }));
        await value.waitFor();
        return { anchor: value, observed: { reopened: title } };
    });
    await frames.scene(page, 'palette', async () => {
        assert((await open('/'))?.ok());
        await page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).filter({ visible: true }).first().waitFor();
        await page.keyboard.press('ControlOrMeta+k');
        const search = visible(page.getByTestId('universal-search-host'));
        await search.getByPlaceholder('Search or run a command…', { exact: true }).fill(label);
        const option = search.locator(`[data-testid*=":option:"][data-testid*="${target.connectionId}"]:visible`).getByText(label, { exact: true });
        await option.waitFor();
        return { anchor: option, observed: { savedConnection: true } };
    });
    await attestDatabaseWorkbenchRuntime(config);
    frames.finish();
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

async function replayPostgresActivity({ fixture, postgres, action, descriptor, pageIdentity }) {
    const { Client } = createRequire(new URL('../../../../databases/package.json', import.meta.url))('pg');
    const relation = 'dbw_activity_fixture';
    const nativeLog = async () => (await promisify(execFile)('docker', ['logs', postgres.containerId])).stderr;
    await postgres.sql('dbw_selected', `CREATE TABLE ${relation} (id bigint);
        ALTER DATABASE dbw_selected SET session_preload_libraries = 'auto_explain';
        ALTER DATABASE dbw_selected SET auto_explain.log_min_duration = 0;
        ALTER DATABASE dbw_selected SET auto_explain.log_analyze = on;
        ALTER DATABASE dbw_selected SET auto_explain.log_verbose = on;
        ALTER DATABASE dbw_selected SET auto_explain.log_timing = off;
        ALTER DATABASE dbw_selected SET auto_explain.log_format = json;`);
    const clients = [];
    let blocked;
    let holder;
    try {
        for (let index = 0; index < 17; index += 1) {
            const client = new Client({ connectionString: postgres.selectedDatabaseUrl });
            clients.push({ client });
            await client.connect();
            const result = await client.query('SELECT pg_backend_pid() AS pid');
            clients[index].pid = result.rows[0].pid;
        }
        clients.sort((left, right) => left.pid - right.pid);
        const offset = 12;
        holder = clients[0].client;
        const requested = clients.slice(offset);
        const waiter = requested[0];
        const countLockScans = plan => (plan['Function Name'] === 'pg_lock_status' ? plan['Actual Loops'] : 0)
            + (plan.Plans ?? []).reduce((count, child) => count + countLockScans(child), 0);
        const read = async isBlocked => {
            const bytes = (await nativeLog()).length;
            const start = performance.now();
            const result = DatabaseOperationResultV1Schema.parse(await action(DATABASE_STATS_READ_ACTION_ID_V1, {
                operation: 'stats.read', target: descriptor.target,
                request: { kind: 'stats.read', group: 'activity', selection: { page: { rows: 4, offset } } },
            }));
            const elapsedMs = performance.now() - start;
            assert(result.ok && result.operation === 'stats.read' && result.observation.status === 'available'
                && result.observation.group === 'activity');
            assert.deepEqual(result.observation.data.map(row => Number(row.key)), requested.slice(0, 4).map(row => row.pid));
            const [row] = result.observation.data;
            assert.equal(row.locks?.some(lock => lock.relation === relation && !lock.granted) ?? false, isBlocked);
            if (isBlocked) assert.ok(row.blockingKeys?.includes(String(clients[0].pid)));
            const log = (await nativeLog()).slice(bytes);
            const plans = [...log.matchAll(/plan:\s*(\{[\s\S]*?^\t?\})/gmu)].map(match => JSON.parse(match[1]));
            const activityPlan = plans.find(plan => plan['Query Text'].includes('pg_catalog.pg_blocking_pids'));
            assert.ok(activityPlan, 'The signed stats Action must execute the native Activity query');
            return { lockScans: countLockScans(activityPlan.Plan), elapsedMs };
        };
        const before = await read(false);
        const unchanged = await read(false);
        await holder.query(`BEGIN; LOCK TABLE ${relation} IN ACCESS EXCLUSIVE MODE`);
        blocked = waiter.client.query(`BEGIN; LOCK TABLE ${relation} IN ACCESS SHARE MODE`);
        blocked.catch(() => {});
        await waitFor(async () => (await postgres.sql('dbw_selected', `SELECT wait_event_type = 'Lock'
            FROM pg_stat_activity WHERE pid = ${waiter.pid}`)) === 't', { context: 'native PostgreSQL relation lock wait' });
        const changed = await read(true);
        await fixture.browserStep(async (page, open) => {
            const path = buildPluginAppPageRoutePath({
                ...pageIdentity, subPath: encodeWorkbenchPageSubPath(descriptor, { mode: 'insights' }),
            });
            assert((await open(path))?.ok());
            await page.getByRole('tab', { name: 'Activity', exact: true }).click();
            const lock = page.getByText('lock · ' + relation, { exact: true }).filter({ visible: true }).last();
            await expect(lock).toBeVisible();
            await holder.query('COMMIT');
            await blocked;
            await waiter.client.query('ROLLBACK');
            const header = page.getByTestId('database.insights.header');
            const refresh = header.getByRole('button', { name: 'Refresh', exact: true });
            await refresh.click();
            await expect(lock).toBeHidden();
        }, { managedSession: `dbw-pg-activity-${randomUUID()}` });
        const samples = [before, unchanged, changed];
        console.log(JSON.stringify({ operation: 'postgres-activity-page', samples, lockReleasedInMountedActivity: true }));
        const expected = config.values['expect-activity-projections'];
        if (expected !== undefined) assert.deepEqual(samples.map(sample => sample.lockScans), Array(3).fill(Number(expected)));
    } finally {
        if (holder) await holder.query('ROLLBACK').catch(() => undefined);
        if (blocked) await blocked.catch(() => undefined);
        const closed = await Promise.allSettled(clients.map(({ client }) => client.end()));
        if (closed.some(result => result.status === 'rejected')) console.error('A disposable PostgreSQL backend socket did not close');
    }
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
    'expect-activity-projections': { type: 'string' },
});
const { journey } = config.values;
const chartEditor = journey === 'native-console-chart-editor';
const supabase = journey === 'supabase-named-console';
const neonInsights = journey === 'neon-insights';
const postgresActivity = journey === 'postgres-activity-performance';
const neonSchema = config.values['neon-schema'];
assert.ok(['named-connection', 'open-database-catalogue', 'native-console-saved-view', 'shared-board-view-roster',
    'native-console-chart-editor', 'supabase-named-console', 'neon-insights', 'postgres-activity-performance',
    'saved-query', 'gallery-connection'].includes(journey), 'Unknown Palette journey');
assert.equal(Boolean(config.values['neon-reader-file']), neonInsights, 'Only the Neon Insights journey takes a Neon reader file');
assert.equal(Boolean(neonSchema), neonInsights, 'Only the Neon Insights journey takes a seeded schema');
if (neonInsights) assert.match(neonSchema, /^dbw_perf_[0-9a-f]{12}$/u);
assert.equal(Boolean(config.values['supabase-reader-file']), supabase, 'Only the Supabase journey takes a reader file');
if (config.values['check-config']) {
    console.log(JSON.stringify({ journey, configuration: 'ok' }));
} else {
    await withDatabaseWorkbenchAccount(config, async fixture => {
        const action = async (id, input, options) => actionResult(await fixture.action(id, input, options));
        const postgres = chartEditor || supabase || neonInsights ? null : await startDatabaseWorkbenchPostgres();
        let failed = false;
        try {
            let address, label, sql, markers;
            if (chartEditor) {
                const { DatabaseSync } = await import('node:sqlite');
                address = pathToFileURL(join(fixture.testDir, 'chart.sqlite'));
                const database = new DatabaseSync(address);
                try {
                    database.exec(`CREATE TABLE observations (day DATE NOT NULL);
                        INSERT INTO observations VALUES (date('now', '-2 days')), (date('now', '-1 day'));`);
                } finally {
                    database.close();
                }
                label = 'DBW chart SQLite Connection';
            } else if (postgres) {
                const password = randomUUID();
                await postgres.sql('dbw_selected', `CREATE ROLE dbw_reader LOGIN PASSWORD '${password}';
                    GRANT SELECT ON public.sentinel TO dbw_reader;${postgresActivity ? ' GRANT pg_read_all_stats TO dbw_reader;' : ''}`);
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
            const pageIdentity = { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID };
            if (postgresActivity) {
                await replayPostgresActivity({ fixture, postgres, action, descriptor, pageIdentity });
                return;
            }
            if (chartEditor) {
                console.log(JSON.stringify({ journey, stage: 'attached SQLite Worktree and connected with signed CLI' }));
                const consolePath = buildPluginAppPageRoutePath({
                    ...pageIdentity, subPath: encodeWorkbenchPageSubPath(descriptor, { mode: 'console' }),
                });
                await fixture.browserStep(async (page, open, openIn) => {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
                    await replayChartEditor(fixture, page, open, openIn, consolePath);
                }, { restoreAccount: true });
                return;
            }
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
            if (journey === 'gallery-connection') {
                await fixture.browserStep(async (page, open) => {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
                    await captureConnectionGallery({ fixture, page, open, target, label, pagePath: mode => buildPluginAppPageRoutePath({
                        ...pageIdentity, subPath: encodeWorkbenchPageSubPath(descriptor, { mode }),
                    }) });
                }, { restoreAccount: true });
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
    if (chartEditor && !process.exitCode) console.log(JSON.stringify({ journey, result: 'pass' }));
}
