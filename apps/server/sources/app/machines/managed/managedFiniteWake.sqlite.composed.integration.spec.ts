import { checkManagedFiniteWakeInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRpcRequestV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createManagedPolicyProofV1, createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_COMPUTE_EXEC_ACTION_ID_V1, PROJECT_PREPARE_ACTION_ID_V1, PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { callSocketRpc, raceSocketIoAckTimeout, type SocketRpcContent } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1, SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1,
    type PendingNativeAnswerReadResultV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { encryptWithDataKey, decryptWithDataKey } from '../../../../../cli/src/api/encryption';
import { ProviderEnforcedPermissionHandler } from '../../../../../cli/src/agent/permissions/providerEnforced/handler';
import type { AgentStateRequestStore } from '../../../../../cli/src/agent/permissions/agentStateRequestStore';
import type { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { createMutableApiSessionClientFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { Prisma } from '@prisma/client';
import { createDeferred } from '@/testkit/createDeferred';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import axios, { AxiosHeaders } from 'axios';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineFullV1, ManagedMachineV1, RetainedManagedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedAdmissionOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedPolicyPurposeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { serializeWorkflowStoredContentEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1 } from '@happier-dev/protocol';
import { replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readMachinePresetRecipientCensus } from './machinePresetService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createManagedMachineAcquisitionDriver, createManagedMachineControllerClient, type ManagedMachineAcquisitionDriverInput } from '../../../../../cli/src/machines/managed/acquire';
import { createManagedPresetHydrator, openManagedPresetCarrier, type ManagedPresetContentCarrier } from '../../../../../cli/src/machines/managed/presetHydration';
import { reconcileManagedIntent } from '../../../../../cli/src/machines/managed/managedIntentReconciler';
import { createManagedProviderOperationAuthority } from '../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../../../../../cli/src/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { fixture as createProviderStandIn } from '../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER,
  decodeBase64,
  encodeBase64,
  encodePlainMachineStoredContent,
  sealSessionDataKeyBundleV0,
  sealEncryptedDataKeyEnvelopeV1,
  API_TOKEN_FULL_GRANT_V1,
  AutomationTriggerIdSchema,
  PluginManifestV2Schema,
  ManagedPolicyAdmissionInputV1Schema,
  ManagedPolicyAdmissionOutputV1Schema,
  ManagedResourceV1Schema,
  encodeManagedPolicyProofV1,
  MANAGED_POLICY_PROOF_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  ActionIdSchema,
  createActionExecutor,
  getActionSpec,
  normalizeActionsSettingsV1,
  type ActionExecutorDeps,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { inTx } from '@/storage/inTx';
import { readManagedLaunchReadableByHome, storeOpaquePresetLaunch } from './managedRows';
import { holdSqliteWriteLock } from '@/testkit/sqliteWriteLock';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { admitManagedWakeOriginInTx, assertManagedWakeOriginCurrentInTx, prepareManagedFiniteActionWake, readCurrentManagedFiniteWakeCustodyInTx, readEventWakeOutcome, readManagedWakeTargets, resolveManagedWakeTargetInTx } from './managedWake';
import { readManagedWakeTargetBindingsInTx } from './managedWakeBinding';
import { projectManagedMachine } from './managedRows';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
    resolveCurrentSessionMachineFromServer, resolveCurrentSessionPublisherFromServer } from '@/app/api/socket/externalActionDispatcher';
import { Server } from 'socket.io';
import type { Socket } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { createExternalActionDaemonDispatchResponseV1, prepareExternalActionResponseEnvelopeV1,
    computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { MANAGED_FINITE_WAKE_RPC_METHOD, ManagedFiniteWakeRequestV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedIntentResultSchema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { SOCKET_RPC_EVENTS, SessionActionRpcOriginV1Schema, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { encryptString, initEncrypt } from '@/modules/encrypt';
import { registerManagedMachineRoutes } from './managedRoutes';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { defineProtocolObject } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { defineMachineProvisionerSchemas, MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import { registerSocketRoomDiscovery } from '@/app/api/socket/socketRoomDiscovery';
import { createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import type { Fastify as ServerFastify } from '@/app/api/types';
import { projectExternalActionBoundPrincipal, verifyCurrentExternalActionPrincipal, resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions';
import { enqueuePendingMessage, listPendingMessages, resolveAcceptedPendingDelivery, updatePendingRequestedAction } from '@/app/session/pending/pendingMessageService';
import { materializeNextPendingMessage } from '@/app/session/pending/materializeNextPendingMessage';
import { applySessionTurnMutation, applyUndeliveredSessionTurnStop } from '@/app/session/sessionWriteService';
import { settleExplicitMachineStop } from '@/app/presence/settleExplicitMachineStop';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { PendingActivationHoldReasonV1Schema, ManagedPendingActivationFailureRequestV1Schema,
    PendingActivationAuthorizationV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { markPendingActivationAuthorizationFailedInTx, mapPendingActivationAuthorization } from '@/app/session/pending/pendingActivationAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { measure } from './managedProjectionVolume.composed.testkit';
import { eventRouter } from '@/app/events/eventRouter';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { preparePlainAccountApiTokenLabel, prepareCurrentE2eeAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { resolveMachinePool } from '@/app/machines/pools/machinePoolService';
import { admitManagedPolicy, prepareManagedPolicy, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

async function createPermissionAnswerAgent(
    sessionId: string,
    occurrence: Readonly<{ id: string; turnId: string; requestCreatedAt: number }>,
    mode: 'plain' | 'e2ee',
    sessionKey: Uint8Array,
) {
    const bindings: {
        store?: AgentStateRequestStore;
        receiveRetained?: Parameters<ApiSessionClient['bindPendingNativeAnswerHandler']>[0];
    } = {};
    // The Session testkit supplies the in-memory transport and persistence boundary.
    const session = createMutableApiSessionClientFixture({ sessionId, overrides: {
        bindAgentStateRequestStore: store => { bindings.store = store; },
        bindPendingNativeAnswerHandler: receive => { bindings.receiveRetained = receive; },
    } });
    session.rpcHandlerManager.adoptEncryptionContext({ encryptionMode: mode, encryptionVariant: 'dataKey', encryptionKey: sessionKey });
    new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Permission answer test]' });
    const { store, receiveRetained } = bindings;
    if (!store || !receiveRetained) throw new Error('Permission handler did not bind the Session answer routes');

    const providerAnswer = vi.fn(async () => true);
    store.registerResponseTargetHandler('execution_run_host_bridge', providerAnswer, { application: 'beforeCompletion' });
    await store.publishRequestAndWait({
        requestId: occurrence.id, turnId: occurrence.turnId, createdAt: occurrence.requestCreatedAt,
        toolName: 'Bash', toolInput: { command: 'echo harmless' },
        responseTarget: { kind: 'execution_run_host_bridge' },
    });
    return {
        providerAnswer,
        receiveRetained: async (answer: Parameters<typeof receiveRetained>[0]) => {
            const opened = await session.rpcHandlerManager.decodePendingNativeAnswerParams(answer);
            if (!opened) throw new Error('Agent could not open the retained answer');
            return receiveRetained(answer, opened.params);
        },
        receiveDirect: (packet: Parameters<typeof session.rpcHandlerManager.handleRequest>[0]) =>
            session.rpcHandlerManager.handleRequest(packet, undefined, 'authenticated_home_socket'),
        readCompletedRequest: () => session.getAgentStateSnapshot()?.completedRequests?.[occurrence.id],
        dispose: () => store.dispose(),
    };
}

describe('finite managed wake original Action authority (real storage)', () => {
    let harness: LightSqliteHarness | undefined;
    const homeId = `srv_${'f'.repeat(32)}`;
    const initialEnv = snapshotEnv();
    beforeAll(async () => {
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            if (process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Use only the disposable PostgreSQL DB-contract harness');
            }
            Object.assign(process.env, { HAPPIER_SERVER_IDENTITY_ID: homeId, HANDY_MASTER_SECRET: randomUUID() });
            initDbPostgres();
            await db.$connect();
            await auth.init();
            await initEncrypt();
        } else {
            harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finite-wake-', initAuth: true, initEncrypt: true,
                env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
        }
    }, 120_000);
    afterAll(async () => {
        try { if (harness) await harness.close(); else await db.$disconnect(); }
        finally { restoreEnv(initialEnv); }
    });

    async function setup(mode: 'plain' | 'e2ee' = 'plain') {
        const contentKeys = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: mode === 'plain' ? { encryptionMode: mode }
            : { encryptionMode: mode, ...createSignedAccountContentBinding(contentKeys.publicKey) } });
        const machineKey = tweetnacl.randomBytes(32);
        const controllerKeys = installationKeyPairFixture();
        const guestKeys = installationKeyPairFixture();
        const metadata = { host: 'finite-wake', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/wake', happyHomeDir: '/home/wake/.happier' };
        const machine = async (active: boolean) => db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), active,
            installationMlDsa65PublicKey: new Uint8Array(active ? controllerKeys.publicKey : guestKeys.publicKey),
            installationXWingPublicKey: installationXWingPublicKeyFixture((active ? controllerKeys : guestKeys).publicKey),
            metadata: mode === 'plain' ? encodePlainMachineStoredContent(metadata)
                : encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(metadata, machineKey)), 'base64'),
            dataEncryptionKey: mode === 'plain' ? new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'))
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
                    recipientPublicKey: contentKeys.publicKey, randomBytes: tweetnacl.randomBytes })),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                projectFiniteExecution: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } },
        } });
        const controller = await machine(true);
        const guest = await machine(false);
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Retained', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            enrolledMachineId: guest.id, desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
        const requestId = randomUUID();
        const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
            authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, serverIdentityId: homeId,
            machineId: guest.id, actionId: 'projects.script.run', requestId,
            requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: guest.id } });
        const target = { homeId, managedId: row.id, enrolledMachineId: guest.id, expectedIntentRevision: row.intentRevision,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            origin: { kind: 'finite-command' as const, actionRequestId: requestId }, reason: 'admitted-work' as const };
        const check = (origin?: ExternalActionExecutionAuthorizationV1) => inTx(tx =>
            assertManagedWakeOriginCurrentInTx(tx, { row, target, ...{ actionOrigin: origin } }));
        return { account, controller, controllerKeys, guest, guestKeys, row, target, actionOrigin, check, requestId, machineKey };
    }

    function setupStoppedGuestDispatch(test: Awaited<ReturnType<typeof setup>>) {
        const emitWake = vi.fn(async () => { throw new Error('Passive discovery must not wake the guest'); });
        const controllerSocket = createFakeSocket({ id: 'wake-controller', data: {
            clientType: 'machine-scoped', userId: test.account.id, machineId: test.controller.id,
            verifiedMachineInstallationId: test.controller.installationId,
        }, timeout: () => ({ emitWithAck: emitWake }) });
        qualifyCurrentAccountStoredContentSocket(controllerSocket);
        const wakeRoom = buildRpcMethodRoom({ userId: test.account.id,
            method: `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}` });
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === wakeRoom || room === controllerSocket.id ? [controllerSocket] : []);
        return { dispatch: createExternalActionDaemonDispatcher({ io }), emitWake };
    }

    const runningAnswerHost = { observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' },
        active: true } as const;

    it.each([
        ['is asleep', {}, 'no receiver', false],
        ['is still powering off', { observation: runningAnswerHost.observation, admittedInput: 'stopping' }, 'no receiver', false],
        ['is connected again with no receiver', runningAnswerHost, 'no receiver', true],
        ['loses the direct acknowledgement', runningAnswerHost, 'timeout', true],
        ['returns a typed direct refusal', runningAnswerHost, 'refusal', false],
    ] as const)('keeps an answer only when it has a delivery path and no decision: waking is off and the computer %s', async (_state, change, direct, accepted) => {
        const test = await setup();
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { active: true,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId,
            sessionId: session.id, machineId, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        expect(await presence.registerPublisher({ socket: publisher, binding: { accountId, machineId, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
        await db.machine.update({ where: { id: machineId }, data: 'active' in change ? { active: true, lastActiveAt: new Date() } : { active: false } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false,
            ...('observation' in change ? { observation: change.observation } : {}),
            ...('admittedInput' in change ? { admittedInput: { submittedEffect: { homeId, managedId: test.row.id, controller: test.target.controller,
                requestId: randomUUID(), expectedIntentRevision: test.row.intentRevision, intent: 'stop' } } } : {}) } });
        const caller = createFakeSocket({ id: 'native-answer-caller', data: { clientType: 'user-scoped', authAuthority: 'present_user' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        const method = RPC_METHODS.SESSION_PERMISSION_RESPOND;
        const scopedMethod = `${session.id}:${method}`;
        const payload = { id: 'native-request', turnId: 'native-turn', requestCreatedAt: 1740000000000, approved: true };
        const refusal = { ok: false, errorCode: 'permission_request_not_found', effectAttempted: false };
        const receiver = createFakeSocket({ id: 'native-answer-receiver', data: { clientType: 'machine-scoped',
            userId: accountId, machineId, verifiedMachineInstallationId: test.guest.installationId },
            timeout: () => ({ emitWithAck: async () => {
                if (direct === 'timeout') throw new Error('operation has timed out');
                return refusal;
            } }) });
        qualifyCurrentAccountStoredContentSocket(receiver);
        const room = buildRpcMethodRoom({ userId: accountId, method: scopedMethod });
        registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket,
            io: createSocketRoomDiscoveryHarness(async name =>
                direct !== 'no receiver' && (name === room || name === receiver.id) ? [receiver] : []),
            sessionPublisherPresence: presence });
        const localId = randomUUID().replaceAll('-', '');
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            let response: unknown;
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({
                method: scopedMethod, pendingAnswerLocalId: localId, params: payload,
            }, (value: unknown) => { response = value; });
            const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
            if (accepted) {
                expect(response).toEqual({ ok: true, pendingAnswerLocalId: localId });
                expect(rows).toMatchObject([{ localId, content: { t: 'plain', v: payload }, inputAdmissionReceipt: {
                    kind: 'native_answer', method, authorization: { sessionId: session.id, actor: { accountId } },
                } }]);
            } else {
                expect(response).toEqual(direct === 'refusal' ? { ok: true, result: refusal }
                    : { ok: false, error: 'pending_answer_unsupported', errorCode: 'pending_answer_unsupported', effectAttempted: false });
                expect(rows).toEqual([]);
            }
        } finally { restoreEnv(envBefore); }
    });

    it.each([
        { scenario: 'App closes before the computer receives the answer', mode: 'plain' },
        { scenario: 'the encrypted direct answer is applied before its late acknowledgement', mode: 'e2ee' },
        { scenario: 'the person cancels before the App closes', mode: 'plain', cancel: true },
        { scenario: 'another Account attempts a plaintext answer', mode: 'plain', otherAccount: true },
        { scenario: 'another Account attempts an encrypted answer', mode: 'e2ee', otherAccount: true },
    ] as const)('handles an issued native answer when $scenario', async scenario => {
        const { mode } = scenario;
        const test = await setup(mode);
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const sessionKey = tweetnacl.randomBytes(32);
        const content: SocketRpcContent = mode === 'plain' ? { mode } : {
            mode, cipher: {
                encryptRaw: async value => encodeBase64(encryptWithDataKey(value, sessionKey), 'base64'),
                decryptRaw: async ciphertext => decryptWithDataKey(decodeBase64(ciphertext, 'base64'), sessionKey),
            },
        };
        const callerAccount = 'otherAccount' in scenario ? await db.account.create({ data: mode === 'plain' ? { encryptionMode: mode }
            : { encryptionMode: mode, ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey) } }) : test.account;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: mode,
            metadata: mode === 'plain' ? '{}' : encodeBase64(encryptWithDataKey({}, sessionKey), 'base64') } });
        await db.machine.update({ where: { id: machineId }, data: { active: true,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId, sessionId: session.id, machineId, data: 'fixture-session-key',
        }))).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const binding = { accountId, machineId, sessionId: session.id };
        const registerPublisher = (socket: object) => presence.registerPublisher({
            socket, binding, completeActivitySnapshot: { state: 'active', activeCount: 1 },
        });
        const originalPublisher = { data: {} };
        expect(await registerPublisher(originalPublisher)).toMatchObject({ status: 'registered' });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { observation: runningAnswerHost.observation } });

        const sent = createDeferred<Parameters<Awaited<ReturnType<typeof createPermissionAnswerAgent>>['receiveDirect']>[0]>();
        const targetAck = createDeferred<unknown>();
        const target = createFakeSocket({ id: 'answer-target', data: { clientType: 'machine-scoped', userId: accountId,
            machineId, verifiedMachineInstallationId: test.guest.installationId },
            timeout: (ms?: number, options?: { signal?: AbortSignal }) => ({
                emitWithAck: (_event, packet) => {
                    sent.resolve(packet);
                    return raceSocketIoAckTimeout(targetAck.promise, ms, options?.signal);
                },
            }),
        });
        qualifyCurrentAccountStoredContentSocket(target);
        const method = RPC_METHODS.SESSION_PERMISSION_RESPOND;
        const room = buildRpcMethodRoom({ userId: accountId, method: `${session.id}:${method}` });
        const caller = createFakeSocket({ id: 'answer-app', data: { clientType: 'user-scoped', authAuthority: 'present_user' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: callerAccount.id, socket: caller as unknown as Socket, sessionPublisherPresence: presence,
            io: createSocketRoomDiscoveryHarness(async name => name === room || name === target.id ? [target] : []) });

        const params = { id: 'native-request', turnId: 'native-turn', requestCreatedAt: Date.now(), approved: true, decision: 'approved' };
        const abort = new AbortController();
        const appAck = createDeferred<unknown>();
        const relayAck = createDeferred<unknown>();
        let request: SocketRpcRequestPayload | undefined;
        const call = callSocketRpc({ socket: {
            emit: (event, payload) => { void getSocketHandler(caller, event)(payload); },
            emitWithAck: (event, payload) => {
                request = payload as SocketRpcRequestPayload;
                void Promise.resolve(getSocketHandler(caller, event)(payload, (value: unknown) => {
                    relayAck.resolve(value);
                    appAck.resolve(value);
                })).catch(error => relayAck.reject(error));
                return appAck.promise;
            },
        }, target: { kind: 'session', id: session.id }, method, content, params,
        signal: abort.signal, timeoutMs: null, retainNativeAnswer: true }).catch((error: unknown) => error);

        const rows = () => db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
        if ('otherAccount' in scenario) {
            const result = await Promise.race([relayAck.promise, sent.promise.then(() => {
                throw new Error('RPC reached another Account’s Agent');
            })]);
            expect(result).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(await rows()).toEqual([]);
            await call;
            return;
        }

        const packet = await Promise.race([sent.promise, call.then(result => {
            throw new Error(`Target not reached: ${JSON.stringify(result)}`);
        })]);
        expect(request?.requestId).toMatch(/^rpc_/);
        if ('cancel' in scenario) abort.abort();

        const agent = 'cancel' in scenario ? undefined : await createPermissionAnswerAgent(session.id, params, mode, sessionKey);
        try {
            // In the encrypted case the Agent applies the directly forwarded answer, but its ACK is still in flight.
            const lateAck = agent && mode === 'e2ee' ? await agent.receiveDirect(packet) : undefined;
            if (agent) expect(agent.providerAnswer).toHaveBeenCalledTimes(mode === 'e2ee' ? 1 : 0);

            caller.connected = false;
            await getSocketHandler(caller, 'disconnect')();
            appAck.reject(new Error('socket has been disconnected'));
            await call;
            if (!agent) {
                expect(await relayAck.promise).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                expect(await rows()).toEqual([]);
                return;
            }

            expect.soft(await relayAck.promise).toEqual({ ok: true, pendingAnswerLocalId: request?.pendingAnswerLocalId });
            expect(await rows()).toMatchObject([{ localId: request?.pendingAnswerLocalId,
                content: mode === 'plain' ? { t: 'plain', v: params } : { t: 'encrypted', c: request?.params } }]);
            if (mode === 'e2ee') targetAck.resolve(lateAck);

            await presence.forgetDisconnectedPublisher({ socket: originalPublisher });
            const publisher = createFakeSocket({ id: 'answer-publisher' });
            const socket = publisher as unknown as Socket;
            expect(await registerPublisher(socket)).toMatchObject({ status: 'registered' });
            sessionUpdateHandler(accountId, socket, { connectionType: 'session-scoped', socket, userId: accountId,
                sessionId: session.id }, { presence, binding });
            const read = async () => {
                const ack = vi.fn<(response: PendingNativeAnswerReadResultV1) => void>();
                await getSocketHandler(publisher, SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1)({ v: 1 }, ack);
                return ack.mock.lastCall?.[0];
            };
            const next = await read();
            if (!next?.ok || !next.answer) throw new Error('Reconnected Agent did not receive the answer');
            expect(next.answer.localId).toBe(request?.pendingAnswerLocalId);
            const outcome = await agent.receiveRetained(next.answer);
            expect(outcome).toBe('applied');
            const settleAck = vi.fn();
            await getSocketHandler(publisher, SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1)({
                v: 1, localId: next.answer.localId, outcome,
            }, settleAck);
            expect(settleAck).toHaveBeenCalledWith({ ok: true });
            expect(await read()).toEqual({ ok: true, answer: null });
            expect(await rows()).toMatchObject([{ localId: next.answer.localId, status: 'discarded',
                discardedReason: 'native_answer_applied' }]);
            expect(agent.providerAnswer).toHaveBeenCalledTimes(1);
            expect(agent.readCompletedRequest()).toMatchObject({ status: 'approved' });
        } finally {
            agent?.dispose();
        }
    });

    it.each(['Stop', 'placement replacement'] as const)('wakes accepted native answers without arming Session activation, and withdraws wake after %s', async retirement => {
        const test = await setup();
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { active: true,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId,
            sessionId: session.id, machineId, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        expect(await presence.registerPublisher({ socket: publisher, binding: { accountId, machineId, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
        await db.machine.update({ where: { id: machineId }, data: { active: false } });
        const caller = createFakeSocket({ id: 'native-answer-caller', data: { clientType: 'user-scoped', authAuthority: 'present_user' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket,
            io: createSocketRoomDiscoveryHarness(async () => []), sessionPublisherPresence: presence });
        const localId = randomUUID().replaceAll('-', '');
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            let response: unknown;
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({
                method: `${session.id}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`, pendingAnswerLocalId: localId,
                params: { v: 1, requestId: 'native-request', turnId: 'native-turn', decision: 'approved' },
            }, (value: unknown) => { response = value; });
            expect(response).toEqual({ ok: true, pendingAnswerLocalId: localId });
            const request = { homeId, controller: { machineId: test.controller.id, installationId: test.controller.installationId! } };
            const census = () => readManagedWakeTargets({ actorAccountId: accountId, request, managedIds: [test.row.id] });
            const { targets } = await census();
            expect(targets).toEqual([expect.objectContaining({ managedId: test.row.id, enrolledMachineId: machineId,
                origin: expect.objectContaining({ kind: 'session-input', pendingRequestId: localId }) })]);
            const [target] = targets;
            if (!target) throw new Error('Expected the accepted work wake target');
            expect(await inTx(tx => admitManagedWakeOriginInTx(tx, { row: test.row, target })))
                .toMatchObject({ acceptedWork: true, causedByAccountId: accountId });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { pendingActivationRequestId: true } }))
                .toEqual({ pendingActivationRequestId: null });
            if (retirement === 'Stop') {
                await publishWakeDeclaration(test);
                const input = { homeId, managedId: test.row.id, controller: request.controller, requestId: randomUUID(),
                    expectedIntentRevision: target.expectedIntentRevision, purpose: { kind: 'accepted-input-start' as const, target } };
                const policy = await admitManagedPolicy({ custodianAccountId: accountId, input });
                const effect = { homeId, managedId: input.managedId, controller: input.controller, requestId: policy.requestId,
                    expectedIntentRevision: policy.machine.intentRevision };
                expect(await submitManagedIntent(effect)).toMatchObject({ submitted: true });
                await reportManagedIntent({ ...effect, result: { kind: 'refused', code: 'provider_unavailable' } });
                const lookup = { homeId, requesterAccountId: accountId, machineId, wakeOperationId: policy.requestId };
                expect(await readEventWakeOutcome(lookup)).toEqual({ kind: 'failed', errorCode: 'provider_unavailable' });
                expect(await readEventWakeOutcome({ ...lookup, requesterAccountId: randomUUID() })).toBeNull();
                const stop = await presence.captureExplicitMachineStop({ binding: { accountId, machineId, sessionId: session.id } });
                if (stop.status !== 'captured') throw new Error('Expected to capture the Stop');
                expect(await presence.finalizeExplicitMachineStop({ target: stop.target })).toMatchObject({ status: 'closed' });
            } else {
                const replacement = { accountId, sessionId: session.id, machineId: test.controller.id };
                expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                    ...replacement, data: 'replacement-session-key',
                }))).toMatchObject({ ok: true });
                expect(await presence.registerPublisher({ socket: { data: {} }, binding: replacement,
                    completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
            }
            const ended = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                sessionId_localId: { sessionId: session.id, localId },
            }, select: { status: true, discardedReason: true } });
            expect(ended).toEqual({ status: 'discarded', discardedReason: 'permission_request_not_found' });
            expect((await census()).targets).toEqual([]);
            await expect(inTx(tx => assertManagedWakeOriginCurrentInTx(tx, { row: test.row, target })))
                .rejects.toMatchObject({ code: 'admission_unavailable' });
        } finally { restoreEnv(envBefore); }
    });

    it.each([
        { answer: 'question', after: 'a crash', turn: 'failed', kept: true },
        { answer: 'question', after: 'a crash and then a Stop', turn: 'failed', kept: true },
        { answer: 'question', after: 'its runner closed itself in the middle of a turn', turn: 'cancelled', kept: false },
        { answer: 'permission', after: 'a crash', turn: 'failed', kept: false },
        { answer: 'permission', after: 'its computer fell asleep', turn: 'in_progress', kept: true },
    ] as const)('decides a new $answer answer after $after, and only a sleeping computer is started for it', async ({ answer, after, turn, kept }) => {
        const test = await setup();
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { active: true,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3, 4] } } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId,
            sessionId: session.id, machineId, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        const binding = { accountId, machineId, sessionId: session.id };
        expect(await presence.registerPublisher({ socket: publisher, binding,
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'registered' });
        const turnId = randomUUID();
        expect(await applySessionTurnMutation({ actorUserId: accountId, authentication: createPresentUserSessionAccessAuthentication(),
            mutation: { v: 1, sessionId: session.id, turnId, action: 'begin', mutationId: randomUUID(), observedAt: Date.now() },
        })).toMatchObject({ ok: true, didApply: true });
        if (after === 'its runner closed itself in the middle of a turn') {
            expect(await presence.closePublisher({ socket: publisher })).toMatchObject({ status: 'closed' });
        } else if (after !== 'its computer fell asleep') {
            // The computer reports the lost process and its unfinished turn; the runner itself says nothing.
            const gone = await presence.captureMachineSessionTerminal({ binding });
            if (gone.status !== 'captured') throw new Error('Expected the lost process to be captured');
            expect(await presence.finalizeMachineSessionTerminal({ target: gone.target })).toMatchObject({ status: 'closed' });
            const lostAt = Date.now();
            expect(await applySessionTurnMutation({ actorUserId: accountId, authentication: createPresentUserSessionAccessAuthentication(),
                mutation: { v: 1, sessionId: session.id, turnId, action: 'fail', mutationId: randomUUID(), observedAt: lostAt, issue: { v: 1,
                    scope: 'primary_session', status: 'failed', code: SESSION_HOST_LOST_TURN_ISSUE_CODE, source: 'stream_error', occurredAt: lostAt } },
            })).toMatchObject({ ok: true, didApply: true });
        }
        if (after === 'a crash and then a Stop') {
            await settleExplicitMachineStop({ presence, sessionId: session.id,
                captured: await presence.captureExplicitMachineStop({ binding }),
                acknowledgement: { v: 1, kind: 'session.stop', status: 'stopped' } as never });
            await applyUndeliveredSessionTurnStop({ sessionId: session.id, ownerAccountId: accountId,
                mutationId: randomUUID(), observedAt: Date.now() });
        }
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { latestTurnStatus: true } }))
            .toEqual({ latestTurnStatus: turn });
        await db.machine.update({ where: { id: machineId }, data: { active: false } });
        const caller = createFakeSocket({ id: 'late-answer-caller', data: { clientType: 'user-scoped', authAuthority: 'present_user' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket,
            io: createSocketRoomDiscoveryHarness(async () => []), sessionPublisherPresence: presence });
        const localId = randomUUID().replaceAll('-', '');
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            let response: unknown;
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({
                method: `${session.id}:${answer === 'question' ? RPC_METHODS.SESSION_USER_ACTION_ANSWER : RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                pendingAnswerLocalId: localId,
                params: { v: 1, requestId: 'native-request', turnId, decision: 'approved' },
            }, (value: unknown) => { response = value; });
            // Refused with the cause a stopped Session gives; the App says it no longer waits.
            expect(response).toMatchObject(kept ? { ok: true, pendingAnswerLocalId: localId }
                : { ok: false, errorCode: 'permission_request_not_found' });
            const { targets } = await readManagedWakeTargets({ actorAccountId: accountId, managedIds: [test.row.id],
                request: { homeId, controller: { machineId: test.controller.id, installationId: test.controller.installationId! } } });
            expect(targets.map(target => target.enrolledMachineId)).toEqual(after === 'its computer fell asleep' ? [machineId] : []);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { active: true, pendingActivationRequestId: true } }))
                .toEqual({ active: after === 'its computer fell asleep', pendingActivationRequestId: null });
        } finally { restoreEnv(envBefore); }
    });

    it('delivers four explicit Sends after a confirmed managed Stop without leaving Pending inputs', async () => {
        const test = await setup();
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const presence = createSessionPublisherPresence();
        const authentication = createPresentUserSessionAccessAuthentication();
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const app: ServerFastify = createAuthenticatedTestApp({ authentication: 'real' });
        sessionPendingRoutes(app);
        registerSessionListingRoutes(app);
        registerSessionReadBatchRoute(app);
        registerAccountEncryptionRoutes(app);
        registerManagedMachineRoutes(app);
        try {
            const importCli = async <T,>(path: string) => await import(path) as T;
            const { fixture: nativeFixture, pluginId } =
                await importCli<typeof import('../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit')>(
                    '../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit');
            let nativeRunning = false;
            const applyNativeStart = vi.fn(() => { nativeRunning = true; });
            const native = nativeFixture({ privateNative: true, nativeTransport: false, credentialPurposes: [],
                supportedIntents: ['start', 'stop', 'delete'],
                nativeRoleResults: { inspect: () => ({ observedAt: Date.now(), availability: 'present',
                    power: nativeRunning ? 'running' : 'stopped', storage: 'retained' }) },
                onNativeRole: (role, input) => {
                    if (role === 'power') {
                        expect(input).toMatchObject({ intent: 'start' });
                        applyNativeStart();
                    }
                },
            });
            const [provisioner] = native.manifest.contributes.machineProvisioners;
            if (!provisioner) throw new Error('Fixture provisioner was not published');
            await db.machine.update({ where: { id: machineId }, data: { active: true,
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } } } });
            const publish = async (sessionId: string) => {
                const binding = { accountId, sessionId, machineId };
                const publication = await presence.registerPublisher({ socket: { data: {} }, binding,
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
                expect(publication).toMatchObject({ status: 'registered' });
                if (publication.status !== 'registered') throw new Error('Expected a live guest publisher');
                return { ...binding, committedFence: publication.committedFence };
            };
            const inputs: { sessionId: string; localId: string; message: string }[] = [];
            for (let index = 0; index < 4; index++) {
                const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain',
                    metadata: JSON.stringify({ machineId, path: '/work', flavor: 'claude', claudeSessionId: randomUUID(),
                        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) } });
                expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId,
                    sessionId: session.id, machineId, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
                await publish(session.id);
                inputs.push({ sessionId: session.id, localId: randomUUID(), message: `After Stop ${index + 1}` });
            }
            const controller = test.target.controller;
            const report = { homeId, managedId: test.row.id, controller, requestId: randomUUID(),
                expectedIntentRevision: test.row.intentRevision };
            const provider = { pluginId, localId: provisioner.id };
            const launch = { provider, schemaVersion: provisioner.schemaVersion, name: 'Retained', choices: {} };
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                launch, resource: { contributionRef: provider, schemaVersion: provisioner.schemaVersion, value: {} },
                reviewedFacts: ManagedConfigurationFactsV1Schema.parse({ launch, controller, provisioner,
                    optionStatus: 'current', prerequisites: [], billing: provisioner.billing, retentionCapabilities: provisioner.retention,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true }),
                observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' },
                admittedInput: { submittedEffect: { ...report, intent: 'stop' } },
            } });
            expect((await reportManagedIntent({ ...report, result: { kind: 'confirmed' },
                observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' } })).machine.observation)
                .toMatchObject({ power: 'stopped', storage: 'retained' });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { active: true } }))
                .toEqual({ active: false });

            const { sendSessionMessage } = await importCli<{
                sendSessionMessage: (input: Readonly<{ credentials: { token: string; encryption: null };
                    idOrPrefix: string; localId: string; message: string; wait: false; timeoutMs: number; explicitMessageSend: true;
                    machineResumeTransport: (method: string, request: unknown) => Promise<unknown> }>) => Promise<unknown>;
            }>('../../../../../cli/src/session/services/sendSessionMessage');
            const { runWithServerHttpBaseUrl } = await importCli<{ runWithServerHttpBaseUrl: <T>(url: string, run: () => T) => T }>(
                '../../../../../cli/src/api/client/serverHttpBaseUrl');
            const { createDaemonManagedMachinePolicyRuntime, readManagedMachinePolicyCensus } =
                await importCli<typeof import('../../../../../cli/src/daemon/startup/managedMachinePolicyRuntime')>(
                    '../../../../../cli/src/daemon/startup/managedMachinePolicyRuntime');
            const { createManagedMachineAcquisitionDriver } =
                await importCli<typeof import('../../../../../cli/src/machines/managed/acquire')>(
                    '../../../../../cli/src/machines/managed/acquire');
            const { createHostActionOperationRuntime } =
                await importCli<typeof import('../../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime')>(
                    '../../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime');
            const { createManagedProviderOperationAuthority } =
                await importCli<typeof import('../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority')>(
                    '../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority');
            const { createConnectedAccountPurposeBindingOwner } =
                await importCli<typeof import('../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner')>(
                    '../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner');
            const { resolveHomeTargetFromDescriptor } = await import('@happier-dev/cli-common/homeTarget');
            const { createPendingSessionActivationRecovery } =
                await importCli<typeof import('../../../../../cli/src/daemon/sessions/pendingSessionActivationRecovery')>(
                    '../../../../../cli/src/daemon/sessions/pendingSessionActivationRecovery');
            const { activatePendingInactiveSession } =
                await importCli<typeof import('../../../../../cli/src/daemon/sessions/activatePendingInactiveSession')>(
                    '../../../../../cli/src/daemon/sessions/activatePendingInactiveSession');
            let onWakeReport: (() => Promise<void> | undefined) | undefined;
            app.addHook('onSend', async (request, reply, payload) => {
                if (request.url.endsWith('/controller/report-intent') && reply.statusCode === 200) {
                    await onWakeReport?.();
                }
                return payload;
            });
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const credentials = { token, encryption: null };
            const callerResume = vi.fn(async () => { throw new Error('Home owns the accepted-input wake'); });
            const results = await runWithServerHttpBaseUrl(origin, () => Promise.all(inputs.map(input => sendSessionMessage({
                credentials, idOrPrefix: input.sessionId, localId: input.localId,
                message: input.message, wait: false, timeoutMs: 10_000, explicitMessageSend: true,
                machineResumeTransport: callerResume,
            }))));
            for (const [index, result] of results.entries()) expect(result).toMatchObject({ ok: true,
                admissionResult: { status: 'accepted', localId: inputs[index]!.localId } });
            expect(callerResume).not.toHaveBeenCalled();
            const grants = await db.session.findMany({ where: { id: { in: inputs.map(input => input.sessionId) } },
                select: { id: true, pendingActivationRequestId: true, pendingActivationStatus: true, pendingActivationManagedTarget: true } });
            expect(grants).toEqual(expect.arrayContaining(inputs.map(input => ({
                id: input.sessionId, pendingActivationRequestId: input.localId, pendingActivationStatus: 'waiting',
                pendingActivationManagedTarget: expect.objectContaining({ homeId, managedId: test.row.id, enrolledMachineId: machineId }),
            }))));

            const census = (signal?: AbortSignal) => readManagedMachinePolicyCensus({ homeId, controller, token, serverUrl: origin,
                custodianAccountId: accountId, privateKey: test.controllerKeys.secretKey, signal });
            const origins = (await census()).targets.map(target => target.origin);
            expect(origins).toHaveLength(inputs.length);
            expect(origins).toEqual(expect.arrayContaining(inputs.map(input => expect.objectContaining({
                kind: 'session-input', pendingRequestId: input.localId, session: expect.objectContaining({ sessionId: input.sessionId }),
            }))));
            const unavailableCredentialTransport = async (): Promise<never> => { throw new Error('Fixture provisioner has no credential purposes'); };
            const managedProviderOperationAuthority = createManagedProviderOperationAuthority({
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailableCredentialTransport, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailableCredentialTransport, resolveTarget: unavailableCredentialTransport,
                    materializeAccount: unavailableCredentialTransport, projectTargetAccounts: unavailableCredentialTransport,
                    assertTargetAccountMaterializable: unavailableCredentialTransport,
                }),
            });
            const driver = createManagedMachineAcquisitionDriver({ homeId, controller, token, serverUrl: origin, credentials,
                runtimeRegistry: native.runtimeRegistry, managedProviderOperationAuthority,
                homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
                    canonicalServerUrl: origin, revision: 1, endpoints: [{ kind: 'https', url: origin }] }, authority: 'current_connection' }),
                externalActionMachineRequestPrivateKey: test.controllerKeys.secretKey,
            });
            const operations = createHostActionOperationRuntime({ machineId: controller.machineId, resolveAccountId: async () => accountId });
            const wakeRuns: ReturnType<typeof operations.observeExecution>[] = [];
            const wakeErrors: unknown[] = [];
            const policy = createDaemonManagedMachinePolicyRuntime({
                readCensus: census,
                executePolicy: ({ machine, purpose, signal }) => {
                    // Enter the real controller driver at its approved operation port.
                    const requestId = randomUUID();
                    const run = operations.observeExecution({ actionId: 'machines.managed.power.set',
                        input: { managedId: machine.id, purpose }, actionRequestId: requestId,
                        execute: async operation => {
                            const lifetime = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
                            return { ok: true, result: await driver.executePolicy(machine, purpose, {
                                requestId, signal: lifetime, policySchedulerSignal: signal, context: { ...operation, signal: lifetime },
                            }) };
                        },
                    });
                    // Host observation acknowledges admission before native IO.
                    const finished = run.then(async admitted => {
                        expect(admitted).toMatchObject({ ok: true, result: { kind: 'accepted', managedId: machine.id } });
                        if (!admitted.ok) throw new Error('Home wake operation was not admitted');
                        const receipt = ManagedIntentResultSchema.parse(admitted.result);
                        if (receipt.kind !== 'accepted' || !receipt.operation) throw new Error('Home wake needs an operation receipt');
                        const operation = await operations.runner.waitForCompletion({ accountId, machineId: controller.machineId },
                            receipt.operation.operationId);
                        expect(operation).toMatchObject({ state: 'succeeded', result: { kind: 'accepted', managedId: machine.id } });
                        return admitted;
                    });
                    wakeRuns.push(finished);
                    return finished;
                },
                onUnavailable: error => { wakeErrors.push(error); },
            });
            // Home can publish its committed settlement before the reply
            // reaches the operation that issued the native effect.
            const notifyWakeSettlement = vi.fn(() => policy.notifyChanged({ currentnessOnly: true }));
            onWakeReport = notifyWakeSettlement;
            try {
                await policy.notifyChanged();
                expect(wakeRuns).toHaveLength(1);
                await Promise.all(wakeRuns);
                expect(notifyWakeSettlement).toHaveBeenCalledTimes(1);
                expect(wakeErrors).toEqual([]);
                expect(applyNativeStart).toHaveBeenCalledTimes(1);
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id }, select: { observation: true } }))
                    .toMatchObject({ observation: { power: 'running' } });
                // READY194: the controller has finished waking the native guest,
                // and its daemon has yet to register. The four Sends still wait.
                expect(await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { active: true } }))
                    .toEqual({ active: false });
                expect((await census()).targets).toEqual([]);
                await policy.notifyChanged();
                expect(wakeRuns).toHaveLength(1);
            } finally { await policy.stop(); }

            await db.machine.update({ where: { id: machineId }, data: { active: true } });
            const spawn = vi.fn<Parameters<typeof activatePendingInactiveSession>[0]['spawnSessionForInternalResume']>(
                async (options, admission) => {
                    const input = inputs.find(candidate => candidate.sessionId === options.existingSessionId);
                    if (!input) throw new Error('The recovered Session did not have an accepted Send');
                    expect(options).toMatchObject({ machineId, existingSessionId: input.sessionId });
                    expect(admission).toMatchObject({ requestId: input.localId, requestedAt: expect.any(Number) });
                    const publisherAuthority = await publish(input.sessionId);
                    const host = { actorUserId: accountId, sessionId: input.sessionId, publisherAuthority };
                    expect(await materializeNextPendingMessage({ ...host, deliveryState: 'provider',
                        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
                        .toMatchObject({ ok: true, didMaterialize: true, message: { localId: input.localId } });
                    const turnId = randomUUID();
                    expect(await applySessionTurnMutation({ actorUserId: accountId, authentication, mutation: {
                        v: 1, sessionId: input.sessionId, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now(),
                    } })).toMatchObject({ ok: true });
                    expect(await resolveAcceptedPendingDelivery({ ...host, localId: input.localId,
                        acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
                    return { type: 'success', sessionId: input.sessionId };
                });
            const recovery = createPendingSessionActivationRecovery({ token,
                activate: async hint => {
                    expect(await activatePendingInactiveSession({ credentials, machineId, sessionId: hint.sessionId,
                        requestId: hint.requestId, pendingVersion: hint.pendingVersion, spawnSessionForInternalResume: spawn }))
                        .toEqual({ status: 'activated' });
                },
                warn: (_message, _hint, error) => { throw error; },
            });
            await runWithServerHttpBaseUrl(origin, () => recovery.recoverAfterConnect());
            expect(spawn).toHaveBeenCalledTimes(inputs.length);
            const committed = await db.sessionMessage.findMany({ where: { OR: inputs.map(({ sessionId, localId }) => ({ sessionId, localId })) },
                select: { sessionId: true, localId: true } });
            const queued = await db.sessionPendingMessage.count({ where: { status: 'queued',
                sessionId: { in: inputs.map(input => input.sessionId) } } });
            expect({ delivered: committed.length, queued }).toEqual({ delivered: 4, queued: 0 });
            expect(committed).toEqual(expect.arrayContaining(inputs.map(({ sessionId, localId }) => ({ sessionId, localId }))));
            expect((await census()).targets).toEqual([]);
        } finally { await app.close(); restoreEnv(envBefore); }
    });

    it.each([false, true])('retains controller-free explicit Send independently of unattended wake choice (%s)', async wakeOnAcceptedMessage => {
        const test = await setup();
        await db.managedMachine.update({ where: { id: test.row.id }, data: {
            controllerMachineId: null, controllerInstallationId: null, wakeOnAcceptedMessage,
        } });
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const localId = randomUUID();
        const input = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId, targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'kept on the original Session' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            const retained = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(mapPendingActivationAuthorization(retained)?.managedWakeTargetV1).toMatchObject({
                managedId: test.row.id, enrolledMachineId: test.guest.id,
                origin: { kind: 'session-input', session: { sessionId: session.id }, pendingRequestId: localId },
            });
            const request = { homeId, controller: { machineId: test.controller.id, installationId: test.controller.installationId! } };
            expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request })).targets).toHaveLength(wakeOnAcceptedMessage ? 1 : 0);
            // A classified managed-row wake must discover accepted input through
            // the same exact census that supplies its current scheduling row.
            await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
                const exact = await measure('exact-managed-wake', () => app.inject({ method: 'POST',
                    url: '/v1/machines/managed/controller/policies', headers: { 'x-test-user-id': test.account.id },
                    payload: { ...request, managedId: test.row.id,
                        proof: createManagedPolicyCensusProofV1({ ...request, custodianAccountId: test.account.id,
                            privateKey: test.controllerKeys.secretKey }) } }));
                expect(exact.value.statusCode, exact.value.body).toBe(200);
                expect(exact.value.json().machines.map((machine: { id: string }) => machine.id)).toEqual([test.row.id]);
                expect(exact.value.json().targets).toHaveLength(wakeOnAcceptedMessage ? 1 : 0);
                if (wakeOnAcceptedMessage) expect(exact.value.json().targets[0]).toMatchObject({
                    managedId: test.row.id, origin: { kind: 'session-input', pendingRequestId: localId },
                });
                expect(exact.queries.filter(query => query.model === 'managedMachine' && query.method === 'findMany')
                    .every(query => query.rows <= 1)).toBe(true);
            });
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{ localId,
                status: 'queued', deliveryState: null, content: input.content }] });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                .toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false } });
            expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request })).targets).toEqual([]);
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{ localId,
                status: 'queued', deliveryState: null, content: input.content }] });
        } finally { restoreEnv(envBefore); }
    });

    it('publishes accepted input to the installed controller after unused retention stops its guest', async () => {
        const test = await setup();
        await db.managedMachine.update({ where: { id: test.row.id }, data: {
            intentRevision: 7, retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' },
        } });
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const input = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained input' } } } } as const;
        const env = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        // Outbound Socket.IO delivery is the boundary; admission and publication remain real.
        const emitted = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(() => {});
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            const result = await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true });
            expect(result).toMatchObject({ ok: true, didUpdate: true });
            if (!result.ok || !result.activationTarget) throw new Error('Expected armed activation');
            expect(await db.accountChange.findFirst({ where: { accountId: test.account.id,
                kind: 'account', entityId: test.row.id } })).toMatchObject({
                hint: { managedMachinePolicy: true, machineId: test.controller.id },
            });
            await emitPendingChanged({ sessionId: session.id, changedByAccountId: test.account.id,
                pendingCount: result.pendingCount, pendingVersion: result.pendingVersion,
                recipientCursors: result.recipientCursors, activationTarget: result.activationTarget });
            expect(emitted).toHaveBeenCalledWith(expect.objectContaining({
                recipientFilter: { type: 'machine-only', machineId: test.controller.id },
                payload: expect.objectContaining({ body: expect.objectContaining({ managedWakeTargetV1:
                    expect.objectContaining({ managedId: test.row.id, expectedIntentRevision: 7 }) }) }),
            }));
        } finally { emitted.mockRestore(); restoreEnv(env); }
    });

    async function sealWakeFixture(test: Awaited<ReturnType<typeof setup>>,
        launch: RetainedManagedLaunchSnapshotV1, resource: NonNullable<ManagedMachineFullV1['resource']>) {
        const presetId = randomUUID();
        const rotated = await createRotatedE2eeAccount({ existingAccountId: test.account.id });
        const census = await readMachinePresetRecipientCensus({ accountId: test.account.id,
            input: { homeId, owner: { kind: 'account', accountId: test.account.id } } });
        if (census?.kind !== 'ready') throw new Error('Expected the preset encryption recipient');
        const dataKey = tweetnacl.randomBytes(32);
        const sealed = await sealManagedMachinePresetContentV1({ presetId, homeId, mode: 'e2ee', actor: null,
            copyDataKey: dataKey, randomBytes: tweetnacl.randomBytes, recipientCensus: census.recipients,
            content: { v: 1, name: launch.name, launch } });
        await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: test.account.id, name: '',
            launch: storeOpaquePresetLaunch({ ...sealed, recipients: [...sealed.recipients], contentEncryptionMode: 'e2ee' }) } });
        const retained = replaceManagedMachinePresetLaunchNameV1({
            mode: 'e2ee', presetId, dataKey, content: sealed.content, randomBytes: tweetnacl.randomBytes,
            launchName: launch.name, nativeResult: { kind: 'bound', resource },
        });
        expect(retained?.t).toBe('encrypted');
        if (!retained) throw new Error('Expected the persisted bound allocation');
        const stored = await db.managedMachine.update({ where: { id: test.row.id }, data: {
            presetId, presetRevision: 1, resource: Prisma.DbNull,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: retained, recipients: [...sealed.recipients] }),
        } });
        expect(readManagedLaunchReadableByHome(stored)).toBeUndefined();
        return { type: 'dataKey' as const, publicKey: rotated.retiredContent.publicKey,
            machineKey: rotated.retiredContent.secretKey, contentRoot: rotated.rotatedRoot };
    }

    it('offers queued input for a sealed allocation to a Full installation without a provider declaration', async () => {
        const test = await setup('e2ee');
        const native = createProviderStandIn({ nativeTransport: false, supportedIntents: ['start', 'resume'] });
        const runnerKeys = installationKeyPairFixture();
        const runner = await db.machine.create({ data: {
            id: randomUUID(), accountId: test.account.id, installationId: randomUUID(), active: true,
            lastActiveAt: new Date(), accessClass: 'full', installationMlDsa65PublicKey: new Uint8Array(runnerKeys.publicKey),
            metadata: test.controller.metadata, dataEncryptionKey: test.controller.dataEncryptionKey,
        } });
        const provider = { pluginId: native.manifest.id, localId: 'vm' };
        const launch = { provider, schemaVersion: 1, name: 'Retained', choices: {} };
        const resource = { contributionRef: provider, schemaVersion: 1, value: {} };
        await sealWakeFixture(test, launch, resource);
        await db.machine.update({ where: { id: test.controller.id }, data: { active: false } });
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0({
                machineId: test.guest.id, path: '/workspace',
            }, test.machineKey)), 'base64'), encryptionMode: 'e2ee', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const message = { role: 'user', content: { type: 'text', text: 'Keep this input while the computer sleeps' } };
        const input = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id, messageRole: 'user',
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'encrypted',
                c: encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(message, test.machineKey)), 'base64'),
            } } as const;
        expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
        expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({
            ok: true, didUpdate: true, activationTarget: { authorization: {
                status: 'waiting', managedWakeTargetV1: { managedId: test.row.id },
            } },
        });
        expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
            .toMatchObject([{ localId: input.localId, status: 'queued' }]);

        const publication = await db.accountChange.findUniqueOrThrow({ where: {
            accountId_kind_entityId: { accountId: test.account.id, kind: 'account', entityId: test.row.id },
        } });
        expect(publication.hint).toMatchObject({ managedMachinePolicy: true });

        const controller = { machineId: runner.id, installationId: runner.installationId! };
        const proof = createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
            privateKey: runnerKeys.secretKey });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                headers: { 'x-test-user-id': test.account.id }, payload: { homeId, controller, proof } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ targets: [{
                managedId: test.row.id, enrolledMachineId: test.guest.id,
                origin: { kind: 'session-input', pendingRequestId: input.localId, session: { sessionId: session.id } },
            }] });
        });
    });

    it('keeps idle signed wake discovery flat with 1 or 20 sleeping computers under another online manager', async () => {
        const test = await setup();
        const keys = installationKeyPairFixture();
        const candidate = await db.machine.create({ data: {
            id: randomUUID(), accountId: test.account.id, installationId: randomUUID(), active: true,
            lastActiveAt: new Date(), accessClass: 'full', installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: test.controller.metadata, dataEncryptionKey: test.controller.dataEncryptionKey,
        } });
        const controller = { machineId: candidate.id, installationId: candidate.installationId! };
        const proof = createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
            privateKey: keys.secretKey });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const count = async (label: string) => {
                const census = await measure(label, () => app.inject({ method: 'POST',
                    url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': test.account.id }, payload: { homeId, controller, proof },
                }));
                expect(census.value.statusCode, census.value.body).toBe(200);
                expect(census.value.json()).toMatchObject({ machines: [], targets: [] });
                return census.queries.length;
            };
            const one = await count('idle-wake-1');
            for (let index = 1; index < 20; index++) {
                const guest = await db.machine.create({ data: { id: randomUUID(), accountId: test.account.id,
                    active: false, metadata: test.guest.metadata, dataEncryptionKey: test.guest.dataEncryptionKey } });
                await db.managedMachine.create({ data: { homeId, custodianAccountId: test.account.id,
                    controllerMachineId: test.controller.id, controllerInstallationId: test.controller.installationId,
                    admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
                    launch: test.row.launch as Prisma.InputJsonValue, resource: test.row.resource as Prisma.InputJsonValue,
                    enrolledMachineId: guest.id, desired: 'stop', retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: true, observation: test.row.observation as Prisma.InputJsonValue } });
            }
            expect(await count('idle-wake-20')).toBe(one);
        });
    });

    it('reuses the admitted installation for signed policy census and preset binding', async () => {
        const test = await setup();
        const controller = { machineId: test.controller.id, installationId: test.controller.installationId! };
        const proof = createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
            privateKey: test.controllerKeys.secretKey });
        const base = { homeId, controller, proof };
        const runId = randomUUID();
        const bind = { managedId: test.row.id, enrolledMachineId: test.guest.id };
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            for (const [phase, route, payload, expected] of [
                ['broad', 'policies', base, { machines: [{ id: test.row.id }] }],
                ['exact', 'policies', { ...base, managedId: test.row.id }, { machines: [{ id: test.row.id }] }],
                ['run', 'bind-preset-run', { ...base, ...bind, runId }, { code: 'admission_unavailable' }],
            ] as const) {
                const observed = await measure(`signed-managed-controller-${phase}`, () => app.inject({
                    method: 'POST', url: `/v1/machines/managed/controller/${route}`,
                    headers: { 'x-test-user-id': test.account.id }, payload,
                }));
                expect.soft(observed.value.json()).toMatchObject(expected);
                expect.soft(observed.queries.filter(query => query.model === 'machine'
                    && (query.method === 'findUnique' || query.method === 'findUniqueOrThrow')), phase).toHaveLength(1);
            }
        });
    });

    it.runIf(process.env.HAPPIER_DB_PROVIDER === 'postgres')('reads the signed managed policy census and wake worklist in one snapshot', async () => {
        const { measurePostgresCreate } = await import('./managedProjectionVolume.composed.testkit');
        const test = await setup();
        const controller = { machineId: test.controller.id, installationId: test.controller.installationId! };
        const proof = createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
            privateKey: test.controllerKeys.secretKey });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            for (const managedId of [undefined, test.row.id]) {
                const census = await measurePostgresCreate(() => app.inject({ method: 'POST',
                    url: '/v1/machines/managed/controller/policies', headers: { 'x-test-user-id': test.account.id },
                    payload: { homeId, controller, proof, ...(managedId ? { managedId } : {}) } }));
                expect(census.value.statusCode, census.value.body).toBe(200);
                expect(census.value.json()).toMatchObject({ machines: [{ id: test.row.id }], targets: [] });
                const transactions = census.statements.filter(sql => /^COMMIT\b/u.test(sql)).length;
                console.info('MANAGED_POLICY_CENSUS_TRANSACTIONS', JSON.stringify({ exact: managedId !== undefined, transactions }));
                expect.soft(transactions).toBe(1);
            }
        });
    });

    it.runIf(process.env.HAPPIER_DB_PROVIDER === 'postgres')('serves authenticated controller reads within one PostgreSQL snapshot each', async () => {
        const { measurePostgresCreate } = await import('./managedProjectionVolume.composed.testkit');
        const test = await setup();
        await publishWakeDeclaration(test);
        const correlation = { homeId, managedId: test.row.id, controller: test.target.controller,
            requestId: test.row.admittedActionRequestId, expectedIntentRevision: test.row.intentRevision };
        await withAuthenticatedTestApp((app: ServerFastify) => {
            // The authentication fixture supplies the HTTP middleware's exact signed Action facts.
            app.addHook('onRequest', async request => {
                Object.assign(request, { externalActionExecutionAuthorized: true,
                    externalActionExecutionMachineId: test.controller.id,
                    externalActionEffectActionId: 'machines.managed.acquire',
                    externalActionExecutionRequestId: correlation.requestId,
                    externalActionExecutionCustodianAccountId: test.account.id });
            });
            registerManagedMachineRoutes(app);
        }, async app => {
            for (const name of ['context', 'current', 'enrollment-context']) {
                const read = await measurePostgresCreate(() => app.inject({ method: 'POST',
                    url: `/v1/machines/managed/controller/${name}`, headers: { 'x-test-user-id': test.account.id },
                    payload: { ...correlation, ...(name === 'enrollment-context' ? { resource: test.row.resource } : {}) } }));
                expect(read.value.statusCode, read.value.body).toBe(200);
                expect(read.value.json()).toMatchObject({ machine: { id: test.row.id } });
                const transactions = read.statements.filter(sql => /^COMMIT\b/u.test(sql)).length;
                console.info('MANAGED_CONTROLLER_READ_TRANSACTIONS', JSON.stringify({ name, transactions }));
                expect.soft(transactions).toBe(1);
            }
        });
    });

    it.each([false, true])('reads selected current resources without fleet wake discovery (controller-free: %s)', async controllerFree => {
        const test = await setup();
        const controller = { machineId: test.controller.id, installationId: test.controller.installationId! };
        const ids = [test.row.id];
        for (let index = 0; index < 3; index += 1) {
            const other = await setup();
            await db.managedMachine.update({ where: { id: other.row.id }, data: { custodianAccountId: test.account.id,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId } });
            ids.push(other.row.id);
        }
        if (controllerFree) await db.managedMachine.update({ where: { id: test.row.id }, data: {
            controllerMachineId: null, controllerInstallationId: null,
        } });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const read = (managedId?: string, accountId = test.account.id) => app.inject({ method: 'POST',
                url: '/v1/machines/managed/controller/policies', headers: { 'x-test-user-id': accountId },
                payload: { homeId, controller, ...(managedId ? { managedId } : {}),
                    proof: createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
                        privateKey: test.controllerKeys.secretKey }) } });
            const exact = await measure('exact-managed-currentness', () => read(test.row.id));
            expect(exact.value.statusCode, exact.value.body).toBe(200);
            expect(exact.value.json().machines.map((machine: { id: string }) => machine.id)).toEqual([test.row.id]);
            expect(exact.value.json().targets).toEqual([]);
            expect(exact.queries.filter(query => query.model === 'managedMachine' && query.method === 'findMany')
                .reduce((sum, query) => sum + query.rows, 0)).toBeLessThanOrEqual(2);
            const foreign = await setup();
            const readBatch = (extra = {}) => app.inject({ method: 'POST',
                url: '/v1/machines/managed/controller/policies', headers: { 'x-test-user-id': test.account.id },
                payload: { homeId, controller, managedIds: [test.row.id, ids[1], foreign.row.id, 'missing-managed-row'],
                    proof: createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
                        privateKey: test.controllerKeys.secretKey }), ...extra } });
            const batch = await measure('selected-managed-currentness', readBatch);
            expect(batch.value.statusCode, batch.value.body).toBe(200);
            expect(batch.value.json().machines.map((machine: { id: string }) => machine.id).sort()).toEqual([test.row.id, ids[1]].sort());
            expect(batch.value.json().targets).toEqual([]);
            expect(batch.queries.filter(query => query.model === 'managedMachine' && query.method === 'findMany')
                .map(query => query.rows)).toEqual([2, 2]);
            for (const extra of [{ managedId: test.row.id }, { target: { requesterAccountId: test.account.id } },
                { includeNativeCredentialBindings: true }, { managedIds: [] }]) {
                expect((await readBatch(extra)).statusCode).toBe(400);
            }
            if (!controllerFree) {
                const fleet = await measure('scheduler-managed-census', () => read());
                expect(fleet.value.statusCode, fleet.value.body).toBe(200);
                expect(fleet.value.json().machines.map((machine: { id: string }) => machine.id).sort()).toEqual(ids.sort());
                expect(fleet.queries.some(query => query.model === 'session')).toBe(true);
                expect(fleet.queries.some(query => query.model === 'automationRun')).toBe(true);
            }
            // A placed Session observes its exact allocation after Delete has settled,
            // while the scheduler must stop treating that row as available work.
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                allocation: 'confirmed-absent', desired: 'delete', archivedAt: new Date(),
            } });
            const absent = await read(test.row.id);
            expect(absent.statusCode, absent.body).toBe(200);
            expect(absent.json().machines).toEqual([expect.objectContaining({
                id: test.row.id, allocation: 'confirmed-absent', desired: 'delete',
            })]);
            const afterDelete = await read();
            expect(afterDelete.statusCode, afterDelete.body).toBe(200);
            expect(afterDelete.json().machines.map((machine: { id: string }) => machine.id)).not.toContain(test.row.id);

            const stranger = await setup();
            expect((await read(test.row.id, stranger.account.id)).statusCode).toBe(403);
            for (const invalid of [
                { homeId: `srv_${'e'.repeat(32)}`, controller, privateKey: test.controllerKeys.secretKey, status: 403 },
                { homeId, controller: { ...controller, installationId: randomUUID() }, privateKey: test.controllerKeys.secretKey, status: 409 },
                { homeId, controller, privateKey: test.guestKeys.secretKey, status: 403 },
            ]) {
                const denied = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': test.account.id }, payload: { homeId: invalid.homeId,
                        controller: invalid.controller, managedId: test.row.id,
                        proof: createManagedPolicyCensusProofV1({ ...invalid, custodianAccountId: test.account.id }) } });
                expect(denied.statusCode, denied.body).toBe(invalid.status);
            }
            if (controllerFree) {
                await db.managedMachine.update({ where: { id: ids[1] }, data: {
                    controllerMachineId: null, controllerInstallationId: null,
                } });
                // A different retained guest is not the Account's private daemon
                // and cannot inspect this resource as its executor.
                const guestController = { machineId: test.guest.id, installationId: test.guest.installationId! };
                const wrongGuest = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': test.account.id }, payload: { homeId, controller: guestController, managedId: ids[1],
                        proof: createManagedPolicyCensusProofV1({ homeId, controller: guestController,
                            custodianAccountId: test.account.id, privateKey: test.guestKeys.secretKey }) } });
                expect(wrongGuest.statusCode, wrongGuest.body).toBe(200);
                expect(wrongGuest.json().machines).toEqual([]);
            }
        });
    });

    it.each([false, true])('lets the enrolled guest census read its controller-free Stop policy without acquiring another resource (exact: %s)', async exact => {
        const test = await setup();
        await db.managedMachine.update({ where: { id: test.row.id }, data: { controllerMachineId: null,
            controllerInstallationId: null, desired: 'start', retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' } } });
        const other = await setup();
        await db.managedMachine.update({ where: { id: other.row.id }, data: { custodianAccountId: test.account.id,
            controllerMachineId: null, controllerInstallationId: null } });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const controller = { machineId: test.guest.id, installationId: test.guest.installationId! };
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                headers: { 'x-test-user-id': test.account.id }, payload: { homeId, controller,
                    ...(exact ? { managedId: test.row.id } : {}),
                    proof: createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
                        privateKey: test.guestKeys.secretKey }) } });
            expect(response.statusCode).toBe(200);
            expect(response.json().machines.map((machine: { id: string }) => machine.id)).toEqual([test.row.id]);
            expect(response.json().targets).toEqual([]);

            // The same guest on a preset Home started with its own credential: Home stops it, so the guest gets no policy work.
            const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Cloud computer',
                launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud computer', choices: {} } } }, recipients: [] });
            const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: test.account.id, name: '', launch } });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { presetId: preset.id, presetRevision: 1, launch,
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
            const homeRun = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                headers: { 'x-test-user-id': test.account.id }, payload: { homeId, controller,
                    ...(exact ? { managedId: test.row.id } : {}),
                    proof: createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: test.account.id,
                        privateKey: test.guestKeys.secretKey }) } });
            expect(homeRun.statusCode, homeRun.body).toBe(200);
            expect(homeRun.json().machines).toEqual([]);
        });
    });

    it.each([
        { power: 'stopped', reachable: false, wakeOnAcceptedMessage: true, arms: true },
        // A computer that answers opens the Session itself, for whoever the owner lets steer (451ba621644).
        { power: 'running', reachable: true, wakeOnAcceptedMessage: true, arms: false },
        { power: 'running', reachable: false, wakeOnAcceptedMessage: true, arms: true },
        { power: 'stopped', reachable: false, wakeOnAcceptedMessage: false, arms: false },
    ] as const)('keeps collaborator input queued unless the computer answers or managed wake applies ($power, reachable=$reachable, wake=$wakeOnAcceptedMessage)', async ({ power, reachable, wakeOnAcceptedMessage, arms }) => {
        const test = await setup();
        await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage,
            observation: { observedAt: 1, availability: 'present', power, storage: 'retained' },
        } });
        const managed = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        expect(managed.observation).toMatchObject({ availability: 'present', power });
        expect(projectManagedMachine(managed).submittedNativeEffect).toBeUndefined();
        const collaborator = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: test.guest.id }, data: {
            active: reachable,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: test.account.id,
            accountId: collaborator.id, accessLevel: 'edit', canApprovePermissions: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const localId = randomUUID();
        const input = { actorUserId: collaborator.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId, targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'collaborator accepted input' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            const retained = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(retained.pendingActivationRequestId).toBe(arms || reachable ? localId : null);
            if (arms) {
                expect(mapPendingActivationAuthorization(retained)?.managedWakeTargetV1).toMatchObject({
                    managedId: test.row.id, enrolledMachineId: test.guest.id,
                    origin: { kind: 'session-input', session: { sessionId: session.id }, pendingRequestId: localId },
                });
            }
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{ localId,
                status: 'queued', deliveryState: null, content: input.content }] });
            expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId,
                controller: { machineId: test.controller.id, installationId: test.controller.installationId! } } })).targets).toHaveLength(arms ? 1 : 0);
            if (arms) {
                await db.managedMachine.update({ where: { id: test.row.id }, data: {
                    observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' },
                } });
                await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId,
                    controller: { machineId: test.controller.id, installationId: test.controller.installationId! } } })).targets).toEqual([]);
                await db.managedMachine.update({ where: { id: test.row.id }, data: {
                    observation: { observedAt: 3, availability: 'present', power, storage: 'retained' },
                } });
                await db.machine.update({ where: { id: test.guest.id }, data: { active: reachable } });
            }
            expect(await updatePendingRequestedAction({ ...input, requestedAction: { v: 1, kind: 'enqueue' },
                resumeWhenAvailable: true })).toMatchObject({ ok: true });
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).pendingActivationRequestId)
                .toBe(arms || reachable ? localId : null);
            await expect(readManagedWakeTargets({ actorAccountId: collaborator.id, request: { homeId,
                controller: { machineId: test.controller.id, installationId: test.controller.installationId! } } }))
                .rejects.toMatchObject({ code: 'permission_denied' });
            const authored = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                sessionId_localId: { sessionId: session.id, localId },
            } });
            expect(authored.authorAccountId).toBe(collaborator.id);
            expect(authored.inputAdmissionReceipt).toMatchObject({ actorAccountId: collaborator.id,
                sessionRelationship: 'sharedEditor', admittedTarget: { accountId: test.account.id,
                    sessionId: session.id, machineId: test.guest.id } });

            const ordinaryGuest = await db.machine.create({ data: { id: randomUUID(), accountId: test.account.id,
                installationId: randomUUID(), metadata: test.guest.metadata, dataEncryptionKey: test.guest.dataEncryptionKey,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } } } });
            const ordinarySession = await db.session.create({ data: { accountId: test.account.id,
                tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: ordinarySession.id, createdByAccountId: test.account.id,
                accountId: collaborator.id, accessLevel: 'edit', canApprovePermissions: false } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
                sessionId: ordinarySession.id, machineId: ordinaryGuest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
            // The owner's ordinary computer is asked only while it answers.
            const send = async (ordinaryLocalId: string) => {
                expect(await enqueuePendingMessage({ ...input, sessionId: ordinarySession.id,
                    targetMachineId: ordinaryGuest.id, localId: ordinaryLocalId })).toMatchObject({ ok: true });
                return (await db.session.findUniqueOrThrow({ where: { id: ordinarySession.id } })).pendingActivationRequestId;
            };
            await db.machine.update({ where: { id: ordinaryGuest.id }, data: { active: false } });
            expect(await send(randomUUID())).toBeNull();
            await db.machine.update({ where: { id: ordinaryGuest.id }, data: { active: true } });
            const answered = randomUUID();
            expect(await send(answered)).toBe(answered);
        } finally { restoreEnv(envBefore); }
    });

    it.each(['manage', 'use'] as const)('publishes accepted requester Pending activation to its foreign managed controller Account (guest %s)', async role => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Use-only requesters can submit work to the guest without access to its controller.
        for (const machine of role === 'manage' ? [test.controller, test.guest] : [test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: role === 'manage' ? 'admin' : 'view',
        }));
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: {
            accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false,
        } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId: requester.id, sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext',
        }))).toMatchObject({ ok: true });
        const localId = randomUUID();
        const authentication = createPresentUserSessionAccessAuthentication();
        const input = { actorUserId: requester.id, authentication, sessionId: session.id, localId,
            targetMachineId: test.guest.id, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'accepted wake' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            const enqueue = await enqueuePendingMessage(input);
            expect(enqueue, JSON.stringify(enqueue)).toMatchObject({ ok: true, activationTarget: {
                accountId: requester.id, managedControllerPublication: { accountId: test.account.id, cursor: expect.any(Number) },
            } });
            const reconnect = () => readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId,
                controller: { machineId: test.controller.id, installationId: test.controller.installationId! } } });
            expect((await reconnect()).targets).toMatchObject([{ managedId: test.row.id,
                origin: { kind: 'session-input', session: { sessionId: session.id } } }]);
            const target = (await reconnect()).targets[0]!;
            await expect(inTx(tx => assertManagedWakeOriginCurrentInTx(tx, { row: test.row, target })))
                .resolves.toBeUndefined();
            if (role === 'use') {
                expect(await inTx(tx => resolveManagedWakeTargetInTx(tx, { actorAccountId: requester.id,
                    machineId: test.guest.id, origin: test.target.origin }))).toBeUndefined();
            }
            expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
                accountId: test.account.id, kind: 'account', entityId: test.row.id,
            } } })).toMatchObject({ hint: { managedMachinePolicy: true, machineId: test.controller.id },
                cursor: enqueue.ok && 'activationTarget' in enqueue
                ? enqueue.activationTarget?.managedControllerPublication?.cursor : undefined });
            const replaced = await updatePendingRequestedAction({ actorUserId: requester.id, authentication,
                sessionId: session.id, localId, requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
            expect(replaced).toMatchObject({ ok: true, didUpdate: true, activationTarget: {
                managedControllerPublication: { accountId: test.account.id, cursor: expect.any(Number) },
            } });
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
            // Owner withdrawal of automatic wake takes effect at the next admission.
            await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false } });
            expect(await updatePendingRequestedAction({ actorUserId: requester.id, authentication,
                sessionId: session.id, localId, requestedAction: { v: 1, kind: 'send_now' } }))
                .toMatchObject({ ok: true, activationTarget: { accountId: requester.id } });
            const sessionAfter = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(sessionAfter.pendingActivationManagedTarget).toBeNull();
            expect((await reconnect()).targets).toEqual([]);
        } finally { restoreEnv(envBefore); }
    });

    it('retains a managed wake against ordinary runtime failure until compute is observed running', async () => {
        const test = await setup();
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const input = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: {
                role: 'user', content: { type: 'text', text: 'retained original input' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        sessionPendingRoutes(app); await app.ready();
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true });
            const armed = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            const queued = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
            const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const report = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending/activation/fail`,
                headers: { authorization: `Bearer ${token}` }, payload: { requestId: input.localId,
                    requestedAt: armed.pendingActivationRequestedAt!.getTime(), failureCode: 'runtime_start_failed' } });
            const waiting = await report();
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect(waiting.json()).toEqual({ ok: true, didFail: false });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(armed);
            // Once compute runs, the ordinary runtime owner can report its
            // genuine Agent startup refusal against this same authorization.
            await db.managedMachine.update({ where: { id: test.row.id }, data: { observation: {
                observedAt: 2, availability: 'present', power: 'running', storage: 'retained' } } });
            const failed = await report();
            expect(failed.statusCode, failed.body).toBe(200);
            expect(failed.json()).toEqual({ ok: true, didFail: true });
            expect(mapPendingActivationAuthorization(await db.session.findUniqueOrThrow({ where: { id: session.id } })))
                .toMatchObject({ status: 'failed', failureCode: 'runtime_start_failed' });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } })).toEqual(queued);
        } finally { await app.close(); restoreEnv(envBefore); }
    });

    it.each(['managed_start_refused', 'managed_start_denied', 'managed_start_expired', 'managed_start_failed'] as const)(
        'settles an exact signed pre-admission wake failure and permits same-input rearm (%s)', async failureCode => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin',
        }));
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }));
        const input = { actorUserId: requester.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: {
                role: 'user', content: { type: 'text', text: 'original queued input' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerManagedMachineRoutes(app); await app.ready();
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true });
            const original = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
            const first = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            const authorization = mapPendingActivationAuthorization(first);
            const target = authorization?.managedWakeTargetV1;
            if (!authorization || !target) throw new Error('Missing admitted managed target');
            const body = ManagedPendingActivationFailureRequestV1Schema.parse({ target, failureCode });
            const path = '/v1/machines/managed/controller/activation-failed';
            const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const invoke = (proofPath = path) => app.inject({ method: 'POST', url: path, payload: body, headers: {
                ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}`,
                [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(createManagedPolicyProofV1({
                    correlation: { homeId, managedId: test.row.id, controller: target.controller,
                        expectedIntentRevision: target.expectedIntentRevision, requestId: randomUUID() },
                    purpose: { kind: 'accepted-input-start', target }, resource: ManagedResourceV1Schema.parse(test.row.resource),
                    custodianAccountId: test.account.id, path: proofPath, body, privateKey: test.controllerKeys.secretKey,
                })),
            } });
            // Mis-bound proof cannot settle an authorization even with the same signer.
            expect((await invoke('/v1/machines/managed/controller/admit-policy')).statusCode).toBe(403);
            expect(mapPendingActivationAuthorization(await db.session.findUniqueOrThrow({ where: { id: session.id } })))
                .toMatchObject({ status: 'waiting' });
            const failed = await invoke();
            expect(failed.statusCode, failed.body).toBe(200);
            expect(failed.json()).toEqual({ ok: true, didFail: true });
            const projected = mapPendingActivationAuthorization(await db.session.findUniqueOrThrow({ where: { id: session.id } }));
            expect(PendingActivationAuthorizationV1Schema.parse(projected)).toMatchObject({ requestId: input.localId,
                requestedAt: authorization.requestedAt, status: 'failed', failureCode, managedWakeTargetV1: target });
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{ localId: input.localId,
                status: 'queued', activationHoldReason: 'resume_not_requested' }] });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true, didUpdate: true });
            const retried = mapPendingActivationAuthorization(await db.session.findUniqueOrThrow({ where: { id: session.id } }));
            expect(retried).toMatchObject({ requestId: input.localId, status: 'waiting' });
            expect(retried!.requestedAt).toBeGreaterThan(authorization.requestedAt);
            expect((await invoke()).json()).toEqual({ ok: true, didFail: false });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } })).toEqual(original);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
        } finally { await app.close(); restoreEnv(envBefore); }
    });

    it.each(['view', 'admin'] as const)('explains stopped managed enqueue custody without inventing activation (%s)', async level => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level,
        }));
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: {
            accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false,
        } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId: requester.id, sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext',
        }))).toMatchObject({ ok: true });
        const authentication = createPresentUserSessionAccessAuthentication();
        const input = { actorUserId: requester.id, authentication, sessionId: session.id, localId: randomUUID(),
            targetMachineId: test.guest.id, requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'accepted while stopped' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            const expected = 'resume_not_requested';
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{
                localId: input.localId, status: 'queued', deliveryState: null, activationHoldReason: expected,
            }] });
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                const response = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/pending`,
                    headers: { 'x-test-user-id': requester.id } });
                expect(response.statusCode).toBe(200);
                const pending = response.json().pending[0];
                expect(pending.localId).toBe(input.localId);
                expect(PendingActivationHoldReasonV1Schema.parse(pending.activationHoldReason)).toBe(expected);
            });
            const before = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(before.pendingActivationRequestId).toBeNull();
            expect(before.pendingActivationManagedTarget).toBeNull();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                .toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
            // The ordinary Process-when-online owner, not inspection, changes authorization.
            expect(await updatePendingRequestedAction({ ...input, requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true }))
                .toMatchObject({ ok: true });
            const authorized = await listPendingMessages(input);
            if (!authorized.ok) throw new Error('Accepted queue disappeared');
            expect(authorized.pending[0]).not.toHaveProperty('activationHoldReason');
            const first = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(await inTx(tx => markPendingActivationAuthorizationFailedInTx({ tx, sessionId: session.id,
                requestId: input.localId, requestedAt: first.pendingActivationRequestedAt!, failureCode: 'managed_start_failed' }))).toBe(true);
            // A terminal wake is history, not an outstanding resume request. Keep
            // the original input and expose its current authorization prerequisite.
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{
                localId: input.localId, status: 'queued', deliveryState: null, content: input.content, activationHoldReason: expected,
            }] });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true, didUpdate: true });
            const retried = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(retried.pendingActivationRequestedAt!.getTime()).toBeGreaterThan(first.pendingActivationRequestedAt!.getTime());
            expect(mapPendingActivationAuthorization(retried)).toMatchObject({ requestId: input.localId, status: 'waiting' });
            expect(mapPendingActivationAuthorization(retried)?.managedWakeTargetV1).toMatchObject({
                managedId: test.row.id, enrolledMachineId: test.guest.id, controller: {
                    machineId: test.controller.id, installationId: test.controller.installationId,
                }, origin: { kind: 'session-input', pendingRequestId: input.localId,
                    requestedAt: retried.pendingActivationRequestedAt!.getTime() },
            });
            expect(await inTx(tx => markPendingActivationAuthorizationFailedInTx({ tx, sessionId: session.id,
                requestId: input.localId, requestedAt: first.pendingActivationRequestedAt!, failureCode: 'runtime_start_failed' }))).toBe(false);
            await db.managedMachine.update({ where: { id: test.row.id }, data: { observation: {
                observedAt: 20, availability: 'present', power: 'running', storage: 'retained',
            } } });
            await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
            const running = await listPendingMessages(input);
            if (!running.ok) throw new Error('Accepted queue disappeared');
            expect(running.pending[0]).not.toHaveProperty('activationHoldReason');
        } finally { restoreEnv(envBefore); }
    });

    it.each(['view', 'admin'] as const)('rearms the same failed input through registered pending Action and HTTP (%s)', async level => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level,
        }));
        await db.machine.update({ where: { id: test.guest.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: false } });
        const sourceSession = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id,
            sessionId: sourceSession.id, machineId: test.controller.id, data: 'source-private-key-ciphertext' }))).toMatchObject({ ok: true });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id,
            sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        const input = { actorUserId: requester.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id,
            requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retain this input' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        expect((await presence.registerPublisher({ socket: publisher,
            binding: { accountId: requester.id, machineId: test.controller.id, sessionId: sourceSession.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).status).toBe('registered');
        const io = createSocketRoomDiscoveryHarness(async room => room === getAccountSessionSocketRoom(requester.id, sourceSession.id) ? [publisher] : []);
        const resolveSource = (params: Readonly<{ accountId: string; sessionId: string }>) =>
            resolveCurrentSessionMachineFromServer({ io, presence, ...params });
        app.decorate('resolveCurrentSessionMachine', resolveSource);
        sessionPendingRoutes(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAutomationActionIndexRoutes(app);
        machinesRoutes(app);
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            const first = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(await inTx(tx => markPendingActivationAuthorizationFailedInTx({ tx, sessionId: session.id,
                requestId: input.localId, requestedAt: first.pendingActivationRequestedAt!, failureCode: 'managed_start_failed' }))).toBe(true);
            const before = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            const original = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
            // Import the real CLI composition without widening the server's compiler root.
            const importCli = async <T,>(path: string) => await import(path) as T;
            const { createCliActionDeps } = await importCli<{ createCliActionDeps: (options: unknown) => ActionExecutorDeps }>(
                '../../../../../cli/src/session/actions/createCliActionDeps');
            const { runWithServerHttpBaseUrl } = await importCli<{ runWithServerHttpBaseUrl: <T>(url: string, run: () => T) => T }>(
                '../../../../../cli/src/api/client/serverHttpBaseUrl');
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const actionId = ActionIdSchema.parse('session.pending.action.set');
            const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, mode: 'plain', ctx: null,
                sessionId: session.id, serverId: origin, serverHttpBaseUrl: origin, serverIdentityId: homeId,
                externalActionMachineInstallationId: test.guest.installationId,
                externalActionMachineRequestPrivateKey: test.controllerKeys.secretKey });
            const actionInput = { sessionId: session.id, localId: input.localId,
                requestedAction: input.requestedAction, resumeWhenAvailable: true, serverId: origin };
            const target = { kind: 'session' as const, sessionId: session.id };
            const requestId = randomUUID();
            const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId,
                caller: { kind: 'session', sessionId: sourceSession.id, starterDepth: 0, turnDepth: 0 },
                sourceInputId: 'original-agent-input', sourceTurnId: 'original-agent-turn',
                callerPermissionMode: 'yolo', causalPermissionAuthority: null });
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
                authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: homeId,
                machineId: test.guest.id, actionId, requestId, target,
                sessionActionOrigin, sessionActionSource: { machineId: test.controller.id, installationId: test.controller.installationId! },
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionInput }) },
                { resolveCurrentSessionMachine: resolveSource });
            const context = { surface: 'agent' as const, authority: 'account_automation' as const,
                defaultSessionId: sourceSession.id,
                externalActionTarget: target, externalActionExecutionAuthorization: authorization,
                actionCaller: sessionActionOrigin.caller, actionsSettings: normalizeActionsSettingsV1({ v: 1,
                    approvalWaivedSurfaces: { [actionId]: ['agent'] } }) };
            const missing = createActionExecutor({ ...deps, sessionPendingActionSet: undefined });
            expect(await runWithServerHttpBaseUrl(origin, () => missing.execute(actionId, actionInput, context)))
                .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(before);
            const executor = createActionExecutor(deps);
            expect(await runWithServerHttpBaseUrl(origin, () => executor.execute(actionId, actionInput, { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
                actions: { [actionId]: { enabled: false } } }) }))).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(before);
            const result = await runWithServerHttpBaseUrl(origin, () => executor.execute(actionId, actionInput, context));
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { didUpdate: true, requestedAction: input.requestedAction } });
            if (!result.ok) throw new Error('Expected same-input rearm');
            getActionSpec(actionId).outputSchema!.parse(result.result);
            const retried = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(retried.pendingActivationRequestedAt!.getTime()).toBeGreaterThan(first.pendingActivationRequestedAt!.getTime());
            expect(mapPendingActivationAuthorization(retried)).toMatchObject({ requestId: input.localId, status: 'waiting' });
            expect(mapPendingActivationAuthorization(retried)?.managedWakeTargetV1).toMatchObject({ managedId: test.row.id });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } })).toEqual(original);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                .toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
            // A retained signed root cannot outlive its installed signer.
            await db.machine.update({ where: { id: test.guest.id }, data: { installationId: randomUUID() } });
            expect(await runWithServerHttpBaseUrl(origin, () => executor.execute(actionId, actionInput, context)))
                .toMatchObject({ ok: false, errorCode: 'action_forbidden',
                    failureCause: { httpStatus: 401, phase: 'home.authorization.machine_identity' } });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(retried);
        } finally { await app.close(); restoreEnv(envBefore); }
    });

    it('retains native admission for Actions whose input may select a Machine effect', async () => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        expect(await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, { actorAccountId: requester.id,
            machineId: test.controller.id, actionId: 'providers.connections.secrets.bind' }))).toMatchObject({ kind: 'denied', code: 'custodian_only' });
    });

    async function publishWakeDeclaration(test: Awaited<ReturnType<typeof setup>>,
        providerManifest?: ReturnType<typeof createProviderStandIn>['manifest']) {
        const native = defineProtocolObject({}, { policy: 'closed' });
        const roles = defineMachineProvisionerSchemas({ launch: native, resource: native });
        const actions = [
            { id: 'check', inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: 'acquire', inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: 'bootstrap', inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: 'inspect', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: 'power', inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: 'destroy', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const manifest = providerManifest ?? PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'fixture.compute', version: '1.0.0',
            displayName: 'Compute', description: 'Finite policy preparation fixture', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {
                machineProvisioners: [{ id: 'vm', title: 'Compute', icon: 'machine', resourceKind: 'VM', schemaVersion: 1,
                    launchSchema: native.jsonSchema, resourceSchema: native.jsonSchema, platforms: ['linux'], prerequisites: [],
                    billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'resume', 'delete'] },
                    actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } }],
                actions: actions.map(action => ({ ...action, title: action.id, execution: { target: 'daemon' },
                    surfaces: ['plugin'], scopes: ['global'], dangerLevel: 'safe' })),
            } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.machine.update({ where: { id: test.controller.id }, data: { pluginMaterializationRevision: BigInt(1) } });
        await db.accountPluginIntent.upsert({ where: { accountId_pluginId: { accountId: test.account.id, pluginId: manifest.id } },
            create: { accountId: test.account.id, pluginId: manifest.id, enabled: true,
                writableCollections: [], releaseLessDeclaration: declaration }, update: {} });
        await db.pluginMachineMaterialization.create({ data: { accountId: test.account.id, serverIdentityId: homeId,
            machineId: test.controller.id, materializationId: test.controller.installationId!, pluginId: manifest.id,
            version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false,
            archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: new Date() } });
    }

    it.each(['two claimants', 'sealed claim', 'sealed without key', 'manager reconnects', 'provider refuses', 'sealed provider refuses',
        'missing plugin on daemon', 'restricted', 'other Account', 'wake disabled', 'missing declaration'] as const)(
        'handles a cross-installation wake with %s', async scenario => {
            const sealed = scenario === 'sealed claim' || scenario === 'sealed without key' || scenario === 'sealed provider refuses';
            const providerRefuses = scenario === 'provider refuses' || scenario === 'sealed provider refuses';
            const test = await setup(sealed ? 'e2ee' : 'plain');
            const previous = test.target.controller;
            let power: 'running' | 'stopped' = 'stopped';
            let destroyed = false;
            let observedAt = Date.now();
            const powerEffect = vi.fn((command: unknown) => {
                if (providerRefuses) return { kind: 'refused', code: 'native_permission_denied' } as const;
                power = command && typeof command === 'object' && 'intent' in command && command.intent === 'stop' ? 'stopped' : 'running';
                return { kind: 'confirmed' } as const;
            });
            const destroy = vi.fn(() => { destroyed = true; return { kind: 'confirmed' } as const; });
            const inspect = vi.fn(() => destroyed
                ? { availability: 'absent' as const, power: 'unknown' as const, storage: 'lost' as const, observedAt: ++observedAt }
                : { availability: 'present' as const, power, storage: 'retained' as const, observedAt: ++observedAt });
            const native = createProviderStandIn({ nativeTransport: false, supportedIntents: ['start', 'resume', 'stop', 'delete'],
                nativeRoleResults: { inspect, power: powerEffect, destroy } });
            const provider = { pluginId: native.manifest.id, localId: 'vm' };
            const launch = { provider, schemaVersion: 1, name: 'Retained', choices: {} };
            const resource = { contributionRef: provider, schemaVersion: 1, value: {} };
            const encryption = sealed ? await sealWakeFixture(test, launch, resource) : null;
            if (!sealed) await db.managedMachine.update({ where: { id: test.row.id }, data: { launch, resource } });
            const requester = scenario === 'other Account' ? await db.account.create({ data: { encryptionMode: 'plain' } }) : test.account;
            const installation = async () => {
                const keys = installationKeyPairFixture();
                const machine = await db.machine.create({ data: {
                    id: randomUUID(), accountId: requester.id, installationId: randomUUID(), active: true, lastActiveAt: new Date(),
                    accessClass: scenario === 'restricted' ? 'restricted' : 'full', installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                    metadata: test.controller.metadata, dataEncryptionKey: test.controller.dataEncryptionKey,
                } });
                if (scenario !== 'missing declaration') await publishWakeDeclaration({ ...test, account: requester, controller: machine }, native.manifest);
                return { machine, keys, controller: { machineId: machine.id, installationId: machine.installationId! } };
            };
            const first = await installation();
            const candidates = scenario === 'two claimants' ? [first, await installation()] : [first];
            await db.machine.update({ where: { id: test.controller.id }, data: { active: false } });
            await db.machine.update({ where: { id: test.guest.id }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            } });
            const metadata = { machineId: test.guest.id, path: '/workspace' };
            const body = { role: 'user', content: { type: 'text', text: 'Wake for this message' } };
            const box = async (value: typeof body | typeof metadata) =>
                encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, test.machineKey)), 'base64');
            const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
                metadata: sealed ? await box(metadata) : JSON.stringify(metadata), encryptionMode: sealed ? 'e2ee' : 'plain', active: false } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id, sessionId: session.id,
                machineId: test.guest.id, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
            const message = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
                sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id, messageRole: 'user',
                requestedAction: { v: 1, kind: 'enqueue' }, content: sealed ? { t: 'encrypted', c: await box(body) } : { t: 'plain', v: body } } as const;
            expect(await enqueuePendingMessage(message)).toMatchObject({ ok: true });
            expect(await updatePendingRequestedAction({ ...message, resumeWhenAvailable: true })).toMatchObject({ ok: true, didUpdate: true });
            if (scenario === 'wake disabled') await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false } });
            const app = createAuthenticatedTestApp();
            const manual = new Map<string, { machineId: string; action: typeof MANAGED_POWER_SET_ACTION_ID_V1 | typeof MANAGED_DELETE_ACTION_ID_V1 | typeof MANAGED_REBUILD_ACTION_ID_V1 }>();
            app.addHook('onRequest', async request => {
                const id = request.headers['x-test-controller'];
                const execution = typeof id === 'string' ? manual.get(id) : undefined;
                if (execution && typeof id === 'string') {
                    request.externalActionExecutionAuthorized = true;
                    request.externalActionExecutionRequestId = id;
                    request.externalActionEffectActionId = execution.action;
                    request.externalActionExecutionMachineId = execution.machineId;
                    request.externalActionExecutionCustodianAccountId = test.account.id;
                }
            });
            registerManagedMachineRoutes(app);
            if (sealed) registerAccountEncryptionRoutes(app);
            await app.ready();
            const headers = { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': requester.id };
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                const reply = await app.inject({ method: 'GET', url: new URL(url).pathname,
                    headers: { ...AxiosHeaders.from(config?.headers as AxiosHeaders | undefined).toJSON(true), ...headers } });
                return { status: reply.statusCode, data: reply.statusCode === 304 ? undefined : reply.json(), headers: reply.headers };
            });
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
                const forwarded = AxiosHeaders.from(config?.headers as AxiosHeaders | undefined).toJSON(true);
                const manualId = body && typeof body === 'object' && 'requestId' in body ? body.requestId : undefined;
                const reply = await app.inject({ method: 'POST', url: new URL(url).pathname, payload: JSON.stringify(body),
                    headers: { ...forwarded, ...headers, ...(typeof manualId === 'string' && !forwarded[MANAGED_POLICY_PROOF_HEADER]
                        && manual.has(manualId) ? { 'x-test-controller': manualId } : {}) } });
                return { status: reply.statusCode, data: reply.json() };
            });
            const unavailable = () => { throw new Error('The fixture has no connected accounts'); };
            const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
                }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: unavailable,
                createRedactionLease: () => ({ add() {}, close() {} }),
            });
            const serverUrl = 'https://home.example';
            const token = await auth.createToken(requester.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const read = async (candidate: typeof first) => {
                const { controller, keys } = candidate;
                const proof = createManagedPolicyCensusProofV1({ homeId, controller, custodianAccountId: requester.id, privateKey: keys.secretKey });
                const reply = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
                    headers, payload: { homeId, controller, proof } });
                if (scenario === 'restricted' && reply.statusCode !== 200) return { machines: [], targets: [] };
                expect(reply.statusCode, reply.body).toBe(200);
                return reply.json() as { machines: ManagedMachineV1[]; targets: (typeof test.target)[] };
            };
            try {
                const offered = await Promise.all(candidates.map(read));
                if (scenario === 'restricted' || scenario === 'other Account' || scenario === 'wake disabled' || scenario === 'missing declaration') {
                    expect(offered[0]?.machines.some(row => row.id === test.row.id)).toBe(false);
                    expect(offered[0]?.targets.some(target => target.managedId === test.row.id)).toBe(false);
                } else {
                    const ready = createDeferred<void>();
                    let approvalCount = 0;
                    const attempts = await Promise.all(candidates.map(async (candidate, index) => {
                        const { controller, keys } = candidate;
                        const machine = offered[index]?.machines.find(row => row.id === test.row.id);
                        const target = offered[index]?.targets.find(row => row.managedId === test.row.id);
                        if (!machine || !target) throw new Error('Expected the signed wake offer');
                        const driverInput: ManagedMachineAcquisitionDriverInput = {
                            token, homeId, serverUrl, controller, externalActionMachineRequestPrivateKey: keys.secretKey,
                            runtimeRegistry: scenario === 'missing plugin on daemon'
                                ? { ...native.runtimeRegistry, contributes: { ...native.runtimeRegistry.contributes, machineProvisioners: [] } }
                                : native.runtimeRegistry,
                            credentials: { token, encryption: scenario === 'sealed without key' ? null : encryption }, managedProviderOperationAuthority: authority,
                            homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
                                canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' }),
                        };
                        const driver = createManagedMachineAcquisitionDriver(driverInput);
                        const requestId = randomUUID();
                        const context = { operationAcceptance: { operationId: requestId, accept() {} }, operationOwnerUpdate: { update() {} } };
                        const options = { requestId, context };
                        const purpose = { kind: 'accepted-input-start', target } as const;
                        const qualification = await driver.qualifyWakeTakeover(machine, purpose, options);
                        return { candidate, driverInput, qualification, requestId, start: () => driver.executePolicy(machine, purpose, {
                            ...options, runPolicyAction: async (_reviewed, runApproved) => {
                                if (++approvalCount === candidates.length) ready.resolve();
                                await ready.promise;
                                return runApproved(context);
                            },
                        }, qualification) };
                    }));
                    if (scenario === 'missing plugin on daemon' || scenario === 'sealed without key') {
                        expect(attempts[0]?.qualification).toBeUndefined();
                        expect(inspect).not.toHaveBeenCalled();
                    } else {
                        expect(attempts.every(attempt => !!attempt.qualification)).toBe(true);
                        if (scenario === 'manager reconnects') await db.machine.update({ where: { id: previous.machineId },
                            data: { active: true, lastActiveAt: new Date() } });
                        const outcomes = await Promise.allSettled(attempts.map(attempt => attempt.start()));
                        if (providerRefuses) {
                            const wakeOperationId = attempts[0]!.requestId;
                            expect(await readEventWakeOutcome({ homeId, machineId: test.guest.id, wakeOperationId, requesterAccountId: requester.id }))
                                .toEqual({ kind: 'failed', errorCode: sealed ? 'native_action_failed' : 'native_permission_denied' });
                        }
                        const successes = outcomes.flatMap((outcome, index) => outcome.status === 'fulfilled' ? [attempts[index]!] : []);
                        if (scenario === 'two claimants' || scenario === 'sealed claim') {
                            expect(successes, outcomes.map(result => result.status === 'rejected' && result.reason instanceof Error
                                ? result.reason.stack : result.status).join(', ')).toHaveLength(1);
                            expect(powerEffect).toHaveBeenCalledTimes(1);
                            const row = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
                            const winner = successes[0]!;
                            expect(row).toMatchObject({ controllerMachineId: winner.candidate.machine.id, observation: { power: 'running' } });
                            expect((await read(winner.candidate)).targets.some(target => target.managedId === row.id)).toBe(false);
                            await db.machine.update({ where: { id: previous.machineId }, data: { active: true, lastActiveAt: new Date() } });
                            const revision = { homeId, managedId: row.id, expectedRevision: row.intentRevision, when: 'now' as const };
                            const controls = [
                                { action: MANAGED_POWER_SET_ACTION_ID_V1, input: { ...revision, intent: 'stop' } },
                                { action: MANAGED_DELETE_ACTION_ID_V1, input: { ...revision, intent: 'delete', reviewedDependencies: true } },
                                { action: MANAGED_REBUILD_ACTION_ID_V1, input: { homeId, managedMachineId: row.id,
                                    expectedRevision: row.intentRevision, kind: 'rebuild', reviewedEffectDigest: randomUUID() } },
                            ] as const;
                            const admit = async (machineId: string, command: typeof controls[number]) => {
                                const requestId = randomUUID();
                                manual.set(requestId, { machineId, action: command.action });
                                const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control',
                                    headers: { ...headers, 'x-test-controller': requestId }, payload: { ...command, requestId } });
                                return { requestId, response };
                            };
                            for (const command of controls) {
                                const { response } = await admit(previous.machineId, command);
                                expect(response.statusCode, response.body).toBe(403);
                            }
                            if (!sealed) {
                                await db.machine.update({ where: { id: test.guest.id }, data: { active: true, lastActiveAt: new Date() } });
                                const binding = { accountId: test.account.id, machineId: test.guest.id, sessionId: session.id };
                                const presence = createSessionPublisherPresence();
                                const socket = { data: {} };
                                const publication = await presence.registerPublisher({ socket, binding,
                                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
                                if (publication.status !== 'registered') throw new Error('Expected the woken Session publisher');
                                const host = { actorUserId: test.account.id, sessionId: session.id,
                                    publisherAuthority: { ...binding, committedFence: publication.committedFence } };
                                const materialize = () => materializeNextPendingMessage({ ...host, deliveryState: 'provider',
                                    deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
                                expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: message.localId } });
                                const turnId = randomUUID();
                                expect(await applySessionTurnMutation({ actorUserId: test.account.id, authentication: message.authentication,
                                    mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now() },
                                })).toMatchObject({ ok: true });
                                expect(await resolveAcceptedPendingDelivery({ ...host, localId: message.localId,
                                    acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
                                expect(await materialize()).toMatchObject({ ok: true, didMaterialize: false });
                                await db.machine.update({ where: { id: test.guest.id }, data: { active: false } });
                                const runControl = async (command: typeof controls[0] | typeof controls[1], expectedRevision: number) => {
                                    const { requestId, response } = await admit(winner.candidate.machine.id,
                                        { ...command, input: { ...command.input, expectedRevision } } as typeof command);
                                    expect(response.statusCode, response.body).toBe(200);
                                    const hydrator = createManagedPresetHydrator(winner.driverInput);
                                    const admitted = ManagedAdmissionOutputV1Schema.parse(response.json());
                                    const { machine } = await openManagedPresetCarrier(admitted, hydrator);
                                    const options = { requestId, context: {
                                        operationAcceptance: { operationId: requestId, accept() {} }, operationOwnerUpdate: { update() {} },
                                    } };
                                    return reconcileManagedIntent({ input: winner.driverInput, options, action: command.action, machine, hydrator,
                                        client: createManagedMachineControllerClient(winner.driverInput, options, command.action, hydrator) });
                                };
                                const stopped = await runControl(controls[0], row.intentRevision);
                                expect(stopped.observation?.power).toBe('stopped');
                                const removed = await runControl(controls[1], stopped.intentRevision);
                                expect(removed.allocation).toBe('confirmed-absent');
                                expect(destroy).toHaveBeenCalledTimes(1);
                            }
                        } else {
                            expect(successes).toHaveLength(0);
                        }
                    }
                }
                if (scenario !== 'two claimants' && scenario !== 'sealed claim') {
                    expect(powerEffect).toHaveBeenCalledTimes(providerRefuses ? 1 : 0);
                    expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                        .toMatchObject({ controllerMachineId: previous.machineId, desired: 'stop', observation: { power: 'stopped' } });
                    expect(mapPendingActivationAuthorization(await db.session.findUniqueOrThrow({ where: { id: session.id } })))
                        .toMatchObject({ status: providerRefuses ? 'failed' : 'waiting' });
                }
                if (scenario !== 'two claimants') expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
                    .toMatchObject([{ localId: message.localId, status: 'queued' }]);
            } finally { get.mockRestore(); post.mockRestore(); await app.close(); }
    });

    it.each(['schedule', 'message', 'Start', 'provider pause', 'encrypted preset', 'future Suspend at', 'passed Delete at'] as const)(
        'honors retention after the installed controller wakes a sleeping computer (%s)', async (scenario) => {
            const test = await setup(scenario === 'encrypted preset' ? 'e2ee' : 'plain');
            const controller = test.target.controller;
            const now = Date.now();
            const timing = scenario === 'future Suspend at' ? now + 60_000 : now - 1_000;
            const retention = { kind: 'deadline', at: timing, effect: scenario === 'passed Delete at' ? 'delete' : 'stop' } as const;
            const opaqueMachine = scenario === 'provider pause';
            const encryptedPreset = scenario === 'encrypted preset';
            const ordinaryRetention = opaqueMachine || encryptedPreset
                ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 3_600_000, effect: 'stop' };
            const previouslyParked = opaqueMachine || encryptedPreset || scenario === 'future Suspend at' || scenario === 'passed Delete at';
            let power: 'running' | 'stopped' | 'suspended' = previouslyParked ? 'suspended' : 'running';
            let observedAt = now;
            const native = createProviderStandIn({ nativeTransport: false, supportedIntents: ['start', 'resume', 'stop', 'delete'],
                nativeRoleResults: {
                    inspect: () => ({ availability: 'present', power, storage: 'retained', observedAt: ++observedAt }),
                    power: input => {
                        power = input && typeof input === 'object' && 'intent' in input && input.intent === 'stop' ? 'stopped' : 'running';
                        return { kind: 'confirmed' };
                    },
                } });
            const provider = { pluginId: native.manifest.id, localId: 'vm' };
            const launch = { provider, schemaVersion: 1, name: 'Retained', choices: {} };
            const resource = { contributionRef: provider, schemaVersion: 1, value: {} };
            const presetId = randomUUID();
            const presetContent = { v: 1 as const, name: 'Retained', launch };
            if (opaqueMachine) await db.managedMachinePreset.create({ data: {
                id: presetId, homeId, custodianAccountId: test.account.id, name: '',
                launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [], stopWhenQuiet: false,
                    content: { t: 'plain', v: presetContent } }),
            } });
            if (encryptedPreset) {
                await createRotatedE2eeAccount({ existingAccountId: test.account.id });
                const census = await readMachinePresetRecipientCensus({ accountId: test.account.id,
                    input: { homeId, owner: { kind: 'account', accountId: test.account.id } } });
                if (census?.kind !== 'ready') throw new Error('Expected the preset’s encryption recipient');
                const sealed = await sealManagedMachinePresetContentV1({ presetId, homeId, mode: 'e2ee', actor: null,
                    randomBytes: tweetnacl.randomBytes, content: presetContent, recipientCensus: census.recipients });
                await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: test.account.id, name: '',
                    retentionOverride: ordinaryRetention,
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content,
                        recipients: [...sealed.recipients] }),
                } });
            }
            await publishWakeDeclaration(test, native.manifest);
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                desired: previouslyParked ? 'stop' : 'start', retention,
                ...(opaqueMachine || encryptedPreset ? { presetId, presetRevision: 1 } : {}),
                ...(opaqueMachine ? { resource: Prisma.DbNull,
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
                        content: { t: 'plain', v: { v: 1, name: 'Retained', launch, nativeResult: { kind: 'bound', resource } } } }) }
                    : { launch, resource }),
                observation: { availability: 'present', power, storage: 'retained', observedAt: now },
            } });
            const readMachine = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }));
            const unavailable = () => { throw new Error('The fixture provisioner requires no connected accounts'); };
            const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
                }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: unavailable,
                createRedactionLease: () => ({ add() {}, close() {} }),
            });
            const serverUrl = 'https://home.example';
            const token = await auth.createToken(test.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const input: ManagedMachineAcquisitionDriverInput = {
                token, homeId, serverUrl, controller, externalActionMachineRequestPrivateKey: test.controllerKeys.secretKey,
                runtimeRegistry: native.runtimeRegistry, credentials: { token, encryption: null }, managedProviderOperationAuthority: authority,
                homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
                    canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' }),
            };
            const app = createAuthenticatedTestApp();
            const manualRequestId = randomUUID();
            // The HTTP authentication boundary provides the installed controller's verified Action identity.
            // Signed policy admission is verified by the real routes below.
            app.addHook('onRequest', async request => {
                if (request.headers['x-test-controller'] === manualRequestId) {
                    request.externalActionExecutionAuthorized = true;
                    request.externalActionExecutionRequestId = manualRequestId;
                    request.externalActionEffectActionId = MANAGED_POWER_SET_ACTION_ID_V1;
                    request.externalActionExecutionMachineId = controller.machineId;
                    request.externalActionExecutionCustodianAccountId = test.account.id;
                }
            });
            registerManagedMachineRoutes(app);
            await app.ready();
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
                const headers = AxiosHeaders.from(config?.headers as AxiosHeaders | undefined).toJSON(true);
                const reply = await app.inject({ method: 'POST', url: new URL(url).pathname, payload: JSON.stringify(body),
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, ...headers, 'x-test-user-id': test.account.id,
                        ...(headers[MANAGED_POLICY_PROOF_HEADER] ? {} : { 'x-test-controller': manualRequestId }) } });
                return { status: reply.statusCode, data: reply.json() };
            });
            const context = (requestId: string) => ({
                operationAcceptance: { operationId: requestId, accept() {} }, operationOwnerUpdate: { update() {} },
            });
            const reconcile = async (admission: ManagedPresetContentCarrier, requestId: string, policyPurpose?: ManagedPolicyPurposeV1) => {
                const hydrator = createManagedPresetHydrator(input);
                const { machine } = await openManagedPresetCarrier(admission, hydrator);
                const options = { requestId, context: context(requestId), ...(policyPurpose ? { policyPurpose, policyMachine: admission.machine } : {}) };
                const action = MANAGED_POWER_SET_ACTION_ID_V1;
                return reconcileManagedIntent({ input, options, action, machine, hydrator,
                    client: createManagedMachineControllerClient(input, options, action, hydrator) });
            };
            const controllerPath = '/v1/machines/managed/controller';
            const executePolicy = async (machine: ManagedMachineV1, purpose: ManagedPolicyPurposeV1) => {
                const options = { requestId: randomUUID(), policyPurpose: purpose, policyMachine: machine };
                const client = createManagedMachineControllerClient(input, options, MANAGED_POWER_SET_ACTION_ID_V1);
                const admitted = await client.post(controllerPath + '/admit-policy', { ...client.correlation(machine), purpose }, ManagedPolicyAdmissionOutputV1Schema);
                return reconcile(admitted, admitted.requestId, purpose);
            };
            const env = snapshotEnv();
            applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
            try {
                if (!previouslyParked) {
                    const slept = await executePolicy(await readMachine(), { kind: 'retention' });
                    expect(slept.observation?.power).toBe('stopped');
                }

                let woke: ManagedMachineFullV1;
                if (scenario === 'schedule' || scenario === 'message') {
                    if (scenario === 'schedule') {
                        // A one-time schedule can only be saved for a later moment.
                        const dueAt = new Date(Date.now() + 1_000);
                        await createAutomation({ accountId: test.account.id, input: {
                            automationId: randomUUID(), name: 'One-time wake', enabled: true,
                            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Run once' }),
                            assignments: [{ machineId: test.guest.id, enabled: true, priority: 1 }],
                            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                                kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: dueAt.getTime() },
                            } }],
                        } });
                        await new Promise(resolve => setTimeout(resolve, dueAt.getTime() - Date.now()));
                        expect(await runAutomationScheduleWorkerPass({ now: dueAt })).toMatchObject({ progressed: true, failed: false });
                    } else {
                        await db.machine.update({ where: { id: test.guest.id }, data: {
                            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
                        } });
                        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
                            metadata: '{}', encryptionMode: 'plain', active: false } });
                        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id,
                            sessionId: session.id, machineId: test.guest.id, data: 'fixture-session-key' }))).toMatchObject({ ok: true });
                        const message = { actorUserId: test.account.id, authentication: createPresentUserSessionAccessAuthentication(),
                            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id,
                            requestedAction: { v: 1, kind: 'enqueue' },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Wake for this message' } } } } as const;
                        expect(await enqueuePendingMessage(message)).toMatchObject({ ok: true });
                        expect(await updatePendingRequestedAction({ ...message, resumeWhenAvailable: true })).toMatchObject({ ok: true, didUpdate: true });
                    }
                    const { targets } = await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId, controller } });
                    expect(targets).toHaveLength(1);
                    woke = await executePolicy(await readMachine(), { kind: 'accepted-input-start', target: targets[0]! });
                } else {
                    const reply = await app.inject({ method: 'POST', url: controllerPath + '/admit-control',
                        headers: { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': test.account.id },
                        payload: { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: manualRequestId, input: {
                            homeId, managedId: test.row.id, expectedRevision: (await readMachine()).intentRevision, when: 'now', intent: 'start',
                        } },
                    });
                    expect(reply.statusCode, reply.body).toBe(200);
                    const admitted = ManagedAdmissionOutputV1Schema.parse(reply.json());
                    woke = await reconcile(admitted, manualRequestId);
                }
                expect(woke.observation?.power).toBe('running');
                if (scenario === 'future Suspend at' || scenario === 'passed Delete at') {
                    expect(woke.retention).toEqual(retention);
                    return;
                }
                expect.soft(woke.retention).toEqual(ordinaryRetention);
                // Let the real policy owner try the exact dated Stop again. If it is still
                // applicable, the installed controller actually parks the provider a second time.
                try { await executePolicy(woke, { kind: 'retention' }); }
                catch (error) { expect(error).toMatchObject({ code: 'permission_denied' }); }
                expect((await readMachine()).observation?.power).toBe('running');
                if (scenario === 'schedule') {
                    // The guest reconnects after native Start and reports completion of the fixture workload.
                    await db.machine.update({ where: { id: test.guest.id }, data: { active: true, lastActiveAt: new Date() } });
                    const guest = { accountId: test.account.id, machineId: test.guest.id };
                    const { run, accountCurrentness } = await claimAutomationRun({ ...guest, leaseDurationMs: 30_000,
                        expectedTriggerKind: 'schedule', scope: 'workflow' });
                    if (!run || !accountCurrentness) throw new Error('Expected the woken guest to claim the scheduled Run');
                    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: guest.accountId, runId: run.id },
                        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: randomUUID(), nextSequence: '1',
                            frontier: { nextBlockOrdinal: 1, paused: false } },
                    }));
                    await transitionWorkflowRun({ ...guest, runId: run.id, parentAttempt: run.attempt, accountCurrentness,
                        expectedRevision: run.revision, state: 'succeeded', custodyState: 'settled', checkpointEnvelope });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: 'succeeded' });
                }
            } finally {
                restoreEnv(env);
                post.mockRestore();
                await app.close();
            }
        },
    );

    it.each([false, true])('prepares explicit finite wake independently of unattended choice (%s), without admitting intent before requester Ask', async wakeOnAcceptedMessage => {
        const test = await setup();
        await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage } });
        await publishWakeDeclaration(test);
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: homeId,
            machineId: test.guest.id, actionId: PROJECT_PREPARE_ACTION_ID_V1, requestId: test.requestId,
            requestEnvelopeDigest: 'c'.repeat(43), target: { kind: 'machine', machineId: test.guest.id } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { observation: {
            observedAt: 2, availability: 'present', power: 'suspended', storage: 'retained' } } });
        const original = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const input = ManagedPolicyAdmissionInputV1Schema.parse({ homeId, managedId: test.row.id,
            controller: test.target.controller, expectedIntentRevision: test.row.intentRevision,
            requestId: randomUUID(), purpose: { kind: 'accepted-input-start', target: test.target } });
        const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerManagedMachineRoutes(app);
        await app.ready();
        const invoke = (path: string, root = actionOrigin, proofPath = path, body = input) => app.inject({ method: 'POST', url: path,
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}`,
                [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(createManagedPolicyProofV1({ correlation: {
                    homeId: body.homeId, managedId: body.managedId, controller: body.controller,
                    expectedIntentRevision: body.expectedIntentRevision, requestId: body.requestId },
                    purpose: body.purpose, resource: ManagedResourceV1Schema.parse(test.row.resource),
                    custodianAccountId: test.account.id, path: proofPath, body,
                    privateKey: test.controllerKeys.secretKey, actionOrigin: root })) }, payload: body });
        const preparePath = '/v1/machines/managed/controller/prepare-policy';
        const admitPath = '/v1/machines/managed/controller/admit-policy';
        try {
            const preview = harness ? await (async () => {
                const baseline = await captureSqliteTransactionModes('ManagedMachine', () => invoke(preparePath));
                expect(baseline.result.statusCode, baseline.result.body).toBe(200);
                expect(baseline.writeTransactions).toBe(0);
                const writer = await holdSqliteWriteLock();
                try {
                    const proof = await captureSqliteTransactionModes('ManagedMachine', () => invoke(preparePath));
                    expect(proof.result.statusCode, proof.result.body).toBe(200);
                    expect(proof.writeTransactions).toBe(0);
                    expect(proof.readSnapshots).toBeGreaterThan(0);
                    return proof.result;
                } finally {
                    await writer.release();
                }
            })() : await invoke(preparePath);
            expect(preview.statusCode, preview.body).toBe(200);
            const prepared = ManagedPolicyAdmissionOutputV1Schema.parse(preview.json());
            expect(prepared).toMatchObject({ requestId: input.requestId, replayed: false });
            expect(ManagedPolicyAdmissionOutputV1Schema.safeParse({ ...prepared, unreviewed: true }).success).toBe(false);
            const prospective = prepared.machine;
            expect(prospective).toMatchObject({ id: test.row.id, desired: 'resume', intentRevision: original.intentRevision,
                controller: test.target.controller, resource: test.row.resource });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(original);
            const repeated = await invoke(preparePath);
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toEqual(preview.json());
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(original);
            const wrongPhase = await invoke(preparePath, actionOrigin, admitPath);
            expect(wrongPhase.statusCode).toBe(403);
            const alteredRoot = await invoke(preparePath, { ...actionOrigin,
                binding: { ...actionOrigin.binding, requestId: randomUUID() } });
            expect(alteredRoot.statusCode).not.toBe(200);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
            const retired = await invoke(preparePath);
            expect(retired.statusCode).not.toBe(200);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(original);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
            const admitted = harness ? await (async () => {
                const effect = await captureSqliteTransactionModes('ManagedMachine', () => invoke(admitPath));
                expect(effect.writeTransactions).toBeGreaterThan(0);
                return effect.result;
            })() : await invoke(admitPath);
            expect(admitted.statusCode, admitted.body).toBe(200);
            const afterAdmission = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
            expect(afterAdmission).toMatchObject({ desired: 'resume', intentRevision: original.intentRevision + 1 });
            // The pre-admission installation proof cannot spend the newer tuple.
            const stalePreview = await invoke(preparePath);
            expect(stalePreview.statusCode, stalePreview.body).toBe(403);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(afterAdmission);
            await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: { increment: 1 } } });
            const currentInput = { ...input, requestId: randomUUID(), expectedIntentRevision: afterAdmission.intentRevision };
            const retiredReplay = await invoke(preparePath, actionOrigin, preparePath, currentInput);
            expect(retiredReplay.statusCode).not.toBe(200);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(afterAdmission);
            const wake = { homeId, machineId: test.guest.id, requesterAccountId: requester.id, wakeOperationId: input.requestId };
            const lookup = { ...wake, actionOriginToken: actionOrigin.token };
            const effect = { homeId, managedId: test.row.id, controller: input.controller, requestId: input.requestId,
                expectedIntentRevision: afterAdmission.intentRevision };
            expect(await submitManagedIntent(effect)).toMatchObject({ submitted: true });
            await reportManagedIntent({ ...effect, result: { kind: 'refused', code: 'provider_unavailable' } });
            expect(await readEventWakeOutcome(lookup)).toEqual({ kind: 'failed', errorCode: 'provider_unavailable' });
            expect(await readEventWakeOutcome(wake)).toBeNull();
            expect(await readEventWakeOutcome({ ...lookup, requesterAccountId: test.account.id })).toBeNull();
            expect(await readEventWakeOutcome({ ...lookup, wakeOperationId: randomUUID() })).toBeNull();
            expect(await submitManagedIntent(effect)).toMatchObject({ submitted: true });
            expect(await readEventWakeOutcome(lookup)).toBeNull();
            await reportManagedIntent({ ...effect, result: { kind: 'refused', code: 'permission_denied' } });
            expect(await readEventWakeOutcome(lookup)).toEqual({ kind: 'failed', errorCode: 'permission_denied' });
            await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: requester.tokenEpoch } });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { intentRevision: { increment: 1 } } });
            expect(await readEventWakeOutcome(lookup)).toBeNull();
            const beforeAdmission = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
            const staleInput = { ...input, requestId: randomUUID(), expectedIntentRevision: afterAdmission.intentRevision };
            const staleAdmission = await invoke(admitPath, actionOrigin, admitPath, staleInput);
            expect(staleAdmission.statusCode).toBe(403);
            expect(staleAdmission.json()).toMatchObject({ code: 'permission_denied' });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).toEqual(beforeAdmission);
        } finally { await app.close(); }
    });

    it("delivers a member's message to the running computer a Team Preset made, and lets it wait at Home while that computer sleeps", async () => {
        // The computer runs under the member's Account. The Preset owner's controller made it and isn't shared with the member.
        const test = await setupMemberComputer();
        const { member } = test;
        await db.machine.update({ where: { id: test.guest.id }, data: { accountId: member.id, active: true, lastActiveAt: new Date(),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { desired: 'start',
            observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' } } });
        const session = await db.session.create({ data: { accountId: member.id, tag: randomUUID(), metadata: '{}',
            encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: member.id, sessionId: session.id,
            machineId: test.guest.id, data: 'private-session-key' }))).toMatchObject({ ok: true });
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const localId = randomUUID();
        const deliveries: Array<Readonly<{ method: string; targetUserId: string; accountId?: string }>> = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            const packet = ExternalActionDaemonDispatchRequestSchema.safeParse(request.callParams);
            deliveries.push({ method: request.method, targetUserId: request.targetUserId,
                accountId: packet.data?.executionAuthorization?.binding.accountId });
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: test.requestId, execution: { ok: true, result: { status: 'accepted', localId } } })) };
        } });
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        const send = async (accountId: string, path: string, payload: object) => app.inject({ method: 'POST', url: path, payload,
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${await auth.createToken(accountId, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` } });
        const input = { sessionId: session.id, message: 'And now the second step', localId,
            requestedAction: { v: 1, kind: 'send_now' }, reply: 'none' } as const;
        const request = { v: 1 as const, machineId: test.guest.id, envelope: { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input } };
        const mint = (accountId: string) => send(accountId, `/v1/actions/${actionId}/execution-authorization`, request);
        try {
            const minted = await mint(member.id);
            expect(minted.statusCode, minted.body).toBe(200);
            // Nothing has to be started, so the owner's controller is not offered the member's sign-in.
            expect(minted.json()).not.toHaveProperty('managedFiniteWake');
            const delivered = await send(member.id, `/v1/actions/${actionId}`, { ...request, executionAuthorization: minted.json() });
            expect(delivered.statusCode, delivered.body).toBe(200);
            expect(deliveries).toEqual([{ method: `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
                targetUserId: member.id, accountId: member.id }]);
            // The Preset's owner manages the computer, and his request stays his: it never becomes the member's.
            expect((await mint(test.account.id)).json()).toMatchObject({ binding: { accountId: test.account.id, custodianAccountId: member.id } });

            await db.machine.update({ where: { id: test.guest.id }, data: { active: false, lastActiveAt: new Date(0) } });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { desired: 'stop',
                observation: { observedAt: 3, availability: 'present', power: 'stopped', storage: 'retained' } } });
            const asleep = await mint(member.id);
            expect(asleep.statusCode, asleep.body).toBe(409);
            // The app reads this cause and leaves the message at the Home.
            expect(asleep.json()).toMatchObject({ code: 'requester_account_material_unavailable',
                failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
            expect(await enqueuePendingMessage({ actorUserId: member.id, authentication: createPresentUserSessionAccessAuthentication(),
                sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id, resumeWhenAvailable: true,
                requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Wake up' } } } })).toMatchObject({ ok: true });
            expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId,
                controller: test.target.controller } })).targets).toHaveLength(1);
        } finally { await app.close(); restoreEnv(envBefore); }
    });

    it('keeps a Use-only member Send pending while the admitted Start is bringing up its guest', async () => {
        const test = await setup();
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.guest.id,
            principal: { kind: 'account', accountId: member.id }, level: 'view' }));
        await db.machine.update({ where: { id: test.guest.id }, data: { operationProtocolCapabilities: {
            externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
            sessionInputAdmission: { protocolVersions: [1, 2] },
        } } });
        const session = await db.session.create({ data: { accountId: member.id, tag: randomUUID(), encryptionMode: 'plain',
            active: false, metadata: '{}' } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: member.id, sessionId: session.id,
            machineId: test.guest.id, data: 'private-session-key' }))).toMatchObject({ ok: true });
        const wakingGuest = await db.managedMachine.update({ where: { id: test.row.id }, data: { desired: 'start', admittedInput: { submittedEffect: {
            homeId, managedId: test.row.id, controller: test.target.controller, requestId: randomUUID(),
            expectedIntentRevision: test.row.intentRevision, intent: 'start',
        } } } });
        expect(projectManagedMachine(wakingGuest).submittedNativeEffect).toMatchObject({ intent: 'start' });
        const localId = randomUUID();
        const input = { sessionId: session.id, message: 'Send during the admitted Start', localId,
            requestedAction: { v: 1, kind: 'send_now' }, reply: 'none' } as const;
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const method = `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        const methodRoom = `rpc:${test.account.id}:${method}`;
        const firstDiscovery = createDeferred<void>();
        const deliveries: string[] = [];
        let guestReady = false;
        const guest = createFakeSocket({ id: 'waking-guest', data: { clientType: 'machine-scoped', userId: test.account.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; params: unknown }) => {
                const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                expect(packet.executionAuthorization?.binding.accountId).toBe(member.id);
                deliveries.push(request.method);
                return createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId, requestId: test.requestId,
                    execution: { ok: true, result: { status: 'accepted', localId } },
                }));
            },
        }) });
        qualifyCurrentAccountStoredContentSocket(guest);
        const io = new Server();
        registerSocketRoomDiscovery(io);
        const transport = createSocketRoomDiscoveryHarness(async room => {
            if (room === methodRoom) firstDiscovery.resolve();
            return guestReady && (room === methodRoom || room === guest.id) ? [guest] : [];
        });
        const discovery = vi.spyOn(io, 'in').mockImplementation(transport.in);
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const cancel = new AbortController();
        const pending = dispatch({ actionId, principal: { accountId: member.id, authority: 'present_user',
            authentication: { kind: 'account', tokenEpoch: member.tokenEpoch } }, envelope: { v: 1,
            requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id }, input } }, { signal: cancel.signal });
        try {
            expect(await Promise.race([firstDiscovery.promise.then(() => 'guest-discovery'), pending]))
                .toBe('guest-discovery');
            expect(deliveries).toEqual([]);
            guestReady = true;
            await db.machine.update({ where: { id: test.guest.id }, data: { active: true, lastActiveAt: new Date() } });
            io.sockets.adapter.emit('join-room', methodRoom, guest.id);
            expect(await pending).toMatchObject({ kind: 'response', prepared: { response: {
                execution: { ok: true, result: { status: 'accepted', localId } },
            } } });
            expect(deliveries).toEqual([method]);
        } finally {
            cancel.abort();
            await pending;
            discovery.mockRestore();
        }
    });

    it.each([
        { controller: 'personal', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'rebuild' },
        { controller: 'personal', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'rebuild' },
        { controller: 'home', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'rebuild' },
        { controller: 'personal', mode: 'e2ee', observedPower: 'stopped', guestReachable: false, state: 'rebuild' },
        { controller: 'home', mode: 'e2ee', observedPower: 'running', guestReachable: true, state: 'rebuild' },
        { controller: 'home', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'linked' },
        { controller: 'personal', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'failed' },
        { controller: 'personal', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'delete' },
        { controller: 'personal', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'unconfirmed resize', ingress: 'finite' },
        { controller: 'personal', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'unconfirmed resize', ingress: 'pending' },
        { controller: 'home', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'pending creation', ingress: 'finite' },
        { controller: 'personal', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'failed', ingress: 'finite' },
        { controller: 'personal', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'failed', ingress: 'pending' },
        { controller: 'personal', mode: 'plain', observedPower: 'running', guestReachable: true, state: 'unsubmitted rebuild', ingress: 'finite' },
        { controller: 'personal', mode: 'plain', observedPower: 'stopped', guestReachable: false, state: 'unsubmitted rebuild', ingress: 'pending' },
    ] as const)('handles $mode Send through $controller lifecycle $state (guest reachable: $guestReachable)', async (scenario) => {
        const { controller, mode, observedPower, guestReachable, state } = scenario;
        const ingress = 'ingress' in scenario ? scenario.ingress : 'both';
        const test = await setup(mode);
        const accountId = test.account.id;
        const machineId = test.guest.id;
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: mode, metadata: '{}' } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId, accountId, sessionId: session.id, machineId, installationId: test.guest.installationId!,
        } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId, sessionId: session.id,
            machineId, data: 'session-key', admittedMachineInstallationId: test.guest.installationId! }))).toMatchObject({ ok: true });
        await db.machine.update({ where: { id: machineId }, data: {
            active: guestReachable, lastActiveAt: new Date(), operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2] },
            },
        } });
        if (state === 'unsubmitted rebuild') {
            await db.machine.update({ where: { id: test.controller.id }, data: { active: false } });
        }
        await db.managedMachine.update({ where: { id: test.row.id }, data: {
            ...(controller === 'home' ? { controllerMachineId: null, controllerInstallationId: null } : {}),
            desired: state === 'delete' ? 'delete' : state === 'unconfirmed resize' || state === 'pending creation'
                ? (guestReachable ? 'start' : 'stop') : 'rebuild',
            admittedInput: state === 'rebuild' ? { submittedEffect: {
                homeId, managedId: test.row.id, requestId: randomUUID(), intent: 'rebuild', expectedIntentRevision: test.row.intentRevision,
                ...(controller === 'personal' ? { controller: test.target.controller } : {}),
            } } : state === 'linked' || state === 'unsubmitted rebuild' ? { currentAdmission: {
                kind: 'control', ...(state === 'linked' ? { rebuildSettled: true } : {}), request: {
                action: 'machines.managed.rebuild', requestId: randomUUID(), input: { homeId, managedMachineId: test.row.id,
                    expectedRevision: test.row.intentRevision - 1, kind: 'rebuild', reviewedEffectDigest: 'reviewed-rebuild' },
            } } } : state === 'unconfirmed resize' ? { currentAdmission: { kind: 'control', request: {
                action: 'machines.managed.resize', requestId: randomUUID(), input: { homeId, managedId: test.row.id, size: { cpuCores: 2 } },
            } } } : state === 'pending creation' ? { homeCreation: { pending: true } } : {},
            ...(state === 'failed' ? { cleanup: { disposition: 'unavailable', reason: 'native_action_failed' } } : {}),
            observation: { observedAt: 1, availability: 'present', power: observedPower, storage: 'retained' },
        } });
        const localId = randomUUID();
        const requestedAction = { v: 1, kind: 'enqueue' } as const;
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const requestId = test.requestId;
        const acceptsDirectly = guestReachable && state !== 'rebuild';
        const forwardRpc = vi.fn(async (_request: { method: string }) => acceptsDirectly ? {
            ok: true as const, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId, execution: { ok: true, result: { status: 'accepted', localId } },
            })),
        } : { ok: false as const, error: 'Rebuild owns power', errorCode: 'invalid_request' as const });
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc });
        const authentication = { kind: 'account', tokenEpoch: test.account.tokenEpoch } as const;
        const target = { kind: 'machine', machineId } as const;
        const sendInput = { sessionId: session.id, localId, message: 'Keep during Rebuild', requestedAction, reply: 'none' };
        const envelope = mode === 'plain' ? { v: 1 as const, requestId, target, input: sendInput }
            : sealExternalActionRequestV2({
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                binding: { serverIdentityId: homeId, accountId, authentication, actionId, requestId, target }, input: sendInput,
                material: { type: 'dataKey', machineKey: test.machineKey }, randomBytes: tweetnacl.randomBytes,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            });
        const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch });
        sessionPendingRoutes(app);
        const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` };
        const failureCause = { phase: state === 'failed' ? 'machines.managed.rebuild' : 'machines.managed.wake',
            nativeErrorReason: state === 'delete' ? 'managed_not_found' : state === 'failed' ? 'native_action_failed' : 'managed_lifecycle_pending' };
        try {
            if (ingress !== 'pending') {
                const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: envelope });
                if (acceptsDirectly) {
                    expect(response.json()).toMatchObject({ execution: { ok: true, result: { status: 'accepted', localId } } });
                    expect(forwardRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }));
                    return;
                }
                expect(response.json()).toMatchObject(mode === 'plain'
                    ? { execution: { ok: false, errorCode: 'target_unavailable', failureCause } }
                    : { code: 'target_unavailable', failureCause });
                expect(forwardRpc).not.toHaveBeenCalled();
            }
            const message = { role: 'user', content: { type: 'text', text: 'Keep during Rebuild' } };
            const payload = { localId, requestedAction, resumeWhenAvailable: true, messageRole: 'user',
                content: mode === 'plain' ? { t: 'plain', v: message } : { t: 'encrypted',
                    c: encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(message, test.machineKey)), 'base64') } };
            const queue = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`, headers, payload });
            const queued = await queue();
            if (!guestReachable && (state === 'failed' || state === 'delete')) {
                expect(queued.json()).toMatchObject({ failureCause });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
                return;
            }
            expect(queued.json()).toMatchObject({ didWrite: true, pending: { localId } });
            expect((await queue()).json()).toMatchObject({ didWrite: false });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(1);
            if (ingress === 'pending' && guestReachable) return;
            const waiting = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            const activation = mapPendingActivationAuthorization(waiting);
            expect(activation).toMatchObject({ requestId: localId, status: 'waiting' });
            if (state === 'rebuild') {
                expect(activation?.managedWakeTargetV1).toBeUndefined();
                expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('rebuild');
            } else {
                expect(activation?.managedWakeTargetV1).toMatchObject({
                    managedId: test.row.id, enrolledMachineId: machineId, controller: test.target.controller,
                });
            }
        } finally { await app.close(); }
    });

    it('admits a stopped guest only under its actual signed original finite Action request', async () => {
        const test = await setup();
        await expect(test.check()).rejects.toMatchObject({ code: 'admission_unavailable' });
        await expect(test.check({ ...test.actionOrigin, binding: { ...test.actionOrigin.binding, requestId: 'forged' } }))
            .rejects.toMatchObject({ code: 'admission_unavailable' });
        await expect(test.check(test.actionOrigin)).resolves.toBeUndefined();
        expect((await db.machine.findUniqueOrThrow({ where: { id: test.guest.id } })).active).toBe(false);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('stop');
    });

    it('rechecks original credential and guest installation instead of borrowing controller authority', async () => {
        const test = await setup();
        await expect(test.check(test.actionOrigin)).resolves.toBeUndefined();
        await db.account.update({ where: { id: test.account.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(test.check(test.actionOrigin)).rejects.toMatchObject({ code: 'admission_unavailable' });
        const fresh = await setup();
        await db.machine.update({ where: { id: fresh.guest.id }, data: { installationId: randomUUID() } });
        await expect(fresh.check(fresh.actionOrigin)).rejects.toMatchObject({ code: 'admission_unavailable' });
    });

    it('does not wake an owned guest when its original Session is withdrawn from its computer during provider eligibility', async () => {
        const test = await setup();
        const envBefore = snapshotEnv();
        applyEnvValues({ AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' });
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
        await db.accessKey.create({ data: { accountId: test.account.id, machineId: test.controller.id,
            sessionId: session.id, data: 'opaque-original-source-key' } });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        expect((await presence.registerPublisher({ socket: publisher,
            binding: { accountId: test.account.id, machineId: test.controller.id, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).status).toBe('registered');
        // Only Socket discovery is replaced; publisher and Session authority remain real.
        const io = { in: (room: string) => ({ fetchSockets: async () => room === getAccountSessionSocketRoom(test.account.id, session.id) ? [publisher] : [] }) } as unknown as Server;
        const resolveSource = (input: Readonly<{ accountId: string; sessionId: string }>) =>
            resolveCurrentSessionMachineFromServer({ io, presence, ...input });
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
            caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'original-finite-turn', callerPermissionMode: 'yolo', causalPermissionAuthority: null,
            requestId: test.requestId });
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input: { retained: 'original Session finite request' } };
        const source = { machineId: test.controller.id, installationId: test.controller.installationId! };
        const installationProof = signMachineInstallationProof({ privateKey: test.controllerKeys.secretKey,
            payload: { version: 1, accountId: test.account.id, ...source, externalActionOrigin: { homeId,
                actionId: 'projects.script.run', requestId: test.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        app.decorate('resolveCurrentSessionPublisher', (input: Readonly<{ accountId: string; sessionId: string }>) =>
            resolveCurrentSessionPublisherFromServer({ io, presence, ...input }));
        app.decorate('resolveCurrentSessionMachine', resolveSource);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Mint must not execute'); } });
        await app.ready();
        let restoreFetch: (() => void) | undefined;
        try {
            const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const minted = await app.inject({ method: 'POST', url: '/v1/actions/projects.script.run/execution-authorization',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: test.guest.id, envelope, sessionActionOrigin: origin,
                    sessionActionSource: source, installationProof } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const current = await verifyCurrentExternalActionPrincipal(authorization.binding);
            const principal = current && projectExternalActionBoundPrincipal(authorization.binding, current);
            if (!principal) throw new Error('Real original Session principal was not admitted');
            expect(principal).toMatchObject({ accountId: test.account.id, authority: 'account_automation', sessionActionOrigin: origin });
            expect(await resolveSource({ accountId: test.account.id, sessionId: session.id })).toBe(test.controller.id);
            await db.accountIdentity.create({ data: { accountId: test.account.id, provider: 'github',
                providerUserId: 'finite-requester', providerLogin: 'finite-requester', profile: {},
                token: encryptString(['user', test.account.id, 'github', 'token'], 'github-oauth-boundary-token') } });
            applyEnvValues({ AUTH_REQUIRED_LOGIN_PROVIDERS: 'github', AUTH_GITHUB_ALLOWED_USERS: '',
                AUTH_GITHUB_ALLOWED_ORGS: 'finite-requesters', AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: 'oauth_user_token',
                AUTH_OFFBOARDING_ENABLED: 'false' });
            let eligibilityRead = false;
            // Real provider eligibility still succeeds; only its HTTP await withdraws the source.
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
                expect(String(url)).toBe('https://api.github.com/orgs/finite-requesters/members/finite-requester');
                eligibilityRead = true;
                await db.accessKey.deleteMany({ where: { accountId: test.account.id, machineId: test.controller.id, sessionId: session.id } });
                return new Response(null, { status: 204 });
            });
            restoreFetch = () => fetchSpy.mockRestore();
            const methods: string[] = [];
            const dispatch = createExternalActionDaemonDispatcher({ io, sessionPublisherPresence: presence,
                forwardRpc: async request => {
                    methods.push(request.method);
                    if (request.method === `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`) {
                        await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                        return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id,
                            intentRevision: 1, operation: { operationId: 'native-policy' } } } };
                    }
                    return { ok: false, error: 'Retired Session must not reach the guest' };
                } });
            // The actual authenticated Home dispatcher receives the original root, so the
            // provider await is inside finite wake rather than an earlier Bearer-auth hook.
            const result = await dispatch({ actionId: 'projects.script.run', envelope, principal,
                executionAuthorization: authorization });
            expect(eligibilityRead).toBe(true);
            expect(await resolveSource({ accountId: test.account.id, sessionId: session.id })).toBeNull();
            expect(result).toEqual({ kind: 'placement_error', code: 'target_unavailable' });
            expect(methods).toEqual([]);
            expect((await db.machine.findUniqueOrThrow({ where: { id: test.guest.id } })).active).toBe(false);
            expect((await db.account.findUniqueOrThrow({ where: { id: test.account.id } })).tokenEpoch).toBe(test.account.tokenEpoch);
            expect((await db.machine.findUniqueOrThrow({ where: { id: test.controller.id } })).installationId).toBe(test.controller.installationId);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('stop');
        } finally { restoreFetch?.(); restoreEnv(envBefore); await app.close(); }
    });

    it('names the controller refusal when the installed controller cannot prepare the wake', async () => {
        const test = await setup();
        const failureCause = { phase: 'machines.managed.power.set', errorClass: 'ManagedMachineControllerError',
            errorCode: 'request_headers_too_large', httpStatus: 431, nativeErrorCode: 'fixture_native' };
        const { result: prepared, ...finiteTransactions } = await captureSqliteTransactionModes('Machine', () =>
            prepareManagedFiniteActionWake({ io: new Server(), signal: new AbortController().signal,
                actionOrigin: test.actionOrigin,
                forwardRpc: async () => ({ ok: true as const, result: { ok: false, errorCode: 'request_headers_too_large',
                    error: 'request_headers_too_large', failureCause } }) }));
        expect(prepared).toEqual({ kind: 'unavailable', controllerErrorCode: 'request_headers_too_large', failureCause });
        const request = { homeId: test.row.homeId,
            controller: { machineId: test.controller.id, installationId: test.controller.installationId! } };
        const { result: pending, ...reconnectTransactions } = await captureSqliteTransactionModes('ManagedMachine', () =>
            readManagedWakeTargets({ actorAccountId: test.account.id, request }));
        expect(pending.targets).toEqual([]);
        console.info('managed-wake-read-modes', { finiteTransactions, reconnectTransactions });
        // Only SQLite reads snapshots on clients of their own; the other databases mark the transaction itself.
        const reads = (count: number) => getDbProviderFromEnv(process.env, 'sqlite') === 'sqlite'
            ? { readSnapshots: count, writeTransactions: 0 } : { readSnapshots: 0, writeTransactions: count };
        expect(finiteTransactions).toEqual(reads(2));
        expect(reconnectTransactions).toEqual(reads(1));
    });

    it('admits one finite wake once and uses local cancellation at each transport step', async () => {
        const test = await setup();
        let sourceCurrent = true;
        let sourceReads = 0;
        const tokenAdmission = vi.spyOn(auth, 'verifyExternalActionExecutionAuthorization');
        const cancel = new AbortController();
        const nativeEffect = vi.fn(async () => ({ ok: true as const }));
        const io = {} as Server;
        let admittedReads: { source: number; token: number } | undefined;
        const guarded: unknown[] = [];
        try {
            const prepared = await prepareManagedFiniteActionWake({ io, actionOrigin: test.actionOrigin,
                signal: cancel.signal, isOriginalSourceCurrent: async () => { sourceReads++; return sourceCurrent; },
                forwardRpc: async request => {
                    const candidate = { id: 'controller-socket', data: { clientType: 'machine-scoped', userId: test.account.id,
                        machineId: test.controller.id, verifiedMachineInstallationId: test.controller.installationId },
                        timeout: () => ({ emitWithAck: nativeEffect }) };
                    const guard = request.targetGuard;
                    if (!guard) throw new Error('Finite wake requires a guarded native transport.');
                    const replaced = { ...candidate, id: 'replaced-controller-socket', data: {
                        ...candidate.data, verifiedMachineInstallationId: randomUUID(),
                    } };
                    guarded.push((await guard.filterTargets([replaced, candidate])).map(target => target.id));
                    admittedReads = { source: sourceReads, token: tokenAdmission.mock.calls.length };
                    guarded.push(await guard.runOperation({ target: replaced, readLatestTarget: async () => replaced,
                        operation: nativeEffect }));
                    sourceCurrent = false;
                    guarded.push((await guard.filterTargets([candidate])).map(target => target.id));
                    guarded.push(await guard.runOperation({ target: candidate, readLatestTarget: async () => candidate,
                        operation: nativeEffect }));
                    cancel.abort();
                    guarded.push(await guard.runOperation({ target: candidate, readLatestTarget: async () => candidate,
                        operation: nativeEffect }));
                    guarded.push((await guard.filterTargets([candidate])).map(target => target.id));
                    return { ok: false, error: 'retired-original-source' };
                } });
            expect(prepared).toEqual({ kind: 'unavailable' });
            expect(admittedReads).toEqual({ source: 1, token: 1 });
            expect(guarded).toEqual([['controller-socket'], { status: 'unavailable' }, ['controller-socket'],
                { status: 'current', value: { ok: true } }, { status: 'unavailable' }, []]);
            expect(sourceReads).toBe(1);
            expect(tokenAdmission).toHaveBeenCalledTimes(1);
            expect(nativeEffect).toHaveBeenCalledTimes(1);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('stop');
        } finally { tokenAdmission.mockRestore(); }
    });

    it.each(['owner', 'wrong-requester', 'wrong-root', 'no-manage', 'session-input-use', 'session-input-post-quantum', 'session-input-opted-out', 'owner-send-opted-out', 'delegated-owned-guest'] as const)('admits the real requester and exact root at the finite wake boundary (%s)', async disposition => {
        const test = await setup();
        const ownerSendOptedOut = disposition === 'owner-send-opted-out';
        // A post-quantum Account may only start a Session here, and only with its sealed start.
        const postQuantum = disposition === 'session-input-post-quantum';
        const requester = ownerSendOptedOut ? test.account : await db.account.create({ data: postQuantum
            ? { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', accountScopedWriteV2At: new Date() } : { encryptionMode: 'plain' } });
        const delegated = disposition === 'delegated-owned-guest';
        const sessionInput = delegated || disposition.startsWith('session-input-');
        if (delegated) {
            await db.machine.update({ where: { id: test.guest.id }, data: { accountId: requester.id } });
        } else if (!ownerSendOptedOut) {
            for (const machine of sessionInput ? [test.guest] : [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: test.account.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: sessionInput ? 'view' : 'admin',
            }));
        }
        if (disposition === 'session-input-opted-out' || ownerSendOptedOut) await db.managedMachine.update({
            where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false },
        });
        const root = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: homeId,
            machineId: test.guest.id, requestId: test.requestId,
            actionId: ownerSendOptedOut ? SESSION_MESSAGE_SEND_ACTION_ID_V1 : sessionInput ? SESSION_SPAWN_NEW_ACTION_ID_V1 : PROJECT_PREPARE_ACTION_ID_V1,
            ...(sessionInput || ownerSendOptedOut ? { machineRuntimeDemand: 'required' as const } : {}),
            ...(postQuantum ? { restrictedSessionSpawnCodec: true as const, restrictedSpawnBeforeActionSelection: [] } : {}),
            requestEnvelopeDigest: 'd'.repeat(43), target: { kind: 'machine', machineId: test.guest.id } });
        if (disposition === 'wrong-requester') await db.machineGrant.deleteMany({ where: { principalKind: 'account',
            machineId: { in: [test.guest.id, test.controller.id] }, accountId: requester.id,
        } });
        if (disposition === 'no-manage') await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: test.controller.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'view',
        }));
        const forwardRpc = vi.fn(async (request: { callParams: unknown; targetUserId: string }) => {
            const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
            expect(request.targetUserId).toBe(test.account.id);
            expect(wake.actionOrigin.binding.accountId).toBe(requester.id);
            if (delegated) expect(wake.actionOrigin.binding.custodianAccountId).toBe(requester.id);
            if (!ownerSendOptedOut) await test.check(wake.actionOrigin);
            // Home decides about a new Session for somebody who doesn't manage the computer, so their sign-in stays out of it.
            expect(await inTx(tx => readCurrentManagedFiniteWakeCustodyInTx(tx, wake)) === null).toBe(sessionInput);
            return { ok: true as const, result: { ok: true, result: {
                kind: 'accepted', managedId: test.row.id, intentRevision: 1, operation: { operationId: 'native-policy' },
            } } };
        });
        const result = await prepareManagedFiniteActionWake({ io: new Server(), signal: new AbortController().signal,
            actionOrigin: disposition === 'wrong-root' ? { ...root, binding: { ...root.binding, requestId: randomUUID() } } : root,
            forwardRpc });
        const allowed = disposition === 'owner' || disposition === 'session-input-use' || postQuantum || delegated;
        if (ownerSendOptedOut) {
            const custody = await inTx(tx => readCurrentManagedFiniteWakeCustodyInTx(tx, { actionOrigin: root }));
            expect.soft(custody?.target).toBeUndefined();
            // The computer sleeps on; the sender learns that it needs a Start.
            expect.soft(result).toMatchObject({ kind: 'unavailable', reason: 'managed_power_required' });
        }
        expect.soft(forwardRpc).toHaveBeenCalledTimes(allowed ? 1 : 0);
        expect(result.kind).toBe(allowed ? 'ready' : 'unavailable');
    });

    it.each([
        { command: 'a message', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, acceptedWork: true },
        { command: 'a new Session', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, acceptedWork: true },
        { command: 'a new Session with waking off', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, wakeOnAcceptedMessage: false, acceptedWork: false },
        { command: 'an Embed visitor\'s message', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, embed: 'visitor', acceptedWork: false },
        { command: 'a message with the Embed\'s own key', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, embed: 'key', acceptedWork: true },
        { command: 'another command', actionId: PROJECT_PREPARE_ACTION_ID_V1, acceptedWork: false },
    ] as const)('tells the controller whether $command starts the computer by itself', async ({ actionId, acceptedWork, ...given }) => {
        const test = await setup();
        await publishWakeDeclaration(test);
        const wakeOnAcceptedMessage = 'wakeOnAcceptedMessage' in given ? given.wakeOnAcceptedMessage : true;
        await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage } });
        const label = await preparePlainAccountApiTokenLabel(test.account.id, 'Key');
        let key = await auth.createApiToken({ accountId: test.account.id, tokenId: randomUUID(), grant: API_TOKEN_FULL_GRANT_V1,
            label, ...('embed' in given ? { embedConfig: { v: 1 as const,
                ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null } } : {}) });
        if ('embed' in given && given.embed === 'visitor') key = await auth.createApiToken({ accountId: test.account.id, tokenId: randomUUID(),
            grant: API_TOKEN_FULL_GRANT_V1, label, parentTokenId: key.tokenId, expiresAt: new Date(Date.now() + 600_000) });
        const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: test.account.id,
            principalId: test.account.id, credentialId: key.tokenId, grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: homeId,
            machineId: test.guest.id, actionId, requestId: test.requestId, requestEnvelopeDigest: 'e'.repeat(43),
            ...(actionId === PROJECT_PREPARE_ACTION_ID_V1 ? {} : { machineRuntimeDemand: 'required' as const }),
            target: { kind: 'machine', machineId: test.guest.id } });
        const prepared = await prepareManagedPolicy({ custodianAccountId: test.account.id, actionOrigin, input: { homeId, managedId: test.row.id,
            controller: test.target.controller, expectedIntentRevision: test.row.intentRevision, requestId: randomUUID(),
            purpose: { kind: 'accepted-input-start', target: test.target } } });
        expect(prepared).toMatchObject({ causedByCustodian: true });
        expect('acceptedWork' in prepared).toBe(acceptedWork);
    });

    it.each([
        { command: 'a terminal they open', actionId: 'machines.terminal.open', acceptedWork: true },
        { command: 'a terminal they restart', actionId: 'machines.terminal.restart', acceptedWork: true },
        { command: 'a Run they start', actionId: 'execution.run.start', acceptedWork: true },
        { command: 'a Review they start', actionId: 'review.start', acceptedWork: true },
        { command: 'a Workflow they run', actionId: 'workflow.run.start', acceptedWork: true },
        { command: 'a terminal with waking off', actionId: 'machines.terminal.open', wakeOnAcceptedMessage: false, acceptedWork: false },
        { command: 'another command of theirs', actionId: PROJECT_PREPARE_ACTION_ID_V1, acceptedWork: false },
        { command: 'a terminal their Agent opens', actionId: 'machines.terminal.open', agent: true, acceptedWork: false },
        { command: 'a Run their Agent starts', actionId: 'execution.run.start', agent: true, acceptedWork: false },
        { command: 'a terminal another person opens', actionId: 'machines.terminal.open', by: 'another person', acceptedWork: false },
        { command: 'a terminal their full token opens', actionId: 'machines.terminal.open', token: 'full', acceptedWork: true },
        { command: 'a Run their full token starts', actionId: 'execution.run.start', token: 'full', acceptedWork: true },
        { command: 'a Workflow their full token runs', actionId: 'workflow.run.start', token: 'full', acceptedWork: true },
        { command: 'a full token with waking off', actionId: 'workflow.run.start', token: 'full', wakeOnAcceptedMessage: false, acceptedWork: false },
        { command: 'another command of their full token', actionId: PROJECT_PREPARE_ACTION_ID_V1, token: 'full', acceptedWork: false },
        { command: 'a terminal their limited token opens', actionId: 'machines.terminal.open', token: 'limited', acceptedWork: false },
        { command: 'a terminal another person opens with a full token', actionId: 'machines.terminal.open', by: 'another person', token: 'full', acceptedWork: false },
    ] as const)('starts the person\'s own computer for $command only when it is their own wish', async ({ actionId, acceptedWork, ...given }) => {
        const test = await setup();
        await publishWakeDeclaration(test);
        await db.managedMachine.update({ where: { id: test.row.id }, data: {
            wakeOnAcceptedMessage: 'wakeOnAcceptedMessage' in given ? given.wakeOnAcceptedMessage : true } });
        let agent: object = {};
        if ('agent' in given) {
            const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: test.account.id, sessionId: session.id,
                machineId: test.controller.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
            agent = { sessionActionSource: { machineId: test.controller.id, installationId: test.controller.installationId! },
                sessionActionOrigin: SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: test.requestId, sourceTurnId: 'agent-turn',
                    caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                    callerPermissionMode: 'yolo', causalPermissionAuthority: null }) };
        }
        const presser = 'by' in given ? await db.account.create({ data: { encryptionMode: 'plain' } }) : test.account;
        if ('by' in given) for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id, principal: { kind: 'account', accountId: presser.id }, level: 'admin' }));
        const grant = 'token' in given && given.token === 'limited'
            ? { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [test.guest.id] } } : API_TOKEN_FULL_GRANT_V1;
        const credential = 'token' in given ? { principalId: presser.id, grant, credentialId: (await auth.createApiToken({ accountId: presser.id,
            tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(presser.id, 'Nightly script'), grant })).tokenId }
            : { authentication: { kind: 'account' as const, tokenEpoch: presser.tokenEpoch } };
        const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: presser.id,
            ...credential, serverIdentityId: homeId,
            machineId: test.guest.id, actionId, requestId: test.requestId, requestEnvelopeDigest: 'e'.repeat(43),
            ...(actionId === PROJECT_PREPARE_ACTION_ID_V1 ? {} : { machineRuntimeDemand: 'required' as const }),
            target: { kind: 'machine', machineId: test.guest.id }, ...agent },
            { resolveCurrentSessionMachine: async () => test.controller.id });
        const prepared = await prepareManagedPolicy({ custodianAccountId: test.account.id, actionOrigin, input: { homeId, managedId: test.row.id,
            controller: test.target.controller, expectedIntentRevision: test.row.intentRevision, requestId: randomUUID(),
            purpose: { kind: 'accepted-input-start', target: test.target } } });
        expect('causedByCustodian' in prepared).toBe(presser === test.account);
        expect('acceptedWork' in prepared).toBe(acceptedWork);
    });

    /** A computer that a Team Preset made for a member: the Team pays, the member uses it. */
    async function setupMemberComputer(existingMember?: { id: string; tokenEpoch: number }) {
        const test = await setup();
        await publishWakeDeclaration(test);
        const member = existingMember ?? await db.account.create({ data: { encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Harbour works' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: test.account.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' }, { teamId: team.id, accountId: colleague.id, role: 'member' }] });
        const preset = await db.managedMachinePreset.create({ data: { id: randomUUID(), homeId, teamId: team.id, name: 'Build computer',
            launch: test.row.launch as Prisma.InputJsonValue, controllerMachineId: test.controller.id,
            controllerInstallationId: test.controller.installationId, teamAcquireDelegated: true } });
        await db.machine.update({ where: { id: test.guest.id }, data: { accountId: member.id,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] }, projectFiniteExecution: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { admittedInput: { enrollmentAccountId: member.id }, presetId: preset.id, presetRevision: 1 } });
        /** What Home tells the computer's owner about work that waits for it. */
        const prepareFor = async (actor: typeof member) => prepareManagedPolicy({ custodianAccountId: test.account.id,
            actionOrigin: await auth.mintExternalActionExecutionAuthorization({ accountId: actor.id,
                authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch }, serverIdentityId: homeId,
                machineId: test.guest.id, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: test.requestId, requestEnvelopeDigest: 'e'.repeat(43),
                machineRuntimeDemand: 'required', target: { kind: 'machine', machineId: test.guest.id } }),
            input: { homeId, managedId: test.row.id, controller: test.target.controller, expectedIntentRevision: test.row.intentRevision,
                requestId: randomUUID(), purpose: { kind: 'accepted-input-start', target: test.target } } });
        return { ...test, member, colleague, team, preset, prepareFor };
    }

    describe.each(['controller', 'Home'] as const)('Team Project wake through the %s', runner => {
        async function useRunner(test: Awaited<ReturnType<typeof setupMemberComputer>>) {
            if (runner === 'controller') return;
            const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
                content: { t: 'plain', v: { v: 1, name: 'Cloud computer', launch: {
                    provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud computer', choices: {},
                } } } });
            await db.managedMachinePreset.update({ where: { id: test.preset.id }, data: {
                launch, controllerMachineId: null, controllerInstallationId: null,
            } });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { launch, controllerMachineId: null,
                controllerInstallationId: null, bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
        }

        it.each([
            { situation: 'member with waking on', expected: 'start' },
            { situation: 'member with waking off', expected: 'refuse' },
            { situation: 'member who lost Preset access', expected: 'refuse' },
            { situation: 'Agent of the member', expected: 'ask' },
            { situation: 'colleague with Can use', expected: 'ask' },
        ] as const)('compares both Project commands with a terminal for the $situation', async ({ situation, expected }) => {
            const test = await setupMemberComputer();
            await useRunner(test);
            await db.machine.update({ where: { id: test.guest.id }, data: { lastActiveAt: new Date(0) } });
            if (situation === 'member with waking off') await db.managedMachine.update({ where: { id: test.row.id },
                data: { wakeOnAcceptedMessage: false } });
            if (situation === 'member who lost Preset access') await db.managedMachinePreset.update({ where: { id: test.preset.id },
                data: { teamAcquireDelegated: false } });
            const pool = await db.machinePool.create({ data: { id: randomUUID(), accountId: test.member.id, name: 'Team build',
                presetMembers: { create: { presetId: test.preset.id, priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 1 } } } });
            await db.managedMachine.update({ where: { id: test.row.id }, data: { machinePoolId: pool.id } });
            const actor = situation === 'colleague with Can use' ? test.colleague : test.member;
            if (actor === test.colleague) await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.member.id,
                machineId: test.guest.id, principal: { kind: 'account', accountId: actor.id }, level: 'view' }));
            const locate = (accountId: string) => resolveMachinePool({ accountId,
                input: { poolId: pool.id, requestKey: test.requestId, purpose: 'finite', workspace: { serverId: homeId, refId: 'checkout' } },
                readMachinePresence: async () => ({ state: 'known', machineIds: new Set<string>() }),
            });
            const placement = await locate(actor.id);

            const source = situation === 'Agent of the member' ? await db.machine.create({ data: {
                id: randomUUID(), accountId: actor.id, installationId: randomUUID(), active: true,
                metadata: test.controller.metadata, dataEncryptionKey: test.controller.dataEncryptionKey,
                installationMlDsa65PublicKey: test.controller.installationMlDsa65PublicKey, installationXWingPublicKey: test.controller.installationXWingPublicKey,
            } }) : undefined;
            const session = source && await db.session.create({ data: { accountId: actor.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
            if (source && session) expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: actor.id,
                sessionId: session.id, machineId: source.id, data: 'session-key' }))).toMatchObject({ ok: true });

            const invoke = async (actionId: 'machines.terminal.open' | typeof PROJECT_COMPUTE_EXEC_ACTION_ID_V1 | typeof PROJECT_SCRIPT_RUN_ACTION_ID_V1) => {
                const before = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
                const requestId = randomUUID();
                const target = { kind: 'machine' as const, machineId: test.guest.id };
                const workspace = { serverId: homeId, workspaceId: 'checkout', machineId: test.guest.id, rootPath: '/work' };
                const envelope = { v: 1 as const, requestId, target, input: actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1
                    ? { workspace, selection: { kind: 'named', name: 'lint' } }
                    : { workspace, executable: 'make', argv: ['check'] } };
                const authentication = { kind: 'account' as const, tokenEpoch: actor.tokenEpoch };
                const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: actor.id, serverIdentityId: homeId,
                    authentication, machineId: target.machineId,
                    actionId, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target,
                    ...(actionId === 'machines.terminal.open' ? { machineRuntimeDemand: 'required' as const } : {}),
                    ...(source && session ? { sessionActionSource: { machineId: source.id, installationId: source.installationId! },
                        sessionActionOrigin: SessionActionRpcOriginV1Schema.parse({ v: 1, requestId, sourceTurnId: 'agent-turn',
                            caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                            callerPermissionMode: 'yolo', causalPermissionAuthority: null }) } : {}),
                }, { resolveCurrentSessionMachine: async () => source?.id ?? null });
                const io = new Server();
                const guestCalls: string[] = [];
                const controllerCalls: string[] = [];
                const forwardRpc = vi.fn(async (request: { targetUserId: string; method: string; callParams: unknown }) => {
                    if (request.method === `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`) {
                        guestCalls.push(request.targetUserId);
                        const forwarded = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
                        expect(forwarded.principal.accountId).toBe(actor.id);
                        expect(forwarded.envelope).toEqual(envelope);
                        await expect(db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                            .resolves.toMatchObject({ intentRevision: before.intentRevision + 1, desired: 'start' });
                        return { ok: true as const, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                            v: 1, actionId, requestId, execution: { ok: true, result: { ran: true } },
                        })) };
                    }
                    controllerCalls.push(request.method);
                    expect(request.method).toBe(`${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`);
                    expect(request.targetUserId).toBe(test.account.id);
                    const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
                    expect(wake.actionOrigin.binding.accountId).toBe(actor.id);
                    expect(wake.actionOrigin.requesterAccountContext).toBeUndefined();
                    expect(wake.actionOrigin.managedFiniteWake?.requesterAccountContext).toBeUndefined();
                    const policyRequest = { custodianAccountId: test.account.id, actionOrigin: wake.actionOrigin,
                        input: { homeId, managedId: test.row.id, controller: test.target.controller, expectedIntentRevision: before.intentRevision,
                            requestId: randomUUID(), purpose: { kind: 'accepted-input-start' as const, target: wake.target } } };
                    const policy = await prepareManagedPolicy(policyRequest);
                    if (!('acceptedWork' in policy)) {
                        // The installed controller asks its owner. The owner refuses at the controller boundary.
                        return { ok: true as const, result: { ok: false, errorCode: 'permission_denied', error: 'Start refused' } };
                    }
                    await admitManagedPolicy(policyRequest);
                    return { ok: true as const, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id,
                        intentRevision: before.intentRevision + 1, operation: { operationId: 'native-policy' } } } };
                });
                const input = { io, signal: new AbortController().signal, actionOrigin, forwardRpc };
                if (actionId === 'machines.terminal.open') {
                    const result = await prepareManagedFiniteActionWake(input);
                    if (result.kind === 'ready') {
                        await db.managedMachine.update({ where: { id: test.row.id }, data: {
                            desired: 'stop', desiredWhen: before.desiredWhen, admittedInput: before.admittedInput as Prisma.InputJsonValue,
                        } });
                        return 'start';
                    }
                    expect(result).toMatchObject(controllerCalls.length === 0
                        ? { kind: 'unavailable', reason: 'managed_power_required' }
                        : { kind: 'unavailable', controllerErrorCode: 'permission_denied' });
                    return controllerCalls.length === 0 ? 'refuse' : 'ask';
                }

                const dispatch = createExternalActionDaemonDispatcher({ io, forwardRpc });
                const request = { actionId, envelope, executionAuthorization: actionOrigin,
                    principal: { accountId: actor.id, authority: source ? 'account_automation' as const : 'present_user' as const, authentication } };
                // A tampered signed request cannot start anything. Retiring an Agent's source also prevents wake.
                expect((await dispatch({ ...request, executionAuthorization: { ...actionOrigin, token: `${actionOrigin.token}invalid` } })).kind).not.toBe('response');
                if (source) {
                    await db.machine.update({ where: { id: source.id }, data: { revokedAt: new Date() } });
                    expect((await dispatch(request)).kind).not.toBe('response');
                    await db.machine.update({ where: { id: source.id }, data: { revokedAt: null } });
                }
                expect(forwardRpc).not.toHaveBeenCalled();
                await expect(db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                    .resolves.toMatchObject({ intentRevision: before.intentRevision, desired: 'stop' });

                const result = await dispatch(request);
                const after = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
                if (after.desired === 'start') {
                    expect(result).toMatchObject({ kind: 'response' });
                    expect(guestCalls).toEqual([test.member.id]);
                    expect(controllerCalls).toHaveLength(runner === 'controller' ? 1 : 0);
                    expect(after.intentRevision).toBe(before.intentRevision + 1);
                    await db.managedMachine.update({ where: { id: test.row.id }, data: {
                        desired: 'stop', desiredWhen: before.desiredWhen, admittedInput: before.admittedInput as Prisma.InputJsonValue,
                    } });
                    return 'start';
                }
                expect(after.intentRevision).toBe(before.intentRevision);
                expect(guestCalls).toEqual([]);
                expect(controllerCalls.length).toBeLessThanOrEqual(1);
                expect(result).toMatchObject({ kind: 'placement_error', code: 'target_unavailable', failureCause: {
                    phase: 'machines.managed.wake',
                    nativeErrorReason: controllerCalls.length === 0 ? 'managed_power_required' : 'permission_denied',
                } });
                return controllerCalls.length === 0 ? 'refuse' : 'ask';
            };

            // Today a terminal asks on a controller for an Agent or colleague. A Home-run computer
            // starts directly for their admitted command. Waking off or losing the Preset refuses both.
            const terminalOutcome = runner === 'Home' && expected === 'ask' ? 'start' : expected;
            expect(await invoke('machines.terminal.open')).toBe(terminalOutcome);
            for (const actionId of [PROJECT_SCRIPT_RUN_ACTION_ID_V1, PROJECT_COMPUTE_EXEC_ACTION_ID_V1] as const) {
                expect(await invoke(actionId)).toBe(terminalOutcome);
            }
            if (actor === test.colleague) {
                expect(placement).toEqual({ ok: false, error: { code: 'pool_not_found' } });
            } else if (expected !== 'refuse') {
                expect(placement).toMatchObject({ ok: true, value: { kind: 'resolved', machineId: test.guest.id } });
            } else {
                expect(placement).toMatchObject({ ok: true, value: { kind: 'unavailable', reason: 'no_available_machine' } });
                const lower = await setupMemberComputer(test.member);
                await useRunner(lower);
                await db.machinePoolPresetMember.create({ data: { poolId: pool.id, presetId: lower.preset.id, priorityTier: 1,
                    sessionsPerMachine: 1, maximumMachines: 1 } });
                await db.managedMachine.update({ where: { id: lower.row.id }, data: { machinePoolId: pool.id } });
                expect(await locate(actor.id)).toMatchObject({ ok: true, value: { kind: 'resolved', machineId: lower.guest.id, priorityTier: 1 } });
            }
        });
    });

    it.each([
        { now: 'may still create one', starts: true },
        { now: 'finds the Preset archived', starts: true },
        { now: 'left the Team', starts: false },
        { now: 'can no longer start from the Preset', starts: false },
        { now: 'finds the Preset deleted', starts: false },
        { now: 'finds the Team archived', starts: false },
    ] as const)('starts the computer a Team Preset made for a member only while they may start from it (the member $now)', async ({ now, starts }) => {
        const test = await setupMemberComputer();
        const { member, team, preset } = test;
        if (now === 'left the Team') await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member.id } });
        if (now === 'can no longer start from the Preset') await db.managedMachinePreset.update({ where: { id: preset.id }, data: { teamAcquireDelegated: false } });
        if (now === 'finds the Preset archived') await db.managedMachinePreset.update({ where: { id: preset.id }, data: { archivedAt: new Date() } });
        if (now === 'finds the Team archived') await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        if (now === 'finds the Preset deleted') await db.managedMachinePreset.delete({ where: { id: preset.id } });

        const session = await db.session.create({ data: { accountId: member.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: member.id, sessionId: session.id, machineId: test.guest.id, data: 'private-key-ciphertext' }));
        const input = { actorUserId: member.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: session.id, localId: randomUUID(), targetMachineId: test.guest.id, requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'are you there' } } } } as const;
        const envBefore = snapshotEnv();
        applyEnvValues({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        try {
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true });
            // The message stays in every case; the member learns why it waits.
            expect(await listPendingMessages(input)).toMatchObject({ ok: true, pending: [{ localId: input.localId, status: 'queued' }] });
            const listed = await listPendingMessages(input);
            expect(listed.ok && listed.pending[0]?.activationHoldReason).toBe(starts ? undefined : 'managed_preset_access_ended');
            expect((await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId,
                controller: test.target.controller } })).targets).toHaveLength(starts ? 1 : 0);
        } finally { restoreEnv(envBefore); }

        if (starts) expect(await test.prepareFor(member)).toMatchObject({ acceptedWork: true });
        else await expect(test.prepareFor(member)).rejects.toMatchObject({ code: 'permission_denied' });
    });

    it.each([
        { kind: 'session-input', session: { homeId, sessionId: 'member-session' }, pendingRequestId: 'message', requestedAt: 1 },
        { kind: 'webhook-delivery', deliveryId: 'delivery', endpointId: 'endpoint' },
        { kind: 'reply-handoff', runId: 'run', handoffId: 'handoff', revision: 1 },
        { kind: 'finite-command', actionRequestId: 'request' },
        { kind: 'workflow-assignment', runId: 'run', revision: 1, assignment: { machineId: 'computer' } },
        { kind: 'context-delivery', session: { homeId, sessionId: 'member-session' }, delivery: { runId: 'run', revision: 1 } },
    ] as const)('stops starting a computer made for a member for every kind of accepted work once they left the Team ($kind)', async origin => {
        const test = await setupMemberComputer();
        const resolve = () => inTx(tx => resolveManagedWakeTargetInTx(tx, { actorAccountId: test.member.id, machineId: test.guest.id, origin,
            ...(origin.kind === 'finite-command' ? { finiteActionId: SESSION_SPAWN_NEW_ACTION_ID_V1 } : {}) }));
        expect(await resolve()).toMatchObject({ managedId: test.row.id, origin });
        await db.teamMembership.deleteMany({ where: { teamId: test.team.id, accountId: test.member.id } });
        expect(await resolve()).toBeUndefined();
    });

    it('starts the computer made for a member for their own waiting Run, never for a colleague\'s', async () => {
        const test = await setupMemberComputer();
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.member.id, machineId: test.guest.id,
            principal: { kind: 'account', accountId: test.colleague.id }, level: 'admin' }));
        const now = new Date();
        const prepareRunOf = async (account: typeof test.member) => {
            const automation = await db.automation.create({ data: { accountId: account.id, name: 'Every morning', templateCiphertext: '{}', templateVersion: 1 } });
            const run = await db.automationRun.create({ data: { accountId: account.id, linkedAccountId: account.id, automationId: automation.id,
                state: 'queued', causeKind: 'manual', causeOccurredAt: now, scheduledAt: now, dueAt: now,
                assignments: { create: { machineId: test.guest.id } } } });
            const { targets } = await readManagedWakeTargets({ actorAccountId: test.account.id, request: { homeId, controller: test.target.controller } });
            const target = targets.find(({ origin }) => origin.kind === 'workflow-assignment' && origin.runId === run.id);
            if (!target) return null;
            return await prepareManagedPolicy({ custodianAccountId: test.account.id, input: { homeId, managedId: test.row.id,
                controller: test.target.controller, expectedIntentRevision: test.row.intentRevision,
                requestId: randomUUID(), purpose: { kind: 'accepted-input-start', target } } });
        };
        expect(await prepareRunOf(test.member)).toMatchObject({ acceptedWork: true });
        expect(await prepareRunOf(test.colleague)).toBeNull();
        await db.teamMembership.deleteMany({ where: { teamId: test.team.id, accountId: test.member.id } });
        expect(await prepareRunOf(test.member)).toBeNull();
    });

    it.each([
        { command: 'a terminal their full token opens', actionId: 'machines.terminal.open', token: 'full', outcome: 'starts' },
        { command: 'a Run their full token starts', actionId: 'execution.run.start', token: 'full', outcome: 'starts' },
        { command: 'a Run they start', actionId: 'execution.run.start', outcome: 'starts' },
        { command: 'a Session they resume', actionId: SESSION_OPEN_ACTION_ID_V1, intent: 'resume', outcome: 'starts' },
        { command: 'a Session they only open', actionId: SESSION_OPEN_ACTION_ID_V1, intent: undefined, outcome: 'stays off' },
        { command: 'a Session they resume with waking off', actionId: SESSION_OPEN_ACTION_ID_V1, intent: 'resume', wakeOnAcceptedMessage: false, outcome: 'stays off' },
        { command: 'a Session a colleague resumes', actionId: SESSION_OPEN_ACTION_ID_V1, intent: 'resume', by: 'colleague', outcome: 'asks' },
        { command: 'their yes to an open request', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', outcome: 'starts' },
        { command: 'their yes with waking off', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', wakeOnAcceptedMessage: false, outcome: 'stays off' },
        { command: 'a request that was answered already', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'executed', outcome: 'stays off' },
        { command: 'a request of somebody else', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'foreign', outcome: 'stays off' },
        { command: 'a colleague\'s yes', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', by: 'colleague', outcome: 'asks' },
        { command: 'the yes of a colleague without access', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', by: 'stranger', outcome: 'stays off' },
        { command: 'the yes of somebody who left the Team', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', left: true, outcome: 'stays off' },
        { command: 'the yes of their full token that may approve', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', token: 'full', approves: true, outcome: 'starts' },
        { command: 'the yes of their limited token that may approve', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', token: 'limited', approves: true, outcome: 'asks' },
        { command: 'the yes of their full token that may not approve', actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, request: 'open', token: 'full', outcome: 'refused' },
        { command: 'a terminal their limited token opens', actionId: 'machines.terminal.open', token: 'limited', outcome: 'asks' },
        { command: 'a Run their limited token starts', actionId: 'execution.run.start', token: 'limited', outcome: 'asks' },
        { command: 'a new Session their limited token starts', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, token: 'limited', outcome: 'starts' },
        { command: 'a terminal a colleague\'s full token opens', actionId: 'machines.terminal.open', token: 'full', by: 'colleague', outcome: 'asks' },
        { command: 'another command of their full token', actionId: PROJECT_PREPARE_ACTION_ID_V1, token: 'full', outcome: 'stays off' },
        { command: 'a full token with waking off', actionId: 'machines.terminal.open', token: 'full', wakeOnAcceptedMessage: false, outcome: 'stays off' },
        { command: 'the full token of somebody who left the Team', actionId: 'machines.terminal.open', token: 'full', left: true, outcome: 'stays off' },
    ] as const)('decides for the computer made for a member about $command ($outcome)', async ({ actionId, outcome, ...given }) => {
        const test = await setupMemberComputer();
        if ('wakeOnAcceptedMessage' in given) await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false } });
        if ('left' in given) await db.teamMembership.deleteMany({ where: { teamId: test.team.id, accountId: test.member.id } });
        const presser = 'by' in given ? test.colleague : test.member;
        if ('by' in given && given.by === 'colleague') await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.member.id, machineId: test.guest.id,
            principal: { kind: 'account', accountId: presser.id }, level: 'admin' }));
        const decided = 'request' in given ? { artifactId: randomUUID(), decision: 'approve' as const } : undefined;
        if (decided && 'request' in given) await db.artifact.create({ data: { id: decided.artifactId, kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn,
            accountId: given.request === 'foreign' ? test.account.id : presser.id, approvalState: given.request === 'foreign' ? 'open' : given.request,
            header: Buffer.from('{}'), body: Buffer.from('{}'), dataEncryptionKey: Buffer.alloc(0) } });
        const tokenGrant = 'token' in given && given.token === 'limited'
            ? { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [test.guest.id] } } : API_TOKEN_FULL_GRANT_V1;
        const grant = 'approves' in given ? { ...tokenGrant, approve: true } : tokenGrant;
        const credential = 'token' in given ? { principalId: presser.id, grant, credentialId: (await auth.createApiToken({ accountId: presser.id,
            tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(presser.id, 'Nightly script'), grant })).tokenId }
            : { authentication: { kind: 'account' as const, tokenEpoch: presser.tokenEpoch } };
        const target = { kind: 'machine' as const, machineId: test.guest.id };
        const machineRuntimeDemand = 'intent' in given
            ? projectExternalActionMachineRuntimeDemandV1(actionId, { sessionId: 'their-session', ...(given.intent ? { intent: given.intent } : {}) }, target)
            : decided ? projectExternalActionMachineRuntimeDemandV1(actionId, decided, target)
            : actionId === PROJECT_PREPARE_ACTION_ID_V1 ? undefined : 'required';
        const signed = auth.mintExternalActionExecutionAuthorization({ accountId: presser.id, ...credential, serverIdentityId: homeId,
            machineId: test.guest.id, actionId, requestId: test.requestId, requestEnvelopeDigest: 'e'.repeat(43),
            ...(machineRuntimeDemand ? { machineRuntimeDemand } : {}), ...(decided ? { approvalDecisionAdmission: decided } : {}), target });
        // The Home doesn't sign it at all, so no computer hears of it.
        if (outcome === 'refused') return void await expect(signed).rejects.toMatchObject({ code: 'credential_scope_denied' });
        const actionOrigin = await signed;
        let asked: 'starts' | 'asks' | undefined;
        const prepared = await prepareManagedFiniteActionWake({ io: new Server(), signal: new AbortController().signal, actionOrigin,
            forwardRpc: async (request: { callParams: unknown }) => {
                const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
                const policy = await prepareManagedPolicy({ custodianAccountId: test.account.id, actionOrigin: wake.actionOrigin, input: { homeId,
                    managedId: test.row.id, controller: test.target.controller, expectedIntentRevision: test.row.intentRevision,
                    requestId: randomUUID(), purpose: { kind: 'accepted-input-start', target: wake.target } } });
                asked = 'acceptedWork' in policy ? 'starts' : 'asks';
                return { ok: true as const, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id, intentRevision: 1,
                    operation: { operationId: 'native-policy' } } } };
            } });
        expect(asked ?? 'stays off').toBe(outcome);
        // A request that nobody waits for goes the way of any call to a computer that is off.
        expect(prepared.kind).toBe('request' in given && given.request !== 'open' ? 'not-needed' : outcome === 'stays off' ? 'unavailable' : 'ready');
    });

    it.each([
        { command: 'a terminal', actionId: 'machines.terminal.open', input: { terminalKey: 'member-shell' } },
        { command: 'a Restricted Run', actionId: EXECUTION_RUN_START_ACTION_ID_V1, startsWithoutSignIn: true, input: { sessionId: null, intent: 'delegate',
            backendTarget: { kind: 'backend', backendId: 'claude' }, cwd: '/workspace', instructions: 'Say hello.', permissionMode: 'default',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } },
        { command: 'a Restricted Review', actionId: REVIEW_START_ACTION_ID_V1, startsWithoutSignIn: true, input: { target: { kind: 'detached' },
            instructions: 'Review the working tree.', reviewers: [{ kind: 'engine', engineId: 'codex' }] } },
        { command: 'a new Session', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: { directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } },
    ].flatMap(command => 'startsWithoutSignIn' in command
        ? [{ ...command, wake: true }, { ...command, wake: false }]
        : [{ ...command, wake: true }]))('handles $command on the sleeping member computer with wake enabled: $wake', async ({ actionId, input, wake }) => {
        const test = await setupMemberComputer();
        const { member } = test;
        if (!wake) await db.managedMachine.update({ where: { id: test.row.id }, data: { wakeOnAcceptedMessage: false } });
        const restricted = actionId === EXECUTION_RUN_START_ACTION_ID_V1 || actionId === REVIEW_START_ACTION_ID_V1;
        await db.machine.update({ where: { id: test.guest.id }, data: { active: false, lastActiveAt: new Date(0),
            ...(restricted ? { accessClass: 'restricted' } : {}) } });
        const calls: string[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            if (request.method === `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`) {
                const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
                expect(wake.actionOrigin.managedFiniteWake?.requesterAccountContext).toBeUndefined();
                const policy = await prepareManagedPolicy({ custodianAccountId: test.account.id, actionOrigin: wake.actionOrigin, input: { homeId,
                    managedId: test.row.id, controller: test.target.controller, expectedIntentRevision: test.row.intentRevision,
                    requestId: randomUUID(), purpose: { kind: 'accepted-input-start', target: wake.target } } });
                calls.push('acceptedWork' in policy ? 'start' : 'ask');
                return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id, intentRevision: 1,
                    operation: { operationId: 'native-policy' } } } };
            }
            calls.push('command');
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: test.requestId, execution: { ok: true, result: { status: 'accepted' } } })) };
        } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${await auth.createToken(member.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` };
            const request = { v: 1 as const, machineId: test.guest.id,
                envelope: { v: 1 as const, requestId: test.requestId,
                target: { kind: 'machine' as const, machineId: test.guest.id },
                input: actionId === 'machines.terminal.open' ? { ...input, serverId: homeId, machineId: test.guest.id }
                    : actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 ? { ...input, executionTarget: { serverId: homeId, machineId: test.guest.id } } : input } };
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                payload: restricted ? { ...request, startsWithoutSignIn: true } : request, headers });
            expect(minted.statusCode, minted.body).toBe(200);
            expect(minted.json()).not.toHaveProperty('managedFiniteWake');
            if (restricted) expect(minted.json()).toMatchObject({ binding: { accountId: member.id, restrictedTarget: true } });
            const delivered = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                payload: { ...request, executionAuthorization: minted.json() }, headers });
            expect(delivered.statusCode, delivered.body).toBe(200);
            if (wake) {
                expect(calls).toEqual(['start', 'command']);
            } else {
                expect(delivered.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable',
                    failureCause: { nativeErrorReason: 'managed_power_required' } } });
                expect(calls).toEqual([]);
            }
        } finally { await app.close(); }
    });

    it.each([
        { who: 'a colleague', level: 'view', custody: false },
        { who: 'somebody who manages it', level: 'admin', custody: true },
    ] as const)('leaves the question about a terminal, a Run or a new Session of $who to the right person (their sign-in goes to the controller: $custody)', async ({ level, custody }) => {
        const test = await setupMemberComputer();
        // The managing computer would take this person's sign-in, and with it they could answer the question about the start themselves.
        await db.machine.update({ where: { id: test.controller.id }, data: { accessClass: 'full' } });
        for (const [actorAccountId, machineId, granted] of [[test.member.id, test.guest.id, 'admin'], [test.account.id, test.controller.id, level]] as const) {
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId, machineId, level: granted,
                principal: { kind: 'account', accountId: test.colleague.id } }));
        }
        for (const actionId of ['machines.terminal.open', 'execution.run.start', SESSION_SPAWN_NEW_ACTION_ID_V1] as const) {
            const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: test.colleague.id,
                authentication: { kind: 'account', tokenEpoch: test.colleague.tokenEpoch }, serverIdentityId: homeId,
                machineId: test.guest.id, actionId, requestId: test.requestId, requestEnvelopeDigest: 'e'.repeat(43),
                machineRuntimeDemand: 'required', target: { kind: 'machine', machineId: test.guest.id } });
            const issued = await inTx(tx => readCurrentManagedFiniteWakeCustodyInTx(tx, { actionOrigin }));
            expect(issued?.requesterAccountRefusal).toBeUndefined();
            expect(issued !== null).toBe(custody);
            // The managing computer's own check of a sign-in it was handed gives the same answer.
            expect(await inTx(tx => readCurrentManagedFiniteWakeCustodyInTx(tx, { actionOrigin, target: test.target })) !== null).toBe(custody);
        }
    });

    it('never starts the computer made for one member by itself for a colleague', async () => {
        const test = await setupMemberComputer();
        await expect(test.prepareFor(test.colleague)).rejects.toMatchObject({ code: 'admission_unavailable' });
        // Even with access to that computer their work asks its owner first.
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.member.id, machineId: test.guest.id,
            principal: { kind: 'account', accountId: test.colleague.id }, level: 'admin' }));
        expect(await test.prepareFor(test.colleague)).not.toHaveProperty('acceptedWork');
        expect(await test.prepareFor(test.member)).toMatchObject({ acceptedWork: true });
        // When the member's start ends, the colleague's doesn't begin, and the member's reason isn't theirs to read.
        await db.teamMembership.deleteMany({ where: { teamId: test.team.id, accountId: test.member.id } });
        expect(await inTx(tx => readManagedWakeTargetBindingsInTx(tx, [test.member, test.colleague].map(account => ({
            actorAccountId: account.id, machineId: test.guest.id }))))).toMatchObject([
            { memberStartEnded: true, wakeOnAcceptedMessage: false }, { memberStartEnded: false, wakeOnAcceptedMessage: false }]);
    });

    it('retains the exact original finite PAT grant and mode instead of requiring a native power grant', async () => {
        const test = await setup();
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['projects.script.run' as const] },
            targets: { sessions: [], machines: [test.guest.id] } };
        const pat = await auth.createApiToken({ accountId: test.account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(test.account.id, 'original finite'), grant });
        const origin = await auth.mintExternalActionExecutionAuthorization({ accountId: test.account.id,
            principalId: test.account.id, credentialId: pat.tokenId, grant, serverIdentityId: homeId, machineId: test.guest.id,
            actionId: 'projects.script.run', requestId: test.requestId, requestEnvelopeDigest: 'b'.repeat(43),
            target: { kind: 'machine', machineId: test.guest.id } });
        await expect(test.check(origin)).resolves.toBeUndefined();
        await auth.updateApiToken({ accountId: test.account.id, tokenId: pat.tokenId,
            grant: { ...grant, actions: { families: [], ids: ['projects.prepare'] } } });
        await expect(test.check(origin)).rejects.toMatchObject({ code: 'admission_unavailable' });
    });

    it('issues and dispatches the real terminal finite request without promoting its authority, then closes it on epoch retirement', async () => {
        const test = await setup();
        const token = await createMachineTerminalTokenForTests({ accountId: test.account.id, machineId: test.controller.id });
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input: { retained: 'original terminal request' } };
        const methods: string[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            methods.push(request.method);
            if (request.method.startsWith(`${test.controller.id}:`)) {
                const wake = request.callParams as { actionOrigin: ExternalActionExecutionAuthorizationV1 };
                expect(wake.actionOrigin.binding).toMatchObject({ authentication: { kind: 'terminal' } });
                await test.check(wake.actionOrigin);
                await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id,
                    intentRevision: 1, operation: { operationId: 'native-policy' } } } };
            }
            expect(request.callParams).toMatchObject({ principal: { authority: 'account_automation', authentication: { kind: 'terminal' } } });
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId: 'projects.script.run', requestId: test.requestId, execution: { ok: true, result: { terminal: true } },
            })) };
        } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` };
            const minted = await app.inject({ method: 'POST', url: '/v1/actions/projects.script.run/execution-authorization',
                headers, payload: { v: 1, machineId: test.guest.id, envelope } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(authorization.binding).toMatchObject({ authentication: { kind: 'terminal', tokenEpoch: test.account.tokenEpoch } });
            expect(await verifyCurrentExternalActionPrincipal(authorization.binding)).toMatchObject({ authority: 'account_automation' });
            const relay = { v: 1 as const, machineId: test.guest.id, envelope, executionAuthorization: authorization };
            const relayHeaders = { ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'projects.script.run',
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(envelope.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: 'projects.script.run', target: envelope.target, method: 'POST',
                    installationId: test.guest.installationId!, requestId: test.requestId,
                    path: '/v1/actions/projects.script.run', body: relay, privateKey: test.guestKeys.secretKey }) };
            const delivered = await app.inject({ method: 'POST', url: '/v1/actions/projects.script.run', headers: relayHeaders, payload: relay });
            expect(delivered.statusCode, delivered.body).toBe(200);
            expect(methods).toHaveLength(2);
            await db.account.update({ where: { id: test.account.id }, data: { tokenEpoch: { increment: 1 } } });
            expect(await verifyCurrentExternalActionPrincipal(authorization.binding)).toBeNull();
            const retired = await app.inject({ method: 'POST', url: '/v1/actions/projects.script.run', headers: relayHeaders, payload: relay });
            expect(retired.statusCode).toBe(401); expect(methods).toHaveLength(2);
        } finally { await app.close(); }
    });

    it.each(['shared', 'owned', 'requester-controller'] as const)('returns only the current Home-proved finite controller custody recipient on the unchanged original %s guest root', async guestOwnership => {
        const test = await setup();
        const requester = guestOwnership === 'requester-controller' ? test.account : await db.account.create({ data: { encryptionMode: 'plain' } });
        if (guestOwnership === 'requester-controller') {
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.machine.update({ where: { id: test.guest.id }, data: { accountId: other.id } });
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: other.id, machineId: test.guest.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        }
        if (guestOwnership === 'owned') await db.machine.update({ where: { id: test.guest.id }, data: { accountId: requester.id } });
        for (const machine of guestOwnership === 'shared' ? [test.controller, test.guest]
            : guestOwnership === 'owned' ? [test.controller] : []) {
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        }
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input: { retained: 'Bob original finite request' } };
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Issuance must not run a native effect'); } });
        await app.ready();
        const issue = () => app.inject({ method: 'POST', url: '/v1/actions/projects.script.run/execution-authorization',
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
            payload: { v: 1, machineId: test.guest.id, envelope } });
        try {
            const issued = await issue();
            expect(issued.statusCode, issued.body).toBe(200);
            expect(issued.json()).toMatchObject({ managedFiniteWake: {
                target: test.target, ...(guestOwnership === 'requester-controller' ? {} : { accessClass: 'full' }),
                installationMlDsa65PublicKey: encodeBase64(test.controller.installationMlDsa65PublicKey!, 'base64url'),
            } });
            expect(issued.json().managedFiniteWake.requesterCredentialDisclosure).toEqual(guestOwnership === 'owned'
                ? { accountId: test.account.id, displayName: '' } : undefined);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            expect(await auth.verifyExternalActionExecutionAuthorization(root.token)).toEqual(root.binding);
            if (guestOwnership === 'requester-controller') {
                expect(root.binding.custodianAccountId).not.toBe(requester.id);
                expect(root.managedFiniteWake?.controllerUsesInstalledSignIn).toBe(true);
                expect(root.managedFiniteWake?.requesterCredentialDisclosure).toBeUndefined();
                expect(await checkManagedFiniteWakeInstallationRecipientV1(root)).toMatchObject({ ok: true });
                return;
            }
            expect(root.binding).toMatchObject({ accountId: requester.id,
                custodianAccountId: guestOwnership === 'owned' ? requester.id : test.account.id,
                machineId: test.guest.id, installationId: test.guest.installationId,
                target: envelope.target, actionId: 'projects.script.run', requestId: test.requestId });
            expect(root.binding).not.toHaveProperty('sessionActionOrigin');
            expect(await checkManagedFiniteWakeInstallationRecipientV1(root)).toMatchObject({ ok: true });
            if (guestOwnership === 'owned') {
                await db.machine.update({ where: { id: test.controller.id }, data: { accessClass: 'restricted' } });
                try {
                    const refused = await issue();
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ code: 'requester_account_material_unavailable' });
                } finally {
                    await db.machine.update({ where: { id: test.controller.id }, data: { accessClass: 'full' } });
                }
            }
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
            const withdrawn = await issue();
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(withdrawn.json()).not.toHaveProperty('managedFiniteWake');
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
            await db.machine.update({ where: { id: test.controller.id }, data: { installationId: randomUUID() } });
            const replaced = await issue();
            expect(replaced.statusCode, replaced.body).toBe(200);
            expect(replaced.json()).not.toHaveProperty('managedFiniteWake');
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('stop');
        } finally { await app.close(); }
    });

    it("gives a person's own Session start on their Restricted computer nothing to seal for the computer it runs on", async () => {
        const test = await setup();
        await db.machine.update({ where: { id: test.guest.id }, data: { accessClass: 'restricted' } });
        const token = await auth.createToken(test.account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Issuance must not run a native effect'); } });
        await app.ready();
        try {
            const issued = await app.inject({ method: 'POST', url: `/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}/execution-authorization`,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: test.guest.id, envelope: { v: 1, requestId: test.requestId,
                    target: { kind: 'machine', machineId: test.guest.id }, input: { executionTarget: { serverId: homeId, machineId: test.guest.id },
                        directory: { kind: 'path', path: '/workspace' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } } });
            expect(issued.statusCode, issued.body).toBe(200);
            expect(issued.json()).toMatchObject({ binding: { accountId: test.account.id, custodianAccountId: test.account.id, restrictedTarget: true } });
            expect(issued.json()).not.toHaveProperty('managedFiniteWake');
        } finally { await app.close(); }
    });

    it('verifies finite requester custody only at its current Home-proved controller without retargeting the guest root', async () => {
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) {
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        }
        const root = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: homeId,
            machineId: test.guest.id, actionId: 'projects.script.run', requestId: test.requestId,
            requestEnvelopeDigest: 'd'.repeat(43), target: { kind: 'machine', machineId: test.guest.id } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Custody verification must not execute'); } });
        await app.ready();
        const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1('projects.script.run');
        const verify = (target: unknown = test.target, privateKey: Uint8Array = test.controllerKeys.secretKey,
            installationId = test.target.controller.installationId) => {
            const body = { v: 1, managedFiniteWakeTarget: target };
            return app.inject({ method: 'POST', url: path, payload: body, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: root.binding.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: root.token, effectActionId: root.binding.actionId, target: root.binding.target,
                    installationId, requestId: root.binding.requestId,
                    method: 'POST', path, body, privateKey,
                }),
            } });
        };
        try {
            const admitted = await verify();
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(await auth.verifyExternalActionExecutionAuthorization(root.token)).toEqual(root.binding);
            expect(root.binding.machineId).toBe(test.guest.id);
            expect((await verify({ ...test.target, managedId: randomUUID() })).statusCode).toBe(401);
            expect((await verify({ ...test.target, controller: { ...test.target.controller, installationId: randomUUID() } })).statusCode).toBe(401);
            expect((await verify({ ...test.target, origin: { kind: 'finite-command', actionRequestId: randomUUID() } })).statusCode).toBe(401);
            expect((await verify(test.target, test.guestKeys.secretKey)).statusCode).toBe(401);
            expect((await verify(test.target, test.controllerKeys.secretKey, root.binding.installationId)).statusCode).toBe(401);
            await db.machine.update({ where: { id: test.controller.id }, data: { accessClass: 'restricted' } });
            try {
                const refused = await verify();
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toMatchObject({ errorCode: 'requester_account_material_unavailable', effectAttempted: false });
                expect((await verify(test.target, test.guestKeys.secretKey)).statusCode).toBe(401);
            } finally {
                await db.machine.update({ where: { id: test.controller.id }, data: { accessClass: 'full' } });
            }
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
            expect((await verify()).statusCode).toBe(401);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
            await db.machine.update({ where: { id: test.controller.id }, data: { installationId: randomUUID() } });
            expect((await verify()).statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it('leaves passive file discovery asleep through the real Home route', async () => {
        const test = await setup();
        const { dispatch, emitWake } = setupStoppedGuestDispatch(test);
        const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const result = await app.inject({ method: 'POST', url: '/v1/actions/daemon.filesystem.listDirectory',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id },
                    input: { rootPath: '/work', path: '.' } } });
            expect(result.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable',
                details: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } });
            expect(emitWake).not.toHaveBeenCalled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                .toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
        } finally { await app.close(); }
    });

    it('leaves a restricted passive PAT read asleep when its sealed envelope forges runtime demand', async () => {
        const test = await setup();
        const keys = tweetnacl.box.keyPair();
        const requester = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        await createRotatedE2eeAccount({ existingAccountId: requester.id });
        for (const machine of [test.controller, test.guest]) await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: test.account.id, machineId: machine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin',
        }));
        const actionId = 'daemon.filesystem.listDirectory' as const;
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
            targets: { sessions: [], machines: [test.guest.id] } };
        const tokenId = randomUUID();
        const pat = await auth.createApiToken({ accountId: requester.id, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(requester.id, tokenId, 'passive only'), grant });
        const envelope = { ...sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding: { serverIdentityId: homeId, accountId: requester.id, credentialId: pat.tokenId,
                actionId, requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id } },
            input: { rootPath: '/work', path: '.' },
            material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) }, randomBytes: tweetnacl.randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        }), machineRuntimeDemand: 'required' as const };
        const { dispatch, emitWake } = setupStoppedGuestDispatch(test);
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${pat.token}` },
                payload: envelope });
            expect(response.json()).toMatchObject({ code: 'target_unavailable',
                diagnostic: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
            expect(emitWake).not.toHaveBeenCalled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } }))
                .toMatchObject({ desired: 'stop', intentRevision: test.row.intentRevision });
        } finally { await app.close(); }
    });

    it.each([
        { actionId: 'projects.script.run', foreignController: false },
        { actionId: 'projects.script.run', foreignController: true },
        { actionId: 'daemon.filesystem.readFile', foreignController: true },
        { actionId: 'session.open', foreignController: true },
        { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, foreignController: true },
        { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, foreignController: true, controllerAccessUnresolved: true },
    ] as const)('relays the original $actionId root with only the needed wake custody (foreign controller $foreignController, unresolved access $controllerAccessUnresolved)', async (scenario) => {
        const { actionId, foreignController } = scenario;
        const controllerAccessUnresolved = 'controllerAccessUnresolved' in scenario;
        const test = await setup();
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = foreignController ? member : test.account;
        const sessionInput = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
        for (const machine of controllerAccessUnresolved ? [test.guest] : [test.controller, test.guest]) {
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: machine.id,
                principal: { kind: 'account', accountId: member.id }, level: sessionInput ? 'view' : 'admin' }));
        }
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const session = actionId === 'session.open' ? await db.session.create({ data: {
            accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false,
        } }) : undefined;
        if (session) {
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id,
                sessionId: session.id, machineId: test.guest.id, data: 'opaque-session-key' }))).toMatchObject({ ok: true });
            await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
                homeId, accountId: requester.id, sessionId: session.id,
                machineId: test.guest.id, installationId: test.guest.installationId!,
            } } });
        }
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: session ? { kind: 'session' as const, sessionId: session.id } : { kind: 'machine' as const, machineId: test.guest.id },
            input: session ? { sessionId: session.id, intent: 'resume' } : sessionInput ? {
                executionTarget: { serverId: homeId, machineId: test.guest.id },
                creationKey: test.requestId, directory: { kind: 'path', path: '/work' },
                organizationPlacement: { sectionId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                initialInput: { text: 'Start this Session' },
            } : { rootPath: '/work', path: 'original-private-file' } };
        let carrier: ExternalActionExecutionAuthorizationV1 | undefined;
        const methods: string[] = [];
        const boundaryErrors: unknown[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            try {
                methods.push(request.method);
                if (request.method === `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`) {
                    const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
                    if (!carrier || !sessionInput && !carrier.managedFiniteWake) throw new Error('Expected the original admitted wake carrier');
                    expect(wake).toMatchObject({ target: test.target, actionOrigin: { token: carrier.token, binding: carrier.binding } });
                    expect(wake.actionOrigin.requesterAccountContext).toBeUndefined();
                    expect(wake.actionOrigin.managedFiniteWake?.requesterAccountContext)
                        .toEqual(foreignController ? carrier.managedFiniteWake?.requesterAccountContext : undefined);
                    await test.check(wake.actionOrigin);
                    await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                    return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id,
                        intentRevision: 1, operation: { operationId: 'native-policy' } } } };
                }
                expect(request.method).toBe(`${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`);
                expect(request.callParams).toMatchObject({ envelope, executionAuthorization: carrier,
                    principal: { accountId: requester.id, authority: 'present_user' } });
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId, requestId: test.requestId, execution: { ok: true, result: { ran: true } },
                })) };
            } catch (error) { boundaryErrors.push(error); throw error; }
        } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` };
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers, payload: { v: 1, machineId: test.guest.id, envelope } });
            expect(minted.statusCode, minted.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            // A new Session of somebody who doesn't manage the computer takes no sign-in to its controller.
            expect(root.managedFiniteWake === undefined).toBe(sessionInput);
            carrier = { ...root,
                requesterAccountContext: { kind: 'installation_sealed_v1', installationId: root.binding.installationId, ciphertext: 'guest_box' },
                ...(root.managedFiniteWake ? { managedFiniteWake: { ...root.managedFiniteWake, requesterAccountContext: {
                    kind: 'installation_sealed_v1', installationId: root.managedFiniteWake.target.controller.installationId, ciphertext: 'controller_box',
                } } } : {}) };
            const result = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
                payload: { v: 1, machineId: test.guest.id, envelope, executionAuthorization: carrier } });
            if (boundaryErrors.length > 0) throw boundaryErrors[0];
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ execution: { ok: true, result: { ran: true } } });
            expect(methods).toEqual([`${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`,
                `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`]);
        } finally { await app.close(); }
    });

    it.each([['request_headers_too_large', 'request_headers_too_large'], ['Bad Code!', undefined]] as const)('keeps only a valid controller refusal code on the finite wake failure cause (%j)', async (refusal, expectedReason) => {
        const actionId = 'projects.script.run' as const;
        const test = await setup();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const machine of [test.controller, test.guest]) {
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        }
        const token = await auth.createToken(requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input: { rootPath: '/work', path: 'original-private-file' } };
        let carrier: ExternalActionExecutionAuthorizationV1 | undefined;
        const methods: string[] = [];
        const boundaryErrors: unknown[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            try {
                methods.push(request.method);
                if (request.method === `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`) {
                    const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
                    expect(wake).toMatchObject({ target: test.target, actionOrigin: {
                        token: carrier?.token, binding: carrier?.binding, managedFiniteWake: {
                            target: carrier?.managedFiniteWake?.target,
                            requesterAccountContext: carrier?.managedFiniteWake?.requesterAccountContext,
                        },
                    } });
                    expect(carrier?.managedFiniteWake).toHaveProperty('accessClass', 'full');
                    expect(wake.actionOrigin?.managedFiniteWake).not.toHaveProperty('accessClass');
                    await test.check(carrier);
                    return { ok: true, result: { ok: false, errorCode: refusal, error: 'controller refused' } };
                }
                throw new Error('A refused wake must not invoke the guest');
            } catch (error) { boundaryErrors.push(error); throw error; }
        } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app, { dispatch });
        await app.ready();
        try {
            const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` };
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers, payload: { v: 1, machineId: test.guest.id, envelope } });
            expect(minted.statusCode, minted.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            if (!root.managedFiniteWake) throw new Error('Actual Home must supply the controller custody recipient');
            carrier = { ...root,
                requesterAccountContext: { kind: 'installation_sealed_v1', installationId: root.binding.installationId, ciphertext: 'guest_box' },
                managedFiniteWake: { ...root.managedFiniteWake, requesterAccountContext: {
                    kind: 'installation_sealed_v1', installationId: root.managedFiniteWake.target.controller.installationId, ciphertext: 'controller_box',
                } } };
            const result = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
                payload: { v: 1, machineId: test.guest.id, envelope, executionAuthorization: carrier } });
            if (boundaryErrors.length > 0) throw boundaryErrors[0];
            expect(result.json(), result.body).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable',
                failureCause: { phase: 'machines.managed.wake', errorCode: 'target_unavailable' } } });
            expect(result.json().execution.failureCause.nativeErrorReason).toBe(expectedReason);
            expect(methods).toEqual([`${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`]);
        } finally { await app.close(); }
    });

    it.each(['no_controller', 'controller_unavailable'] as const)('refuses an asleep Session spawn with its Protocol wake-blocked reason (%s)', async reason => {
        const test = await setup();
        if (reason === 'no_controller') {
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                controllerMachineId: null, controllerInstallationId: null,
            } });
        } else await db.machine.update({ where: { id: test.controller.id }, data: { active: false } });
        const methods: string[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            methods.push(request.method);
            throw new Error('A wake-blocked Machine must not receive native wake or Session spawn');
        } });
        const result = await dispatch({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            principal: { accountId: test.account.id, authority: 'present_user',
                authentication: { kind: 'account', tokenEpoch: test.account.tokenEpoch } },
            envelope: { v: 1, requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id }, input: {
                creationKey: test.requestId, executionTarget: { serverId: homeId, machineId: test.guest.id },
                directory: { kind: 'path', path: '/work' }, organizationPlacement: { sectionId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                initialInput: { text: 'Start this Session' }, agentInstallConsent: { vendorRecipe: true },
            } },
        });
        expect(result).toMatchObject({ kind: 'placement_error', code: 'target_unavailable', failureCause: {
            phase: 'machines.managed.wake', errorCode: 'target_unavailable', nativeErrorReason: reason,
        }, machineAvailabilityDiagnostic: { requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
        expect(methods).toEqual([]);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } })).desired).toBe('stop');
    });

    it.each(['Session of a person it is shared with', 'Workflow of its owner'] as const)('starts a sleeping computer the Home runs for a new %s, and ends the wait when it cannot start', async started => {
        const test = await setup();
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Cloud computer',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud computer', choices: {} } } }, recipients: [] });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: test.account.id, name: '', launch } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { controllerMachineId: null, controllerInstallationId: null,
            presetId: preset.id, presetRevision: 1, launch, bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
        const guestUser = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.account.id, machineId: test.guest.id,
            principal: { kind: 'account', accountId: guestUser.id }, level: 'view' }));
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHostedPresetWake(wake => { wakes.push(wake); });
        const waits: boolean[] = [];
        let result: unknown;
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            waits.push(await request.callerLifetime!.isCurrent());
            // The provider refused: the Home's worker takes the Start back.
            await db.managedMachine.update({ where: { id: test.row.id }, data: { desired: 'stop', intentRevision: { increment: 1 } } });
            waits.push(await request.callerLifetime!.isCurrent());
            return { ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' };
        } });
        try {
            const person = started === 'Session of a person it is shared with' ? guestUser : test.account;
            const principal = { accountId: person.id, authority: 'present_user' as const,
                authentication: { kind: 'account' as const, tokenEpoch: person.tokenEpoch } };
            if (person === test.account) result = await dispatch({ actionId: 'workflow.run.start', principal,
                envelope: { v: 1, requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id,
                    project: { machineId: test.guest.id, directory: '~' } },
                input: { runId: test.requestId, source: { kind: 'inline', definition: { blocks: ['Tidy the README'] } } } } });
            else result = await dispatch({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, principal,
                envelope: { v: 1, requestId: test.requestId, target: { kind: 'machine', machineId: test.guest.id }, input: {
                    creationKey: test.requestId, executionTarget: { serverId: homeId, machineId: test.guest.id },
                    directory: { kind: 'path', path: '/work' }, organizationPlacement: { sectionId: null, tagIds: [] },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                    initialInput: { text: 'Start this Session' }, agentInstallConsent: { vendorRecipe: true },
                } },
            });
        } finally { unsubscribe(); }
        expect(waits, JSON.stringify(result)).toEqual([true, false]);
        expect(wakes).toContainEqual({ kind: 'machine', machineId: test.guest.id });
    });

    it('checks requester Account mode independently of the shared custodian Machine resource mode', async () => {
        const test = await setup();
        const keys = tweetnacl.box.keyPair();
        const requester = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        await db.machineGrant.createMany({ data: [test.controller, test.guest].map(machine => ({ principalKind: 'account' as const,
            machineId: machine.id, accountId: requester.id, accessLevel: 'admin' as const, createdByAccountId: test.account.id,
        })) });
        const origin = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, serverIdentityId: homeId,
            machineId: test.guest.id, actionId: 'projects.script.run', requestId: test.requestId,
            requestEnvelopeDigest: 'c'.repeat(43), target: { kind: 'machine', machineId: test.guest.id } });
        expect(origin.binding.accountEncryptionMode).toBe('e2ee');
        await expect(test.check(origin)).resolves.toBeUndefined();
        await db.account.update({ where: { id: requester.id }, data: { encryptionMode: 'plain' } });
        await expect(test.check(origin)).rejects.toMatchObject({ code: 'admission_unavailable' });
    });

    it.each(['ready', 'reconnect', 'lost-admission-ack', 'failed', 'cancelled'] as const)('retains the original HTTP Action through admitted wake observation (%s)', async disposition => {
        const test = await setup();
        const cancel = new AbortController();
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: test.guest.id }, input: { preserved: 'opaque original input' } };
        const methods: string[] = [];
        let powerEffects = 0;
        let observations = 0;
        let replacement = false;
        const wakeMethod = `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`;
        const guestMethod = `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        const controller = (id: string) => ({ id, data: { clientType: 'machine-scoped', userId: test.account.id,
            machineId: test.controller.id, verifiedMachineInstallationId: test.controller.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; timeoutMs?: number | null; params: unknown }) => {
                methods.push(request.method);
                expect(request.timeoutMs).toBeNull();
                const wake = ManagedFiniteWakeRequestV1Schema.parse(request.params);
                if (!wake.observation) {
                    powerEffects++;
                    await test.check(wake.actionOrigin);
                    if (disposition === 'lost-admission-ack') {
                        replacement = true;
                        throw Object.assign(new Error('Controller transport retired before admission ACK'), { code: 'SOCKET_DISCONNECTED' });
                    }
                    return { ok: true, result: { status: 'accepted', machineId: test.controller.id, operationId: 'native-policy' } };
                }
                expect(wake.observation).toEqual(disposition === 'lost-admission-ack' ? {} : { operationId: 'native-policy' });
                expect(wake.target.origin).toEqual(test.target.origin);
                expect(wake.actionOrigin.binding.machineId).toBe(test.guest.id);
                observations++;
                if (disposition === 'reconnect' && !replacement) {
                    replacement = true;
                    throw Object.assign(new Error('Controller transport retired'), { code: 'SOCKET_DISCONNECTED' });
                }
                if (disposition === 'cancelled') cancel.abort();
                if (disposition === 'failed' || disposition === 'cancelled') return { ok: false, errorCode: 'native_intent_failed', error: 'native_intent_failed' };
                await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                return { ok: true, result: { kind: 'accepted', managedId: test.row.id, intentRevision: 1, operation: { operationId: 'native-policy' } } };
            },
        }) });
        const initialController = controller('finite-controller-initial');
        const replacementController = controller('finite-controller-replacement');
        const guest = { id: 'finite-guest', data: { clientType: 'machine-scoped', userId: test.account.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; params: unknown }) => {
                methods.push(request.method);
                expect(ExternalActionDaemonDispatchRequestSchema.parse(request.params).envelope).toEqual(envelope);
                return createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: 'projects.script.run', requestId: test.requestId, execution: { ok: true, result: { ran: true } },
                }));
            },
        }) };
        for (const socket of [initialController, replacementController, guest]) qualifyCurrentAccountStoredContentSocket(socket);
        const io = createSocketRoomDiscoveryHarness(async room => {
            const current = replacement ? replacementController : initialController;
            return room === `rpc:${test.account.id}:${wakeMethod}` || room === current.id ? [current]
                : room === `rpc:${test.account.id}:${guestMethod}` || room === guest.id ? [guest] : [];
        });
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const result = await dispatch({ actionId: 'projects.script.run', envelope,
            principal: { accountId: test.account.id, authority: 'present_user', authentication: { kind: 'account', tokenEpoch: test.account.tokenEpoch } },
        }, { signal: cancel.signal });
        expect(result.kind).toBe(disposition === 'failed' || disposition === 'cancelled' ? 'placement_error' : 'response');
        if (disposition === 'failed') expect(result).toMatchObject({ failureCause: { nativeErrorReason: 'native_intent_failed' } });
        expect(powerEffects).toBe(1);
        expect(observations).toBe(disposition === 'reconnect' ? 2 : 1);
        expect(methods.filter(method => method === guestMethod)).toHaveLength(disposition === 'failed' || disposition === 'cancelled' ? 0 : 1);
    });

    it.each([
        { receiver: 'guest', birth: 'committed', replacement: 'same installation' },
        { receiver: 'guest', birth: 'missing', replacement: 'same installation' },
        { receiver: 'controller', birth: 'committed', replacement: 'same installation' },
        { receiver: 'controller', birth: 'committed', replacement: 'different installation' },
        { receiver: 'controller', birth: 'missing', replacement: 'same installation' },
    ] as const)('settles a signed Session start after the $receiver reconnects ($birth, $replacement)', async ({ receiver, birth, replacement: replacementKind }) => {
        const test = await setup();
        const machine = test[receiver];
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date() } });
        if (receiver === 'controller') {
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                enrolledMachineId: null, admittedInput: { acquisitionMode: 'resource-bound', enrollmentAccountId: test.account.id },
            } });
        }
        const actionId = 'session.spawn_new';
        const executionTarget = { serverId: homeId, machineId: machine.id };
        const envelope = { v: 1 as const, requestId: test.requestId,
            target: { kind: 'machine' as const, machineId: machine.id },
            input: { creationKey: test.requestId,
                executionTarget, directory: receiver === 'controller'
                    ? { kind: 'path' as const, path: '/work' } : { kind: 'managed' as const },
                organizationPlacement: { sectionId: null, tagIds: [] },
                ...(receiver === 'controller' ? {
                    sessionPlacement: { kind: 'machine', target: executionTarget, configuredSandbox: {
                        kind: 'sandbox', configuredSandboxId: 'test-sandbox', lifecycle: 'fresh',
                        provisioner: { pluginId: 'happier.machine.lima', localId: 'lima' }, presetId: 'test-preset',
                    } },
                    initialInput: { text: 'Send once' },
                } : {}),
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } };
        const outcome = birth === 'committed'
            ? receiver === 'controller'
                ? { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, sessionId: 'committed-session' }
                : { type: 'success', disposition: 'rejoined', sessionId: 'committed-session', executionTarget,
                    organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } }
            : { type: 'error', code: 'spawn_failed', retryable: true,
                failureCause: { phase: 'session.creation', errorClass: 'Error', errorCode: 'spawn_failed',
                    nativeErrorReason: 'daemon_reconnected_before_session_birth_confirmed', httpStatus: null } };
        const response = prepareExternalActionResponseEnvelopeV1({
            v: 1, actionId, requestId: test.requestId, execution: { ok: true, result: outcome },
        });
        const deliveries: Array<readonly [string, true | undefined]> = [];
        let reconnected = false;
        const machineSocket = (id: string, installationId = machine.installationId) => ({
            id,
            data: { clientType: 'machine-scoped', userId: test.account.id,
                machineId: machine.id, verifiedMachineInstallationId: installationId },
            timeout: () => ({
                emitWithAck: async (_event: string, request: { params: unknown }) => {
                    const relay = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                    deliveries.push([id, relay.observeSessionBirth]);
                    expect(relay.envelope).toEqual(envelope);
                    expect(relay.executionAuthorization?.binding.machineId).toBe(machine.id);
                    if (id === 'original-daemon') {
                        reconnected = true;
                        throw Object.assign(new Error('Daemon disconnected before the completion ACK'), { code: 'SOCKET_DISCONNECTED' });
                    }
                    return createExternalActionDaemonDispatchResponseV1(response);
                },
            }),
        });
        const original = machineSocket('original-daemon');
        const sameInstallation = replacementKind === 'same installation';
        const replacement = machineSocket('replacement-daemon', sameInstallation ? machine.installationId : randomUUID());
        for (const socket of [original, replacement]) qualifyCurrentAccountStoredContentSocket(socket);
        const methodRoom = `rpc:${test.account.id}:${machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        const io = createSocketRoomDiscoveryHarness(async room => {
            const current = reconnected ? replacement : original;
            return room === methodRoom || room === current.id ? [current] : [];
        });
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const result = await dispatch({ actionId, envelope, principal: { accountId: test.account.id, authority: 'present_user',
            authentication: { kind: 'account', tokenEpoch: test.account.tokenEpoch } } },
        { signal: new AbortController().signal });
        if (!sameInstallation) {
            expect(deliveries).toEqual([['original-daemon', undefined]]);
            expect(result).toEqual({ kind: 'submitted_unknown', cause: { reason: 'daemon_acknowledgement_lost' } });
        } else {
            expect(deliveries).toEqual([['original-daemon', undefined], ['replacement-daemon', true]]);
            expect(result).toMatchObject({ kind: 'response', prepared: response });
        }
    });

    it.each(['cancel', 'unknown', 'credential-retired'] as const)('preserves local wake cancellation and next-destination admission (%s)', async disposition => {
        const test = await setup();
        const cancel = new AbortController();
        const methods: string[] = [];
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
            methods.push(request.method);
            if (request.method === `${test.guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`) {
                // This is a new destination admission. Keep its actual strict
                // request/principal owners beneath the substituted RPC transport.
                expect(disposition).toBe('credential-retired');
                const guest = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
                if (!guest.executionAuthorization) throw new Error('Missing guest execution authorization');
                expect(await verifyCurrentExternalActionPrincipal(guest.executionAuthorization.binding)).toBe(false);
                return { ok: false, error: 'authorization_refused' };
            }
            expect(request.method.startsWith(`${test.controller.id}:`)).toBe(true);
            const wake = ManagedFiniteWakeRequestV1Schema.parse(request.callParams);
            expect(wake.observation).toEqual(disposition === 'unknown' && methods.length === 2 ? {} : undefined);
            if (disposition === 'cancel') cancel.abort();
            if (disposition === 'credential-retired') {
                await db.account.update({ where: { id: test.account.id }, data: { tokenEpoch: { increment: 1 } } });
                await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
            }
            if (disposition === 'unknown') { request.onSubmittedUnknown?.(); return { ok: false, error: 'transport lost' }; }
            return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: test.row.id, intentRevision: 1, operation: { operationId: 'native-policy' } } } };
        } });
        const result = await dispatch({ actionId: 'projects.script.run', envelope: { v: 1, requestId: test.requestId,
            target: { kind: 'machine', machineId: test.guest.id }, input: {} },
            principal: { accountId: test.account.id, authority: 'present_user', authentication: { kind: 'account', tokenEpoch: test.account.tokenEpoch } },
        }, { signal: cancel.signal });
        expect(result.kind).toBe(disposition === 'unknown' ? 'submitted_unknown' : 'placement_error');
        expect(methods).toHaveLength(disposition === 'cancel' ? 1 : 2);
    });

    it.each([
        { actionId: 'projects.script.run', disposition: 'current' },
        { actionId: 'projects.script.run', disposition: 'withdrawn-before-wake' },
        { actionId: 'projects.script.run', disposition: 'controller-unavailable' },
        { actionId: 'projects.script.run', disposition: 'controller-refused' },
        { actionId: 'daemon.filesystem.readFile', disposition: 'current' },
    ] as const)('preserves the original signed Socket finite custody carrier and refuses retired Session authority ($actionId/$disposition)', async ({ actionId, disposition }) => {
        const test = await setup();
        const envBefore = snapshotEnv();
        applyEnvValues({ AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' });
        const methods: string[] = [];
        const boundaryErrors: unknown[] = [];
        const original = actionId === 'daemon.filesystem.readFile' ? { rootPath: '/workspace', path: 'retained.txt' }
            : { opaque: 'same caller-owned Project input' };
        const guestMethod = `${test.guest.id}:${actionId === 'daemon.filesystem.readFile'
            ? RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE : RPC_METHODS.DAEMON_PROJECTS_SCRIPT_RUN}`;
        const wakeMethod = `${test.controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`;
        const session = await db.session.create({ data: { accountId: test.account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
        await db.accessKey.create({ data: { accountId: test.account.id, machineId: test.controller.id,
            sessionId: session.id, data: 'opaque-original-source-key' } });
        const presence = createSessionPublisherPresence();
        const publisher = { data: {} };
        expect((await presence.registerPublisher({ socket: publisher,
            binding: { accountId: test.account.id, machineId: test.controller.id, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } })).status).toBe('registered');
        let carrier: ExternalActionExecutionAuthorizationV1 | undefined;
        let initialEligibilityReached = false;
        let wakeEligibilityDue = false;
        const controllerSocket = { id: 'finite-controller', data: { clientType: 'machine-scoped', userId: test.account.id,
            machineId: test.controller.id, verifiedMachineInstallationId: test.controller.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; params: { actionOrigin: ExternalActionExecutionAuthorizationV1 } }) => {
                methods.push(request.method);
                try {
                    if (disposition === 'current') {
                        expect(request.params.actionOrigin).toMatchObject({ token: carrier?.token, binding: carrier?.binding });
                        expect(request.params.actionOrigin.requesterAccountContext).toBeUndefined();
                        expect(request.params.actionOrigin.managedFiniteWake?.requesterAccountContext).toBeUndefined();
                    }
                    await test.check(request.params.actionOrigin);
                    if (disposition === 'controller-refused') {
                        return { ok: false, errorCode: 'request_headers_too_large', error: 'controller refused' };
                    }
                    await db.machine.update({ where: { id: test.guest.id }, data: { active: true } });
                    return { ok: true, result: { kind: 'accepted', managedId: test.row.id, intentRevision: 1, operation: { operationId: 'native-policy' } } };
                } catch (error) { boundaryErrors.push(error); throw error; }
            },
        }) };
        const guestSocket = { id: 'finite-guest', data: { clientType: 'machine-scoped', userId: test.account.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; params: unknown }) => {
                methods.push(request.method); expect(request.params).toBe(original); return { completed: true };
            },
        }) };
        qualifyCurrentAccountStoredContentSocket(controllerSocket); qualifyCurrentAccountStoredContentSocket(guestSocket);
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (initialEligibilityReached && !wakeEligibilityDue) {
                // The original RPC verifier has admitted the principal; the wake does not admit it again.
                await db.accountIdentity.updateMany({ where: { accountId: test.account.id, provider: 'github' },
                    data: { eligibilityNextCheckAt: new Date(0) } });
                wakeEligibilityDue = true;
            }
            // The Session stops right after admission; its admitted request still wakes the computer.
            if (room === getAccountSessionSocketRoom(test.account.id, session.id)) return initialEligibilityReached ? [] : [publisher];
            return room === `rpc:${test.account.id}:${wakeMethod}` || room === controllerSocket.id ? [controllerSocket]
                : room === `rpc:${test.account.id}:${guestMethod}` || room === guestSocket.id ? [guestSocket] : [];
        });
        const caller = createFakeSocket({ id: 'finite-original-caller', data: { authAuthority: 'present_user' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: test.account.id, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
        const resolveSource = (input: Readonly<{ accountId: string; sessionId: string }>) =>
            resolveCurrentSessionMachineFromServer({ io, presence, ...input });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler); enableAuthentication(app);
        app.decorate('resolveCurrentSessionPublisher', (input: Readonly<{ accountId: string; sessionId: string }>) =>
            resolveCurrentSessionPublisherFromServer({ io, presence, ...input }));
        app.decorate('resolveCurrentSessionMachine', resolveSource);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Mint must not execute'); } });
        await app.ready();
        let restoreFetch: (() => void) | undefined;
        try {
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 1, turnDepth: 2 }, sourceTurnId: 'original-socket-turn',
                callerPermissionMode: 'yolo', causalPermissionAuthority: null, requestId: test.requestId });
            const envelope = { v: 1 as const, requestId: test.requestId,
                target: { kind: 'machine' as const, machineId: test.guest.id }, input: original };
            const source = { machineId: test.controller.id, installationId: test.controller.installationId! };
            const installationProof = signMachineInstallationProof({ privateKey: test.controllerKeys.secretKey,
                payload: { version: 1, accountId: test.account.id, ...source, externalActionOrigin: { homeId,
                    actionId, requestId: test.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } });
            const token = await auth.createToken(test.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: test.guest.id, envelope, sessionActionOrigin: origin,
                    sessionActionSource: source, installationProof } });
            expect(minted.statusCode, minted.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            if (!root.managedFiniteWake) throw new Error('Real Home must prove the current controller custody recipient');
            carrier = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root,
                requesterAccountContext: { kind: 'installation_sealed_v1', installationId: root.binding.installationId, ciphertext: 'guest_box' },
                managedFiniteWake: { ...root.managedFiniteWake, requesterAccountContext: {
                    kind: 'installation_sealed_v1', installationId: root.managedFiniteWake.target.controller.installationId,
                    ciphertext: 'controller_box' } } });
            expect(await auth.verifyExternalActionExecutionAuthorization(carrier.token)).toEqual(root.binding);
            const providerLogin = `finite-socket-${disposition === 'current' ? 'steady' : 'retired'}`;
            await db.accountIdentity.create({ data: { accountId: test.account.id, provider: 'github',
                providerUserId: test.account.id, providerLogin, profile: {},
                token: encryptString(['user', test.account.id, 'github', 'token'], 'github-oauth-boundary-token') } });
            applyEnvValues({ AUTH_REQUIRED_LOGIN_PROVIDERS: 'github', AUTH_GITHUB_ALLOWED_USERS: '',
                AUTH_GITHUB_ALLOWED_ORGS: 'finite-requesters', AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: 'oauth_user_token',
                AUTH_OFFBOARDING_ENABLED: 'true' });
            // Eligibility is evaluated once at original Socket admission.
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
                expect(String(url)).toBe(`https://api.github.com/orgs/finite-requesters/members/${providerLogin}`);
                expect(initialEligibilityReached).toBe(false);
                initialEligibilityReached = true;
                if (disposition === 'withdrawn-before-wake') await db.accessKey.deleteMany({ where: { accountId: test.account.id, machineId: test.controller.id, sessionId: session.id } });
                if (disposition === 'controller-unavailable') await db.machine.update({ where: { id: test.controller.id }, data: { active: false } });
                return new Response(null, { status: 204 });
            });
            restoreFetch = () => fetchSpy.mockRestore();
            const execution = { v: 1 as const, authorization: carrier, effectActionId: actionId,
                target: carrier.binding.target, installationId: test.guest.installationId!,
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: carrier.token,
                    requesterAccountContext: carrier.requesterAccountContext,
                    effectActionId: actionId, target: carrier.binding.target,
                    installationId: test.guest.installationId!, requestId: test.requestId, method: guestMethod,
                    params: original, privateKey: test.controllerKeys.secretKey }),
            };
            let response: unknown;
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method: guestMethod, requestId: test.requestId,
                params: original, externalActionExecution: execution }, (value: unknown) => { response = value; });
            if (boundaryErrors.length > 0) throw boundaryErrors[0];
            expect(initialEligibilityReached).toBe(true);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            if (disposition === 'current') {
                expect(wakeEligibilityDue, JSON.stringify({ response, methods })).toBe(true);
                expect(response).toEqual({ ok: true, result: { completed: true } });
                expect(methods).toEqual([wakeMethod, guestMethod]);
                expect(carrier.binding).toEqual(root.binding);
            } else if (disposition === 'controller-refused') {
                expect(methods).toEqual([wakeMethod]);
                expect(response).toMatchObject({ ok: false, failureCause: {
                    phase: 'machines.managed.wake', errorCode: 'target_unavailable',
                    nativeErrorReason: 'request_headers_too_large',
                } });
            } else if (disposition === 'controller-unavailable') {
                expect(response).toMatchObject({ ok: false, failureCause: {
                    phase: 'machines.managed.wake', errorCode: 'target_unavailable',
                    nativeErrorReason: 'controller_unavailable',
                } });
                expect(methods).toEqual([]);
            } else {
                expect(await resolveSource({ accountId: test.account.id, sessionId: session.id })).toBeNull();
                expect(response).toMatchObject({ ok: false });
                expect(methods).toEqual([]);
                expect((await db.machine.findUniqueOrThrow({ where: { id: test.guest.id } })).active).toBe(false);
                expect((await db.account.findUniqueOrThrow({ where: { id: test.account.id } })).tokenEpoch).toBe(test.account.tokenEpoch);
                expect((await db.machine.findUniqueOrThrow({ where: { id: test.controller.id } })).installationId).toBe(test.controller.installationId);
            }
        } finally { restoreFetch?.(); restoreEnv(envBefore); await app.close(); }
    });
});
