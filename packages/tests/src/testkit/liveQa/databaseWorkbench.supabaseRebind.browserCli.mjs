/**
 * Use the shared browser/CLI bed flags and a private fixture file. For
 * --palette, use a seeded Free project and supply projectRef, providerAccountId,
 * token, marker and the approved native login as paletteReader. For --backup,
 * use a writer on an owned Free project with a project object in extensions.
 * --backup-restore requires a disposable Free project with the expected invoice
 * and excluded object already seeded. Supply backupProjectName for exact readback.
 * --writer-write requires the owned project name, the scoped pooler reader,
 * the selected and adjacent invoice markers, and a distinct after marker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { databaseWorkbenchHistoryMenu } from './databaseWorkbenchHistoryMenu.ts';
import { replaySupabaseBackup } from './databaseWorkbench.supabaseBackup.mjs';
import { prepareSupabaseBackupRestore } from './databaseWorkbench.supabaseBackupRestore.mjs';
import { replaySupabaseWriterWrite } from './databaseWorkbench.supabaseWriterRebind.mjs';
import { replaySupabasePairedHistory } from './databaseWorkbench.supabasePairedHistory.mjs';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';
import { openWorkbenchFromPalette } from './databaseWorkbenchPaletteReplay.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const statement = 'SELECT label FROM public.dbw_invoices WHERE id = 1';
const supabase = { pluginId: 'happier.deploy.supabase', localId: 'supabase' };
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
const readInput = target => ({ operation: 'statement.run', target, mode: 'read', statement: { sql: statement, parameters: [] } });
const assertMarker = (output, marker) => {
    const result = DatabaseOperationResultV1Schema.parse(output);
    assert(result.ok && result.operation === 'statement.run', 'Expected the signed database statement to succeed');
    const [selected] = result.results;
    assert.deepEqual(selected.columns.map(column => column.name), ['label']);
    assert.deepEqual(selected.rows.map(row => row.cells), [[{ type: 'text', value: marker }]]);
};

/** Mount the selected Supabase Link with its retained direct login, bind the
 * supplied Saved Secret via the product, and prove that the same signed target
 * subsequently reads the selected fixture. The caller owns the Account and Link. */
async function replaySupabaseReadRebind(resources, fixture) {
    const { accountId, home, browserStep, action } = resources;
    const { environmentId, projectSourceId, linkId, target, poolerSecretName, marker } = fixture;
    assert.equal(target.targetLinkId, linkId);
    assert.equal(target.environment.environmentId, environmentId);
    let step = 'selected signed Account';
    try {
        await browserStep(async (page, open) => {
            const id = name => page.getByTestId(name).filter({ visible: true }).last();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open('/deployments/' + encodeURIComponent(projectSourceId), {
                    deploymentEnvironment: environmentId, deploymentService: linkId,
                }),
            ]);
            assert.equal((await profile.json()).id, accountId);
            step = 'selected managed Link opens Workbench';
            await id('project-deployments.database').getByTestId('project-deployments.database.query').click();
            const attach = button('Use existing read-only login');
            const consoleButton = button('Console');
            step = 'retained direct selection offers Rebind';
            await consoleButton.or(attach).first().waitFor();
            if (await consoleButton.isVisible()) await consoleButton.click();
            await attach.click();

            step = 'attach the saved pooler login';
            await page.getByText(poolerSecretName, { exact: true }).filter({ visible: true }).last().click();
            await button('Use this login').click();
            const editor = page.locator('.monaco-editor,.cm-editor').filter({ visible: true }).last();
            const approve = id('approvals.approve');
            const review = button('Review');
            await consoleButton.or(editor).or(approve).or(review).first().waitFor();
            if (await review.isVisible() && !await approve.isVisible()) await review.click();
            if (await approve.isVisible()) await approve.click();
            await consoleButton.or(editor).first().waitFor();
            if (!await editor.isVisible()) await consoleButton.click();

            step = 'mounted pooler returns the fixture marker';
            await focusMonacoEditor(page.locator('body'));
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(statement);
            await button('Run').click();
            await id('database-result').getByText(marker, { exact: true }).waitFor();
        });

        step = 'signed readback of the same selected Link after mounted attach';
        assertMarker(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, readInput(target)), marker);
    } catch (error) {
        const name = /^[A-Za-z0-9_]{1,60}$/u.test(error?.name ?? '') ? error.name : 'Error';
        throw new Error('R2 ' + step + ' failed (' + name + ')');
    }
}

async function replaySupabaseLastLook(resources, { projectSourceId, environmentId, linkId, marker }) {
    await resources.browserStep(async (page, open) => {
        await page.setViewportSize({ width: 1100, height: 844 });
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        const openWorkbench = async () => {
            await open('/deployments/' + encodeURIComponent(projectSourceId), {
                deploymentEnvironment: environmentId, deploymentService: linkId,
            });
            await page.getByTestId('project-deployments.database.query').filter({ visible: true })
                .or(button('Open')).first().click();
        };
        const openInsights = () => button('Insights')
            .or(page.getByRole('tab', { name: 'Insights', exact: true }).filter({ visible: true })).last().click();
        const statementStats = page.getByText(/SELECT.*(?:public\.)?dbw_invoices/i).filter({ visible: true }).last();

        await openWorkbench();
        await button('Console').press('Enter');
        await focusMonacoEditor(page.locator('body'));
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText('SELECT label FROM public.dbw_invoices WHERE id = 2');
        await button('Run').press('Enter');
        await page.getByTestId('database-result').getByText(marker, { exact: true }).waitFor();
        await openInsights();
        await statementStats.waitFor();

        await openWorkbench();
        await openInsights();
        await statementStats.waitFor();
        await page.getByText('Last look needs permission to read all statement statistics.', { exact: true }).waitFor();
    });
    console.log('PASS Supabase selected Last look remains populated after reopening and explains restricted statistics');
}

async function replay(resources, fixture, { rebindOnly, lastLook, palette, pairedHistory, backup, backupRestore, writerWrite }) {
    const { accountId, homeId: serverId, signed, reviewed, cli } = resources;
    const { machineId } = signed;
    const { projectRef, providerAccountId, marker, token, writer, directReader, poolerReader } = fixture;
    const owned = { environmentId: null, projectSourceId: null, linkId: null, connection: null };
    const name = 'DBW Supabase replay ' + randomUUID();
    const placements = [];
    const address = (placement = owned) => ({ serverId, environmentId: placement.environmentId });
    const action = (id, input, options = {}) => reviewed(id,
        resources.action(id, input, options).then(unwrap), args => Object.entries(input).every(([key, value]) =>
            typeof value === 'object' || args?.[key] === value));
    const update = { change: true };
    const homeOnly = { onMachine: false };
    const updateHome = { ...update, ...homeOnly };
    const environment = async (placement = owned) => {
        const current = await action('deployments.environments.get', address(placement), homeOnly);
        assert.equal(current.environment.projectSourceId, placement.projectSourceId);
        assert.equal(current.environment.controllerMachineId, machineId);
        return current;
    };
    const saveSecret = async (label, value) => {
        const title = name + ' ' + label;
        await reviewed('secrets.create', cli('create private fixture login', ['actions', 'invoke', 'secrets.create',
            '--server-id', signed.serverId, '--name', title, '--yes'], value).then(unwrap), input => input?.name === title);
        const { secrets } = await action('secrets.list', {}, homeOnly);
        const matches = secrets.filter(item => item.name === title);
        assert.equal(matches.length, 1);
        const secret = matches[0];
        assert(secret.secretRef && (secret.resourceRevision ?? secret.updatedAt));
        return { title, source: { kind: 'secret', ref: secret.secretRef, resourceRevision: secret.resourceRevision ?? secret.updatedAt } };
    };
    const bind = async (role, source, placement = owned) => action('deployments.bindings.set', { ...address(placement),
        expectedRevision: (await environment(placement)).environment.revision,
        set: [{ purpose: 'dataRole', targetLinkId: placement.linkId, role, source }], remove: [] }, update);
    const retire = async placement => {
        if (placement.environmentId) {
            let current = await environment(placement);
            const link = current.targetLinks.map(row => row.targetLink ?? row).find(row => row.id === placement.linkId && !row.deletedAtMs);
            if (link) {
                await action('deployments.targets.unlink', { ...address(placement), expectedRevision: current.environment.revision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(), detachKeepRunning: true }, update);
                current = await environment(placement);
            }
            await action('deployments.environments.delete', { ...address(placement), expectedRevision: current.environment.revision,
                requestKey: randomUUID(), detachKeepRunning: true }, updateHome);
        }
    };

    const linkPlacement = async (placement, placementName, selectedProjectRef) => {
        placements.push(placement);
        const created = await action('deployments.environments.create', { serverId, name: placementName, requestKey: randomUUID(),
            ...(owned.projectSourceId ? { projectSourceId: owned.projectSourceId }
                : { newProject: { name: placementName, requestKey: randomUUID(), owner: { kind: 'account', accountId } } }),
            definition: { from: 'compose', document: JSON.stringify({ services: { placeholder: { image: 'postgres:17' } } }),
                services: ['placeholder'], profiles: [] },
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', retainPreviousDeployments: 1,
            controllerMachineId: machineId, buildMachineId: machineId }, update);
        Object.assign(placement, { environmentId: created.environmentId, projectSourceId: created.projectSourceId ?? owned.projectSourceId });
        assert(placement.environmentId && placement.projectSourceId);
        const { pluginId } = supabase;
        const principal = { kind: 'account', accountId,
            purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account: owned.connection } };
        const expectedRevision = (await environment(placement)).environment.revision;
        const prepared = await action(pluginId + '/actions/projects-link', { ...address(placement), v: 1, expectedRevision,
            projectRef: selectedProjectRef, providerAccountId, providerEnvironment: { kind: 'native', selection: { branchId: selectedProjectRef } },
            credentialRef: owned.connection, credentialPrincipal: principal }, update);
        assert(prepared.ready && prepared.providerIdentity.providerResourceId === selectedProjectRef);
        const linked = await action('deployments.targets.link', { ...address(placement), expectedRevision, requestKey: randomUUID(),
            role: 'data', machines: [], targetId: 'supabase-database', targetKind: 'supabase',
            source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } }, provider: {
                credentialPrincipal: principal, providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
                data: { engine: 'postgres', providerConsole: prepared.providerConsole } } }, update);
        placement.linkId = linked.targetLinkId;
        assert(placement.linkId);
        const { targets } = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'environment',
            environment: { ...address(placement), projectSourceId: placement.projectSourceId }, selection: { kind: 'managed_link', targetLinkId: placement.linkId } } });
        const matches = targets.map(row => row.target).filter(target => target.kind === 'managed_deployment' && target.targetLinkId === placement.linkId
            && target.platformProjectId === selectedProjectRef && target.branchId === selectedProjectRef && target.database === 'postgres');
        assert.equal(matches.length, 1);
        return matches[0];
    };

    let failed = false;
    try {
        ({ connection: owned.connection } = await databaseWorkbenchConnectedAccount(resources, supabase, { operation: 'connect', providerAccountId, token }));
        assert.deepEqual(owned.connection.service, supabase);
        const target = await linkPlacement(owned, name, projectRef);
        if (backup || backupRestore) {
            const restore = backupRestore
                ? await prepareSupabaseBackupRestore({ projectRef, projectName: fixture.backupProjectName, token })
                : undefined;
            await replaySupabaseBackup({ resources, placement: owned, action, environment, saveSecret, bind, writer, restore });
            return;
        }

        if (writerWrite) {
            const { environment: current } = await environment();
            if (current.dataEditorMode !== 'managers') {
                await action('deployments.environments.update', { ...address(), expectedRevision: current.revision,
                    contentArtifactId: current.contentArtifactId, contentHeaderVersion: current.contentHeaderVersion,
                    contentBodyVersion: current.contentBodyVersion, patch: { dataEditorMode: 'managers' } }, update);
                assert.equal((await environment()).environment.dataEditorMode, 'managers');
            }
            const pooler = new URL(writer);
            assert.match(pooler.hostname, /^[a-z0-9-]+[.]pooler[.]supabase[.]com$/u);
            const suffix = '.' + projectRef;
            assert(pooler.username.endsWith(suffix));
            const retained = new URL(pooler);
            retained.hostname = 'db.' + projectRef + '.supabase.co';
            retained.username = retained.username.slice(0, -suffix.length);
            await bind('write', (await saveSecret('retained writer', retained.href)).source);
            await bind('readOnlyPassword', (await saveSecret('existing scoped reader', poolerReader)).source);
            const replacement = await saveSecret('selected pooler writer', pooler.href);
            await replaySupabaseWriterWrite({ resources, placement: owned, poolerSecretName: replacement.title,
                project: { projectRef, projectName: fixture.projectName, token },
                beforeMarker: marker, afterMarker: fixture.writerAfterMarker, adjacentMarker: fixture.adjacentMarker });
            console.log('PASS Supabase retained writer Rebind and selected native Write');
            return;
        }

        if (pairedHistory) {
            const { peer, historyReader, historyFirstMarker, historyAfterMarker } = fixture;
            const sibling = { environmentId: null, projectSourceId: null, linkId: null };
            assert.notEqual(peer.projectRef, projectRef);
            await linkPlacement(sibling, name + ' sibling', peer.projectRef);
            assert.equal(sibling.projectSourceId, owned.projectSourceId);
            assert.notEqual(sibling.environmentId, owned.environmentId);
            assert.notEqual(sibling.linkId, owned.linkId);
            await bind('readOnlyPassword', (await saveSecret('History primary reader', historyReader)).source);
            await bind('readOnlyPassword', (await saveSecret('History sibling reader', peer.poolerReader)).source, sibling);
            const databaseRole = login => decodeURIComponent(new URL(login).username).split('.')[0];
            await resources.browserStep((page, open) => replaySupabasePairedHistory({ page,
                visitFirst: ready => open('/deployments/' + encodeURIComponent(owned.projectSourceId), {
                    deploymentEnvironment: owned.environmentId, deploymentService: owned.linkId,
                }, ready),
                visitSecond: ready => open('/deployments/' + encodeURIComponent(sibling.projectSourceId), {
                    deploymentEnvironment: sibling.environmentId, deploymentService: sibling.linkId,
                }, ready),
                firstMarker: historyFirstMarker, afterMarker: historyAfterMarker, secondMarker: peer.marker,
                firstRole: databaseRole(historyReader), secondRole: databaseRole(peer.poolerReader),
                focusMonaco: focusMonacoEditor, historyMenuFor: databaseWorkbenchHistoryMenu,
            }));
            console.log('PASS Supabase paired History clears only the selected Link and retains the draft and new query across reopen');
            return;
        }

        if (palette) {
            await bind('readOnlyPassword', (await saveSecret('Palette reader', fixture.paletteReader)).source);
            assertMarker(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, readInput(target)), marker);
            const catalogue = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'catalog' } });
            assert.equal(catalogue.targets.filter(item => item.target.targetLinkId === owned.linkId).length, 1);
            await resources.browserStep(async (page, open) => {
                await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
                await openWorkbenchFromPalette(page, {
                    targetLinkId: owned.linkId, environmentId: owned.environmentId, query: target.database,
                });
                await page.getByRole('button', { name: 'dbw_invoices', exact: true }).filter({ visible: true }).last().click();
                await page.getByTestId('database-data').getByText(marker, { exact: true }).waitFor();
            }, { restoreAccount: true });
            console.log('PASS Supabase row 4 exact Palette Link shows the native Browse marker');
            return;
        }
        if (lastLook) {
            await bind('readOnlyPassword', (await saveSecret('restricted statement-statistics reader', fixture.statsReader)).source);
            await replaySupabaseLastLook(resources, { ...owned, marker });
            return;
        }
        await bind('write', (await saveSecret('writer', writer)).source);
        if (!rebindOnly) {
            assertMarker(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, readInput(target)), marker);
            console.log('PASS Supabase selected writer-only read');
        }
        await bind('readOnlyPassword', (await saveSecret('previous direct reader', directReader)).source);
        const pooler = await saveSecret('pooler reader', poolerReader);
        await replaySupabaseReadRebind({ ...resources, action }, { environmentId: owned.environmentId,
            projectSourceId: owned.projectSourceId, linkId: owned.linkId, target, poolerSecretName: pooler.title, marker });
        console.log('PASS Supabase mounted Rebind and selected signed readback');
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        const results = await Promise.allSettled(placements.map(retire));
        if (owned.projectSourceId) results.push(...await Promise.allSettled([(async () => {
            const scope = { serverId, sourceId: owned.projectSourceId };
            const { source } = await action('projects.sources.read', scope, homeOnly);
            assert.equal(source.owner.accountId, accountId);
            await action('projects.sources.delete', { ...scope, expectedRevision: source.revision }, updateHome);
        })()]));
        if (owned.connection) results.push(...await Promise.allSettled([databaseWorkbenchConnectedAccount(resources, supabase, {
            operation: 'revoke', connection: owned.connection,
        })]));
        if (results.some(result => result.status === 'rejected')) {
            console.error('Owned Supabase link, Environment, Project or Account connection retirement incomplete');
            if (!failed) throw new Error('Disposable Supabase fixture retirement failed');
        }
    }
}

const config = databaseWorkbenchConfiguration({ 'fixture-file': { type: 'string' }, 'rebind-only': { type: 'boolean' },
    'last-look': { type: 'boolean' }, palette: { type: 'boolean' }, 'paired-history': { type: 'boolean' }, backup: { type: 'boolean' },
    'backup-restore': { type: 'boolean' }, 'writer-write': { type: 'boolean' } });
assert(config.values['fixture-file'], 'Pass the private read-only Supabase fixture description');
assert(['rebind-only', 'last-look', 'palette', 'paired-history', 'backup', 'backup-restore', 'writer-write'].filter(name => config.values[name]).length <= 1);
if (config.values['check-config']) console.log('config parsed');
else {
    const fixture = JSON.parse(await readFile(config.values['fixture-file'], 'utf8'));
    const lastLook = config.values['last-look'];
    const pairedHistory = config.values['paired-history'];
    const palette = config.values.palette;
    const backup = config.values.backup;
    const backupRestore = config.values['backup-restore'];
    const writerWrite = config.values['writer-write'];
    const witnesses = writerWrite ? [fixture.writer, fixture.projectName, fixture.marker, fixture.writerAfterMarker, fixture.adjacentMarker, fixture.poolerReader]
        : backupRestore ? [fixture.writer, fixture.backupProjectName] : backup ? [fixture.writer] : palette ? [fixture.marker, fixture.paletteReader]
        : pairedHistory ? [fixture.historyReader, fixture.historyFirstMarker, fixture.historyAfterMarker,
        fixture.peer?.projectRef, fixture.peer?.poolerReader, fixture.peer?.marker]
        : lastLook ? [fixture.marker, fixture.statsReader] : [fixture.marker, fixture.writer, fixture.directReader, fixture.poolerReader];
    assert([fixture.projectRef, fixture.providerAccountId, fixture.token, ...witnesses]
        .every(value => typeof value === 'string' && value.trim()), 'Supply the fixture credentials and expected marker');
    await withDatabaseWorkbenchAccount(config, resources => replay(resources, fixture, {
        rebindOnly: config.values['rebind-only'], lastLook, palette, pairedHistory, backup, backupRestore, writerWrite,
    }));
}
