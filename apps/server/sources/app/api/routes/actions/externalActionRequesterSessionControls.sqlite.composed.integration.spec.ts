import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readSessionUsageLimitRecoveryFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '../../../../../../cli/src/persistence';
import { registerMachineSessionGoalRpcHandlers } from '../../../../../../cli/src/api/machine/rpcHandlers.sessionGoals';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import type { RpcHandler } from '../../../../../../cli/src/api/rpc/types';
import { registerExternalActionRpcHandler } from '../../../../../../cli/src/rpc/handlers/externalAction';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonSessionMutationCustody } from '../../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { prepareRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import type { RequesterSessionRuntimeContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveSessionTransportContext } from '../../../../../../cli/src/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '../../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';

it('runs signed stopped-Session controls as the Session owner through the installed daemon', async () => {
    vi.stubEnv('HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED', '1');
    const handlers = new Map<string, RpcHandler>();
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true,
        forwardRpc: async request => {
            const handler = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
            if (!handler) throw new Error('Daemon did not register the signed receiver');
            return { ok: true, result: await handler(request.callParams, { authorization: ACTION_API_SERVER_ORIGIN,
                ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
                signal: request.cancellation?.signal ?? new AbortController().signal }) };
        } });
    try {
        const machine = server.machines[0]!;
        await withConfiguredDaemonTestHome({ prefix: 'stopped-requester-controls-', machineId: machine.id }, async () => {
            const guest = await server.createForeignAccount();
            const stranger = await server.createForeignAccount();
            const ownCredentials = { token: server.token, encryption: null } as const;
            const guestCredentials = { token: guest.token, encryption: null } as const;
            const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: server.baseUrl, token: guest.token });
            await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: new Date(), operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
            } } });
            for (const person of [guest, stranger]) {
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: server.accountId,
                    machineId: machine.id, principal: { kind: 'account', accountId: person.accountId }, level: 'view' })))
                    .toMatchObject({ kind: 'saved' });
            }
            const waiting = { v: 1, status: 'waiting', issueFingerprint: 'stopped-account-limit', armedAtMs: 100,
                resetAtMs: null, nextCheckAtMs: null, attemptCount: 0, maxAttempts: 5, lastProbeError: null,
                selectedAuth: { kind: 'native' }, resumePromptMode: 'off' };
            const stored = buildSessionMetadataEnvelopeFields({ credentials: guestCredentials, accountEncryptionMode: 'plain',
                storedContentMode: 'plain', writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                // This stopped Session uses the Happier Goal store and requires no provider runtime.
                metadata: { machineId: machine.id, path: '/workspace', sessionUsageLimitRecoveryV1: waiting }, agentState: null });
            const session = await db.session.create({ data: { accountId: guest.accountId, tag: randomUUID(), active: false,
                encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: stored.sharedMetadata.ciphertext,
                ownerMetadata: JSON.stringify(stored.ownerMetadata) } });
            await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
                homeId: server.homeId, accountId: guest.accountId, sessionId: session.id,
                machineId: machine.id, installationId: machine.installationId } } });
            await db.accessKey.create({ data: { accountId: guest.accountId, sessionId: session.id, machineId: machine.id, data: 'opaque-session-key' } });
            const store = createDaemonSessionMutationCustody({ credentials: guestCredentials });
            // The Session has already stopped. Lend its retained runtime Account as the lifecycle owner would.
            const sessionAccount = {
                bootstrap: { credentials: guestCredentials, serverHttpBaseUrl: server.baseUrl, allowNativeAccountCredentials: false,
                    isCurrent: async () => true },
                daemonSessionMutationCustody: store,
                readAccountSettingsSnapshot: () => ({ settings: {} }),
            } as unknown as RequesterSessionRuntimeContext;
            const registrar = { registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } };
            registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: registrar,
                deps: { currentMachineId: machine.id, readStoredCredentials: async () => ownCredentials,
                    isUsageLimitRecoveryEnabled: () => true,
                    withSessionAccountContext: (sessionId, operation) => operation(sessionId === session.id ? sessionAccount : null) } });
            const createExecutor = (credentials: StoredCredentials) => createCliActionExecutorFromCredentials({
                credentials, serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl,
                machineId: machine.id, externalActionMachineInstallationId: machine.installationId,
                externalActionMachineRequestPrivateKey: machine.keys.secretKey, resolveServerFeaturesSnapshot: () => snapshot,
                machineActionDirectTargetTransport: { machineId: machine.id, invoke: async (method, input, options) => {
                    const handler = handlers.get(method);
                    if (!handler) throw new Error('No registered native control ' + method);
                    return await handler(input, { ...options?.rpcContext, localActionContext: options?.localActionContext,
                        signal: options?.signal ?? new AbortController().signal });
                } },
            });
            const verify = (request: Omit<Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0], 'privateKey' | 'installationId' | 'serverHttpBaseUrl'>) =>
                verifyExternalActionExecutionAuthorizationCurrent({ ...request, privateKey: machine.keys.secretKey,
                    installationId: machine.installationId, serverHttpBaseUrl: server.baseUrl });
            const installedResolver = createDaemonExternalActionTargetResolver({ credentials: ownCredentials, serverApiUrl: server.baseUrl });
            registerExternalActionRpcHandler(registrar, { machineId: machine.id, currentServerId: server.homeId,
                currentServerHttpBaseUrl: server.baseUrl, resolveAccountId: async () => server.accountId,
                resolveInstallationId: () => machine.installationId, externalActionMachineRequestPrivateKey: machine.keys.secretKey,
                verifyExecutionAuthorization: verify, resolveTarget: installedResolver, executor: createExecutor(ownCredentials),
                prepareRequesterAccountContext: async request => {
                    let resolveTarget: ReturnType<typeof createDaemonExternalActionTargetResolver> | undefined;
                    const prepared = await prepareRequesterAccountActionContext({ ...request, purpose: { kind: 'external_action' },
                        machineId: machine.id, installationId: machine.installationId, installationPrivateKey: machine.keys.secretKey,
                        serverId: server.homeId, serverIdentityId: server.homeId, serverHttpBaseUrl: server.baseUrl,
                        ownCredentials, isCurrent: () => verify({ authorization: request.authorization,
                            effectActionId: request.authorization.binding.actionId, target: request.authorization.binding.target }),
                        createExecutor: context => {
                            expect(context.credentials.token === guest.token).toBe(true);
                            resolveTarget = createDaemonExternalActionTargetResolver({ credentials: context.credentials,
                                serverApiUrl: server.baseUrl, resolveServerFeaturesSnapshot: () => snapshot });
                            return createExecutor(context.credentials);
                        } });
                    return prepared ? { ...prepared, resolveTarget } : null;
                },
            });
            const getMetadata = async () => await runWithServerHttpBaseUrl(server.baseUrl, async () => {
                const transport = await resolveSessionTransportContext({ reason: 'session-control',
                    credentials: guestCredentials, idOrPrefix: session.id, exact: true });
                if (!transport.ok) throw new Error('Requester Session readback refused: ' + transport.code);
                return tryDecryptSessionOwnerMetadataView({ credentials: guestCredentials,
                    accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession });
            });
            const call = (path: string, bearer: string, payload: unknown) => fetch(server.baseUrl + path, { method: 'POST',
                headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
            const controls = [
                ['session.goal.set', { objective: 'Publish the requester goal', resumeInactiveWithInitialGoal: false }],
                ['session.usageLimit.waitResume.cancel', { issueFingerprint: waiting.issueFingerprint, armedAtMs: waiting.armedAtMs }],
            ] as const;
            try {
                const requests = controls.map(([actionId, operands]) => {
                    const target = { kind: 'session' as const, sessionId: session.id };
                    return { actionId, body: { v: 1, machineId: machine.id,
                        envelope: { v: 1, requestId: randomUUID(), target, input: { sessionId: session.id, ...operands } } } };
                });
                server.setCostPhase('denied');
                for (const { actionId, body } of requests) {
                    const denied = await call(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), stranger.token, body);
                    expect(await denied.json()).toMatchObject({ code: 'target_unavailable' });
                }
                expect(server.readRequestCosts().filter(row => row.phase === 'denied' && row.route.includes('/sessions'))).toEqual([]);

                server.setCostPhase('admitted');
                for (const { actionId, body } of requests) {
                    const issued = await call(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), guest.token, body);
                    const mint = await issued.json();
                    expect(issued.status, JSON.stringify(mint)).toBe(200);
                    const executionAuthorization = sealExternalActionRequesterAccountContextV1({
                        authorization: ExternalActionExecutionAuthorizationV1Schema.parse(mint),
                        credentials: guestCredentials, purpose: { kind: 'external_action' },
                        installationPublicKey: machine.keys.publicKey,
                        randomBytes: n => Uint8Array.from(crypto.getRandomValues(new Uint8Array(n))),
                        invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
                    });
                    const relay = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                        call('/v1/actions/' + actionId, guest.token, { ...body, executionAuthorization }));
                    const result = await relay.json();
                    expect(result, JSON.stringify({ result, costs: server.readRequestCosts().filter(row => row.phase === 'admitted') }))
                        .toMatchObject({ execution: { ok: true } });
                    if (actionId === 'session.usageLimit.waitResume.cancel') {
                        expect(result).toMatchObject({ execution: { result: { status: 'cancelled', sessionId: session.id } } });
                    }
                }
                await expect.poll(async () => readSessionUsageLimitRecoveryFromMetadata(await getMetadata())?.status).toBe('cancelled');
                await expect.poll(async () => readSessionWorkStateV1FromMetadata(await getMetadata())?.items)
                    .toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'goal', title: controls[0][1].objective })]));
            } finally { await store.close(); }
        });
    } finally { await server.close(); vi.unstubAllEnvs(); }
}, 120_000);
