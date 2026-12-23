/**
 * Exact Railway Last look and MySQL connection trust from a signed disposable Link.
 * Supply the shared harness bed flags and private fixture JSON on stdin.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
    DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
    DATABASE_TARGETS_FORGET_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema, DatabaseTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PluginAccountAvailabilityMaterializationsReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { decodeWorkbenchSubPath, encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { STATEMENTS_BY_TOTAL_TIME, statementByKey } from '../../../../plugins/database-workbench/src/ui/surface/insights/statements.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';
import { openWorkbenchFromPalette } from './databaseWorkbenchPaletteReplay.mjs';
import { startSessionMcpAgent } from '../sessionMcpAgent.ts';
import { waitFor } from '../timing.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';

const config = databaseWorkbenchConfiguration({ engine: { type: 'string' }, journey: { type: 'string', default: 'postgres-last-look' } });
const { engine, journey } = config.values;
const engines = { postgresql: 'postgres', mysql: 'mysql' };
assert(Object.hasOwn(engines, engine), 'Choose one Railway engine with --engine');
assert(journey === 'palette'
    || (engine === 'postgresql' && journey === 'postgres-last-look')
    || (engine === 'mysql' && ['mysql-last-look', 'mysql-trust-notice', 'mysql-finding', 'saved-connection'].includes(journey)),
    'Choose a supported journey for the selected Railway engine');
const report = (stage, detail = {}) => console.log(JSON.stringify({ engine, stage, ...detail }));
const unwrap = value => value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
const pluginId = 'happier.deploy.railway-data';
const service = { pluginId: 'happier.machine.railway', localId: 'railway-account' };
const mysqlMarker = 'dbw-railway-1218-mysql';
const marker = () => engine === 'postgresql' ? 'dbw-qf-railway-1218-captured' : mysqlMarker;

async function openSignedPage(resources, page, open, path) {
    const [profile, document] = await Promise.all([
        page.waitForResponse(response => response.ok() && new URL(response.url()).origin === resources.home
            && new URL(response.url()).pathname === '/v1/account/profile'),
        open(path),
    ]);
    if (document) assert.ok(document.ok());
    assert.equal(new URL(page.url()).origin, resources.app);
    assert.equal((await profile.json()).id, resources.accountId);
}

function observePaletteHomeRequests(page, home) {
    const projectionStatuses = [];
    const actionStatuses = [];
    const actionAuthorizationStatuses = [];
    const environmentListStatuses = [];
    let workbenchInstallations;
    page.on('response', async response => {
        const url = new URL(response.url());
        if (url.origin !== home || response.request().method() !== 'POST') return;
        // Personal catalogue operands can be encrypted and have no Environment admission.
        // Count only public route outcomes. Generic invoke responses cannot identify targets/list.
        if (url.pathname === '/v1/actions/action.invoke') {
            actionStatuses.push(response.status());
        } else if (url.pathname === '/v1/actions/action.invoke/execution-authorization') {
            actionAuthorizationStatuses.push(response.status());
        } else if (url.pathname === '/v1/actions/deployments.environments.list') {
            environmentListStatuses.push(response.status());
        } else if (url.pathname === '/v1/plugins/availability/materializations/read') {
            projectionStatuses.push(response.status());
            const inventory = PluginAccountAvailabilityMaterializationsReadResponseV1Schema.safeParse(
                await response.json().catch(() => null));
            if (inventory.success) {
                workbenchInstallations = inventory.data.snapshots.flatMap(snapshot => snapshot.materializations)
                    .filter(entry => entry.pluginId === DATABASE_PLUGIN_ID_V1).length;
            }
        }
    });
    return () => ({ projectionStatuses, actionStatuses, actionAuthorizationStatuses, environmentListStatuses, workbenchInstallations });
}

async function diagnoseMountedCatalogue(page, resources, descriptor, readHomeRequests) {
    const palette = page.getByTestId('universal-search-host').filter({ visible: true });
    const section = `plugin-search:${DATABASE_PLUGIN_ID_V1}:${databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)}`;
    const catalogueStates = {};
    for (const state of ['header', 'loading', 'error', 'notFound', 'emptyHint', 'resultHint']) {
        catalogueStates[state] = await palette.locator(`[data-testid$=":section:${section}:${state}"]`)
            .filter({ visible: true }).count();
    }
    const databaseOptions = await palette.locator(`[data-testid*=":option:"][data-testid*="${section}"]`)
        .filter({ visible: true }).count();
    report('palette-exact-link-failed', { catalogueStates, databaseOptions, home: readHomeRequests() });

    await palette.getByPlaceholder('Search or run a command…', { exact: true }).fill('Open database');
    const commandId = `${DATABASE_PLUGIN_ID_V1}/${databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1)}`;
    const command = palette.getByTestId(`command-palette:option:plugin-action:${commandId}`);
    const generic = { commandVisible: false, catalogueOpened: false, matchingLabel: false, emptyCatalogue: false, readFailure: false };
    try {
        await command.getByText('Open database', { exact: true }).click();
        generic.commandVisible = true;
        const pageIdentity = { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID };
        const cataloguePaths = new Set([buildPluginAppPageRoutePath(pageIdentity), buildPluginAppPageRoutePath({
            ...pageIdentity, machine: { serverId: resources.homeId, machineId: resources.signed.machineId, installationId: resources.installationId },
        })]);
        await page.waitForURL(url => cataloguePaths.has(url.pathname.replace(/\/$/u, '')));
        generic.catalogueOpened = true;
        const label = page.getByText(descriptor.label, { exact: true }).filter({ visible: true });
        const empty = page.getByText('No saved connections', { exact: true }).filter({ visible: true });
        const failed = page.getByRole('button', { name: 'Try again', exact: true }).filter({ visible: true });
        await label.or(empty).or(failed).first().waitFor();
        generic.matchingLabel = await label.first().isVisible();
        generic.emptyCatalogue = await empty.first().isVisible();
        generic.readFailure = await failed.first().isVisible();
    } finally {
        report('mounted-workbench-catalogue-control', { ...generic, home: readHomeRequests() });
    }
}

async function enterConsoleStatement(page, sql) {
    const monaco = page.locator('.monaco-editor').filter({ visible: true }).last();
    const codeMirror = page.locator('.cm-editor').filter({ visible: true }).last();
    const editor = monaco.or(codeMirror).last();
    await editor.waitFor();
    if (await monaco.isVisible()) await focusMonacoEditor(page.locator('body'));
    else await codeMirror.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(sql);
    await waitFor(async () => (await editor.locator('.view-line, .cm-line').allTextContents())
        .map(line => line.replaceAll('\u00a0', ' ')).join('\n') === sql, { context: 'the exact Railway statement appears in Console' });
}

async function provisionLink(resources, { fixture, token, readerUris }, exercise) {
    const { homeId, accountId, signed } = resources;
    const { serverId, machineId } = signed;
    const mutate = async (id, input, onMachine = true) => unwrap(await resources.reviewed(id,
        resources.action(id, input, { onMachine, change: true }).then(unwrap),
        args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value))));
    const owned = {};
    let credentialRef;
    let failed = false;
    try {
        ({ connection: credentialRef } = await databaseWorkbenchConnectedAccount(resources, service, {
            operation: 'connect', providerAccountId: fixture.projectId, token,
        }));
        assert.deepEqual(credentialRef.service, service);
        report('provider-linked-to-disposable-account');

        const name = 'DBW Railway Palette ' + engine;
        const { source } = await mutate('projects.sources.create', { serverId: homeId, name, requestKey: randomUUID(),
            defaultRef: 'main', owner: { kind: 'account', accountId }, repository: { protocol: 'https',
                provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'hapier-qa/dbw-p3-companion-1127',
                    cloneUrl: 'https://github.com/hapier-qa/dbw-p3-companion-1127.git' } } }, false);
        owned.sourceId = source.id;
        const environmentInput = { serverId: homeId, name, requestKey: randomUUID(), projectSourceId: source.id,
            definition: { from: 'repository', ref: 'main' }, retainPreviousDeployments: 1,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId };
        const preview = await mutate('deployments.environments.create', { ...environmentInput, mode: 'preview' });
        assert.equal(preview.kind, 'preview');
        const { environmentId } = await mutate('deployments.environments.create', preview.input);
        assert(environmentId);
        owned.environmentId = environmentId;
        const address = { serverId: homeId, environmentId };
        const { environment } = unwrap(await resources.action('deployments.environments.get', address));
        assert.equal(environment.owner.accountId, accountId);
        const { serviceId } = fixture.services[engines[engine]];
        const localId = engine + '-link';
        const credentialPrincipal = { kind: 'account', accountId, purpose: { consumer: { pluginId, localId }, purpose: 'cloud-api' },
            target: { kind: 'account', account: credentialRef } };
        const providerEnvironment = { kind: 'native', selection: { projectId: fixture.projectId, environmentId: fixture.environmentId } };
        const prepared = await mutate(pluginId + '/actions/' + localId, { ...address, v: 1, expectedRevision: environment.revision,
            credentialRef, credentialPrincipal, workspaceId: fixture.workspaceId, providerAccountId: fixture.projectId,
            railwayEnvironmentId: fixture.environmentId, serviceId, providerEnvironment });
        assert.equal(prepared.providerIdentity?.providerResourceId, serviceId);
        assert.equal(prepared.providerIdentity?.providerEnvironment, fixture.environmentId);
        assert.equal(prepared.providerIdentity?.providerAccountId, fixture.projectId);
        const { targetLinkId } = await mutate('deployments.targets.link', { ...address, expectedRevision: environment.revision,
            requestKey: randomUUID(), targetId: engine, targetKind: 'railway-' + engine, role: 'data', machines: [],
            title: prepared.serviceName, source: { kind: 'plugin', contribution: { pluginId, localId: engine } },
            provider: { providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
                credentialPrincipal, preparedNative: { projectName: prepared.serviceName },
                data: { engine: prepared.engine, providerConsole: prepared.providerConsole } } });
        assert.match(targetLinkId, /^[A-Za-z0-9_-]+$/u);
        owned.linkId = targetLinkId;

        const readerSecretLabel = 'DBW Railway ' + engine + ' reader';
        await mutate('actions.policy.set', { actionId: 'secrets.create', audience: 'cli', mode: 'allowed' }, false);
        const secret = unwrap(await resources.reviewed('secrets.create', resources.cli('save Railway reader',
            ['actions', 'invoke', 'secrets.create', '--name', readerSecretLabel, '--server-id', serverId, '--yes'],
            readerUris[engine]).then(unwrap), input => input?.name === readerSecretLabel));
        const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(secret);
        if (journey === 'palette' || journey === 'postgres-last-look') {
            const { secrets } = unwrap(await resources.action('secrets.list', {}, { onMachine: false }));
            const selected = secrets.find(item => item.secretRef === secretRef);
            assert(selected?.resourceRevision ?? selected?.updatedAt, 'Expected the signed revision of the exact scoped reader');
            const current = unwrap(await resources.action('deployments.environments.get', address)).environment;
            await mutate('deployments.bindings.set', { ...address, expectedRevision: current.revision, remove: [],
                set: [{ purpose: 'dataRole', targetLinkId, role: 'readOnlyPassword',
                    source: { kind: 'secret', ref: secretRef, resourceRevision: selected.resourceRevision ?? selected.updatedAt } }] });
        }
        const scope = journey === 'palette' ? { kind: 'catalog' } : {
            kind: 'environment', environment: { ...address, projectSourceId: source.id },
            selection: { kind: 'managed_link', targetLinkId },
        };
        const catalogue = unwrap(await resources.action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope }));
        const matches = catalogue.targets.filter(item => item.target.targetLinkId === targetLinkId);
        assert.equal(matches.length, 1, 'Expected exactly one signed database target for the retained Link');
        const [descriptor] = matches;
        assert.equal(descriptor.target.kind, 'managed_deployment');
        report('signed-exact-link', { scope: scope.kind });
        if (journey === 'palette') {
            const read = unwrap(await resources.action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', target: descriptor.target, mode: 'read',
                statement: { sql: 'SELECT marker FROM dbw_shipments WHERE id = 1', parameters: [] },
            }));
            assert(read.ok && read.operation === 'statement.run');
            assert.deepEqual(read.results[0].rows.map(row => row.cells), [[{ type: 'text', value: marker() }]]);
            report('signed-native-browse-marker');
        }
        await exercise({ descriptor, secretRef, environmentId, recordSavedConnection: target => { owned.connection = target; } }, mutate);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        // Every step runs, whatever failed before it. A resource left behind keeps the Account and its signer.
        const incomplete = [];
        const retire = async (resource, effect) => {
            try { await effect(); }
            catch (error) {
                incomplete.push(`${resource} (${error?.code ?? error?.name ?? 'unknown'})`);
                resources.recordSignedRetirementFailure(resource);
            }
        };
        if (owned.connection) await retire('Saved Connection', async () => {
            assert.equal(owned.connection.ownerAccountId, accountId);
            assert.equal((await mutate(DATABASE_TARGETS_FORGET_ACTION_ID_V1, { target: owned.connection })).ok, true);
            report('saved-connection-retired');
        });
        if (owned.environmentId) await retire(`Environment ${owned.environmentId}`, async () => {
            const address = { serverId: homeId, environmentId: owned.environmentId };
            const read = async () => unwrap(await resources.action('deployments.environments.get', address));
            let current = await read();
            assert.equal(current.environment.owner.accountId, accountId);
            const link = current.targetLinks.map(row => row.targetLink ?? row)
                .find(row => row.id === owned.linkId && !row.deletedAtMs);
            if (link) {
                const unlinked = await mutate('deployments.targets.unlink', { ...address, expectedRevision: current.environment.revision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(), detachKeepRunning: true });
                assert.equal(unlinked.ok, true);
                assert.equal(unlinked.targetLinkId, owned.linkId);
                current = await read();
            }
            const deleted = await mutate('deployments.environments.delete', { ...address, expectedRevision: current.environment.revision,
                requestKey: randomUUID(), detachKeepRunning: true }, false);
            assert.equal(deleted.ok, true);
            assert.equal(deleted.environmentId, owned.environmentId);
            report('railway-environment-retired');
        });
        if (owned.sourceId) await retire(`Project Source ${owned.sourceId}`, async () => {
            const scope = { serverId: homeId, sourceId: owned.sourceId };
            const current = unwrap(await resources.action('projects.sources.read', scope, { onMachine: false })).source;
            assert.equal(current.owner.accountId, accountId);
            const deleted = await mutate('projects.sources.delete', { ...scope, expectedRevision: current.revision }, false);
            assert.equal(deleted.sourceId, owned.sourceId);
            report('railway-source-retired');
        });
        if (credentialRef) await retire('Railway provider connection', async () => {
            await databaseWorkbenchConnectedAccount(resources, service, { operation: 'revoke', connection: credentialRef });
            report('provider-reference-retired');
        });
        if (incomplete.length) {
            const message = `Disposable Railway fixture retirement incomplete: ${incomplete.join(', ')}`;
            // The journey's own failure stays the result; cleanup is reported beside it.
            if (!failed) throw new Error(message);
            console.error(message);
        }
    }
}

async function linkedWorkbench(resources, { descriptor, environmentId }) {
    const { targetLinkId } = descriptor.target;
    if (journey === 'palette') {
        const query = descriptor.databaseName ?? descriptor.label;
        const openExact = page => openWorkbenchFromPalette(page, { targetLinkId, environmentId, query });
        const browseExact = async page => {
            await openExact(page);
            report('palette-exact-link');
            await page.getByRole('button', { name: 'dbw_shipments', exact: true }).filter({ visible: true }).last().click();
            await page.getByTestId('database-data').getByText(marker(), { exact: true }).first().waitFor();
            assert.equal(decodeWorkbenchSubPath(new URL(page.url()).searchParams.get('deploymentPluginPath') ?? '').target?.targetLinkId,
                targetLinkId);
        };
        let missingExactOption = false;
        try {
            await resources.browserStep(async (page, open) => {
                const readHomeRequests = observePaletteHomeRequests(page, resources.home);
                await openSignedPage(resources, page, open, '/');
                await page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).first().waitFor();
                try {
                    await browseExact(page);
                } catch (error) {
                    const palette = page.getByTestId('universal-search-host').filter({ visible: true });
                    missingExactOption = await palette.count() === 1
                        && await palette.locator(`[data-testid*=":option:"][data-testid*="${targetLinkId}"]`).count() === 0;
                    await diagnoseMountedCatalogue(page, resources, descriptor, readHomeRequests).catch(controlError => {
                        report('mounted-workbench-catalogue-control-incomplete', { name: controlError.name });
                    });
                    throw error;
                }
            }, { managedSession: `dbw-palette-${randomUUID()}` });
        } catch (error) {
            // A missing entry is the regression this journey exists to catch. The restored browser only
            // tells whether a fresh sign-in shows the entry; it never turns the failure into a pass.
            if (missingExactOption) await resources.browserStep(async (page, open) => {
                const readHomeRequests = observePaletteHomeRequests(page, resources.home);
                const startedAt = performance.now();
                let restored = false;
                try {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
                    report('palette-restored-browser');
                    await browseExact(page);
                    restored = true;
                } finally {
                    report('palette-restored-diagnostic', {
                        restored, ...readHomeRequests(), elapsedMs: Math.round(performance.now() - startedAt),
                    });
                }
            }, { restoreAccount: true, managedSession: `dbw-palette-${randomUUID()}` }).catch(() => {});
            throw error;
        }
        report('row-4-native-browse', { status: 'PASS', sha: config.values['loaded-sha'] });
        return;
    }
    await resources.browserStep(async (page, open) => {
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        const { observation } = unwrap(await resources.action(DATABASE_STATS_READ_ACTION_ID_V1, {
            operation: 'stats.read', target: descriptor.target,
            request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' } },
        }));
        assert.equal(observation?.status, 'available');
        const exact = observation.data.filter(row => row.shape?.includes('dbw_findings_1216'));
        assert.equal(exact.length, 1, 'Expected exactly one restricted PostgreSQL fixture digest');
        const openExactDetail = async () => {
            await open('/deployments/' + encodeURIComponent(descriptor.target.environment.projectSourceId), {
                deploymentEnvironment: environmentId, deploymentService: targetLinkId,
            });
            await page.getByTestId('project-deployments.database.query').filter({ visible: true }).or(button('Open')).first().click();
            await button('Insights').or(page.getByRole('tab', { name: 'Insights', exact: true }).filter({ visible: true })).last().click();
            await page.getByTestId('database-insights-statement:' + exact[0].key).filter({ visible: true }).last().click();
            await page.getByTestId('statement-detail-content').filter({ visible: true }).last().waitFor();
        };
        await openExactDetail();
        await openExactDetail();
        await page.getByText('Last look needs permission to read all statement statistics.', { exact: true })
            .filter({ visible: true }).last().waitFor();
        report('row-15-restricted-postgresql-last-look', { status: 'PASS', sha: config.values['loaded-sha'], statementKey: exact[0].key });
    }, { restoreAccount: true });
}

async function savedConnection(resources, { descriptor, secretRef, recordSavedConnection }, mutate, input) {
    if (journey === 'mysql-last-look' || journey === 'saved-connection') {
        assert.match(input.mysqlStatementKey ?? '', /^railway:[a-f0-9]{64}$/u);
    }
    const { homeId, signed, accountId, installationId, testDir } = resources;
    const project = OpenProjectResultV1Schema.parse(await mutate('projects.open', {
        serverId: homeId, machineId: signed.machineId, source: { kind: 'folder', path: testDir },
        materialization: { kind: 'attach' },
    }));
    assert(project.kind === 'opened' && project.facts);
    const saved = DatabaseDescriptorV1Schema.parse(await mutate(DATABASE_TARGETS_CONNECT_ACTION_ID_V1, {
        label: 'DBW Railway MySQL Saved Connection', savedSecretRef: secretRef, target: descriptor.target,
        scope: { kind: 'worktree', accountId, installationId, projectKey: project.facts.projectKey,
            workspace: project.workspace },
    }));
    assert.equal(saved.target.kind, 'connection');
    assert.equal(saved.target.ownerAccountId, accountId);
    recordSavedConnection(saved.target);
    assert.equal(saved.endpointTrust, 'encrypted_unverified');
    const pagePath = '/plugins/' + DATABASE_PLUGIN_ID_V1 + '/' + WORKBENCH_PAGE_VIEW_ID + '/';
    const savedRoute = pagePath + encodeWorkbenchPageSubPath(saved);
    const consoleRoute = pagePath + encodeWorkbenchPageSubPath(saved, { mode: 'console' });
    if (journey === 'mysql-last-look') {
        await mysqlLastLook(resources, { savedRoute, consoleRoute }, input);
        return;
    }
    if (journey === 'mysql-finding') {
        await mysqlFinding(resources, savedRoute, saved.target);
        return;
    }
    if (journey === 'mysql-trust-notice') {
        await mysqlTrustNotice(resources, savedRoute);
        return;
    }
    const readStatements = async request => unwrap(await resources.action(DATABASE_STATS_READ_ACTION_ID_V1, {
        operation: 'stats.read',
        target: saved.target,
        request,
    })).observation;
    const exact = await readStatements(statementByKey(input.mysqlStatementKey));
    assert.equal(exact?.status, 'available', `Saved Connection statement statistics: ${exact?.reason ?? 'no reason'}`);
    assert(exact.data.some(row => row.key === input.mysqlStatementKey), 'Saved Connection must return the exact native MySQL digest');
    const ranked = await readStatements(STATEMENTS_BY_TOTAL_TIME);
    report('row-34-signed-native-digest', {
        statementKey: input.mysqlStatementKey, rankedStatus: ranked?.status,
        inDisplayWindow: ranked?.status === 'available' && ranked.data.some(row => row.key === input.mysqlStatementKey),
    });
    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        await open(savedRoute);
        const homeRequests = observePaletteHomeRequests(page, resources.home);
        const startedAt = performance.now();
        await page.getByRole('button', { name: 'Insights', exact: true }).filter({ visible: true }).last().click();
        const digest = page.getByTestId('database-insights-statement:' + input.mysqlStatementKey).filter({ visible: true }).last();
        try {
            await digest.waitFor();
        } catch (error) {
            report('row-34-mounted-digest-missing', {
                statisticsRows: await page.getByTestId(/^database-insights-statement:/u).filter({ visible: true }).count(),
                pathnameMode: new URL(page.url()).pathname.split('/').at(-1) === 'insights',
                actionStatuses: homeRequests().actionStatuses, elapsedMs: Math.round(performance.now() - startedAt),
            });
            throw error;
        }
        report('row-34-mounted-native-digest', {
            status: 'PASS', sha: config.values['loaded-sha'], statementKey: input.mysqlStatementKey,
            elapsedMs: Math.round(performance.now() - startedAt),
        });
    }, { restoreAccount: true, managedSession: `dbw-palette-${randomUUID()}` });

    const title = 'DBW Railway MySQL Saved View';
    const marker = 'dbw-railway-1218-mysql';
    const sql = 'SELECT marker FROM dbw_shipments WHERE id = 1';
    const visible = locator => locator.filter({ visible: true }).last();
    const text = (page, value) => visible(page.getByText(value, { exact: true }));
    const button = (page, name) => visible(page.getByRole('button', { name, exact: true }));
    const tab = (page, name) => visible(page.getByRole('tab', { name, exact: true }));
    const projectPath = '/projects/' + project.facts.projectKey + '/overview';
    await resources.browserStep(async (page, open) => {
        await open(consoleRoute);
        await enterConsoleStatement(page, sql);
        await button(page, 'Save query').click();
        await visible(page.getByRole('textbox', { name: 'Name', exact: true })).fill(title);
        await button(page, 'Save query').click();
        const draft = visible(page.getByText(/Draft · revision 1/u));
        const confirm = visible(page.getByRole('dialog').getByRole('button', { name: /^(Save query|Approve)$/u }));
        await draft.or(confirm).first().waitFor();
        if (await confirm.isVisible()) await confirm.click();
        await draft.waitFor();
        await button(page, 'Run').click();
        await page.getByTestId('database-result').getByText(marker, { exact: true }).first().waitFor();
        const create = button(page, 'Create Data View');
        const menus = page.getByRole('button', { name: 'More', exact: true }).filter({ visible: true });
        for (let index = await menus.count() - 1; !(await create.isVisible()) && index >= 0; index--) {
            await menus.nth(index).click();
            if (!(await create.isVisible())) await page.keyboard.press('Escape');
        }
        await create.click();
        await button(page, 'Save Data View').click();
        const created = visible(page.getByText(/Data View created/u));
        const accept = visible(page.getByRole('dialog', { name: 'Create this analytics view?', exact: true })
            .getByRole('button', { name: 'Create analytics view', exact: true }));
        await created.or(accept).first().waitFor();
        if (await accept.isVisible()) await accept.click();
        await created.waitFor();
        report('row-34-saved-view-created');
    }, { managedSession: `dbw-palette-${randomUUID()}` });

    async function place(page, destination) {
        const overview = tab(page, 'Overview');
        if (destination === 'Project' && await overview.isVisible() && await overview.getAttribute('aria-selected') !== 'true') {
            await overview.click();
        }
        const add = destination === 'Project' ? /Add a widget|^Add widget$/u : /^Add to board$/u;
        await visible(page.getByRole('button', { name: add })).press('Enter');
        await visible(page.getByRole('option', { name: /^(Analytics|Data) view/iu })
            .or(page.getByRole('button', { name: /^(Analytics|Data) view(?:,|$)/iu }))).press('Enter');
        const view = visible(page.getByRole('option', { name: title, exact: true }).or(text(page, title)));
        if (!(await view.isVisible())) await visible(page.getByRole('button', { name: /Saved view|Choose a view/u })).click();
        await view.click();
        await visible(page.getByRole('button', { name: /^Add to /u })).press('Enter');
        await visible(page.getByRole('status').filter({ hasText: 'Analytics view added' })).waitFor();
        report('row-34-view-placed', { destination });
    }

    await resources.browserStep(async (page, open) => {
        await open(projectPath);
        await place(page, 'Project');
    }, { managedSession: `dbw-palette-${randomUUID()}` });
    let boardPath;
    await resources.browserStep(async (page, open) => {
        await open('/boards');
        await visible(page.getByTestId(/boards-column:new|boards-index.*:new/u)).click();
        await page.getByTestId('board-header.settings').click();
        const name = page.getByTestId('board-settings.name');
        await name.fill(title + ' Board');
        await name.press('Enter');
        boardPath = new URL(page.url()).pathname;
        assert.match(boardPath, /^\/boards\/[0-9a-f-]{36}$/u);
        await place(page, 'Board');
    }, { managedSession: `dbw-palette-${randomUUID()}` });
    for (const [destination, path] of [['Project', projectPath], ['Board', boardPath]]) {
        await resources.browserStep(async (page, open) => {
            await open(path);
            await visible(page.getByRole('heading', { name: 'Analytics view', exact: true, level: 2 })).waitFor();
            const native = text(page, marker);
            const openView = visible(page.getByRole('button', { name: 'Open saved view', exact: true })
                .or(page.getByRole('link', { name: 'Open saved view', exact: true })));
            await native.or(openView).first().waitFor();
            if (await openView.isVisible()) await openView.click();
            await native.waitFor();
            report('row-34-saved-view-cold-reopen', { destination, status: 'PASS', sha: config.values['loaded-sha'] });
        }, { managedSession: `dbw-palette-${randomUUID()}` });
    }
}

async function mysqlTrustNotice(resources, savedRoute) {
    await resources.browserStep(async (page, open) => {
        await openSignedPage(resources, page, open, savedRoute);
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        await button('dbw_shipments').click();
        await page.getByTestId('database-data').getByText(mysqlMarker, { exact: true }).first().waitFor();
        const newRow = button('New row');
        if (await newRow.isVisible()) await newRow.click();
        else {
            await button('More').click();
            await page.getByRole('menuitem', { name: 'New row', exact: true }).or(newRow).filter({ visible: true }).last().click();
        }
        await page.getByRole('textbox', { name: 'id', exact: true }).filter({ visible: true }).last().fill('1201');
        await button('Stage row').click();
        await button('Review').click();
        const notice = page.getByText('The connection is encrypted, but the provider can’t prove this is your database server.', { exact: true });
        await notice.filter({ visible: true }).last().waitFor();
        await button('Cancel').click();
    }, { managedSession: `dbw-palette-${randomUUID()}` });
    report('row-34-encrypted-unverified-notice', { status: 'PASS', sha: config.values['loaded-sha'] });
}

async function mysqlLastLook(resources, { savedRoute, consoleRoute }, { readerUris, mysqlStatementKey }) {
    const mysql = createRequire(new URL('../../../../databases/package.json', import.meta.url))('mysql2/promise');
    const sql = 'SELECT dbw_findings_1218.marker FROM dbw_shipments AS dbw_findings_1218 WHERE id = 1';
    const openStatement = async (page, open) => {
        await open(savedRoute);
        await page.getByRole('button', { name: 'Insights', exact: true }).filter({ visible: true }).last().click();
        const statement = page.getByTestId('database-insights-statement:' + mysqlStatementKey).filter({ visible: true }).last();
        await statement.click();
        return page.getByTestId('statement-detail-content').filter({ visible: true }).last();
    };
    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        await (await openStatement(page, open)).waitFor();
        const reader = await mysql.createConnection({ uri: readerUris.mysql, ssl: { rejectUnauthorized: false } });
        let before, afterMounted, after;
        try {
            const readCalls = async () => {
                const [rows] = await reader.query(
                    "SELECT COUNT_STAR AS calls FROM performance_schema.events_statements_summary_by_digest WHERE CONCAT(SCHEMA_NAME, ':', DIGEST) = ?",
                    [mysqlStatementKey],
                );
                assert.equal(rows.length, 1);
                return Number(rows[0].calls);
            };
            await open(consoleRoute);
            await enterConsoleStatement(page, sql);
            before = await readCalls();
            await page.getByRole('button', { name: 'Run', exact: true }).filter({ visible: true }).last().click();
            await page.getByTestId('database-result').getByText(mysqlMarker, { exact: true }).first().waitFor();
            afterMounted = await readCalls();
            report('row-15-mysql-native-count-after-mounted-query', { statementKey: mysqlStatementKey, before, afterMounted });
            after = afterMounted;
            if (afterMounted === before) {
                const [rows] = await reader.query(sql);
                assert.equal(rows[0]?.marker, mysqlMarker);
                after = await readCalls();
                report('row-15-mysql-native-count-after-text-control', { statementKey: mysqlStatementKey, before, after });
            }
            assert.equal(after, before + 1);
        } finally {
            await reader.end();
        }
        const detail = await openStatement(page, open);
        await detail.getByText('1 since your last look', { exact: true }).waitFor();
        report('row-15-mysql-last-look', { status: 'PASS', sha: config.values['loaded-sha'], statementKey: mysqlStatementKey,
            before, afterMounted, after });
    }, { restoreAccount: true });
}

async function mysqlFinding(resources, savedRoute, target) {
    const { testDir, daemonState } = resources;
    const executeAsPerson = async (id, input) => ({ ok: true,
        result: unwrap(await resources.action(id, input, { onMachine: false, change: true })) });
    const recipient = await startSessionMcpAgent({ testDir: join(testDir, 'railway-finding'),
        directory: testDir, daemonState, executeAsPerson });
    const title = 'Railway Finding ' + randomUUID();
    const marker = randomUUID();
    let failed = false;
    try {
        assert((await executeAsPerson('session.title.set', { sessionId: recipient.sessionId, title })).ok);
        await resources.browserStep(async (page, open) => {
            await openSignedPage(resources, page, open, savedRoute);
            const control = name => page.getByRole('button', { name, exact: true })
                .or(page.getByRole('tab', { name, exact: true })).or(page.getByRole('radio', { name, exact: true }))
                .filter({ visible: true }).last();
            await control('Insights').click();
            await control('Findings').click();
            await page.getByRole('radiogroup', { name: 'Evidence', exact: true })
                .getByRole('radio', { name: 'Tables', exact: true }).click();
            const finding = page.getByTestId('database-insights-findings')
                .getByRole('button', { name: 'dbw_shipments', exact: true });
            const unavailable = page.getByText('Findings could not be read', { exact: true }).filter({ visible: true });
            await finding.or(unavailable).first().waitFor();
            assert.equal(await unavailable.count(), 0, 'Mounted Workbench refused Table Findings');
            await finding.press('Enter');
            await page.getByText(/\bvisibility_restricted\b/u).filter({ visible: true }).last().waitFor();
            const more = page.getByTestId('database-finding-more').filter({ visible: true }).last();
            const direct = control('Send brief');
            await direct.or(more).first().waitFor();
            if (await more.isVisible()) {
                await more.click();
                await page.getByRole('menuitem', { name: 'Send brief', exact: true }).or(direct).filter({ visible: true }).last().click();
            } else await direct.click();
            await page.getByTestId('transcript-send-to-session-modal-body').getByText(title, { exact: true }).click();
            const pane = page.getByTestId('side-chat-window').filter({ visible: true }).last();
            await pane.getByTestId('side-chat-window-header').getByText(title, { exact: true }).waitFor();
            const root = pane.getByTestId('session-composer-input');
            const selectors = 'textarea,input,[contenteditable=true]';
            const editor = root.and(page.locator(selectors)).or(root.locator(selectors)).filter({ visible: true }).last();
            await pane.getByRole('button', { name: 'Remove Selected evidence: Table finding', exact: true }).waitFor();
            const readDraft = () => editor.evaluate(element => element.value ?? element.innerText ?? element.textContent ?? '');
            const draft = await readDraft();
            assert(draft.includes('database tables finding') && draft.includes('verification Action operands'));
            await editor.click();
            await editor.press('Control+End');
            await page.keyboard.insertText('\n\n' + marker);
            assert((await readDraft()).startsWith(draft));
            await pane.getByTestId('session-composer-send').filter({ visible: true }).last().click();
            await waitFor(async () => {
                const observed = await executeAsPerson('session.transcript.get', {
                    sessionId: recipient.sessionId, roles: ['user'], includeStructuredPayload: true, maxRawPayloadChars: 32768,
                });
                if (!observed.ok || !Array.isArray(observed.result?.items)) return false;
                const matches = observed.result.items.filter(item => item.text?.includes(marker));
                if (!matches.length) return false;
                assert.equal(matches.length, 1);
                const structured = readHappierStructuredInputV1FromMeta(matches[0].raw?.meta);
                const evidence = (structured?.composerAttachments ?? []).flatMap(attachment =>
                    readSessionInputForgeEvidenceAttachmentV1(attachment.value)?.items ?? [])
                    .filter(item => item.source.kind === 'databaseFinding');
                assert.equal(evidence.length, 1);
                const { currentDetail } = JSON.parse(evidence[0].text);
                assert.deepEqual(DatabaseTargetV1Schema.parse(currentDetail.target), DatabaseTargetV1Schema.parse(target));
                assert.equal(currentDetail.object?.relation?.name, 'dbw_shipments');
                assert.equal(currentDetail.coverage?.status, 'partial');
                assert(currentDetail.coverage.reasons.includes('visibility_restricted'));
                for (const field of ['rowsRead', 'inserted', 'updated', 'deleted']) {
                    assert.equal(currentDetail.summary?.maintenance?.[field], undefined, `Restricted counter ${field} must stay unavailable`);
                }
                assert.equal(currentDetail.verification?.read?.group, 'tables');
                assert.equal(currentDetail.verification?.read?.selection?.relation?.name, 'dbw_shipments');
                return true;
            }, { context: 'the exact Session receives one Finding and its structured verification operands', failFast: true });
        }, { managedSession: `dbw-palette-${randomUUID()}` });
        report('row-16-mysql-finding-recipient', { status: 'PASS', sha: config.values['loaded-sha'] });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try { assert((await recipient.stop()).ok); }
        catch (error) {
            if (!failed) throw error;
            console.error('Railway Finding Session cleanup failed');
        }
    }
}

if (config.values['check-config']) report('configuration-ok');
else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert(input.fixture?.services?.[engines[engine]] && input.token && input.readerUris?.[engine], 'Missing private Railway fixture input');
    await withDatabaseWorkbenchAccount(config, resources => provisionLink(resources, input, (link, mutate) =>
        journey === 'palette' || journey === 'postgres-last-look'
            ? linkedWorkbench(resources, link)
            : savedConnection(resources, link, mutate, input)),
        journey === 'mysql-finding' ? { machineSignIn: 'recovery' } : undefined);
}
