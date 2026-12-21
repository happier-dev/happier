/**
 * Signed Railway Link to the exact restricted PostgreSQL Last look.
 * Supply the shared harness bed flags and private fixture JSON on stdin.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';

const config = databaseWorkbenchConfiguration({ engine: { type: 'string' }, journey: { type: 'string', default: 'postgres-last-look' } });
const { engine, journey } = config.values;
assert.equal(engine, 'postgresql');
assert.equal(journey, 'postgres-last-look');
const report = (stage, detail = {}) => console.log(JSON.stringify({ engine, stage, ...detail }));
const unwrap = value => value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
const pluginId = 'happier.deploy.railway-data';
const service = { pluginId: 'happier.machine.railway', localId: 'railway-account' };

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
        const { serviceId } = fixture.services.postgres;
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
        const { secrets } = unwrap(await resources.action('secrets.list', {}, { onMachine: false }));
        const selected = secrets.find(item => item.secretRef === secretRef);
        assert(selected?.resourceRevision ?? selected?.updatedAt, 'Expected the signed revision of the exact scoped reader');
        const current = unwrap(await resources.action('deployments.environments.get', address)).environment;
        await mutate('deployments.bindings.set', { ...address, expectedRevision: current.revision, remove: [],
            set: [{ purpose: 'dataRole', targetLinkId, role: 'readOnlyPassword',
                source: { kind: 'secret', ref: secretRef, resourceRevision: selected.resourceRevision ?? selected.updatedAt } }] });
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
        await exercise({ descriptor, environmentId });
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
        try { await retirePlacement(); }
        catch { retirementFailed = true; }
        try {
            if (credentialRef) {
                await databaseWorkbenchConnectedAccount(resources, service, { operation: 'revoke', connection: credentialRef });
                report('provider-reference-retired');
            }
        } catch { retirementFailed = true; }
        if (retirementFailed) {
            console.error('Disposable Railway Link, Environment, Project or provider reference retirement incomplete');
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

if (config.values['check-config']) report('configuration-ok');
else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert(input.fixture?.services?.postgres && input.token && input.readerUris?.postgresql, 'Missing private Railway fixture input');
    await withDatabaseWorkbenchAccount(config, resources => provisionLink(resources, input,
        link => postgresLastLook(resources, link)));
}
