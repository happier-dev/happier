/** Run on a matched DBW bed using an owned managed-Neon fixture. The private
 * input file supplies its organization, project, branch, Token, and
 * the direct connection URL of a preseeded read-only login (readOnlyUrl) and two exact fixture rows. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SocketRpcContinuationDeliveryV1Schema } from '@happier-dev/protocol/socketRpc';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCreateV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/rpc/socketTransport';

import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

const config = databaseWorkbenchConfiguration({ 'fixture-file': { type: 'string' } });
const service = { pluginId: 'happier.deploy.neon', localId: 'neon' };
const secretName = 'DBW perf existing Neon read login';
const markers = ['dbw-perf-managed-neon-first', 'dbw-perf-managed-neon-second'];
const statements = [1, 2].map(key => 'SELECT label FROM public.dbw_perf_managed_rows WHERE id = ' + key);
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
const visible = locator => locator.filter({ visible: true }).last();

async function witnessReconnectedFollow(page, home, machineId) {
    const events = new EventEmitter();
    let closeAcknowledged;
    const method = machineId + ':' + RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW;
    let interrupted;
    let opens = 0;
    const packet = message => {
        if (typeof message !== 'string') return [];
        const body = /^42\d*(\[.*\])$/u.exec(message)?.[1];
        if (!body) return [];
        try { return JSON.parse(body); } catch { return []; }
    };
    await page.routeWebSocket(url => url.host === new URL(home).host, browserSocket => {
        const server = browserSocket.connectToServer();
        const follows = new Set();
        const pending = new Map();
        browserSocket.onMessage(message => {
            const [event, request] = packet(message);
            if (event === SOCKET_RPC_EVENTS.CALL && request?.method === method && typeof request.requestId === 'string') {
                follows.add(request.requestId);
                opens++;
            }
            server.send(message);
            if (event === SOCKET_RPC_EVENTS.CONTINUATION && request?.reply === true && pending.get(request.callId) === request.requestId) {
                pending.delete(request.callId);
                closeAcknowledged ??= () => {
                    interrupted = request.requestId;
                    return browserSocket.close({ code: 1011 });
                };
                events.emit('acknowledged');
            }
        });
        server.onMessage(message => {
            browserSocket.send(message);
            const [event, response] = packet(message);
            if (event !== SOCKET_RPC_EVENTS.CONTINUATION || !follows.has(response?.requestId)) return;
            const delivery = SocketRpcContinuationDeliveryV1Schema.safeParse(response);
            if (!delivery.success || !('callId' in delivery.data) || delivery.data.reply) return;
            if (interrupted && response.requestId !== interrupted) events.emit('reconnected');
            else pending.set(delivery.data.callId, response.requestId);
        });
    });
    return async () => {
        if (!closeAcknowledged) await once(events, 'acknowledged', { signal: AbortSignal.timeout(95_000) });
        const reconnected = once(events, 'reconnected', { signal: AbortSignal.timeout(95_000) });
        await closeAcknowledged();
        await reconnected;
        assert.equal(opens, 2);
    };
}

async function replay(resources, managed) {
    const { accountId, homeId: serverId, home, signed, action, reviewed, browserStep } = resources;
    const act = (id, input, change = true) => reviewed(id,
        action(id, input, { onMachine: findActionSpec(id)?.executionPlacement !== 'account', change }).then(unwrap),
        args => Object.entries(input).every(([key, value]) => isDeepStrictEqual(args?.[key], value)));
    const name = 'DBW Neon reconnect ' + randomUUID();
    let connection;
    let sourceId;
    let environmentId;
    let linkId;
    let failed = false;
    try {
        ({ connection } = await databaseWorkbenchConnectedAccount(resources, service, {
            operation: 'connect', configuration: { organizationId: managed.organizationId }, token: managed.token,
        }));
        const { source } = await act('projects.sources.create', {
            serverId, name, requestKey: randomUUID(), owner: { kind: 'account', accountId }, defaultRef: 'main',
            repository: { protocol: 'https', provider: { id: 'happier.scm.forge.github/github', kind: 'github',
                displayName: 'GitHub', baseUrl: 'https://github.com' }, repository: {
                nameWithOwner: 'hapier-qa/dbw-p3-companion-1127', cloneUrl: 'https://github.com/hapier-qa/dbw-p3-companion-1127.git',
            } },
        });
        sourceId = source.id;
        const preview = await act('deployments.environments.create', {
            serverId, projectSourceId: sourceId, name, requestKey: randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: signed.machineId,
            retainPreviousDeployments: 1, definition: { from: 'repository', ref: 'main' }, mode: 'preview',
        });
        assert.equal(preview.kind, 'preview');
        ({ environmentId } = await act('deployments.environments.create',
            DeploymentEnvironmentCreateInputV1Schema.parse(preview.input)));
        const address = { serverId, environmentId };
        const detail = () => act('deployments.environments.get', address, false);
        const initial = await detail();
        const consumer = { pluginId: service.pluginId, localId: 'projects-link' };
        const credentialPrincipal = { kind: 'account', accountId,
            purpose: { consumer, purpose: 'deploy-manage' }, target: { kind: 'account', account: connection } };
        const prepared = await act(service.pluginId + '/actions/projects-link', {
            ...address, v: 1, expectedRevision: initial.environment.revision, projectId: managed.projectId, branchId: managed.branchId,
            providerAccountId: managed.organizationId, providerEnvironment: { kind: 'native', selection: { branchId: managed.branchId } },
            credentialRef: connection, credentialPrincipal,
        });
        assert(prepared.ready && prepared.providerIdentity.providerResourceId === managed.projectId);
        ({ targetLinkId: linkId } = await act('deployments.targets.link', { ...address, expectedRevision: initial.environment.revision,
            requestKey: randomUUID(), role: 'data', machines: [], targetId: 'neon-database', targetKind: 'neon',
            source: { kind: 'plugin', contribution: { pluginId: service.pluginId, localId: 'database' } },
            provider: { credentialPrincipal, providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
                data: { engine: prepared.engine, providerConsole: prepared.providerConsole, version: managed.version } },
        }));
        const { targets } = await act(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'environment',
            environment: { ...address, projectSourceId: sourceId }, selection: { kind: 'managed_link', targetLinkId: linkId } } }, false);
        const exact = targets.map(row => row.target).filter(target => target.kind === 'managed_deployment'
            && target.targetLinkId === linkId && target.platformProjectId === managed.projectId && target.branchId === managed.branchId
            && target.database === 'neondb');
        assert.equal(exact.length, 1);
        const [target] = exact;
        await browserStep(async (page, open) => {
            const id = key => visible(page.getByTestId(key));
            const button = name => visible(page.getByRole('button', { name, exact: true }));
            const profile = page.waitForResponse(response => response.ok()
                && new URL(response.url()).origin === home && new URL(response.url()).pathname === '/v1/account/profile');
            assert((await open('/settings/connected-services/secrets'))?.ok());
            assert.equal((await (await profile).json()).id, accountId);
            await id('saved-secret-add').or(id('saved-secret:pick-add')).last().click();
            await id('saved-secret-create-name').fill(secretName);
            await fillSecretField(id('saved-secret-create-value'), managed.readOnlyUrl, 'the saved read login');
            await id('saved-secret-create-submit').click();
            const approval = id('saved-secret-create-approval.open');
            const saved = visible(page.getByText(secretName, { exact: true }));
            await approval.or(saved).first().waitFor();
            if (await approval.isVisible()) {
                await approval.click();
                await id('approvals.approve').click();
            }
            await saved.waitFor();
            const { secrets } = await act('secrets.list', {}, false);
            const admitted = secrets.filter(secret => secret.name === secretName);
            assert.equal(admitted.length, 1);
            const [secret] = admitted;
            const before = (await detail()).environment;
            await act('deployments.bindings.set', { ...address, expectedRevision: before.revision, remove: [],
                set: [{ purpose: 'dataRole', targetLinkId: linkId, role: 'readOnlyPassword',
                    source: { kind: 'secret', ref: secret.secretRef, resourceRevision: secret.resourceRevision ?? secret.updatedAt } }] });
            assert((await detail()).environment.revision > before.revision);

            const openConsole = async () => {
                assert((await open('/deployments/' + encodeURIComponent(sourceId), {
                    deploymentEnvironment: environmentId, deploymentService: linkId,
                }))?.ok());
                await id('project-deployments.database').getByTestId('project-deployments.database.query').click();
                const editor = visible(page.locator('.monaco-editor'));
                const consoleTab = button('Console');
                await editor.or(consoleTab).first().waitFor();
                if (!(await editor.isVisible())) await consoleTab.click();
            };
            const query = async index => {
                await focusMonacoEditor(page.locator('body'));
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.insertText(statements[index]);
                await button('Run').click();
                await id('database-result').getByText(markers[index], { exact: true }).waitFor();
            };
            await openConsole();
            await query(0);
            const reconnect = await witnessReconnectedFollow(page, home, signed.machineId);
            await openConsole();
            await reconnect();
            await query(1);
        });
        const observed = DatabaseOperationResultV1Schema.parse(await act(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', target, mode: 'read', statement: { sql: statements[1], parameters: [] },
        }));
        assert(observed.ok && observed.operation === 'statement.run');
        const cell = observed.results[0]?.rows[0]?.cells[0];
        assert.equal(cell?.type, 'text');
        assert.equal(cell?.value, markers[1]);
        console.log('Neon mounted bound reader reconnect and signed distinct native row passed');
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        const failures = [];
        const retire = async (label, effect) => {
            try { await effect(); } catch { failures.push(label); }
        };
        if (environmentId) await retire('Environment', async () => {
            const address = { serverId, environmentId };
            let current = await act('deployments.environments.get', address, false);
            assert.equal(current.environment.projectSourceId, sourceId);
            assert.equal(current.environment.owner.accountId, accountId);
            assert.equal(current.environment.controllerMachineId, signed.machineId);
            if (linkId) {
                const link = current.targetLinks.map(row => row.targetLink ?? row).find(row => row.id === linkId && row.deletedAtMs == null);
                assert(link);
                await act('deployments.targets.unlink', { ...address, targetLinkId: linkId,
                    expectedRevision: current.environment.revision, requestKey: randomUUID(),
                    expectedTargetLinkRevision: link.revision, detachKeepRunning: true });
                current = await act('deployments.environments.get', address, false);
                assert(current.targetLinks.map(row => row.targetLink ?? row).every(row => row.id !== linkId || row.deletedAtMs != null));
            }
            await act('deployments.environments.delete', { ...address, expectedRevision: current.environment.revision,
                requestKey: randomUUID(), detachKeepRunning: true });
            const { items } = await act('deployments.environments.list', { serverId, projectSourceId: sourceId }, false);
            assert(!items.some(row => (row.environment ?? row).id === environmentId));
        });
        if (sourceId) await retire('Project Source', async () => {
            const read = () => act('projects.sources.list', { serverId }, false);
            const exact = row => (row.source ?? row).id === sourceId && (row.source ?? row).name === name;
            const source = (await read()).sources.find(exact);
            assert(source);
            await act('projects.sources.delete', { serverId, sourceId, expectedRevision: (source.source ?? source).revision });
            assert(!(await read()).sources.some(exact));
        });
        if (connection) await retire('provider Account', () =>
            databaseWorkbenchConnectedAccount(resources, service, { operation: 'revoke', connection }));
        if (failures.length) {
            console.error('Owned Neon fixture retirement failed for ' + failures.join(', '));
            if (!failed) process.exitCode = 1;
        }
    }
}

assert(isAbsolute(config.values['fixture-file'] ?? ''), 'Pass the private Neon fixture file');
if (config.values['check-config']) console.log(JSON.stringify({ journey: 'managed-neon-reconnect', configuration: 'ok' }));
else {
    const values = JSON.parse(await readFile(config.values['fixture-file'], 'utf8'));
    for (const key of ['organizationId', 'projectId', 'branchId', 'token', 'readOnlyUrl', 'version']) {
        assert(typeof values[key] === 'string' && values[key].length, 'Missing owned Neon fixture field ' + key);
    }
    await withDatabaseWorkbenchAccount(config, fixture => replay(fixture, values));
}
