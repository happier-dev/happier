import { installationRecipientFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi, beforeEach } from 'vitest';
import { SESSION_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readSessionUsageLimitRecoveryFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { auth } from '@/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { fetchOtherComputerSignIn } from '@/testkit/otherComputerSignIn.testkit';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { isOtherComputerSignIn } from '../../../../../../cli/src/api/accountSignInForOtherComputer';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encodeRequesterCredentials, type StoredCredentials } from '../../../../../../cli/src/persistence';
import { registerMachineSessionGoalRpcHandlers } from '../../../../../../cli/src/api/machine/rpcHandlers.sessionGoals';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import type { RpcHandler } from '../../../../../../cli/src/api/rpc/types';
import { registerExternalActionRpcHandler } from '../../../../../../cli/src/rpc/handlers/externalAction';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createProviderAccountUsageStore } from '../../../../../../cli/src/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '../../../../../../cli/src/daemon/connectedServices/runtimeRegistry/registry';
import { createRequesterSessionRuntimeContext } from '../../../../../../cli/src/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionAccountContextCustody } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createRequesterSessionControlRuntimeFixture } from '../../../../../../cli/src/daemon/testkit/requesterSessionControlRuntimeFixture';
import { prepareRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { admitRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { updateMachineRegistration } from '../../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveSessionTransportContext } from '../../../../../../cli/src/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '../../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

async function exerciseStoppedSessionControl(control: 'goal-and-wait' | 'rollback') {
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
        await withConfiguredDaemonTestHome({ prefix: 'stopped-requester-controls-', machineId: machine.id }, async ({ homeDir }) => {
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
            await db.accessKey.create({ data: { accountId: guest.accountId, sessionId: session.id, machineId: machine.id, data: 'opaque-session-key' } });
            const presence = createSessionPublisherPresence();
            const publisher = {};
            expect(await presence.registerPublisher({ socket: publisher,
                binding: { accountId: guest.accountId, machineId: machine.id, sessionId: session.id },
                completeActivitySnapshot: { state: 'active', activeCount: 1 },
            })).toMatchObject({ status: 'registered' });
            expect(await presence.closePublisher({ socket: publisher })).toMatchObject({ status: 'closed' });

            let sessionAccount: RequesterSessionRuntimeContext | null = null;
            let admitted: Awaited<ReturnType<typeof admitRequesterSessionBootstrap>> = null;
            let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | undefined;
            const trackedSessions = new Map();
            const registry = new ConnectedServiceRuntimeRegistry();
            const materializationDir = join(homeDir, 'materialized');
            const resolveRequester = async (sessionId: string) =>
                sessionAccount?.bootstrap.getBoundSessionId() === sessionId ? sessionAccount : null;
            const custody = createRequesterSessionAccountContextCustody({
                trackedSessions, resolveRequesterSessionRuntimeContext: resolveRequester,
                externalActionAccountId: server.accountId, serverId: server.homeId, machineId: machine.id,
                isRetired: () => false,
            });
            const registrar = { registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } };
            registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: registrar,
                deps: { currentMachineId: machine.id, readStoredCredentials: async () => ownCredentials,
                    isUsageLimitRecoveryEnabled: () => true,
                    withSessionAccountContext: custody.withSessionAccountContext } });
            const openedRollbacks: string[] = [];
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
            registerExternalActionRpcHandler(registrar, { receivingCustody: testAccountActionCustody, machineId: machine.id, currentServerId: server.homeId,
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
                            // This Machine works with the sign-in the Home made for it, never with the guest's own.
                            expect(isOtherComputerSignIn(context.credentials.token)).toBe(true);
                            if (request.authorization.binding.actionId === SESSION_ROLLBACK_ACTION_ID_V1) {
                                openedRollbacks.push(request.authorization.binding.accountId);
                            }
                            resolveTarget = createDaemonExternalActionTargetResolver({ credentials: context.credentials,
                                serverApiUrl: server.baseUrl, resolveServerFeaturesSnapshot: () => snapshot });
                            return createExecutor(context.credentials);
                        } });
                    return prepared ? { ...prepared, resolveTarget } : null;
                },
            });
            if (control === 'rollback') {
                const rollbackFromCli = (person: typeof guest) => runWithServerHttpBaseUrl(server.baseUrl, () =>
                    createCliActionExecutorFromCredentials({
                        credentials: { token: person.token, encryption: null, credentialProvenance: 'stored_session' },
                        externalActionClient: true, serverId: server.homeId, serverIdentityId: server.homeId,
                        serverApiUrl: server.baseUrl, resolveServerFeaturesSnapshot: () => snapshot,
                        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
                    }).execute(SESSION_ROLLBACK_ACTION_ID_V1, { sessionId: session.id }, { surface: 'cli' }));
                const strangerRollback = await rollbackFromCli(stranger);
                expect(strangerRollback.ok).toBe(false);
                expect(openedRollbacks).toEqual([]);
                const guestRollback = await rollbackFromCli(guest);
                expect(openedRollbacks, `sealed guest sign-in: ${JSON.stringify(guestRollback)}`).toEqual([guest.accountId]);
                // Going back takes messages away, so the guest is asked first, on their own Account.
                expect(guestRollback, JSON.stringify(guestRollback)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                const asked = guestRollback.ok ? guestRollback.result as { artifactId?: string } : {};
                expect(await db.artifact.findUnique({ where: { id: asked.artifactId ?? '' }, select: { accountId: true } }))
                    .toEqual({ accountId: guest.accountId });
                return;
            }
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
                    const absentId = randomUUID();
                    const absentBody = { ...body, envelope: { ...body.envelope, requestId: randomUUID(),
                        target: { kind: 'session' as const, sessionId: absentId }, input: { ...body.envelope.input, sessionId: absentId } } };
                    for (const refused of [body, absentBody]) {
                        const denied = await call(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), stranger.token, refused);
                        expect(denied.status).toBe(409);
                        expect(await denied.json()).toMatchObject({ code: 'target_unavailable' });
                    }
                }
                expect(server.readRequestCosts().filter(row => row.phase === 'denied' && row.route.includes('/sessions'))).toEqual([]);

                const cancel = requests[1]!;
                const guestPat = await auth.createApiToken({
                    accountId: guest.accountId, tokenId: randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(guest.accountId, 'Own stopped Session control'),
                    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [cancel.actionId] },
                        targets: { sessions: [session.id], machines: [] } },
                });
                const patRefused = await call('/v1/actions/' + cancel.actionId, guestPat.token, cancel.body.envelope);
                const patRefusal = await patRefused.json();
                expect(patRefusal, JSON.stringify(patRefusal)).toMatchObject({
                    execution: { ok: false, errorCode: 'requester_account_context_unavailable' },
                });

                const madeForMachine = { ...guestCredentials, token: await fetchOtherComputerSignIn(server.baseUrl, guest.token, machine.id) };
                server.setCostPhase('admitted');
                for (const { actionId, body } of requests) {
                    const issued = await call(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), guest.token, body);
                    const mint = await issued.json();
                    expect(issued.status, JSON.stringify(mint)).toBe(200);
                    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(mint);
                    if (!sessionAccount) {
                        // Retain the guest's real bootstrap under Home's verified admission.
                        const verifyCurrent = () => verify({ authorization, effectActionId: actionId, target: body.envelope.target });
                        admitted = await admitRequesterSessionBootstrap({
                            bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: await encodeRequesterCredentials(madeForMachine) },
                            boundary: { serverId: server.homeId, serverHttpBaseUrl: server.baseUrl, happyHomeDir: homeDir },
                            existingSessionId: session.id,
                            context: { signal: new AbortController().signal, callerInputAuthorization: authorization,
                                machineAdmission: { actorAccountId: authorization.binding.accountId,
                                    custodianAccountId: authorization.binding.custodianAccountId, machineId: machine.id,
                                    installationId: machine.installationId, role: 'use', encryptionMode: 'plain' },
                                verifyMachineAdmissionCurrent: verifyCurrent },
                        });
                        if (!admitted) throw new Error('Requester Session bootstrap was refused');
                        host = await createRequesterSessionControlRuntimeFixture({
                            happyHomeDir: homeDir, activeServerDir: homeDir, serverId: server.homeId,
                            serverHttpBaseUrl: server.baseUrl, machineId: machine.id, custodianAccountId: server.accountId,
                            credentials: ownCredentials, connectedServicesMaterializationBaseDir: materializationDir,
                            registry, trackedSessions, getRequester: () => sessionAccount,
                            beforeStartup: async () => {
                                await updateMachineRegistration(() => ({ machineId: machine.id }), server.homeId);
                            },
                            resolveQualifiedConnectedAccountV4Support: () => 'advertised',
                        });
                        sessionAccount = await createRequesterSessionRuntimeContext({
                            bootstrap: admitted.admitted, providerAccountUsageStore: createProviderAccountUsageStore(),
                            activeServerDir: homeDir, connectedServicesMaterializationBaseDir: materializationDir,
                            resolveQualifiedConnectedAccountV4Support: () => 'advertised',
                            coordinatorInput: { machineId: machine.id, machineIdProvider: () => machine.id,
                                runtimeId: 'stopped-requester-controls', happyHomeDir: homeDir,
                                logger: { debug() {}, info() {}, warn() {} },
                                processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
                                trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
                                connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
                        });
                        if (!sessionAccount) throw new Error('Requester Session runtime was refused');
                    }
                    const executionAuthorization = sealExternalActionRequesterAccountContextV1({
                        authorization,
                        credentials: { token: madeForMachine.token }, purpose: { kind: 'external_action' },
                        ...installationRecipientFixture(machine.keys),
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
            } finally {
                try {
                    if (sessionAccount) await sessionAccount.dispose();
                    else await admitted?.cleanupOnFailure();
                } finally {
                    await host?.dispose();
                }
            }
        });
    } finally { await server.close(); vi.unstubAllEnvs(); }
}

it('runs signed stopped-Session controls as the Session owner through the installed daemon',
    () => exerciseStoppedSessionControl('goal-and-wait'), 120_000);

it('opens one guest sign-in for signed Rollback on a stopped Session and refuses another Account',
    () => exerciseStoppedSessionControl('rollback'), 120_000);
