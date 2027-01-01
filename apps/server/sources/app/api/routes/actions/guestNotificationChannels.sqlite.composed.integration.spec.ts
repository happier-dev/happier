import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import type { RpcHandler } from '../../../../../../cli/src/api/rpc/types';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { prepareRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';
import type { StoredCredentials } from '../../../../../../cli/src/persistence';
import { registerExternalActionRpcHandler } from '../../../../../../cli/src/rpc/handlers/externalAction';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { restoreServerAccountForTest, installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } from '../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '../../../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '../../../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness';
import { standardCleanup } from '../../../../../../ui/sources/dev/testkit';
import { testAccountActionCustody } from '../../../../../../cli/src/rpc/handlers/externalAction.testkit';

vi.mock('socket.io-client', async importOriginal =>
    (await import('../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../../../ui/sources/modal', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

/** Somebody without a computer of their own opens "Send to" in the App for a Workflow on another person's computer. */
async function withGuestApp<T>(accessClass: 'full' | 'restricted', run: (guest: Readonly<{
    readSendTo: (input: Readonly<Record<string, unknown>>) => Promise<unknown>;
    /** The Home's answer to the same request for any choices, without the App choosing where to ask. */
    askHome: (input: Readonly<Record<string, unknown>>) => Promise<Readonly<{ status: number; body: unknown }>>;
}>) => Promise<T>): Promise<T> {
    const handlers = new Map<string, RpcHandler>();
    // Only the daemon's socket hop is substituted: the App, the Home's admission and the daemon's receiver are real.
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true, forwardRpc: async request => {
        const handler = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
        if (!handler) throw new Error('Daemon did not register the signed receiver');
        return { ok: true, result: await handler(request.callParams, { authorization: ACTION_API_SERVER_ORIGIN,
            ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
            signal: request.cancellation?.signal ?? new AbortController().signal }) };
    } });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let restoreLoader: (() => void) | undefined;
    try {
        const machine = server.machines[0]!;
        return await withConfiguredDaemonTestHome({ prefix: 'guest-send-to-', machineId: machine.id }, async () => {
            const guest = await server.createForeignAccount();
            const ownCredentials = { token: server.token, encryption: null } as const;
            const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: server.baseUrl, token: guest.token });
            await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: new Date(), operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
            } } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: server.accountId, machineId: machine.id,
                principal: { kind: 'account', accountId: guest.accountId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            await db.machineGrant.updateMany({ where: { machineId: machine.id, accountId: guest.accountId }, data: { accessClass } });
            for (const [token, id] of [[server.token, 'owner-hook'], [guest.token, 'guest-hook']] as const) {
                const saved = await fetch(server.baseUrl + NOTIFICATION_CHANNELS_ROUTE_V1, { method: 'POST',
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ expectedRevision: 'absent', sourceSettingsVersion: 0, content: { t: 'plain', v: { v: 1, channels: [
                        { v: 1, id, kind: 'webhook', enabled: true, topics: {}, signingSecretRef: null, url: `https://${id}.example.test` }] } } }) });
                expect(await saved.json()).toMatchObject({ status: 'updated' });
            }
            const createExecutor = (credentials: StoredCredentials) => createCliActionExecutorFromCredentials({
                credentials, serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl, machineId: machine.id,
                externalActionMachineInstallationId: machine.installationId, externalActionMachineRequestPrivateKey: machine.keys.secretKey,
                resolveServerFeaturesSnapshot: () => snapshot, pluginActionExecutionOwner: 'current_process',
                // The channel a plugin installed on this computer adds for everybody who works there.
                resolvePluginNotifications: () => ({ sendHostNotification: async () => { throw new Error('Nothing is sent here'); },
                    availableHostChannels: async () => [{ kind: 'plugin', value: 'acme.mail/mail', label: 'Mail' }] }) });
            const verify = (request: Omit<Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0], 'privateKey' | 'installationId' | 'serverHttpBaseUrl'>) =>
                verifyExternalActionExecutionAuthorizationCurrent({ ...request, privateKey: machine.keys.secretKey,
                    installationId: machine.installationId, serverHttpBaseUrl: server.baseUrl });
            registerExternalActionRpcHandler({ registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } }, {
                receivingCustody: testAccountActionCustody,
                machineId: machine.id, currentServerId: server.homeId, currentServerHttpBaseUrl: server.baseUrl,
                resolveAccountId: async () => server.accountId, resolveInstallationId: () => machine.installationId,
                externalActionMachineRequestPrivateKey: machine.keys.secretKey, verifyExecutionAuthorization: verify,
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials: ownCredentials, serverApiUrl: server.baseUrl }),
                executor: createExecutor(ownCredentials),
                prepareRequesterAccountContext: async request => {
                    let resolveTarget: ReturnType<typeof createDaemonExternalActionTargetResolver> | undefined;
                    const prepared = await prepareRequesterAccountActionContext({ ...request, purpose: { kind: 'external_action' },
                        machineId: machine.id, installationId: machine.installationId, installationPrivateKey: machine.keys.secretKey,
                        serverId: server.homeId, serverIdentityId: server.homeId, serverHttpBaseUrl: server.baseUrl, ownCredentials,
                        isCurrent: () => verify({ authorization: request.authorization,
                            effectActionId: request.authorization.binding.actionId, target: request.authorization.binding.target }),
                        createExecutor: context => {
                            resolveTarget = createDaemonExternalActionTargetResolver({ credentials: context.credentials,
                                serverApiUrl: server.baseUrl, resolveServerFeaturesSnapshot: () => snapshot });
                            return createExecutor(context.credentials);
                        } });
                    return prepared ? { ...prepared, resolveTarget } : null;
                } });
            await loadSyncSingletonForTests();
            restoreLoader = await installRealActionExecutorModuleLoader();
            connection = await restoreServerAccountForTest({ serverUrl: server.baseUrl, serverIdentityId: server.homeId, accountId: guest.accountId,
                credentials: { token: guest.token }, request: async (url, init) => await fetch(url, init) });
            const { sync } = await import('../../../../../../ui/sources/sync/sync');
            await sync.refreshMachines();
            const { createDefaultActionExecutor } = await import('../../../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
            const serverId = connection.home.id;
            const target = { kind: 'machine', machineId: machine.id } as const;
            return await run({
                readSendTo: async input => await createDefaultActionExecutor().execute('action.options.resolve', input, {
                    surface: 'ui', authority: 'present_user', serverId, externalActionTarget: target }),
                askHome: async input => {
                    const response = await fetch(`${server.baseUrl}/v1/actions/action.options.resolve/execution-authorization`, { method: 'POST',
                        headers: { authorization: `Bearer ${guest.token}`, 'content-type': 'application/json' },
                        body: JSON.stringify({ v: 1, machineId: machine.id, envelope: { v: 1, target, input } }) });
                    return { status: response.status, body: await response.json() };
                },
            });
        });
    } finally {
        await connection?.dispose();
        await standardCleanup();
        restoreLoader?.();
        await server.close();
    }
}

describe("'Send to' for somebody who works on another person's computer and has none of their own", () => {
    it('lists their own channels and the plugins of that computer, never its owner\'s channels', async () => {
        await withGuestApp('full', async ({ readSendTo, askHome }) => {
            for (const input of [{ actionId: 'notifications.notify_me', fieldPath: 'channels' },
                { optionsSourceId: 'notifications.channels.available' }]) {
                expect((await askHome(input)).status).toBe(200);
                const answer = await readSendTo(input);
                expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: { options: expect.arrayContaining([
                    expect.objectContaining({ value: 'guest-hook' }), expect.objectContaining({ value: 'acme.mail/mail', label: 'Mail' })]) } });
                expect(JSON.stringify(answer)).not.toContain('owner-hook');
            }
            // Every other choice on that computer stays its owner's, also beside the channels' own name.
            for (const input of [{ optionsSourceId: 'agents.backends.enabled' },
                { actionId: 'execution.run.start', fieldPath: 'backendTargetKey' },
                { optionsSourceId: 'notifications.channels.available', fieldPath: 'agent',
                    consumer: { kind: 'workflow', workflow: 'builtin:other' } }]) {
                const refused = await askHome(input);
                expect(refused.body, JSON.stringify([input, refused.body])).toMatchObject({ failureCause: { errorCode: 'custodian_only' } });
            }
        });
    }, 300_000);

    it('lists nothing there for somebody whose sign-in may not go to that computer', async () => {
        await withGuestApp('restricted', async ({ readSendTo }) => {
            expect(await readSendTo({ actionId: 'notifications.notify_me', fieldPath: 'channels' }))
                .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
        });
    }, 300_000);
});

it('admits the encrypted Full guest finding replacement from the App', async () => {
    const { randomUUID } = await import('node:crypto');
    const { LOCAL_SERVICE_START_ACTION_ID_V1, LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
    const { encodeBase64, decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { installationXWingPublicKeyFixture } = await import('../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
    const { encryptWithDataKey, decryptWithDataKey } = await import('../../../../../../cli/src/api/encryption');
    const { startWorkflowSharedMachineServer } = await import('@/testkit/workflowSharedMachineServer.testkit');
    const server = await startWorkflowSharedMachineServer({ encryptedGuest: true, splitEncryptedOwners: {
        readInstallationXWingPublicKey: async keys => installationXWingPublicKeyFixture(keys.publicKey),
        encodeMachine: (key, value) => encodeBase64(encryptWithDataKey(value, key)),
        decodeMachine: (key, value) => decryptWithDataKey(decodeBase64(value), key),
    } });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const { guest } = server;
        const { id: machineId, accountId: custodianAccountId, installationId } = server.machines[0]!;
        await db.machineGrant.updateMany({ where: { machineId, accountId: guest.accountId }, data: { accessClass: 'full' } });
        const { publicKey, machineKey, contentRoot } = guest.encryption!;
        let startStatus: number | undefined;
        let admission: unknown;
        await loadSyncSingletonForTests();
        connection = await restoreServerAccountForTest({ serverUrl: server.baseUrl, serverIdentityId: server.homeId, accountId: guest.accountId,
            credentials: { token: guest.token, encryption: { publicKey: encodeBase64(publicKey), machineKey: encodeBase64(machineKey), contentRoot: encodeBase64(contentRoot) } },
            request: async (url, init) => {
                const response = await fetch(url, init);
                if (String(url).endsWith('/' + LOCAL_SERVICE_START_ACTION_ID_V1 + '/execution-authorization')) startStatus = response.status;
                if (String(url).endsWith('/' + actionId + '/execution-authorization')) {
                    const { binding, code, error, failureCause } = await response.clone().json();
                    admission = response.ok ? { accountId: binding.accountId, custodianAccountId: binding.custodianAccountId,
                        installationId: binding.installationId, actionId: binding.actionId, mode: binding.accountEncryptionMode } : { status: response.status, code: code ?? error, cause: failureCause?.errorCode, phase: failureCause?.phase };
                }
                return response;
            } });
        const { captureLazyActionAccountContext } = await import('../../../../../../ui/sources/sync/ops/actions/actionAccountContext');
        const { executeOriginalAccountMachineAction } = await import('../../../../../../ui/sources/sync/api/externalActionAccountTransport');
        const account = await captureLazyActionAccountContext(connection.home.id);
        try {
            // Start and the later trigger save reach the same Home. Only admission is under test here.
            const start = await executeOriginalAccountMachineAction({ account, actionId: LOCAL_SERVICE_START_ACTION_ID_V1,
                requestId: randomUUID(), machineId, input: { machineId, targetId: 'project-service:web',
                    workspace: { serverId: server.homeId, machineId, workspaceId: 'project', rootPath: '/project' },
                    declaration: { workspaceRefId: 'project', selection: { kind: 'manifest', name: 'web' } } } });
            expect(startStatus, start.ok ? undefined : start.errorCode).toBe(200);
            const result = await executeOriginalAccountMachineAction({ account, actionId, requestId: randomUUID(), machineId,
                input: { machineId, managedServiceId: 'running-service' }, foreignTargetOnly: true,
                serviceDatabaseFinding: { publicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot)), triggers: [] } });
            expect(admission, result && !result.ok ? result.errorCode : undefined).toEqual({ accountId: guest.accountId,
                custodianAccountId, installationId, actionId, mode: 'e2ee' });
        } finally { account.dispose(); }
    } finally {
        await connection?.dispose();
        await standardCleanup();
        await server.close();
    }
}, 300_000);
