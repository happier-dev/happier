/**
 * Exact Railway Last look and MySQL connection trust from a signed disposable Link.
 * Supply the shared harness bed flags and private fixture JSON on stdin.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
    DATABASE_TARGETS_FORGET_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema } from '@happier-dev/plugin-sdk/database';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';

import { waitFor } from '../timing.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';

const config = databaseWorkbenchConfiguration({ engine: { type: 'string' }, journey: { type: 'string', default: 'postgres-last-look' } });
const { engine, journey } = config.values;
const engines = { postgresql: 'postgres', mysql: 'mysql' };
assert((engine === 'postgresql' && journey === 'postgres-last-look')
    || (engine === 'mysql' && ['mysql-last-look', 'mysql-trust-notice'].includes(journey)),
    'Choose a supported journey for the selected Railway engine');
const report = (stage, detail = {}) => console.log(JSON.stringify({ engine, stage, ...detail }));
const unwrap = value => value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
const pluginId = 'happier.deploy.railway-data';
const service = { pluginId: 'happier.machine.railway', localId: 'railway-account' };
const mysqlMarker = 'dbw-railway-1218-mysql';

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
        if (journey === 'postgres-last-look') {
            const { secrets } = unwrap(await resources.action('secrets.list', {}, { onMachine: false }));
            const selected = secrets.find(item => item.secretRef === secretRef);
            assert(selected?.resourceRevision ?? selected?.updatedAt, 'Expected the signed revision of the exact scoped reader');
            const current = unwrap(await resources.action('deployments.environments.get', address)).environment;
            await mutate('deployments.bindings.set', { ...address, expectedRevision: current.revision, remove: [],
                set: [{ purpose: 'dataRole', targetLinkId, role: 'readOnlyPassword',
                    source: { kind: 'secret', ref: secretRef, resourceRevision: selected.resourceRevision ?? selected.updatedAt } }] });
        }
        const scope = {
            kind: 'environment', environment: { ...address, projectSourceId: source.id },
            selection: { kind: 'managed_link', targetLinkId },
        };
        const catalogue = unwrap(await resources.action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope }));
        const matches = catalogue.targets.filter(item => item.target.targetLinkId === targetLinkId);
        assert.equal(matches.length, 1, 'Expected exactly one signed database target for the retained Link');
        const [descriptor] = matches;
        assert.equal(descriptor.target.kind, 'managed_deployment');
        report('signed-exact-link', { scope: scope.kind });
        await exercise({ descriptor, secretRef, environmentId, recordSavedConnection: target => { owned.connection = target; } }, mutate);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        async function retirePlacement() {
            if (owned.environmentId) {
                const address = { serverId: homeId, environmentId: owned.environmentId };
                const read = async () => unwrap(await resources.action('deployments.environments.get', address));
                let current = await read();
                assert.equal(current.environment.owner.accountId, accountId);
                const link = current.targetLinks.map(row => row.targetLink ?? row)
                    .find(row => row.id === owned.linkId && !row.deletedAtMs);
                if (link) {
                    await mutate('deployments.targets.unlink', { ...address, expectedRevision: current.environment.revision,
                        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(), detachKeepRunning: true });
                    current = await read();
                }
                await mutate('deployments.environments.delete', { ...address, expectedRevision: current.environment.revision,
                    requestKey: randomUUID(), detachKeepRunning: true }, false);
            }
            if (owned.sourceId) {
                const scope = { serverId: homeId, sourceId: owned.sourceId };
                const current = unwrap(await resources.action('projects.sources.read', scope, { onMachine: false })).source;
                assert.equal(current.owner.accountId, accountId);
                await mutate('projects.sources.delete', { ...scope, expectedRevision: current.revision }, false);
            }
        }
        let retirementFailed = false;
        try {
            if (owned.connection) {
                assert.equal(owned.connection.ownerAccountId, accountId);
                assert.equal((await mutate(DATABASE_TARGETS_FORGET_ACTION_ID_V1, { target: owned.connection })).ok, true);
                report('saved-connection-retired');
            }
        } catch { retirementFailed = true; }
        try { await retirePlacement(); }
        catch { retirementFailed = true; }
        try {
            if (credentialRef) {
                await databaseWorkbenchConnectedAccount(resources, service, { operation: 'revoke', connection: credentialRef });
                report('provider-reference-retired');
            }
        } catch { retirementFailed = true; }
        if (retirementFailed) {
            console.error('Disposable Railway Connection, Link, Environment, Project or provider reference retirement incomplete');
            if (!failed) throw new Error('Disposable Railway fixture retirement failed');
        }
    }
}

async function postgresLastLook(resources, { descriptor, environmentId }) {
    const { targetLinkId } = descriptor.target;
    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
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
    if (journey === 'mysql-last-look') {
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
    if (journey === 'mysql-trust-notice') {
        await mysqlTrustNotice(resources, savedRoute);
        return;
    }
    await mysqlLastLook(resources, { savedRoute, consoleRoute }, input);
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

if (config.values['check-config']) report('configuration-ok');
else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert(input.fixture?.services?.[engines[engine]] && input.token && input.readerUris?.[engine], 'Missing private Railway fixture input');
    await withDatabaseWorkbenchAccount(config, resources => provisionLink(resources, input,
        (link, mutate) => journey === 'postgres-last-look'
            ? postgresLastLook(resources, link)
            : savedConnection(resources, link, mutate, input)));
}
