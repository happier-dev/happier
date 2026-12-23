/**
 * Combined History on either retained Railway reader. Pass --engine=postgresql
 * or --engine=mysql and --fixture-file with the private fixture envelope:
 * { fixture, token, readerUris }. Use the DBW seat flags documented by
 * databaseWorkbench.history.browserCli.mjs. The connected-account token and
 * selected reader URI go to the disposable Account over stdin.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';
import { assertHistoryMarker, replayWorkbenchHistory } from './databaseWorkbenchHistoryReplay.ts';

const config = databaseWorkbenchConfiguration({ engine: { type: 'string' }, 'fixture-file': { type: 'string' } });
const { engine, 'fixture-file': path } = config.values;
assert(engine === 'postgresql' || engine === 'mysql');
assert(path);
const credentialService = { pluginId: 'happier.machine.railway', localId: 'railway-account' };
const deploymentPlugin = 'happier.deploy.railway-data';
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;

async function replay(resources, input) {
    const { fixture, token, readerUris } = input;
    const { home, homeId: serverId, accountId, signed, reviewed, cli, browserStep } = resources;
    const { machineId } = signed;
    const isPostgres = engine === 'postgresql';
    const serviceId = fixture.services[isPostgres ? 'postgres' : 'mysql'].serviceId;
    assert([fixture.workspaceId, fixture.projectId, fixture.environmentId, serviceId, token, readerUris[engine]]
        .every(value => typeof value === 'string' && value.trim()), 'Supply the retained Railway service and scoped reader');
    const label = 'DBW Railway History ' + randomUUID();
    const secretName = label + ' read login';
    const primarySql = 'SELECT marker FROM dbw_shipments WHERE id = 1';
    const draftSql = 'SELECT marker FROM dbw_shipments WHERE id = 2';
    const primary = isPostgres ? 'dbw-qf-railway-1218-captured' : 'dbw-railway-1218-mysql';
    const adjacent = isPostgres ? 'dbw-railway-1218-postgres-control' : 'dbw-railway-1218-mysql-control';
    const action = (id, args, change = false) => reviewed(id, resources.action(id, args, { change }).then(unwrap),
        requested => Object.entries(args).every(([key, value]) => isDeepStrictEqual(
            JSON.parse(JSON.stringify(requested?.[key] ?? null)), value)));
    const { connection: ref } = await databaseWorkbenchConnectedAccount(resources, credentialService, { operation: 'connect', token });
    assert.deepEqual(ref.service, credentialService);
    let failed = false;
    let environmentId;
    let sourceId;
    let linkId;
    const address = () => ({ serverId, environmentId });
    const currentEnvironment = async () => {
        const { environment } = await action('deployments.environments.get', address());
        assert.equal(environment.createdByAccountId, accountId);
        assert.equal(environment.projectSourceId, sourceId);
        return environment;
    };
    try {
        const namespace = 'hapier-qa/dbw-p3-companion-1127';
        const { source } = await action('projects.sources.create', { serverId, name: label, requestKey: randomUUID(),
            defaultRef: 'main', owner: { kind: 'account', accountId }, repository: { protocol: 'https',
                provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: namespace, cloneUrl: `https://github.com/${namespace}.git` } } }, true);
        sourceId = source.id;
        ({ environmentId } = await action('deployments.environments.create', { serverId, name: label, projectSourceId: sourceId,
            requestKey: randomUUID(), definition: { from: 'repository', ref: 'main' }, retainPreviousDeployments: 1,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId }, true));
        const { revision: expectedRevision } = await currentEnvironment();
        const localId = `${engine}-link`;
        const credentialPrincipal = { kind: 'account', accountId,
            purpose: { consumer: { pluginId: deploymentPlugin, localId }, purpose: 'cloud-api' }, target: { kind: 'account', account: ref } };
        const providerEnvironment = { kind: 'native', selection: { projectId: fixture.projectId, environmentId: fixture.environmentId } };
        const publicLink = await action(`${deploymentPlugin}/actions/${localId}`, { ...address(), v: 1, expectedRevision,
            workspaceId: fixture.workspaceId, providerAccountId: fixture.projectId, railwayEnvironmentId: fixture.environmentId,
            providerEnvironment, credentialRef: ref, credentialPrincipal, serviceId }, true);
        assert.equal(publicLink.providerIdentity.providerResourceId, serviceId);
        assert.equal(publicLink.providerIdentity.providerEnvironment, fixture.environmentId);
        assert.equal(publicLink.providerIdentity.providerAccountId, fixture.projectId);
        ({ targetLinkId: linkId } = await action('deployments.targets.link', { ...address(), expectedRevision, requestKey: randomUUID(),
            targetId: engine, targetKind: `railway-${engine}`, role: 'data', machines: [], title: publicLink.serviceName,
            source: { kind: 'plugin', contribution: { pluginId: deploymentPlugin, localId: engine } }, provider: {
                providerIdentity: publicLink.providerIdentity, providerEnvironment: publicLink.providerEnvironment, credentialPrincipal,
                preparedNative: { projectName: publicLink.serviceName }, data: { engine: publicLink.engine, providerConsole: publicLink.providerConsole },
            } }, true));
        const { targets } = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'environment',
            environment: { ...address(), projectSourceId: sourceId }, selection: { kind: 'managed_link', targetLinkId: linkId } } });
        const [{ target }] = targets.filter(row => row.target.targetLinkId === linkId);
        assert.equal(target.kind, 'managed_deployment');
        const readiness = await resources.invokeAction(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target });
        assert.equal(readiness.error?.code ?? readiness.data?.errorCode ?? readiness.data?.code, 'read_role_setup_required');
        await reviewed('secrets.create', cli('save the scoped Railway reader', ['actions', 'invoke', 'secrets.create',
            '--server-id', signed.serverId, '--name', secretName, '--yes'], readerUris[engine]).then(unwrap), args => args?.name === secretName);

        await browserStep(async (page, open) => {
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open('/deployments/' + encodeURIComponent(sourceId), { deploymentEnvironment: environmentId, deploymentService: linkId }),
            ]);
            assert.equal((await profile.json()).id, accountId);
            await page.getByTestId('project-deployments.database.query').click();
            await button('Use existing read-only login').click();
            await page.getByText(secretName, { exact: true }).filter({ visible: true }).last().click();
            await button('Use this login').click();
            const confirm = page.getByTestId('actions.confirmation-review.decision-approve')
                .or(page.getByTestId('app-shell-confirmation-confirm')).filter({ visible: true }).last();
            const editor = page.locator('.monaco-editor, .cm-editor').filter({ visible: true }).last();
            await button('Console').or(confirm).or(editor).first().waitFor();
            if (await confirm.isVisible()) await confirm.press('Enter');
            await replayWorkbenchHistory(page, { primary, adjacent, primarySql, draftSql });
        });
        for (const [sql, marker] of [[primarySql, primary], [draftSql, adjacent]]) {
            assertHistoryMarker(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, { operation: 'statement.run', mode: 'read',
                target, statement: { sql, parameters: [] } }), marker);
        }
        console.log('PASS Railway %s scoped native reads and combined History', engine);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        let cleanupFailed = false;
        try {
            if (environmentId) {
                let selected = await currentEnvironment();
                if (linkId) {
                    const { targetLinks } = await action('deployments.environments.get', address());
                    const link = targetLinks.map(row => row.targetLink ?? row).find(row => row.id === linkId && !row.deletedAtMs);
                    if (link) await action('deployments.targets.unlink', { ...address(), expectedRevision: selected.revision,
                        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(), detachKeepRunning: true }, true);
                    selected = await currentEnvironment();
                }
                await action('deployments.environments.delete', { ...address(), expectedRevision: selected.revision,
                    requestKey: randomUUID(), detachKeepRunning: true }, true);
            }
            if (sourceId) {
                const scope = { serverId, sourceId };
                const { source } = await action('projects.sources.read', scope);
                assert.equal(source.owner.accountId, accountId);
                await action('projects.sources.delete', { ...scope, expectedRevision: source.revision }, true);
            }
        } catch { cleanupFailed = true; }
        try { await databaseWorkbenchConnectedAccount(resources, credentialService, { operation: 'revoke', connection: ref }); }
        catch { cleanupFailed = true; }
        if (cleanupFailed) {
            console.error('Railway fixture retirement incomplete on the disposable Account');
            if (!failed) process.exitCode = 1;
        }
    }
}

if (config.values['check-config']) console.log('Railway History configuration valid for %s', engine);
else await withDatabaseWorkbenchAccount(config, async resources => replay(resources, JSON.parse(await readFile(path, 'utf8'))));
