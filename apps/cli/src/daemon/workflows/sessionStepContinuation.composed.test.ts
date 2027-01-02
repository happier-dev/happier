import { ApiSessionClient } from '@/api/session/sessionClient';
import { loadSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { EventEmitter, once } from 'node:events';
import { applyDaemonUsageLimitRecoveryMutation } from '../connectedServices/usageLimitRecovery/applyDaemonUsageLimitRecoveryMutation';
import { createSessionInputUsageLimitRecovery } from '../connectedServices/usageLimitRecovery/sessionInputUsageLimitRecovery';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { waitForSessionMessageReplySettled } from '@/session/services/sessionMessageReply';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import {
  accountSettingsParse, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1, prepareWorkflowRunDataKeyV1, type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { AutomationRunAdmissionCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import {
  openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { encodeBase64, encrypt } from '@/api/encryption';
import { deriveRestrictedSessionContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { continueSessionAfterUsageLimitReset, continueSingleAccountUsageLimitReset } from '../connectedServices/continuation/continueSessionAfterUsageLimitReset';
import { createContinuationLocalId, usageLimitContinuationAttemptId } from '../connectedServices/continuation/continuationLocalId';
import { routeSessionUsageLimitRecoveryCheckNow } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import type { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { createSessionUsageLimitRecoveryRuntime } from '@/session/usageLimitRecoveryControls/createSessionUsageLimitRecoveryRuntime';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readRuntimeAuthRecoveryTranscriptLine } from '../connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryProjection';
import { createAccountEncryptionCurrentnessRequestFixture, createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRuntimeAuthRecoverySchedulerForDaemon } from '../connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import type { ConnectedServiceRuntimeFailureClassification } from '../connectedServices/runtimeAuth/types';
import {
  classifySelectedConnectedServiceRuntimeFailure,
  hasConnectedServiceInputReportSource,
} from '../connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, type WorkflowStepExecutionResult } from './coordinator';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createWorkflowSessionInputRecoveryReceiver, createWorkflowSessionInputRecoveryTransport, readWorkflowSessionMachine } from './sessionInputRecoveryTransport';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { WORKFLOW_STEP_STOPPED_WITH_DAEMON } from './stepExecution';
import { createWorkflowClaimStopBoundary, DurableWorkflowCoordinatorStore } from './production';
import type { WorkflowRunStorageClient } from './workflowRunStorageClient';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { stageObservedExit } from '../sessions/stageObservedExit';
import { createSessionTurnLifecycle } from '@happier-dev/agent-session-host/sessionTurnLifecycle';
import { createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { deriveHeldWorkflowStepSessionId } from './heldWorkflowStepSession';
import { classifyWorkflowSessionInputResult, enqueueWorkflowSessionInput, followWorkflowSessionInputContinuation, observeWorkflowSessionInputResult,
  type ReadWorkflowSessionInputContinuation } from './stepExecution';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { createDaemonControlApp } from '../controlServer';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { createOnChildExited } from '../sessions/onChildExited';
import { legacyPidSessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createStopSession } from '../sessions/stopSession';
import { AgentSessionRuntimeEventV1Schema, type SessionTurnMutationV1 } from '@happier-dev/protocol';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { readHostedSessionScope, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers, requestHostedSessionTermination } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import type { RuntimeTurnMessageHandler } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { HostedSessionEnd } from '@/daemon/sessionHost/daemonSessionHost';
import { createDeferred } from '@/testkit/async/deferred';
import { decideSessionTurnMutation, resolveSessionTurnTerminalStatus } from '../../../../server/sources/app/session/turns/decideSessionTurnMutation';

import {
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { bindRestrictedSessionSocketSigningPathV1, deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { projectSettledSessionInputMeta, readSessionInputRequest, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WORKFLOW_ANSWER_META_KEY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { stampTurnFacts } from '@/agent/runtime/session/turn/stampTurnFacts';
import { enqueueSessionPendingByMachineOnSocket } from '@/api/machine/enqueueSessionPendingByMachine';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { createConnectedAccountContributionRegistry } from '@/plugins/runtime/connectedAccounts/contributionRegistry';
import { createConnectedAccountHostRuntimeInvoker } from '@/plugins/runtime/connectedAccounts/runtimeInvoker';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { continueSessionGrantUsageLimitReset } from '../connectedServices/sessionGrants/continueSessionGrantUsageLimitReset';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { signOwnInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { hashProcessCommand, keepScopedSessionStoppedByPerson, readKeptScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { reopenEndedScopedSession, reopenWaitingScopedSessions } from '@/daemon/sessions/reopenScopedSession';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { bindHeldWorkflowRun, writeDaemonState } from '@/persistence';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import * as daemonControl from '@/daemon/controlClient';
import { startDaemonSessionControlRuntime } from '@/daemon/startup/startDaemonSessionControlRuntime';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import type { TrackedSession } from '@/daemon/types';
import { spawnInlineNodeTestProcess } from '@/testkit/process/spawn';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { openRestrictedQuotaContinuationSession } from '../connectedServices/continuation/sendSessionContinuationMessage';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { createAuthenticatedFakeSocket, createFakeSocket, getSocketHandler } from '../../../../server/sources/app/api/testkit/socketHarness';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { registerSessionSecretGrantRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionSecretGrantRoutes';
import { mutateQualifiedConnectedServiceCredential } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { machineSecretGrantStorageKey } from '../../../../server/sources/app/deployments/environmentSecretGrantRepository';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionMessageRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionTurnMutationRoute } from '../../../../server/sources/app/api/routes/session/registerSessionTurnMutationRoute';
import { registerSessionPendingEnqueueHandler } from '../../../../server/sources/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '../../../../server/sources/app/api/socket/machineSocketInstallationProof';
import { auth } from '../../../../server/sources/app/auth/auth';
import { createSessionPublisherPresence } from '../../../../server/sources/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { blockPendingDelivery, deletePendingMessage, markPendingActivationFailed, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { applySessionTurnMutation, createSessionMessage } from '../../../../server/sources/app/session/sessionWriteService';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';

const socketBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/session/sockets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createSessionScopedSocket: socketBoundary.create,
  createSessionScopedSocketConnection: () => {
    const socket = socketBoundary.create();
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

afterEach(() => vi.restoreAllMocks());

const sessionId = 'c' + 'a'.repeat(24);
const recoverySecret = new Uint8Array(32).fill(7);
const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, blocks: [
  { kind: 'step', id: 'first', document: { text: 'Do the first job', references: [], attachments: [] },
    input: [], result: { kind: 'text' } },
  { kind: 'step', id: 'second', document: { text: 'Use the first answer', references: [], attachments: [] },
    input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }], result: { kind: 'text' } },
] };
const quota = SessionRuntimeIssueV1Schema.parse({
  v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 10,
  usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account' },
});

const classification = {
  kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', profileId: 'first',
  resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error',
} satisfies ConnectedServiceRuntimeFailureClassification;

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const rootRecordId = 'b95e5f04-4eaf-4e84-9582-fcd175cd5902';
const accountId = 'account-1';
const authorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } as const;

async function createPersistedWorkflow(encrypted: boolean, definition: WorkflowDefinitionV1, scope = {
  runId, accountId, workspace,
}) {
  const { runId, accountId, workspace } = scope;
  const { machineId } = workspace;
  const plainCensus = createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
  const randomBytes = (length: number) => new Uint8Array(length).fill(5);
  const material = encrypted ? createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) },
  }) : undefined;
  const accountEncryption: AvailableAutomationAccountEncryptionV1 = material
    ? { kind: 'available', witness: { mode: 'e2ee', version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material }
    : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
  const census = material ? await createEncryptedWorkflowRunKeyCensusFixture({
    runId, accountId, witness: accountEncryption.witness, recoverySecret, randomBytes,
  }) : plainCensus;
  const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({
    accountId, encryption: accountEncryption, census, randomBytes,
  });
  const crypto = runCrypto.mode === 'plain' ? runCrypto : { ...runCrypto, randomBytes };
  const ownerEnvelope = recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  const checkpointBinding = { v: 1, purpose: 'checkpoint', accountId, runId } as const;
  const seal = serializeWorkflowStoredContentEnvelopeV1;
  const home = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' },
    keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope },
    acceptedEnvelope: seal(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0,
        metadata: null, frozenChildren: {}, source: { kind: 'inline' }, inputs: {}, machineId,
        executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization,
        workspaceTarget: { project: workspace },
        materializedLeaves: definition.blocks.map(block => ({ sourceKey: '$root', blockId: block.id,
          kind: 'step', authoredWorkspace: { kind: 'inherit' }, selection: definition.defaults,
          executionTarget: { kind: 'session' } })),
      },
    })),
  });
  await home.execute({ operation: 'initialize', runId, expectedRevision: 0, rootLifecycle: 'running',
    checkpointEnvelope: seal(sealWorkflowCheckpointStoredEnvelopeV1({ ...crypto, binding: checkpointBinding,
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    })),
    rootInvocation: { id: rootRecordId, contentEnvelope: seal(sealWorkflowProgressStoredEnvelopeV1({ ...crypto,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: rootRecordId },
    })) },
  });
  const reopen = async (parentAttempt = 0, storage: Pick<WorkflowRunStorageClient, 'execute'> = home) => {
    const opened = openWorkflowCheckpointStoredEnvelopeV1({ ...crypto, binding: checkpointBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(home.checkpointEnvelope()) });
    if (opened.kind !== 'available') throw new Error('Expected the persisted Workflow checkpoint');
    return await DurableWorkflowCoordinatorStore.load({ accountId, runId, rootRecordId, machineId, parentAttempt,
      storage, encryption: { witness: accountEncryption.witness, runCrypto }, checkpoint: opened.content,
      revision: home.run().revision, definition, authoredDefinition: definition });
  };
  return { home, reopen, accountEncryption };
}

async function createWorkflow({
  local = true, failFirst = true, durable = false, encrypted = false, refuseBeforeAcceptance = false,
  observeRemotePublisher = false, leadSessionId = undefined as string | undefined,
  timeoutMs = 0, nested = false, hasPool: configuredPool = undefined as boolean | undefined, initialIssue = quota,
  continuedStatus = 'completed' as 'completed' | 'in_progress', remotePool = false,
  heldPublisherInputs = 1,
  stopUnavailable = false,
  throwOnFirstStop = false,
  probePolicy = 'default' as 'default' | 'continue' | 'handler' | 'parallel' | 'single',
} = {}) {
  const hasPool = configuredPool ?? local;
  const first = definition.blocks[0];
  const second = definition.blocks[1];
  if (first.kind !== 'step' || second.kind !== 'step') throw new Error('Expected Agent steps');
  const authored: WorkflowDefinitionV1 = probePolicy === 'single' ? { ...definition, blocks: [first] }
    : probePolicy === 'default'
    ? timeoutMs ? { ...definition, blocks: [{ ...first, timeoutMs }, second] } : definition
    : { ...definition, blocks: probePolicy === 'parallel'
      ? [{ kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop',
        branches: [{ id: 'first_branch', blocks: [first] }, { id: 'second_branch', blocks: [{ ...second, input: [] }] }] }]
      : [{ ...first, onFailure: { then: 'continue',
        ...(probePolicy === 'handler' ? { steps: [{ ...second, id: 'handler', input: [] }] } : {}) } }, { ...second, input: [] }] };
  const activeServerDir = await mkdtemp(join(tmpdir(), 'workflow-pool-'));
  const coordinatorHome = remotePool ? await mkdtemp(join(tmpdir(), 'workflow-coordinator-')) : undefined;
  const coordinatorPool = coordinatorHome ? createRuntimeAuthRecoverySchedulerForDaemon({
    activeServerDir: coordinatorHome, nowMs: () => 1_000, recover: async () => ({ status: 'pool_used_up' }),
  }) : undefined;
  onTestFinished(async () => {
    coordinatorPool?.dispose();
    if (coordinatorHome) await rm(coordinatorHome, { recursive: true, force: true });
  });
  const processSource = {};
  let waitingForReport = Promise.withResolvers<string>();
  const open = () => createRuntimeAuthRecoverySchedulerForDaemon({
    activeServerDir, nowMs: () => 1_000,
    readInputReportSource: candidate => hasPool && candidate === sessionId ? processSource : null,
    subscribeInputReportSource: candidate => {
      waitingForReport.resolve(candidate);
      return () => {};
    },
    recover: async () => ({ status: 'pool_used_up' }),
  });
  let scheduler = open();
  if (observeRemotePublisher) {
    const coordinatorHome = await mkdtemp(join(tmpdir(), 'workflow-coordinator-'));
    const coordinatorPool = createRuntimeAuthRecoverySchedulerForDaemon({
      activeServerDir: coordinatorHome, nowMs: () => 1_000, recover: async () => ({ status: 'pool_used_up' }),
    });
    onTestFinished(async () => {
      coordinatorPool.dispose();
      await rm(coordinatorHome, { recursive: true, force: true });
    });
  }
  onTestFinished(async () => {
    scheduler.dispose();
    await rm(activeServerDir, { recursive: true, force: true });
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const persisted = durable ? await createPersistedWorkflow(encrypted, authored) : undefined;
  const credentials = { token: 'token', encryption: encrypted ? { type: 'legacy' as const, secret: recoverySecret } : null };
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  let nativeMetadata = createTestMetadata({ flavor: 'codex', machineId: workspace.machineId, path: workspace.directory });
  let nativeIssue: typeof quota | undefined;
  let nativeContinuationId: string | undefined;
  let nativeRunnerRunning = !hasPool;
  const nativeChanges = new EventEmitter();
  const nativeRawSession = () => createSessionRecordFixture({
    id: sessionId, active: nativeRunnerRunning, encryptionMode: 'plain', metadata: JSON.stringify(nativeMetadata),
    latestTurnId: 'turn-1', latestTurnStatus: 'failed', lastRuntimeIssue: nativeIssue,
  });
  const nativeRunner = hasPool ? undefined : createSessionUsageLimitRecoveryRuntime({
    sessionId, currentMachineId: workspace.machineId, getMetadata: () => nativeMetadata,
    updateMetadata: async update => {
      nativeMetadata = update(nativeMetadata);
      nativeChanges.emit('updated');
    },
    readContext: async () => ({ credentials, rawSession: nativeRawSession(), mode: 'plain', ctx: null, metadata: nativeMetadata }),
    runRequest: async operation => await operation(),
    isFeatureEnabled: async () => true,
    getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
    readNativeReadiness: async () => ({ ok: true, status: 'ready' }),
  });
  onTestFinished(() => nativeRunner?.dispose());
  const sockets = new Set<EventEmitter>();
  const sent: { localId: string; text: string }[] = [];
  const stopped: string[] = [];
  const inputs = new Map<string, { seq: number; status: 'completed' | 'failed' | 'in_progress' | 'cancelled';
    text: string; createdAt: number; issue?: typeof quota }>();
  let reading = Promise.withResolvers<string>();
  let liveReplyReads = 0;
  let observingAcceptedInput: ReturnType<typeof Promise.withResolvers<string>> | undefined;
  const awaitingFirstRelease = (id: string) => refuseBeforeAcceptance && id === sent[0]?.localId
    && inputs.get(id)?.status === 'failed' && !inputs.get(id)?.issue;
  const questions: string[] = [];
  const addInput = (localId: string, status: 'completed' | 'failed' | 'in_progress', text = '') => {
    const previous = inputs.get(localId);
    const seq = previous?.seq ?? inputs.size * 5 + 1;
    const createdAt = previous && !awaitingFirstRelease(localId) ? previous.createdAt : timeoutMs ? Date.now() : seq;
    inputs.set(localId, { seq, status, text, createdAt });
    return createdAt;
  };
  const reportFailure = async (inputLocalId: string, profileId = 'first',
    groupId: ConnectedServiceRuntimeFailureClassification['groupId'] = classification.groupId) => {
    const issue = inputs.get(inputLocalId)?.issue ?? quota;
    const rejectedInput = awaitingFirstRelease(inputLocalId) ? { localId: inputLocalId, occurredAt: issue.occurredAt } : undefined;
    const report = await scheduler.beginClassifiedFailure({
      sessionId, inputLocalId, reportId: `${inputLocalId}:${issue.occurredAt}`,
      classification: { ...classification, profileId, groupId, ...(rejectedInput ? { rejectedInput }
        : { runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(issue) }),
      },
      usageLimitContinuation: groupId === classification.groupId
        && (inputLocalId !== sent[0].localId || inputs.get(inputLocalId)?.issue !== undefined),
    });
    if (!report.attemptId) throw new Error('Expected the pool recovery to be admitted');
    return report.attemptId;
  };
  const reserveContinuation = async (inputLocalId: string, localId: string, existingAttemptId?: string) => {
    const profileId = inputLocalId === sent[0].localId && !inputs.get(inputLocalId)?.issue ? 'first' : 'second';
    const attemptId = existingAttemptId ?? await reportFailure(inputLocalId, profileId);
    expect(await scheduler.recordInputContinuation({ sessionId, attemptId, localId })).toBe(true);
    return async (status: Parameters<typeof addInput>[1], text?: string) => {
      const createdAt = addInput(localId, status, text);
      await scheduler.markAwaitingProviderOutcomeProofByKey({ sessionId, serviceId: classification.serviceId,
        profileId, groupId: classification.groupId, expectedAttemptId: attemptId, result: { status: 'continuation_enqueued' } });
      return createdAt;
    };
  };
  const admitContinuation = async (inputLocalId: string, localId: string, status: Parameters<typeof addInput>[1], text?: string) =>
    await (await reserveContinuation(inputLocalId, localId))(status, text);
  const settleRecovery = async (inputLocalId: string, preservePoolWait: boolean,
    profileId = classification.profileId, groupId = classification.groupId) => {
    const expectedAttemptId = await reportFailure(inputLocalId, profileId, groupId);
    await scheduler.settleResultByKey({ sessionId, serviceId: classification.serviceId,
      profileId, groupId, expectedAttemptId,
      result: { status: 'pool_used_up' }, classificationResetsAtMs: null,
      classificationFailureKind: 'usage_limit', preservePoolWait });
    return expectedAttemptId;
  };
  socketBoundary.create.mockImplementation(() => {
    const socket = Object.assign(new EventEmitter(), {
      connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
    });
    sockets.add(socket);
    return socket;
  });
  let publisherLost = false;
  const restorePublisher = () => {
    publisherLost = false;
    for (const socket of sockets) socket.emit('connect');
  };
  const hostLost = SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
    code: 'session_host_lost', occurredAt: 1234,
  });
  const terminalAdmissions: string[] = [];
  const publishTurnEnd = async (mutation: SessionTurnMutationV1) => {
    const turnId = 'turnId' in mutation && mutation.turnId ? mutation.turnId : `turn-${inputs.get(sent[0].localId)!.seq}`;
    const input = [...inputs.values()].find(({ seq }) => `turn-${seq}` === turnId);
    if (!input || mutation.sessionId !== sessionId) throw new Error('Expected the accepted Session turn');
    const status = resolveSessionTurnTerminalStatus(mutation);
    if (status !== 'failed' && status !== 'cancelled' && status !== 'completed') throw new Error('Expected a terminal Session turn');
    const decision = await decideSessionTurnMutation({
      mutation, currentTurn: { status: input.status, startedAt: input.createdAt, updatedAt: input.createdAt },
      targetTurnId: turnId, requestedTurnId: turnId, latestTurnId: turnId,
      terminalStatus: status, readCurrentTurnIssue: () => input.issue ?? null,
      loadLatestTurn: async () => ({ status: input.status }), readWaitingAncestors: async () => new Map(),
    });
    if (!decision.ok) return;
    terminalAdmissions.push(status);
    input.status = status;
    if (status === 'completed') input.text = 'Answer saved during the drain';
    if (mutation.action === 'fail') input.issue = mutation.issue;
    for (const socket of sockets) socket.emit('connect');
  };
  const disconnectPublisher = () => {
    for (const socket of sockets) socket.emit('disconnect', 'transport close');
  };
  const expirePublisher = () => {
    publisherLost = true;
    for (const socket of sockets) socket.emit('update', {
      id: 'expired-publisher', seq: 10, createdAt: 1234,
      body: { t: 'update-session', id: sessionId, active: false, activeAt: 1234 },
    });
  };
  const finishInput = (localId: string, text: string) => {
    addInput(localId, 'completed', text);
    for (const socket of sockets) socket.emit('connect');
  };
  const failAcceptedInput = (localId: string) => {
    const input = inputs.get(localId)!;
    input.status = 'failed';
    input.issue = { ...quota, occurredAt: quota.occurredAt + 1 };
    for (const socket of sockets) socket.emit('connect');
  };
  const stageNativeMutation: Parameters<typeof routeSessionUsageLimitRecoveryCheckNow>[0]['stageUsageLimitRecoveryMutation'] =
    async mutation => {
      nativeMetadata = createTestMetadata({ ...applyDaemonUsageLimitRecoveryMutation(nativeMetadata, mutation) });
      nativeChanges.emit('updated');
    };
  const recovery = createSessionInputUsageLimitRecovery({
    pool: {
      readInputContinuation: input => scheduler.readInputContinuation(input),
      cancelExact: input => scheduler.cancelExact(input),
    },
    withSession: async (id, operation) => {
      expect(id).toBe(sessionId);
      return await operation({
        credentials,
        mutationCustody: { stage: ({ mutation }) => stageNativeMutation(mutation) },
        stopRunningWait: async (_, identity) => {
          if (!nativeRunnerRunning || !nativeRunner) throw new Error('The runner has exited');
          const result = await nativeRunner.controls.cancelUsageLimitWaitResume({ sessionId, ...identity });
          if (!result || typeof result !== 'object' || !('ok' in result) || typeof result.ok !== 'boolean') {
            throw new Error('Expected the runner cancellation result');
          }
          return result.ok;
        },
      });
    },
    subscribe: (_, notify) => {
      nativeChanges.on('updated', notify);
      return () => { nativeChanges.off('updated', notify); };
    },
  });
  const remoteWait = Promise.withResolvers<string>();
  let machineReachable = true;
  let recoveryMethodRegistered = true;
  let recoveryActorAccountId = accountId;
  const remoteRecovery = coordinatorPool ? createWorkflowSessionInputRecoveryTransport({
    machineId: () => workspace.machineId,
    read: input => coordinatorPool.readInputContinuation(input),
    cancel: async () => { throw new Error('Coordinator Machine cannot cancel the Session Machine’s wait'); },
  }) : undefined;
  if (remoteRecovery) {
    const receive = createWorkflowSessionInputRecoveryReceiver({
      credentials, machineId: 'other-machine', read: recovery.readInputContinuation, cancel: recovery.cancel,
    });
    vi.spyOn(machineRpcTransport, 'callExactMachineRpc').mockImplementation(async ({ method, machineId, request, signal }) => {
      expect(method).toBe(RPC_METHODS.DAEMON_SESSION_INPUT_USAGE_LIMIT_RECOVERY_V1);
      expect(machineId).toBe('other-machine');
      if (!machineReachable) throw createRpcCallError({ error: 'RPC target unavailable', errorCode: 'target_unavailable' });
      if (recoveryActorAccountId !== accountId) throw createRpcCallError({
        error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
        failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 },
      });
      if (!recoveryMethodRegistered) throw createRpcCallError({
        error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
      });
      if (request && typeof request === 'object' && 'waitingKnown' in request) remoteWait.resolve(machineId);
      return await receive(request, { authenticatedHomeSocket: true, signal: signal ?? new AbortController().signal,
        machineAdmission: { actorAccountId: recoveryActorAccountId, custodianAccountId: accountId, machineId,
          installationId: 'session-daemon', role: 'manage', encryptionMode: encrypted ? 'e2ee' : 'plain' } });
    });
  }
  const queuedStops: string[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(url).pathname;
    if (observeRemotePublisher && path.endsWith(`/pending/${encodeURIComponent(sent[0]?.localId ?? '')}/withdraw`)) {
      return { status: 200, data: { outcome: 'already_delivered' } };
    }
    if (nativeRunner && path === `/v2/sessions/${sessionId}/pending`) {
      const pending = body as Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body'];
      if (!('content' in pending)) throw new Error('Expected the authored continuation');
      const content = SessionMessageContentSchema.parse(pending.content);
      if (content.t !== 'plain') throw new Error('Expected a plain Pending continuation');
      UserMessageSchema.parse(content.v);
      nativeContinuationId = pending.localId;
      if (nativeRunnerRunning) addInput(pending.localId, continuedStatus, 'answer after the native reset');
      return { status: 200, data: { didWrite: true, terminal: false } };
    }
    const localId = path.match(/\/pending\/([^/]+)\/delivery\/block$/)?.[1];
    if (!localId) throw new Error(`Unexpected Home write: ${url}`);
    const exactId = decodeURIComponent(localId);
    const issue = SessionRuntimeIssueV1Schema.safeParse(
      body && typeof body === 'object' && 'runtimeIssueV1' in body ? body.runtimeIssueV1 : undefined,
    );
    if (refuseBeforeAcceptance && awaitingFirstRelease(exactId) && issue.success && issue.data.occurredAt === quota.occurredAt) {
      queuedStops.push(exactId);
      return { data: { ok: true } };
    }
    throw Object.assign(new Error('not-found'), { isAxiosError: true, response: { status: 404, data: { error: 'not-found' } } });
  });
  const cancelSession: typeof cancelSessionInput = async request => {
    if (throwOnFirstStop && stopped.length === 0) {
      stopped.push(request.localId);
      throw new Error('Session host is temporarily unavailable');
    }
    if (throwOnFirstStop && request.failureIssue) stopped.push(request.localId);
    if (stopUnavailable) {
      stopped.push(request.localId);
      return { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' };
    }
    if (request.failureIssue) return await cancelSessionInput(request, input => {
      if (!remoteRecovery) return recovery.cancel(input);
      return remoteRecovery.cancel(input, readWorkflowSessionMachine(request.resolvedSessionTarget, request.credentials));
    });
    const { localId } = request;
    stopped.push(localId);
    const input = inputs.get(localId);
    if (input?.status !== 'in_progress') return { kind: 'turn_cancel_refused', status: 'notRunning', code: 'notRunning' } as const;
    input.status = 'cancelled';
    if (throwOnFirstStop) for (const socket of sockets) socket.emit('connect');
    return { kind: 'turn_cancel_requested' } as const;
  };
  const encryptForAccount = (value: unknown) => encodeBase64(encrypt(recoverySecret, 'legacy', value));
  const message = (seq: number, localId: string | null, value: unknown, createdAt = seq) => ({
    id: `row-${seq}`, seq, localId, createdAt, updatedAt: createdAt,
    content: encrypted ? { t: 'encrypted', c: encryptForAccount(value) } : { t: 'plain', v: value },
  });
  let sessionSummaryAvailable = true;
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return await readCurrentness();
    if (leadSessionId && pathname === `/v2/sessions/${leadSessionId}`) {
      return { status: 200, data: { session: createSessionRecordFixture({
        id: leadSessionId, active: true, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: workspace.machineId }),
      }) } };
    }
    if (leadSessionId && pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
    if (leadSessionId && pathname.endsWith('/messages/reply-capability')) {
      return { status: 200, data: { v: 1, protocolVersions: [1] } };
    }
    if (pathname === `/v2/sessions/${sessionId}`) {
      if (!sessionSummaryAvailable) {
        return { status: 503, data: {} };
      }
      if (nativeRunner) return { status: 200, data: { session: nativeRawSession() } };
      const metadata = { machineId: local ? workspace.machineId : 'other-machine', path: workspace.directory };
      return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, encryptionMode: encrypted ? 'e2ee' : 'plain',
        ...(leadSessionId ? { manager: { sessionId: leadSessionId } } : {}),
        metadata: encrypted ? encryptForAccount(metadata) : JSON.stringify(metadata), active: true,
      }) } };
    }
    if (pathname.endsWith('/reply')) {
      const id = decodeURIComponent(pathname.split('/').at(-2)!);
      if (observeRemotePublisher && id === sent[0]?.localId) {
        const input = inputs.get(id)!;
        reading.resolve(id);
        if (searchParams.get('observe') === 'publisher-loss' && ++liveReplyReads === 2) {
          observingAcceptedInput?.resolve(id);
        }
        const outcome = input.status === 'completed'
          ? { kind: 'answer', result: { sessionId, messageId: `row-${input.seq + 2}` } }
          : input.status === 'cancelled' ? { kind: 'cancelled' }
            : input.status === 'failed' && input.issue ? { kind: 'failed', runtimeIssueV1: input.issue }
              : publisherLost && searchParams.get('observe') === 'publisher-loss'
                ? { kind: 'failed', runtimeIssueV1: hostLost } : undefined;
        return { status: 200, data: { v: 1, status: 'available', progress: {
          v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: `turn-${input.seq}`, outcome,
        } } };
      }
      if (!refuseBeforeAcceptance || id !== sent[0]?.localId) return { status: 200, data: { v: 1, status: 'none' } };
      const input = inputs.get(id)!;
      return { status: 200, data: { v: 1, status: 'available',
        progress: { v: 1, mode: 'wait', disposition: 'observing',
          ...(awaitingFirstRelease(id) ? { outcome: { kind: 'failed', runtimeIssueV1: quota } }
            : { acceptedTurnId: `turn-${input.seq}`, ...(input.status === 'completed'
              ? { outcome: { kind: 'answer', result: { sessionId, messageId: `row-${input.seq + 2}` } } }
              : input.issue ? { outcome: { kind: 'failed', runtimeIssueV1: input.issue } } : {}) }),
        },
      } };
    }
    if (observeRemotePublisher && pathname.endsWith('/pending') && searchParams.has('includeDiscarded')) {
      // Home retains the provider-accepted Pending row with the original reply's custody.
      return { status: 200, data: { pending: sent.slice(0, 1).map(({ localId }) => ({
        localId, status: 'discarded', discardedReason: 'provider_accepted',
      })) } };
    }
    if (pathname.endsWith('/pending')) return { status: 200, data: { pending: sent.filter(({ localId }) => awaitingFirstRelease(localId))
      .map(({ localId }) => ({ localId, status: 'queued', requestedAction: { v: 1, kind: 'enqueue' },
        deliveryState: 'blocked', deliveryBlockedReason: 'provider_rejected_before_acceptance',
        deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance', runtimeIssueV1: quota } })) } };
    if (pathname.includes('/messages/by-local-id/')) {
      const localId = decodeURIComponent(pathname.split('/').at(-1)!);
      const input = inputs.get(localId);
      const params: unknown = config?.params;
      const includesRetainedInput = !!params && typeof params === 'object' && 'include' in params
        && params.include === SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1;
      if (!input && localId === nativeContinuationId && includesRetainedInput) {
        // Pending is admitted before the new runner materializes its input.
        queueMicrotask(() => addInput(localId, continuedStatus, 'answer after the native reset'));
        return { status: 200, data: { message: message(0, localId,
          { role: 'user', content: { type: 'text', text: 'Continue' } }, Date.now()) } };
      }
      if (!input && nativeRunner) throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
      });
      if (!input) throw new Error(`Unexpected input read: ${localId}`);
      if (awaitingFirstRelease(localId)) return { status: 200, data: { message: null } };
      if (input.status === 'in_progress' && !includesRetainedInput) reading.resolve(localId);
      return { status: 200, data: { message: message(input.seq, localId, { role: 'user', content: { type: 'text', text: 'Work' } }, input.createdAt) } };
    }
    if (pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 100,
      ...(nativeRunner ? { latestTurnId: 'turn-1' } : {}),
      turns: [...inputs].filter(([id]) => !awaitingFirstRelease(id)).map(([, { seq, status, issue }]) => ({
        turnId: `turn-${seq}`, status, startedAt: seq, updatedAt: seq + 2,
        ...(status === 'failed' ? { lastRuntimeIssue: issue ?? initialIssue } : {}),
        transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], startSeqInclusive: seq,
          ...(status === 'in_progress' ? {} : { endSeqInclusive: seq + 2 }),
          ...(status === 'completed' ? { finalAssistantMessageSeq: seq + 2 } : {}) },
      })),
    } };
    if (pathname.endsWith('/messages')) return { status: 200, data: { hasMore: false,
      messages: [...inputs].flatMap(([localId, { seq, status, text, createdAt }]) => [
        ...(nativeRunner ? [{ ...message(seq, localId, { role: 'user', content: { type: 'text', text: 'Work' } }, createdAt),
          messageRole: 'user' }] : []),
        message(seq + 1, null, { role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
          type: 'token_count', scope: 'turn_delta', source: 'provider_result', tokens: { input: seq, output: 2 },
        } } }),
        ...(status === 'completed' ? [message(seq + 2, null, { role: 'agent', content: { type: 'text', text } })] : []),
      ]).filter(row => {
        const requestedMessageId = searchParams.get('messageId');
        return requestedMessageId ? row.id === requestedMessageId
          : row.seq > Number(searchParams.get('afterSeq') ?? 0)
            && (searchParams.get('role') !== 'user' || 'messageRole' in row);
      }),
    } };
    throw new Error(`Unexpected Home read: ${url}`);
  });
  const readOwnedContinuation: ReadWorkflowSessionInputContinuation = remoteRecovery
    ? remoteRecovery.read : recovery.readInputContinuation;
  const run = async (
    onQuestion?: (inputLocalId: string) => void | Promise<unknown>,
    signal?: AbortSignal,
    automationCause?: Parameters<ReturnType<typeof createTestWorkflowCoordinator>['run']>[0]['automationCause'],
    parentAttempt = 0,
    service?: Readonly<{
      drain: ReturnType<typeof createDaemonAdmissionDrain>;
      writeToHome?: Pick<WorkflowRunStorageClient, 'execute'>;
      waitForStartingSession?: () => Promise<never>;
    }>,
  ) => {
    const readInputContinuation: ReadWorkflowSessionInputContinuation = async (input, owner) => {
      questions.push(input.inputLocalId);
      if (onQuestion) await onQuestion(input.inputLocalId);
      return await readOwnedContinuation(input, owner);
    };
    const executeStep = createWorkflowSessionStepExecutor({
      credentials,
      readInputContinuation,
      prepareConversation: async () => ({ kind: 'workflow_session_conversation',
        existing: { ...workspace, machineId: local ? workspace.machineId : 'other-machine', sessionId, agentTarget } }),
      materializeConversation: async (_prepared, params) => {
        if (service?.waitForStartingSession && params.step.id === second.id) {
          return await service.waitForStartingSession();
        }
        return { sessionId, machineAdmissionTransport: async () => {
          throw new Error('The test supplies the Session admission response');
        } };
      },
      sessionInput: {
        enqueue: async request => {
          const localId = deriveWorkflowSessionInputLocalIdV2(request.workflow);
          addInput(localId, observeRemotePublisher && sent.length < heldPublisherInputs ? 'in_progress'
            : failFirst && sent.length === 0 ? 'failed' : 'completed', 'second answer');
          sent.push({ localId, text: request.text });
          return { status: 'accepted', localId };
        },
        observe: observeWorkflowSessionInputResult,
        cancel: cancelSession,
      },
    });
    let durableStore: DurableWorkflowCoordinatorStore | undefined;
    const stop = service && persisted && createWorkflowClaimStopBoundary(
      service.writeToHome ?? persisted.home, service.drain, signal, () => durableStore,
    );
    try {
    durableStore = persisted ? await persisted.reopen(parentAttempt, stop ? { execute: stop.execute } : undefined) : undefined;
    if (service && parentAttempt > 0) {
      const stopped = await durableStore?.resumeDaemonStoppedSessions(credentials, signal, service.drain);
      if (stopped) return stopped;
    }
    const coordinator = createTestWorkflowCoordinator({
      store: durableStore ?? store,
      ...(persisted ? { rootInvocationRecordId: rootRecordId } : {}),
      resolveWorkspace: async () => ({ ok: true, workspace, publishWithAdmission: true }), executeStep,
    });
    const executionTarget = { kind: 'session' } as const;
    const child = { kind: 'workflow', id: 'nested', workflowRef: 'builtin:pool-child', input: {} } as const;
    return await coordinator.run({ runId: durable ? runId : 'workflow-pool-run',
      definition: nested ? { ...authored, blocks: [child] } : authored, inputs: {}, executionTarget, authorization,
      ...(nested ? { frozenChildren: { [child.workflowRef]: authored },
        materializedLeaves: [
          { sourceKey: '$root', blockId: child.id, kind: 'workflow', authoredWorkspace: { kind: 'inherit' },
            selection: authored.defaults, executionTarget, childRef: child.workflowRef },
          ...authored.blocks.map(block => ({ sourceKey: child.workflowRef, blockId: block.id, kind: 'step' as const,
            authoredWorkspace: { kind: 'inherit' as const }, selection: authored.defaults, executionTarget })),
        ] } : {}),
      ...(signal || stop ? { signal: stop ? stop.signal : signal } : {}),
      ...(automationCause ? { automationCause } : {}),
    });
    } finally {
      if (stop) stop.dispose();
    }
  };
  const nextObservation = () => {
    reading = Promise.withResolvers<string>();
    return reading.promise;
  };
  const nextAcceptedObservation = () => {
    // The second live Reply read is the completion observer, after materialization was persisted.
    liveReplyReads = 0;
    observingAcceptedInput = Promise.withResolvers<string>();
    return observingAcceptedInput.promise;
  };
  const restart = () => {
    scheduler.dispose();
    nextObservation();
    waitingForReport = Promise.withResolvers<string>();
    scheduler = open();
  };
  const createRecovery = (drain?: ReturnType<typeof createDaemonAdmissionDrain>) => {
    if (!persisted) throw new Error('Expected persisted Workflow storage');
    const { home, accountEncryption } = persisted;
    const dependencies = { credentials, machineId: workspace.machineId, cancelSession,
      readInputContinuation: readOwnedContinuation,
      actionExecutor: { execute: async () => { throw new Error('Unexpected Action'); } },
    };
    return createWorkflowRunRecoveryReader({ accountId, machineId: workspace.machineId,
      ...(drain ? { ownsPreparedWorkflowStop: drain.ownsPreparedWorkflowStop } : {}),
      storage: { execute: (operation, options) => operation.operation === 'recovery.list'
        ? Promise.resolve({ candidates: [{ run: home.run(), parentAttempt: 0 }] }) : home.execute(operation, options) },
      resolveAccountEncryption: async () => accountEncryption,
      reconcileInvocation: createWorkflowInvocationRecoveryObserver(dependencies),
    });
  };
  return { persisted, createRecovery, publishTurnEnd, terminalAdmissions,
    activeTurnId: (localId: string) => `turn-${inputs.get(localId)!.seq}`, queuedStops, remoteWait: remoteWait.promise, disconnectMachine: () => { machineReachable = false; },
    setRecoveryActor: (id: string) => { recoveryActorAccountId = id; },
    omitRecoveryMethod: () => { recoveryMethodRegistered = false; }, finishInput, failAcceptedInput, addInput, admitContinuation, reserveContinuation, settleRecovery, restart,
    armSingleAccountWait: async (issue: typeof quota) => {
      nativeIssue = issue;
      await nativeRunner!.observeFailure(issue);
    },
    readSingleAccountWait: () => nativeMetadata.sessionUsageLimitRecoveryV1,
    get continuedLocalId() { return nativeContinuationId; },
    checkSingleAccountQuota: async () => {
      if (nativeRunnerRunning) return await nativeRunner!.controls.checkUsageLimitRecoveryNow({ sessionId });
      return await routeSessionUsageLimitRecoveryCheckNow({
        credentials, token: credentials.token, sessionId, request: { sessionId },
        rawSession: nativeRawSession(), metadata: nativeMetadata, mode: 'plain', ctx: null,
        currentMachineId: workspace.machineId,
        callLiveSessionRpc: async () => { throw new Error('The runner has exited'); },
        resolveAdapter: async () => ({ checkNow: async () => ({ ok: true, status: 'ready' }) }),
        readCurrentUsageLimitRecovery: () => nativeMetadata.sessionUsageLimitRecoveryV1 ?? null,
        stageUsageLimitRecoveryMutation: stageNativeMutation,
        resumeInactiveSessionWhenReady: async ({ rawSession, readiness }) => {
          const recovery = nativeMetadata.sessionUsageLimitRecoveryV1;
          if (!recovery) throw new Error('Expected the retained native wait');
          return await continueSessionAfterUsageLimitReset({
            credentials, sessionId, rawSession, metadata: nativeMetadata, recovery, readiness, nowMs: Date.now(),
            isCurrent: () => nativeMetadata.sessionUsageLimitRecoveryV1?.armedAtMs === recovery.armedAtMs,
          });
        },
      });
    },
    stopSingleAccountRunner: () => { nativeRunner?.dispose(); nativeRunnerRunning = false; },
    setSessionSummaryAvailable: (available: boolean) => { sessionSummaryAvailable = available; },
    cancelRecovery: (attemptId: string) => scheduler.cancelExact({ sessionId, attemptId }),
    readRecovery: (inputLocalId: string) => scheduler.readInputContinuation({
      sessionId, inputLocalId, failureOccurredAt: (inputs.get(inputLocalId)?.issue ?? quota).occurredAt,
      signal: AbortSignal.timeout(1_000),
    }).catch(error => { throw new Error(`Could not read the recovery for ${inputLocalId}`, { cause: error }); }),
    readRecoveryHistory: async () => {
      const outcomes: { attemptId: string; reason: string | null }[] = [];
      await scheduler.drainPendingVisibleEvents(async delivery => {
        outcomes.push({ attemptId: delivery.attemptId, reason: readRuntimeAuthRecoveryTranscriptLine(delivery)?.reason ?? null });
      }, sessionId);
      return outcomes;
    },
    recordContinuation: (attemptId: string, localId: string) => scheduler.recordInputContinuation({ sessionId, attemptId, localId }),
    suppressContinuation: (attemptId: string) => scheduler.recordInputContinuation({
      sessionId, attemptId, localId: 'suppressed', endedReason: 'suppressed_newer_user_input',
    }),
    expirePublisher, disconnectPublisher, restorePublisher, credentials, nextAcceptedObservation,
    questions, get reading() { return reading.promise; }, get waitingForReport() { return waitingForReport.promise; }, run, sent, stopped, store };
}

it.each(['cancel', 'deadline', 'restarted', 'other step'] as const)(
  'settles only the matching single-account wait on Workflow %s', async end => {
  const occurredAt = Date.now();
  const resetAtMs = occurredAt + 3_600_000;
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', agentTurnId: 'turn-1', occurredAt,
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs },
  });
  const world = await createWorkflow({ hasPool: false, initialIssue: issue, timeoutMs: end === 'deadline' ? 800 : 60_000,
    durable: true });
  const restart = new AbortController();
  const stop = new AbortController();
  onTestFinished(() => { restart.abort(); stop.abort(); vi.restoreAllMocks(); });
  await world.armSingleAccountWait(issue);
  expect(world.readSingleAccountWait()).toMatchObject({ status: 'waiting', nextCheckAtMs: resetAtMs });
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, end === 'restarted' ? restart.signal : stop.signal);
  await vi.waitFor(async () => {
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId);
    expect(first).toBeDefined();
    await expect((await reopen()).readByLogicalInvocation(first!.index.id)).resolves.toMatchObject({
      reason: 'usage_limit_recovery_waiting',
    });
  });
  if (end === 'restarted') {
    restart.abort();
    await expect(running).rejects.toThrow('runtime_interrupted');
    world.restart();
    world.stopSingleAccountRunner();
    const recover = world.createRecovery();
    await recover('startup');
    home.requestControl('cancel_requested');
    await recover('control');
    await vi.waitFor(() => expect(home.run().state).toBe('cancelled'));
  } else if (end === 'deadline') {
    await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
  } else {
    if (end === 'other step') {
      // The one Session slot now carries the later failure of another step.
      await world.armSingleAccountWait({ ...issue, occurredAt: occurredAt + 1, agentTurnId: 'other-step-turn' });
    }
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  }
  expect(world.readSingleAccountWait()).toMatchObject(end === 'other step'
    ? { status: 'waiting', nextCheckAtMs: resetAtMs }
    : { status: 'cancelled', nextCheckAtMs: null });
  expect(world.sent).toHaveLength(1);
});

it.each([
  ['live runner', 'answer'], ['exited runner', 'answer'], ['live runner', 'cancel'], ['live runner', 'deadline'],
] as const)('follows a single-account reset with the %s until %s', async (runner, outcome) => {
  const occurredAt = Date.now();
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', occurredAt, ...(runner === 'live runner' ? { agentTurnId: 'codex-provider-turn-1' } : {}),
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs: occurredAt + 3_600_000 },
  });
  const world = await createWorkflow({ hasPool: false, initialIssue: issue, timeoutMs: outcome === 'deadline' ? 1_500 : 60_000,
    durable: true, continuedStatus: outcome === 'answer' ? 'completed' : 'in_progress' });
  const stop = new AbortController();
  await world.armSingleAccountWait(issue);
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, stop.signal);
  onTestFinished(async () => {
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await running.catch(() => {});
    vi.restoreAllMocks();
  });
  await vi.waitFor(async () => {
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId);
    expect(first).toBeDefined();
    await expect((await reopen()).readByLogicalInvocation(first!.index.id)).resolves.toMatchObject({
      reason: 'usage_limit_recovery_waiting',
    });
  });
  if (runner === 'exited runner') world.stopSingleAccountRunner();
  await world.checkSingleAccountQuota();
  expect(world.readSingleAccountWait()).toMatchObject({ status: 'cancelled' });
  expect(world.continuedLocalId).toBe(createContinuationLocalId(
    sessionId, usageLimitContinuationAttemptId(world.readSingleAccountWait()!), 'turn-1',
  ));
  if (outcome === 'answer') {
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    expect(world.sent[1].text).toContain('answer after the native reset');
  } else {
    if (outcome === 'cancel') {
      expect(await Promise.race([world.reading, running])).toBe(world.continuedLocalId);
      stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    } else {
      await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    }
    expect(world.stopped).toEqual([world.continuedLocalId]);
  }
});

it.each([
  ['live', true],
  ['recovered', true],
  ['live', false],
] as const)('keeps the deadline result beside the exact cleanup result (%s, stop unavailable: %s)', async (phase, stopUnavailable) => {
  const occurredAt = Date.now();
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', agentTurnId: 'turn-1', occurredAt,
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs: occurredAt + 3_600_000 },
  });
  const world = await createWorkflow({ durable: true, hasPool: false, initialIssue: issue,
    timeoutMs: 900, stopUnavailable });
  const control = new AbortController();
  await world.armSingleAccountWait(issue);
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, control.signal);
  onTestFinished(async () => {
    control.abort();
    await Promise.allSettled([running]);
    vi.restoreAllMocks();
  });

  const row = () => home.rows().find(({ index }) => index.parentRecordId === rootRecordId);
  const readStep = async () => (await reopen()).readByLogicalInvocation(row()!.index.id);
  await vi.waitFor(async () => {
    expect(row()).toBeDefined();
    expect(await readStep()).toMatchObject({ reason: 'usage_limit_recovery_waiting' });
  });
  if (phase === 'recovered') {
    control.abort();
    await expect(running).rejects.toThrow('runtime_interrupted');
    world.restart();
    await world.createRecovery()('startup');
  } else {
    await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
  }
  const primary = { lifecycle: 'failed', reason: 'workflow_step_timeout' };
  await vi.waitFor(async () => expect(await readStep()).toMatchObject(primary), { timeout: 1_900 });
  const before = await readStep();
  if (stopUnavailable) {
    expect(world.stopped).toEqual([world.sent[0].localId]);
    expect(before?.failureCause).toMatchObject({
      phase: 'workflow.session_input_stop', errorCode: 'session_input_cancel_unavailable',
    });
    world.finishInput(world.sent[0].localId, 'late answer after the failed stop');
    await world.createRecovery()('control');
    expect(await readStep()).toMatchObject({ ...primary, failureCause: before?.failureCause });
    expect((await readStep())?.result).toBeUndefined();
  } else {
    expect(before?.failureCause).toBeUndefined();
    expect(world.readSingleAccountWait()).toMatchObject({ status: 'cancelled' });
  }
  expect(world.sent).toHaveLength(1);
});

it.each([
  { firstPass: 'live', restart: false, waitingForAccount: false },
  { firstPass: 'recovery', restart: false, waitingForAccount: false },
  { firstPass: 'recovery', restart: true, waitingForAccount: false },
  { firstPass: 'live', restart: true, waitingForAccount: true },
  { firstPass: 'recovery', restart: true, waitingForAccount: true },
] as const)('retries a failed Workflow Stop ($firstPass, restart=$restart, account wait=$waitingForAccount)', async ({
  firstPass, restart, waitingForAccount,
}) => {
  const issue = SessionRuntimeIssueV1Schema.parse({
    ...quota, agentId: 'codex', agentTurnId: 'turn-1', occurredAt: Date.now(),
    usageLimit: { ...quota.usageLimit, recoverability: 'wait', resetAtMs: Date.now() + 3_600_000 },
  });
  const world = await createWorkflow({ durable: true, throwOnFirstStop: true, initialIssue: issue,
    ...(waitingForAccount ? { hasPool: false } : { observeRemotePublisher: true, failFirst: false }) });
  if (waitingForAccount) await world.armSingleAccountWait(issue);
  const control = new AbortController();
  const running = world.run(undefined, control.signal);
  onTestFinished(async () => { control.abort(); await Promise.allSettled([running]); });
  const { home, reopen } = world.persisted!;
  const readStep = async () => {
    const row = home.rows().find(({ index }) => index.parentRecordId === rootRecordId);
    return row && (await reopen()).readByLogicalInvocation(row.index.id);
  };
  if (!waitingForAccount) await Promise.race([world.reading, running.then(result => { throw new Error(JSON.stringify(result)); })]);
  await vi.waitFor(async () => expect(await readStep()).toMatchObject(waitingForAccount
    ? { reason: 'usage_limit_recovery_waiting' } : { lifecycle: 'running', execution: { kind: 'session' } }));
  const localId = world.sent[0].localId;
  if (firstPass === 'recovery') {
    control.abort();
    await expect(running).rejects.toThrow('runtime_interrupted');
  }
  home.requestControl('cancel_requested');
  const recover = world.createRecovery();
  if (firstPass === 'live') {
    control.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  } else {
    await recover('control');
  }
  expect(world.stopped).toEqual([localId]);
  expect(await readStep()).toMatchObject({ lifecycle: 'cancel_requested', execution: { kind: 'session', localInputId: localId } });
  expect(home.run().workflowCustodyState).toBe('pending');
  if (waitingForAccount) expect(world.readSingleAccountWait()).toMatchObject({ status: 'waiting' });
  if (restart) world.restart();
  await (restart ? world.createRecovery() : recover)(restart ? 'startup' : 'control');
  await vi.waitFor(async () => expect(await readStep()).toMatchObject({ lifecycle: 'cancelled', reason: 'session_input_cancelled' }));
  expect(world.stopped).toEqual([localId, localId]);
  expect(world.sent).toHaveLength(1);
});

it('passes the answer to the next Workflow step after two account switches', async () => {
  const world = await createWorkflow();
  const running = world.run(async inputLocalId => {
    if (inputLocalId === world.sent[0]?.localId) {
      await world.admitContinuation(inputLocalId, 'continued-1', 'failed');
    } else {
      expect(inputLocalId).toBe('continued-1');
      await world.admitContinuation(inputLocalId, 'continued-2', 'completed', 'answer after switching accounts');
    }
  });
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([world.sent[0].localId, 'continued-1']);
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer after switching accounts');
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject({
    execution: { kind: 'session', sessionId, localInputId: world.sent[0].localId },
    lifecycle: 'completed', usage: { inputTokens: 18, outputTokens: 6 },
  });
});

it.each(['none', 'ended'] as const)('settles the first input when recovery answers %s', async kind => {
  const world = await createWorkflow({ local: kind !== 'none' });
  await expect(world.run(kind === 'none' ? undefined : inputLocalId =>
    world.settleRecovery(inputLocalId, false))).resolves.toMatchObject({ state: 'interrupted' });
  expect(world.questions).toEqual([world.sent[0].localId]);
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject(kind === 'ended'
    ? { lifecycle: 'failed', reason: 'pool_used_up' }
    : { lifecycle: 'needs_attention', reason: 'usage_limit' });
  expect(world.sent).toHaveLength(1);
});

it('keeps the step running during a quota reset and then uses the continuation', async () => {
  const world = await createWorkflow();
  const waiting = Promise.withResolvers<void>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve();
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  expect(await Promise.race([waiting.promise, running])).toBeUndefined();
  expect(world.store.list().find(row => row.blockId === 'first')).toMatchObject({
    lifecycle: 'running', reason: 'usage_limit_recovery_waiting', runtimeIssueV1: { source: 'usage_limit' },
  });
  const admit = await world.reserveContinuation(world.sent[0].localId, 'after-reset', attemptId!);
  await admit('completed', 'answer after reset');
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent[1].text).toContain('answer after reset');
});

it('publishes the recovery owner’s reason when a scheduled wait is cancelled', async () => {
  const world = await createWorkflow({ durable: true });
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  const id = await Promise.race([waiting.promise, running]);
  expect(typeof id).toBe('string');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
    lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
  });
  if (typeof id !== 'string') throw new Error('Expected the waiting recovery attempt');
  await world.cancelRecovery(id);
  await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'usage_limit_recovery_cancelled' });
  await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
    lifecycle: 'failed', reason: 'usage_limit_recovery_cancelled',
  });
  expect(world.sent).toHaveLength(1);
});

it.each(['running', 'reopened'] as const)('uses the Session computer’s pool continuation while %s', async mode => {
  const interruption = new AbortController();
  const world = await createWorkflow({ local: false, hasPool: true, remotePool: true, durable: true });
  const running = world.run(id => world.admitContinuation(id, 'remote-reset', 'in_progress'), interruption.signal);
  onTestFinished(async () => { interruption.abort(); await running.catch(() => {}); });
  expect(await Promise.race([world.reading, running])).toBe('remote-reset');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  if (mode === 'reopened') {
    interruption.abort();
    await expect(running).rejects.toThrow('runtime_interrupted');
    await world.createRecovery()('startup');
  }
  world.finishInput('remote-reset', 'answer from the second account');
  await vi.waitFor(async () => {
    await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
      result: 'answer from the second account',
      execution: { kind: 'session', localInputId: world.sent[0].localId },
    });
  });
  await expect(mode === 'running' ? running : world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer from the second account');
});

it.each(['cancel', 'deadline'] as const)('ends the remote account wait on Workflow %s and leaves the Session open', async outcome => {
  const controller = new AbortController();
  const world = await createWorkflow({ durable: true, local: false, hasPool: true, remotePool: true,
    timeoutMs: outcome === 'deadline' ? 900 : 0 });
  let armed = false;
  const running = world.run(async localId => {
    if (armed) return;
    armed = true;
    await world.settleRecovery(localId, true);
  }, controller.signal);
  onTestFinished(async () => { controller.abort(); await running.catch(() => {}); });
  expect(await Promise.race([world.remoteWait, running])).toBe('other-machine');
  if (outcome === 'cancel') controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await expect(running).resolves.toMatchObject(outcome === 'cancel' ? { state: 'cancelled' } : { reason: 'workflow_step_timeout' });
  expect(await world.readRecovery(world.sent[0].localId)).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
  expect(world.stopped).toEqual([]);
  expect(world.sent).toHaveLength(1);
});

it.each(['a guest requester', 'an older Session computer'] as const)('preserves the Workflow usage limit for %s', async mode => {
  const world = await createWorkflow({ local: false, hasPool: true, remotePool: true, durable: true });
  if (mode === 'a guest requester') world.setRecoveryActor('another-account');
  else world.omitRecoveryMethod();
  await expect(world.run()).resolves.toMatchObject({ state: 'interrupted', reason: 'usage_limit' });
  expect(world.sent).toHaveLength(1);
});

it('reports remote recovery unavailable when the Session computer is offline', async () => {
  const world = await createWorkflow({ local: false, hasPool: true, remotePool: true, durable: true });
  world.disconnectMachine();
  await expect(world.run()).resolves.toMatchObject({ state: 'interrupted', reason: 'session_input_recovery_unavailable' });
  expect(world.sent).toHaveLength(1);
});

it('leaves a person’s newer Session input outside the Workflow when the pool suppresses continuation', async () => {
  const world = await createWorkflow();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  });
  const result = await Promise.race([waiting.promise, running]);
  if (typeof result !== 'string') throw new Error('Expected the waiting recovery attempt');
  world.addInput('person-input', 'completed', 'answer to the person');
  expect(await world.suppressContinuation(result)).toBe(true);
  await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'suppressed_newer_user_input' });
  expect(world.sent).toHaveLength(1);
});

it.each([false, true])('stops its own refused input in a shared Session when the Home summary is offline: %s', async (offline) => {
  const world = await createWorkflow({ nested: true, refuseBeforeAcceptance: true });
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  const waiting = Promise.withResolvers<string>();
  let attemptId: string;
  const running = world.run(async localId => {
    if (attemptId) {
      waiting.resolve(attemptId);
      return;
    }
    attemptId = await world.settleRecovery(localId, true);
  }, stop.signal);
  const result = await Promise.race([waiting.promise, running]);
  if (typeof result !== 'string') throw new Error('Expected the waiting recovery attempt');
  const firstInput = world.sent[0].localId;
  expect(await world.readRecovery(firstInput)).toEqual({ kind: 'waiting' });
  world.addInput('other-step-input', 'failed');
  const otherAttempt = await world.settleRecovery('other-step-input', true, 'second', 'other-group');
  expect(await world.readRecovery('other-step-input')).toEqual({ kind: 'waiting' });
  if (offline) world.setSessionSummaryAvailable(false);
  stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  expect(await world.readRecovery(firstInput)).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
  expect(await world.recordContinuation(result, 'after-stop')).toBe(false);
  expect(await world.readRecoveryHistory()).toContainEqual({ attemptId: result, reason: 'usage_limit_recovery_cancelled' });
  expect(await world.readRecovery('other-step-input')).toEqual({ kind: 'waiting' });
  expect(await world.recordContinuation(otherAttempt, 'other-step-continues')).toBe(true);
  expect(world.store.list().find(row => row.blockId === 'first')?.result).toBeUndefined();
  expect(world.sent).toHaveLength(1);
});

it('takes the new turn of a released input without adding a deadline to an untimed step', async () => {
  const world = await createWorkflow({ refuseBeforeAcceptance: true, durable: true });
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  const running = world.run(async id => {
    await world.admitContinuation(id, id, 'in_progress');
  }, stop.signal);
  expect(await Promise.race([world.reading, running])).toBe(world.sent[0]?.localId);
  const localId = world.sent[0].localId;
  world.finishInput(localId, 'answer from the newly accepted turn');
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([localId]);
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer from the newly accepted turn');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled?.observationDeadline).toBeUndefined();
});

it.each(['question', 'continuation'] as const)('stops the current input while the %s is open', async phase => {
  const world = await createWorkflow();
  const stop = new AbortController();
  const running = world.run(phase === 'question' ? undefined : inputLocalId =>
    world.admitContinuation(inputLocalId, 'continued-1', 'in_progress'), stop.signal);
  const open = phase === 'question' ? world.waitingForReport : world.reading;
  expect(await Promise.race([open, running])).toBe(phase === 'question' ? sessionId : 'continued-1');
  stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
  await expect(running).resolves.toMatchObject({ state: 'cancelled' });
  expect(world.stopped).toEqual(phase === 'question' ? [] : ['continued-1']);
  expect(world.sent).toHaveLength(1);
});

it('reclaims the stored first input and follows its continuation without resending', async () => {
  const world = await createWorkflow();
  const interruption = new AbortController();
  const running = world.run(inputLocalId => world.admitContinuation(inputLocalId, 'continued-1', 'in_progress'), interruption.signal);
  expect(await Promise.race([world.reading, running])).toBe('continued-1');
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  expect(world.store.list().find(row => row.blockId === 'first')?.execution).toMatchObject({
    kind: 'session', localInputId: world.sent[0].localId,
  });
  expect(world.stopped).toEqual([]);
  world.restart();
  world.addInput('continued-1', 'completed', 'answer after restart');
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer after restart');
});

it.each(['live', 'reopened', 'reconnect'] as const)(
  'observes the accepted remote Session reply across %s', async mode => {
    const world = await createWorkflow({ local: false, hasPool: true, durable: true, observeRemotePublisher: true });
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const running = world.run(undefined, lifetime.signal);
    const localId = await Promise.race([world.reading, running.then(result => { throw new Error(JSON.stringify(result)); })]);
    expect(localId).toBe(world.sent[0].localId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    if (mode === 'reopened') {
      lifetime.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      await world.createRecovery()('startup');
    }
    if (mode === 'reconnect') {
      world.disconnectPublisher();
      world.restorePublisher();
      world.finishInput(world.sent[0].localId, 'answer from the original turn');
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      expect(world.sent[1].text).toContain('answer from the original turn');
      return;
    }
    world.expirePublisher();
    await vi.waitFor(async () => {
      await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
        lifecycle: 'failed', reason: 'session_host_lost',
        execution: { kind: 'session', localInputId: localId },
      });
    });
    if (mode === 'live') await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'session_host_lost' });
    expect(world.sent).toHaveLength(1);
    expect(world.stopped).toEqual([]);
    if (mode === 'live') {
      const reopened = await reopen();
      const prior = (await reopened.readByLogicalInvocation(first.index.id))!;
      const retryId = randomUUID();
      await reopened.admitReplacement({ kind: 'retry', prior, recordId: retryId });
      world.restorePublisher();
      const retried = world.run(undefined, lifetime.signal);
      await vi.waitFor(async () => {
        await expect((await reopen()).readByLogicalInvocation(retryId)).resolves.toMatchObject({
          execution: { kind: 'session', localInputId: localId },
        });
      });
      world.finishInput(localId, 'answer from the original turn');
      await expect(retried).resolves.toMatchObject({ state: 'succeeded' });
      expect(world.sent[1].text).toContain('answer from the original turn');
      expect(world.sent).toHaveLength(2);
    }
  },
);

async function drainSession(
  world: Awaited<ReturnType<typeof createWorkflow>>,
  localId: string,
  finished = false,
  interruptWorkflow?: () => void,
  withoutDrain = false,
  admissionDrain = createDaemonAdmissionDrain(),
  incompleteCleanup = false,
  endStartingSession?: () => void,
  host?: Readonly<{ staysRunning?: true; beforeEnd?: () => Promise<void> }>,
) {
  const turnId = world.activeTurnId(localId);
  const started = createDeferred<void>();
  const prompt = createDeferred<void>();
  const ended = createDeferred<HostedSessionEnd>();
  const observed = createDeferred<void>();
  const pid = process.pid;
  const key = legacyPidSessionTrackingKey(pid);
  const trackedSessionsByKey = new Map<typeof key, TrackedSession>();
  if (interruptWorkflow) {
    const unsubscribe = admissionDrain.subscribe(() => {
      if (!admissionDrain.isFinalShutdown() && admissionDrain.readDaemonWorkAdmission(true) === 'daemon_shutting_down') {
        interruptWorkflow();
      }
    });
    onTestFinished(unsubscribe);
  }
  const onChildExited = createOnChildExited({
    admissionDrain, trackedSessionsByKey,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
    // Home is the transport boundary. Both owners submit to the real Home decision.
    getApiMachineForSessions: () => ({
      enqueueDaemonTerminalExactTurnEnd: world.publishTurnEnd,
      captureMachineSessionTerminal: async () => ({ v: 1, status: 'already_inactive', sessionId }),
      finalizeMachineSessionTerminal: async () => { throw new Error('Unexpected terminal finalization'); },
    }),
    removeSessionMarkerFn: async () => {},
  });
  const base = createLifecycleParams({ sessionId, policyAgentId: 'codex' });
  vi.mocked(base.session.enqueueSessionTurnMutation).mockImplementation(async mutation => {
    if (mutation.action === 'fail' || mutation.action === 'cancel' || mutation.action === 'complete') {
      await world.publishTurnEnd(mutation);
    }
  });
  vi.mocked(base.session.endSessionAndClose).mockImplementation(async () => world.publishTurnEnd({
    v: 1, action: 'end_session', sessionId, mutationId: 'publisher-close', observedAt: Date.now(),
  }));
  let emit: RuntimeTurnMessageHandler | undefined;
  let sequence = 0;
  const report = (event: Readonly<Record<string, unknown>>) => emit?.(AgentSessionRuntimeEventV1Schema.parse({
    sessionId, turnId, emittedAtMs: Date.now(), sequence: ++sequence, ...event,
  }));
  vi.mocked(base.runtime.subscribeRuntimeEvents).mockImplementation(handler => {
    emit = handler;
    return () => { emit = undefined; };
  });
  vi.mocked(base.runtime.cancelTurn).mockImplementation(async () => {
    report({ kind: 'turn-cancelled', cause: 'providerCancelled' });
    return 'runtime_reports_outcome';
  });

  let commandEnded = false;
  const running = runAddedHostedSession({
    environment: process.env, workingDirectory: process.cwd(),
    end: code => {
      commandEnded = true;
      ended.resolve({ exitCode: code, signal: null, hostLost: false });
      void onChildExited(pid, { reason: 'process-exited', code, signal: null, trackingKey: key })
        .then(observed.resolve, observed.reject);
    },
  }, () => {
    const scope = readHostedSessionScope()!;
    trackedSessionsByKey.set(key, {
      trackingKey: key, pid, startedBy: 'daemon', happySessionId: sessionId, activeTurnId: turnId,
      hostedSession: {
        end: async stop => {
          if (finished) report({ kind: 'turn-complete' });
          requestHostedSessionTermination(scope, { kind: 'signal', signal: 'SIGTERM', ...stop });
          return { status: 'termination_requested' };
        },
        observed: observed.promise,
        observesCommandEnd: () => true,
        readReportedExit: () => undefined,
        hasReportedCommandEnd: () => commandEnded, reportHostMissing: () => {},
        waitForCommandEnd: async () => { await ended.promise; return true; },
      },
    });
    return runSessionLoopLifecycle({
      ...base,
      deps: {
        ...base.deps,
        registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
          ...options, process: new EventEmitter(), exit: () => {}, sessionExitReport: null,
        }),
        runPermissionModePromptLoopFn: async () => {
          report({ kind: 'turn-start', startedBy: 'host' });
          started.resolve();
          await prompt.promise;
        },
      },
    });
  });
  onTestFinished(async () => { prompt.resolve(); await running; });
  await started.promise;
  if (withoutDrain) {
    await trackedSessionsByKey.get(key)!.hostedSession!.end({ hostStopping: true });
    await observed.promise;
    return;
  }

  const startingSessionId = 'starting-session';
  if (endStartingSession) {
    const startingPid = pid + 1;
    const startingKey = legacyPidSessionTrackingKey(startingPid);
    trackedSessionsByKey.set(startingKey, {
      trackingKey: startingKey, pid: startingPid, startedBy: 'daemon', happySessionId: startingSessionId,
      cancelStartupLaunchBeforeAck: async () => {
        trackedSessionsByKey.delete(startingKey);
        endStartingSession();
        return { status: 'stopped' };
      },
    });
  }
  const stopSession = createStopSession({
    trackedSessionsByKey, readHostAttachmentState: async () => ({ status: 'absent' }),
    waitForTrackedRunnersExit: async () => { throw new Error('Expected the hosted command to settle its own exit'); },
  });
  let stopsSessions = true;
  const app = createDaemonControlApp({
    admissionDrain, getChildren: () => [...trackedSessionsByKey.values()], machineId: workspace.machineId,
    stopSession: async (id, intent, _signal, stop) => {
      if (host?.staysRunning) return { status: 'incomplete', reason: 'explicit_stop_failed' };
      await host?.beforeEnd?.();
      const result = await stopSession(id, { ...stop, stopIntent: intent });
      return incompleteCleanup ? { status: 'incomplete', reason: 'explicit_stop_failed' } : result;
    },
    spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
    requestShutdown: () => {
      if (stopsSessions && incompleteCleanup) throw new Error('Incomplete cleanup must leave the daemon running');
      if (!stopsSessions) admissionDrain.beginShutdown();
    }, onHappySessionWebhook: () => {}, controlToken: 'test-token',
  });
  onTestFinished(() => app.close());
  const response = await app.inject({
    method: 'POST', url: '/stop', headers: { 'x-happier-daemon-token': 'test-token' },
    payload: { stopSessions: true },
  });
  expect(response.json()).toEqual(incompleteCleanup
    ? { status: 'session_cleanup_incomplete', sessionResults: [{ sessionId, result: { status: 'incomplete', reason: 'explicit_stop_failed' } }] }
    : { status: 'stopping', sessionResults: [{ sessionId, result: { status: 'stopped' } },
      ...(endStartingSession ? [{ sessionId: startingSessionId, result: { status: 'stopped' } }] : [])] });
  if (!host?.staysRunning) await observed.promise;
  return async () => {
    stopsSessions = false;
    const stopped = await app.inject({
      method: 'POST', url: '/stop', headers: { 'x-happier-daemon-token': 'test-token' },
      payload: { stopSessions: false },
    });
    expect(stopped.json()).toEqual({ status: 'stopping' });
    expect(admissionDrain.isFinalShutdown()).toBe(true);
  };
}

it.each(['publisher survives', 'publisher is lost before exit is published'] as const)(
  'reopens an input after incomplete Stop when its %s', async publisher => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, probePolicy: 'single' });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, lifetime.signal, undefined, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const localId = await world.reading;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  const stopWithoutSessions = await drainSession(world, localId, false, undefined, false, drain, true, undefined, {
    staysRunning: true,
  });
  expect(stopWithoutSessions).toBeDefined();
  expect(drain.isQuiescing()).toBe(false);
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  await expect((await reopen()).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'running', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON,
  });

  if (publisher === 'publisher survives') {
    const observed = world.nextAcceptedObservation();
    const reclaimed = world.run(undefined, drain.shutdownSignal, undefined, 1, { drain }).catch((error: unknown) => error);
    onTestFinished(async () => { drain.beginShutdown(); await reclaimed; });
    expect(await Promise.race([observed, reclaimed])).toBe(localId);
    await stopWithoutSessions!();
    await expect(reclaimed).resolves.toMatchObject({ message: 'runtime_interrupted' });
    await expect((await reopen(1)).readByLogicalInvocation(recordId)).resolves.toMatchObject({ lifecycle: 'running' });
  } else {
    world.expirePublisher();
    await stopWithoutSessions!();
  }

  expect(world.terminalAdmissions).toEqual([]);
  world.restart();
  const attempt = publisher === 'publisher survives' ? 2 : 1;
  const observed = world.nextAcceptedObservation();
  const restarted = world.run(undefined, lifetime.signal, undefined, attempt, { drain: createDaemonAdmissionDrain() });
  onTestFinished(async () => { lifetime.abort(); await restarted.catch(() => {}); });
  if (publisher === 'publisher survives') {
    expect(await Promise.race([observed, restarted])).toBe(localId);
    const row = await (await reopen(attempt)).readByLogicalInvocation(recordId);
    expect(row?.lifecycle).toBe('running');
    expect(row?.reason).toBeUndefined();
    world.finishInput(localId, 'Answer from the original turn');
    await expect(restarted).resolves.toMatchObject({ state: 'succeeded' });
  } else {
    await expect(restarted).resolves.toMatchObject({ state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
    await expect((await reopen(attempt)).readByLogicalInvocation(recordId)).resolves.toMatchObject({ lifecycle: 'needs_attention' });
  }
  expect(world.sent.map(input => input.localId)).toEqual([localId]);
});

it('runs authored failure steps when the Agent failed before its Session ended', async () => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, probePolicy: 'handler' });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const { home, reopen } = world.persisted!;
  const running = world.run(undefined, lifetime.signal, undefined, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const localId = await world.reading;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  await drainSession(world, localId, false, undefined, false, drain, false, undefined, {
    beforeEnd: async () => world.publishTurnEnd({
      v: 1, sessionId, turnId: world.activeTurnId(localId), mutationId: 'native-failure', observedAt: 1234,
      action: 'fail', issue: { v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
        code: 'provider_error', occurredAt: 1234 },
    }),
  });
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  expect(world.terminalAdmissions).toEqual(['failed']);
  await expect((await reopen()).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'running', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON,
  });

  world.restart();
  await expect(world.run(undefined, lifetime.signal, undefined, 1, { drain: createDaemonAdmissionDrain() }))
    .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
  const reclaimed = await reopen(1);
  await expect(reclaimed.readByLogicalInvocation(recordId)).resolves.toMatchObject({ lifecycle: 'failed', reason: 'provider_error' });
  await expect(reclaimed.listByLifecycle({ runId, lifecycles: ['completed'] })).resolves.toEqual(
    expect.arrayContaining([expect.objectContaining({ path: expect.objectContaining({ blockId: 'handler' }) })]),
  );
  expect(world.sent).toHaveLength(3);
  expect(world.sent.filter(input => input.localId === localId)).toHaveLength(1);
});

it.each(['restart', 'cancel during Stop'] as const)(
  'settles a detached Workflow after daemon Stop: %s', async mode => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const { home, reopen } = world.persisted!;
  const factIssued = Promise.withResolvers<void>();
  const letFactArrive = Promise.withResolvers<void>();
  const factReceived = Promise.withResolvers<unknown>();
  const releaseReply = Promise.withResolvers<void>();
  let factRevision: string | undefined;
  const running = world.run(undefined, lifetime.signal, undefined, 0, {
    drain, writeToHome: { execute: async (operation, options) => {
      options?.onTransportIssued?.();
      if (operation.operation !== 'invocations.fact' || !drain.ownsPreparedWorkflowStop(String(operation.invocationId), 0)) {
        return await home.execute(operation, options);
      }
      factRevision = String(operation.expectedContentRevision);
      factIssued.resolve();
      await letFactArrive.promise;
      try {
        const response = await home.execute(operation, options);
        factReceived.resolve(response);
        await releaseReply.promise;
        return response;
      } catch (error) {
        factReceived.resolve(error);
        throw error;
      }
    } },
  }).catch((error: unknown) => error);
  onTestFinished(async () => {
    lifetime.abort();
    letFactArrive.resolve();
    releaseReply.resolve();
    await running;
  });
  const localId = await world.reading;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  const storedRow = () => home.rows().find(row => row.index.id === recordId)!.index;
  const revision = storedRow().contentRevision;
  await drainSession(world, localId, false, undefined, false, drain);
  expect(world.terminalAdmissions).toEqual(['failed']);
  expect(await running).toMatchObject({ message: 'runtime_interrupted' });
  await factIssued.promise;
  expect(factRevision).toEqual(revision);
  await world.createRecovery(drain)('control');
  expect(storedRow().contentRevision).toEqual(revision);

  if (mode === 'cancel during Stop') home.requestControl('cancel_requested');
  letFactArrive.resolve();
  const received = await factReceived.promise;
  expect(storedRow().contentRevision).toEqual(String(BigInt(revision) + 1n));
  releaseReply.resolve();
  await drain.joinWorkflowStopFacts(lifetime.signal);
  world.restart();
  if (mode === 'cancel during Stop') {
    expect(received).toMatchObject({ message: 'currentness_conflict' });
    expect(storedRow().lifecycle).toBe('cancel_requested');
    await world.createRecovery()('control');
    await vi.waitFor(() => expect(home.run().state).toBe('cancelled'));
    expect(world.sent.map(input => input.localId)).toEqual([localId]);
    return;
  }
  expect(received).toMatchObject({ lifecycle: 'running' });
  await expect((await reopen()).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'running', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON, execution: { kind: 'session', localInputId: localId },
  });
  await world.createRecovery()('startup');
  await expect(world.run(undefined, lifetime.signal, undefined, 1, {
    drain: createDaemonAdmissionDrain(),
  })).resolves.toMatchObject({ state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
  expect(world.sent.map(input => input.localId)).toEqual([localId]);
  await expect((await reopen(1)).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'needs_attention', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON, execution: { kind: 'session', localInputId: localId },
  });
});

it('refuses a deferred Stop fact after incomplete cleanup and a new claim', async () => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const { home, reopen } = world.persisted!;
  const factIssued = Promise.withResolvers<void>();
  const letFactArrive = Promise.withResolvers<void>();
  const refused = Promise.withResolvers<unknown>();
  const running = world.run(undefined, lifetime.signal, undefined, 0, {
    drain, writeToHome: { execute: async (operation, options) => {
      options?.onTransportIssued?.();
      if (operation.operation !== 'invocations.fact' || !drain.ownsPreparedWorkflowStop(String(operation.invocationId), 0)) {
        return await home.execute(operation, options);
      }
      factIssued.resolve();
      await letFactArrive.promise;
      return await home.execute(operation, options).catch(error => {
        refused.resolve(error);
        throw error;
      });
    } },
  }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); letFactArrive.resolve(); await running; });
  const localId = await world.reading;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  await drainSession(world, localId, false, undefined, false, drain, true);
  expect(drain.isQuiescing()).toBe(false);
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await factIssued.promise;

  await expect(world.run(undefined, lifetime.signal, undefined, 1, { drain }))
    .resolves.toMatchObject({ state: 'interrupted', reason: 'session_host_lost' });
  const revised = home.rows().find(row => row.index.id === recordId)!.index.contentRevision;
  letFactArrive.resolve();
  await expect(refused.promise).resolves.toMatchObject({ message: 'currentness_conflict' });
  expect(home.rows().find(row => row.index.id === recordId)!.index.contentRevision).toEqual(revised);
  await expect((await reopen(1)).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'failed', reason: 'session_host_lost',
  });
  expect(world.sent.map(input => input.localId)).toEqual([localId]);
});

const probeScheduleCause = AutomationRunAdmissionCauseSchema.parse({
  kind: 'trigger', triggerKind: 'schedule', triggerId: 'trigger-1',
  triggerRevision: 1, occurrenceKey: 'A'.repeat(43),
  occurredAt: 1, evidence: { scheduledFor: 1 },
});

const reclaimProbeCases = (['direct', 'manual', 'scheduled'] as const).flatMap(cause => [
  { cause, stop: 'today', policy: 'default' },
  { cause, stop: 'today', policy: 'continue' },
  { cause, stop: 'today', policy: 'handler' },
  { cause, stop: 'today', policy: 'parallel' },
  { cause, stop: 'drain-abort', policy: 'default' },
  { cause, stop: 'crash-stored', policy: 'default' },
  { cause, stop: 'drain-abort', policy: 'continue' },
  { cause, stop: 'drain-abort', policy: 'handler' },
  { cause, stop: 'drain-abort', policy: 'parallel' },
] as const);

it.each(reclaimProbeCases)('measures retained host loss on coordinator reopening ($cause, $stop, $policy)', async ({ cause, stop, policy }) => {
  const automationCause = cause === 'scheduled' ? probeScheduleCause
    : cause === 'manual' ? { kind: 'manual' as const, invokedAt: 1 } : undefined;
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, probePolicy: policy });
  const lifetime = new AbortController();
  const running = world.run(undefined, lifetime.signal, automationCause).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const localId = await Promise.race([world.reading, running.then(result => { throw new Error(JSON.stringify(result)); })]);
  const { home, reopen } = world.persisted!;
  const current = await reopen();
  const candidates = await Promise.all(home.rows().filter(row => row.index.lifecycle === 'running'
    && row.index.parentRecordId !== null).map(row => current.readByLogicalInvocation(row.index.id)));
  const recordId = candidates.find(row => row?.execution?.kind === 'session'
    && row.execution.localInputId === localId)?.recordId;
  if (!recordId) throw new Error('Expected the accepted Session invocation');

  if (stop === 'crash-stored') {
    lifetime.abort();
    await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  }
  await drainSession(world, localId, false, stop === 'drain-abort' ? () => lifetime.abort() : undefined, stop === 'crash-stored');
  const result = await running as { state?: string; reason?: string; message?: string };
  const before = await (await reopen()).readByLogicalInvocation(recordId);
  expect(before?.execution).toMatchObject({ kind: 'session', localInputId: localId });
  expect(before?.execution).not.toHaveProperty('machineId');
  expect(before?.lifecycle).toBe(stop === 'today' ? 'failed' : 'running');
  expect(world.terminalAdmissions).toEqual(['failed']);

  world.restart();
  const restarted = await world.run(undefined, AbortSignal.timeout(3_000), automationCause, 1)
    .catch((error: unknown) => ({ error: String(error) }));
  const after = await (await reopen(1)).readByLogicalInvocation(recordId);
  const oldInputSends = world.sent.filter(input => input.localId === localId).length;
  console.log('KILL_SESSIONS_RECLAIM', JSON.stringify({ cause, stop, policy, live: result.state ?? result.message,
    before: before?.lifecycle, reopened: restarted, after: after?.lifecycle, reason: after?.reason, executionKeys: Object.keys(before?.execution ?? {}),
    oldInputSends, totalSends: world.sent.length }));
  expect(oldInputSends).toBe(1);
  expect(after).toMatchObject({ lifecycle: 'failed', reason: 'session_host_lost' });
  if (policy === 'continue' || policy === 'handler') {
    expect(restarted).toMatchObject({ state: 'succeeded', completedWithFailures: true });
    expect(world.sent).toHaveLength(policy === 'continue' ? 2 : 3);
  } else {
    expect(restarted).toMatchObject({
      state: cause === 'scheduled' ? 'failed' : 'interrupted', reason: 'session_host_lost',
    });
  }
});

it.each((['manual', 'scheduled'] as const).flatMap(cause =>
  (['continue', 'handler', 'parallel'] as const).map(policy => ({ cause, policy })),
))('holds a stopped $cause step before the $policy policy runs again', async ({ cause, policy }) => {
  const automationCause = cause === 'scheduled' ? probeScheduleCause : { kind: 'manual' as const, invokedAt: 1 };
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, probePolicy: policy });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const running = world.run(undefined, lifetime.signal, automationCause, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const localId = await Promise.race([world.reading, running.then(result => { throw new Error(JSON.stringify(result)); })]);
  await drainSession(world, localId, false, undefined, false, drain);
  expect(await running).toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  const sendsBeforeRestart = [...world.sent];
  world.restart();
  await expect(world.run(undefined, lifetime.signal, automationCause, 1, {
    drain: createDaemonAdmissionDrain(),
  })).resolves.toMatchObject({ state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
  expect(world.sent).toEqual(sendsBeforeRestart);
  expect(world.sent.filter(input => input.localId === localId)).toHaveLength(1);
});

it('leaves the running and just-starting parallel steps open after bulk Stop', async () => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, probePolicy: 'parallel' });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const starting = Promise.withResolvers<void>();
  const startupReply = Promise.withResolvers<never>();
  const running = world.run(undefined, lifetime.signal, probeScheduleCause, 0, {
    drain,
    waitForStartingSession: async () => {
      starting.resolve();
      return await startupReply.promise;
    },
  }).catch((error: unknown) => error);
  onTestFinished(async () => {
    lifetime.abort();
    startupReply.reject(new Error('The starting Session is closed'));
    await running;
  });
  const localId = await world.reading;
  await starting.promise;
  const { home, reopen } = world.persisted!;
  const readSteps = async () => {
    const store = await reopen();
    const rows = await Promise.all(home.rows().map(row => store.readByLogicalInvocation(row.index.id)));
    return rows.filter(row => row?.blockKind === 'step');
  };
  const open = await readSteps();
  expect(open).toHaveLength(2);
  expect(open.filter(row => row?.execution?.kind === 'session')).toHaveLength(1);
  let launchEnded = false;
  await drainSession(world, localId, false, undefined, false, drain, false, () => {
    launchEnded = true;
    startupReply.reject(new Error('The launch ended before its readiness reply'));
  });
  expect(launchEnded).toBe(true);
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  const stopped = await readSteps();
  expect(stopped.map(row => row?.lifecycle)).toEqual(open.map(row => row?.lifecycle));
  expect(stopped.find(row => row?.execution?.kind === 'session')?.reason).toBe(WORKFLOW_STEP_STOPPED_WITH_DAEMON);
  expect(stopped.find(row => row?.execution === undefined)?.reason).toBeUndefined();
  world.restart();
  await expect(world.run(undefined, lifetime.signal, probeScheduleCause, 1, { drain: createDaemonAdmissionDrain() }))
    .resolves.toMatchObject({ state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
  expect(world.sent.map(input => input.localId)).toEqual([localId]);
});

it('keeps the answer finished during the daemon drain and does not resend after restart', async () => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const running = world.run(undefined, lifetime.signal, undefined, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const localId = await world.reading;
  await drainSession(world, localId, true, undefined, false, drain);
  expect(world.terminalAdmissions).toEqual(['completed']);
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  world.restart();
  await world.createRecovery()('startup');
  await expect(world.run(undefined, lifetime.signal, undefined, 1, {
    drain: createDaemonAdmissionDrain(),
  })).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent.filter(input => input.localId === localId)).toHaveLength(1);
});

it('retires the daemon Stop fact when Try again sends a new turn and that Session host is lost', async () => {
  const world = await createWorkflow({ durable: true, observeRemotePublisher: true, failFirst: false, heldPublisherInputs: 2 });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const running = world.run(undefined, lifetime.signal, probeScheduleCause, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; });
  const original = await world.reading;
  const { home, reopen, accountEncryption } = world.persisted!;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  await drainSession(world, original, false, undefined, false, drain);
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  world.restart();
  await expect(world.run(undefined, lifetime.signal, probeScheduleCause, 1, { drain: createDaemonAdmissionDrain() }))
    .resolves.toMatchObject({ state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
  expect(world.sent.map(input => input.localId)).toEqual([original]);
  await home.execute({ operation: 'transition', runId, parentAttempt: 1,
    expectedRevision: home.run().revision, state: 'interrupted', checkpointEnvelope: home.checkpointEnvelope()! });

  const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: home,
    definitions: { get: async () => { throw new Error('Try again must use the accepted definition'); } },
    resolveEncryption: async () => accountEncryption,
    observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }) });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' } as const;
  const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context,
  }));
  const retry = detail.invocation.recoveryAvailability?.retry;
  if (retry?.kind !== 'available') throw new Error('Expected Try again on the stopped step');
  const accepted = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
    runId, expectedRevision: home.run().revision, invocation: { recordId }, causalInvocationIds: retry.causalInvocationIds,
    conversation: 'same_conversation', input: { kind: 'original' },
    acknowledgeUncertainPriorEffects: true,
  } }));
  expect(accepted.disposition).toBe('accepted');
  await home.execute({ operation: 'transition', runId, parentAttempt: 2,
    expectedRevision: home.run().revision, state: 'running', checkpointEnvelope: home.checkpointEnvelope()! });
  world.restart();
  world.restorePublisher();
  const retrying = world.run(undefined, lifetime.signal, probeScheduleCause, 2, { drain: createDaemonAdmissionDrain() });
  onTestFinished(async () => { lifetime.abort(); await retrying.catch(() => {}); });
  await Promise.race([vi.waitFor(() => expect(world.sent).toHaveLength(2)),
    retrying.then(result => { throw new Error(JSON.stringify(result)); })]);
  const retriedInput = world.sent[1]!.localId;
  expect(retriedInput).not.toBe(original);
  await drainSession(world, retriedInput, false, undefined, true);
  await expect(retrying).resolves.toMatchObject({ state: 'failed', reason: 'session_host_lost' });
  await expect((await reopen(2)).readByLogicalInvocation(accepted.invocation.id)).resolves.toMatchObject({
    lifecycle: 'failed', reason: 'session_host_lost',
  });
  expect(world.sent.map(input => input.localId)).toEqual([original, retriedInput]);
});

it('leaves a step running on another computer unmarked during local bulk Stop', async () => {
  const world = await createWorkflow({ durable: true, local: false, observeRemotePublisher: true, failFirst: false });
  const lifetime = new AbortController();
  const drain = createDaemonAdmissionDrain();
  const app = createDaemonControlApp({
    admissionDrain: drain, getChildren: () => [], machineId: workspace.machineId,
    stopSession: async () => { throw new Error('Remote Session must not be stopped locally'); },
    spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
    requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'test-token',
  });
  const running = world.run(undefined, lifetime.signal, probeScheduleCause, 0, { drain }).catch((error: unknown) => error);
  onTestFinished(async () => { lifetime.abort(); await running; await app.close(); });
  const localId = await world.reading;
  const { home, reopen } = world.persisted!;
  const recordId = home.rows().find(row => row.index.parentRecordId === rootRecordId)!.index.id;
  const revision = home.rows().find(row => row.index.id === recordId)!.index.contentRevision;
  const response = await app.inject({
    method: 'POST', url: '/stop', headers: { 'x-happier-daemon-token': 'test-token' },
    payload: { stopSessions: true },
  });
  expect(response.json()).toEqual({ status: 'stopping', sessionResults: [] });
  await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
  await drain.joinWorkflowStopFacts(lifetime.signal);
  expect(home.rows().find(row => row.index.id === recordId)!.index.contentRevision).toEqual(revision);

  world.restart();
  world.expirePublisher();
  await expect(world.run(undefined, lifetime.signal, probeScheduleCause, 1, {
    drain: createDaemonAdmissionDrain(),
  })).resolves.toMatchObject({ state: 'failed', reason: 'session_host_lost' });
  await expect((await reopen(1)).readByLogicalInvocation(recordId)).resolves.toMatchObject({
    lifecycle: 'failed', reason: 'session_host_lost',
  });
  expect(world.sent.map(input => input.localId)).toEqual([localId]);
});

it.each(['Home loses the publisher', 'daemon Stop ends the Session'] as const)(
  'settles an Agent waiting for its accepted child Session input when %s', async exit => {
  const leadSessionId = 'c' + 'b'.repeat(24);
  const localId = 'agent-child-reply';
  const world = await createWorkflow({ local: false, hasPool: true, observeRemotePublisher: true, leadSessionId });
  const replyOperations: string[] = [];
  const executor = createActionExecutor(createCliActionDeps({
    credentials: world.credentials, token: world.credentials.token, sessionId: leadSessionId, mode: 'plain', ctx: null,
    getCurrentTurnWorkDepth: () => 0,
    machineAdmissionTransport: async request => {
      expect(request).toMatchObject({ targetMachineId: 'other-machine', sessionId });
      world.addInput(request.localId, 'in_progress');
      world.sent.push({ localId: request.localId, text: 'Question for my child' });
      return { status: 'accepted', localId: request.localId };
    },
    sessionMessageReplyPublisher: {
      sessionId: leadSessionId,
      async mutateSessionMessageReply({ operation }) {
        replyOperations.push(operation.kind);
        return { v: 1, ok: true, progress: { v: 1, mode: 'wait', disposition: 'released', acceptedTurnId: 'turn-1' } };
      },
      async publishSessionMessageReply() { throw new Error('The caller only releases the observation'); },
    },
  }));
  const result = executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1,
    { sessionId, message: 'Question for my child', reply: 'wait', localId, timeoutSeconds: 1 }, {
      surface: 'agent', authority: 'account_automation', defaultSessionId: leadSessionId, bypassApprovals: true,
      actionCaller: { kind: 'session', sessionId: leadSessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: leadSessionId, sourceTurnId: 'lead-turn', via: 'action' },
    });
  const observed = await Promise.race([world.reading, result]);
  expect(observed).toBe(localId);
  if (exit === 'daemon Stop ends the Session') await drainSession(world, localId);
  else world.expirePublisher();
  await expect(result).resolves.toMatchObject({ ok: true, result: {
    status: 'failed', localId, runtimeIssueV1: { code: 'session_host_lost' },
  } });
  expect(replyOperations).toEqual(['release']);
  expect(world.sent).toHaveLength(1);
});

it('does not ask about a successful Session input', async () => {
  const world = await createWorkflow({ failFirst: false });
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.questions).toEqual([]);
});

it.each(['running', 'waiting'] as const)('publishes the continued answer after indexed startup recovery was %s', async phase => {
  const world = await createWorkflow({ durable: true });
  const interruption = new AbortController();
  const running = world.run(phase === 'running' ? id => world.admitContinuation(id, 'continued-1', 'in_progress')
    : undefined, interruption.signal);
  await Promise.race([phase === 'running' ? world.reading : world.waitingForReport, running]);
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  const admitPending = phase === 'waiting' ? await world.reserveContinuation(world.sent[0].localId, 'continued-1') : undefined;
  world.restart();
  const { home, reopen } = world.persisted!;
  const recover = world.createRecovery();
  await recover('startup');
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  expect(first.index.lifecycle).toBe('running');
  expect(home.run().attentionRequired).toBe(false);
  if (admitPending) {
    expect(await world.waitingForReport).toBe(sessionId);
    await admitPending('completed', 'answer recovered at startup');
  } else {
    expect(await world.reading).toBe('continued-1');
    world.finishInput('continued-1', 'answer recovered at startup');
  }
  await vi.waitFor(() => expect(home.rowById(first.index.id)?.index.lifecycle).toBe('completed'));
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled).toMatchObject({ result: 'answer recovered at startup', usage: { inputTokens: 7, outputTokens: 4 },
    execution: { kind: 'session', localInputId: world.sent[0].localId } });
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1].text).toContain('answer recovered at startup');
});

it('rejoins a held pool question after scheduler shutdown and passes the later answer on', async () => {
  const world = await createWorkflow({ durable: true, encrypted: true });
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  });
  const attempt = await Promise.race([waiting.promise, running]);
  if (typeof attempt !== 'string') throw new Error('Expected the waiting recovery attempt');
  await Promise.race([world.waitingForReport, running]);
  world.restart();
  await expect(running).rejects.toThrow('runtime_interrupted');
  const { home, reopen } = world.persisted!;
  const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
  await world.createRecovery()('startup');
  await vi.waitFor(async () => {
    await expect((await reopen()).readByLogicalInvocation(first.index.id)).resolves.toMatchObject({
      lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
    });
  });
  expect(home.run().attentionRequired).toBe(false);
  const admit = await world.reserveContinuation(world.sent[0].localId, 'after-reset', attempt);
  await admit('completed', 'answer after encrypted recovery');
  await vi.waitFor(() => expect(home.rowById(first.index.id)?.index.lifecycle).toBe('completed'));
  const settled = await (await reopen()).readByLogicalInvocation(first.index.id);
  expect(settled).toMatchObject({ result: 'answer after encrypted recovery' });
  expect(settled?.reason).toBeUndefined();
  await expect(world.run()).resolves.toMatchObject({ state: 'succeeded' });
  expect(world.sent[1].text).toContain('answer after encrypted recovery');
});

it('stops the input still running immediately after indexed startup recovery', async () => {
  const world = await createWorkflow({ durable: true });
  const interruption = new AbortController();
  const running = world.run(id => world.admitContinuation(id, 'continued-1', 'in_progress'), interruption.signal);
  await Promise.race([world.reading, running]);
  interruption.abort();
  await expect(running).rejects.toThrow('runtime_interrupted');
  world.restart();
  const { home } = world.persisted!;
  const recover = world.createRecovery();
  await recover('startup');
  home.requestControl('cancel_requested');
  await recover('control');
  await vi.waitFor(() => expect(world.stopped).toEqual(['continued-1']));
  await vi.waitFor(() => expect(home.run().state).toBe('cancelled'));
  expect(world.sent).toHaveLength(1);
});


it.each([
  ['running', true], ['restarted', true], ['running', false], ['restarted', false],
] as const)('ends a %s Workflow wait at its authored deadline (Home summary available: %s)', async (phase, summaryAvailable) => {
  const world = await createWorkflow({ durable: true, timeoutMs: 900 });
  const control = new AbortController();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  }, control.signal);
  try {
    expect(await Promise.race([waiting.promise, running])).toBe(attemptId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    expect(await readStep()).toMatchObject({ lifecycle: 'running', reason: 'usage_limit_recovery_waiting',
      observationDeadline: { kind: 'at' } });
    if (phase === 'restarted') {
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup');
    }
    world.setSessionSummaryAvailable(summaryAvailable);
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({
      lifecycle: 'failed', reason: 'workflow_step_timeout',
    }), { timeout: 1_900 });
    if (phase === 'running') await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    const firstInput = world.sent[0].localId;
    expect(await world.readRecovery(firstInput)).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
    expect(await world.recordContinuation(attemptId!, 'after-timeout')).toBe(false);
    world.setSessionSummaryAvailable(true);
    await world.createRecovery()('control');
    expect(await readStep()).toMatchObject({ lifecycle: 'failed', reason: 'workflow_step_timeout' });
    expect(world.sent).toHaveLength(1);
  } finally {
    control.abort();
    await Promise.allSettled([running]);
  }
});

describe('a guest Workflow step on a restricted computer', () => {
  let home: LightSqliteHarness | undefined;
  beforeAll(async () => {
    home = await createLightSqliteHarness({
      tempDirPrefix: 'workflow-signed-home-',
      initAuth: true,
      initEncrypt: true,
      env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
    });
  }, 120_000);
  afterAll(async () => await home?.close());

  it.each([
    ['plain', 'running'], ['plain', 'restarted'], ['e2ee', 'running'], ['e2ee', 'restarted'],
    ['plain', 'stop during second wait'], ['e2ee', 'stop during second wait'], ['plain', 'native reader'], ['plain', 'quota probe'], ['e2ee', 'quota probe'],
    ['plain', 'native reader after second wait'],
    ['e2ee', 'stop queued later input'], ['e2ee', 'stop accepted later input'], ['e2ee', 'stop uncertain later input'],
    ['e2ee', 'stop before input is stored'], ['e2ee', 'stop before input is stored on a signed-in computer'],
    ['e2ee', 'stop with the first input waiting'],
    ['plain', 'refused before acceptance'], ['e2ee', 'refused before acceptance'],
    ['plain', 'renewed sign-in'], ['e2ee', 'renewed sign-in'],
    ['plain', 'reply before report'], ['e2ee', 'reply before report'],
    ['plain', 'unreadable input receipt'],
    ['plain', 'person stops the turn'], ['e2ee', 'person stops the turn'],
    ['plain', 'Stop, restart, and Try again'],
    ['plain', 'successor answers the undispatched input with default policy'],
    ['plain', 'successor answers the undispatched input with continue policy'],
    ['plain', 'delete the undispatched input while waiting for a successor'],
    ['plain', 'refuse the undispatched input before the successor starts'],
    ['plain', 'person stops the Session while the undispatched input waits for a successor'],
    ['plain', 'successor answers after a direct sign-in restart block'],
    ['plain', 'retire a refused Workflow step'],
    ['plain', 'retire a queued Workflow step on Stop'],
    ['plain', 'keep an accepted Workflow step'],
    ['plain', 'the computer is lost'], ['plain', 'agent withdraws its question'],
    ['plain', 'person stops a question wait'], ['plain', 'Agent stops a question wait'],
  ] as const)('follows single-account %s resets using the held Session start (%s)', async (mode, phase) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'workflow-signed-daemon-'));
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    reloadConfiguration();
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(homeDir, { recursive: true, force: true });
    });
    const origin = 'http://workflow-home.test';
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const requests: { method: string; url: string; status: number; signed: boolean }[] = [];
    app.addHook('onResponse', async (request, reply) => {
      requests.push({ method: request.method, url: request.url.split('?')[0], status: reply.statusCode,
        signed: Boolean(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) });
    });
    registerSessionListingRoutes(app);
    registerSessionSecretGrantRoutes(app);
    registerSessionMessageRoutes(app);
    registerSessionTurnMutationRoute(app);
    sessionPendingRoutes(app);
    const detachHttp = installAxiosFastifyAdapter({ app, origin, restoreSignedRequests: true });
    onTestFinished(async () => {
      detachHttp();
      await app.close();
    });
    await runWithServerHttpBaseUrl(origin, async () => {
      const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
      const guest = await db.account.create({ data: { encryptionMode: mode,
        ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}),
      } });
      const machineId = randomUUID();
      const homeId = await getOrCreateServerIdentityId();
      const installation = await readOrCreateInstallationIdentity();
      const { installationId } = installation;
      const installationXWingPk = await readInstallationXWingPublicKey(installation);
      if (!installationXWingPk) throw new Error('Expected the actual installation encryption key');
      const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal', method: 'approval' } });
      await db.machine.create({ data: {
        id: machineId, accountId: owner.id, active: true, lastActiveAt: new Date(), accessClass: 'restricted',
        metadata: encodePlainMachineStoredContent({ host: 'workflow-home', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/workspace', happyHomeDir: '/workspace/.happier' }),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        installationId, installationPublicKey: Buffer.from(installation.publicKey, 'base64url'), installationMlDsa65PublicKey: Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url'),
        installationXWingPublicKey: Buffer.from(installationXWingPk, 'base64url'), signInId: signIn.id,
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
          requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2] },
          sessionMessageReply: { protocolVersions: [1] },
        },
      } });
      await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        machineId, actorAccountId: owner.id, principal: { kind: 'account', accountId: guest.id }, level: 'view',
      }));
      const token = await auth.createToken(owner.id, { restrictedMachine: { v: 1, homeId, machineId, installationId } },
        { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
      const signedInComputer = phase === 'stop before input is stored on a signed-in computer';
      const firstInputWaiting = phase === 'stop with the first input waiting';
      const stopBeforeInput = signedInComputer || firstInputWaiting || phase === 'stop before input is stored';
      const runToken = signedInComputer
        ? await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })
        : token;
      const workflow = { purpose: 'invocation' as const, runId: randomUUID(), invocationRecordId: randomUUID() };
      const stopLaterInput = phase === 'stop queued later input' || phase === 'stop accepted later input' || phase === 'stop uncertain later input';
      const restartsAfterSecondWait = phase === 'native reader after second wait';
      const usesNativeReader = phase === 'native reader' || restartsAfterSecondWait;
      // The later task uses the Session Start retained from the first task.
      const creationRecordId = stopLaterInput || mode === 'e2ee' && phase === 'quota probe' ? randomUUID() : workflow.invocationRecordId;
      const requestId = `workflow:${workflow.runId}:${creationRecordId}`;
      const runKey = randomBytes(32);
      const sessionId = deriveHeldWorkflowStepSessionId(runKey, requestId);
      const credentials = bindHeldWorkflowRun({ token: runToken, encryption: null }, {
        runId: workflow.runId,
        requesterAccountId: guest.id,
        birth: { runDataKey: encodeBase64(runKey), dataEncryptionKey: 'unused',
          launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
      });
      const target = { kind: 'machine' as const, machineId };
      await db.automationRun.create({ data: {
        id: workflow.runId, accountId: guest.id, originKind: 'direct', causeKind: null, workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: 'sealed', state: 'running', claimedByMachineId: machineId,
        scheduledAt: new Date(), dueAt: new Date(), leaseExpiresAt: new Date(Date.now() + 60_000),
      } });
      const start = ExternalActionExecutionAuthorizationV1Schema.parse(await auth['issueExternalActionExecutionAuthorization']({
        serverIdentityId: homeId, accountId: guest.id, custodianAccountId: owner.id, machineId, installationId,
        accountEncryptionMode: mode, actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
        requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: {} }),
        target, restrictedTarget: true, enrolledWorkflowRunStep: { runId: workflow.runId, creationKey: requestId, pressed: true },
        ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
      }));
      const sessionKey = randomBytes(32);
      const seal = (value: unknown) => encodeBase64(encrypt(sessionKey, 'dataKey', value));
      const body = (value: unknown) => mode === 'e2ee' ? { t: 'encrypted' as const, c: seal(value) } : { t: 'plain' as const, v: value };
      const renewsSignIn = phase === 'renewed sign-in';
      const replyBeforeReport = phase === 'reply before report';
      const usesQuotaProbe = phase === 'quota probe' || renewsSignIn || replyBeforeReport;
      const providerLimitId = 'account-limit';
      const quotaAccount = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: classification.profileId };
      const originalToken = 'fixture-original-token';
      const renewedToken = 'fixture-renewed-token';
      const writeCredential = async (token: string, previous: { credentialRevision: string; configurationRevision: string | null } | null) => {
        const values = { token };
        const written = await mutateQualifiedConnectedServiceCredential({
          accountId: guest.id, ref: quotaAccount, authenticationModeId: 'token',
          ...(previous ? {
            expectedCredentialRevision: previous.credentialRevision,
            expectedConfigurationRevision: previous.configurationRevision,
          } : { expectedCredentialRevision: null }),
          content: mode === 'e2ee' ? { t: 'encrypted', c: seal(values) } : { t: 'plain', v: values },
          metadata: { scopes: [], providerIdentity: { accountId: 'same-vendor-account' } },
        });
        if (written.status !== 'written') throw new Error(`The guest sign-in write returned ${written.status}`);
        return written;
      };
      const originalCredential = renewsSignIn ? await writeCredential(originalToken, null) : null;
      const singleAccount = { ...classification, groupId: null, quotaScope: 'account',
        expectedCredentialRevision: originalCredential?.credentialRevision ?? 'csr_abcdefghijklmnopqrstuv',
      } as const;
      let metadata = createTestMetadata({ machineId, path: '/repo', flavor: 'codex',
        connectedServices: { v: 2, bindingsByServiceId: {
          [singleAccount.serviceId]: { source: 'connected', selection: 'profile', profileId: singleAccount.profileId },
        } },
      });
      await db.session.create({ data: {
        id: sessionId, tag: deriveRestrictedSpawnSessionCreationTagV1(start.binding), accountId: guest.id,
        encryptionMode: mode, metadata: mode === 'e2ee' ? seal(metadata) : JSON.stringify(metadata), active: true,
        runtimeMachineTarget: { homeId, accountId: guest.id, sessionId, machineId, installationId },
      } });
      if (mode === 'e2ee' || usesQuotaProbe) {
        await updateMachineRegistration(current => ({ ...current, accountId: owner.id, machineId, confirmedByServer: true }));
      }
      if (mode === 'e2ee') {
        expect(await signOwnInstallationBinding({ installation, machineId, token, homeServerIdentityId: homeId, recoverySecret })).toBe(true);
        const machineEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({
          dataKey: sessionKey, installation: { homeId, accountId: owner.id, machineId, installationId, installationXWingPk },
          scope: { purpose: 'session', sessionId }, randomBytes,
        });
        if (!machineEnvelope) throw new Error('Expected the Session data key sealed to the Machine installation');
        await db.accessKey.create({ data: { accountId: guest.id, machineId, sessionId, data: 'session-key', machineEnvelope } });
      } else {
        await db.accessKey.create({ data: { accountId: guest.id, machineId, sessionId, data: 'plain-fixture' } });
      }
      const trackingKey = mintSessionTrackingKey();
      const runner = stopBeforeInput
        ? spawnInlineNodeTestProcess("process.send('ready'); setInterval(() => {}, 1000)", { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
        : undefined;
      const runnerExited = runner && once(runner, 'exit');
      if (runner) {
        onTestFinished(async () => {
          if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
          await runnerExited;
        });
        await once(runner, 'message');
      }
      const scopedSessionRequester = {
        attribution: { accountId: guest.id, serverId: homeId, machineId, installationId }, homeServerIdentityId: homeId, start,
        ...(mode === 'e2ee' ? { sessionKeyDigest: digestScopedSessionKey(sessionId, sessionKey) } : {}),
      };
      const readRunnerIdentity = runner?.pid ? await readProcessIdentityByPid(runner.pid) : null;
      if (runner && !readRunnerIdentity) throw new Error('Expected the startup runner identity');
      const runnerIdentity = readRunnerIdentity ? {
        startedBy: 'daemon' as const,
        processStartTimeMs: readRunnerIdentity.processStartTimeMs,
        processCommandHash: hashProcessCommand(readRunnerIdentity.command),
      } : undefined;
      await writeSessionMarker({
        trackingKey, pid: runner?.pid ?? process.pid, happySessionId: sessionId,
        respawn: { version: 1, directory: '/repo', connectedServices: metadata.connectedServices },
        scopedSessionRequester,
        ...runnerIdentity,
      });
      const originalId = deriveWorkflowSessionInputLocalIdV2(workflow);
      const homeSocket = Object.assign(createAuthenticatedFakeSocket({ data: {
        clientType: 'machine-scoped', machineId, [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId,
        authAuthority: 'account_automation',
      } }), { handshake: { auth: { token } } });
      registerSessionPendingEnqueueHandler(owner.id, homeSocket as unknown as Socket, 1, {
        restrictedInstallationOnly: true,
      });
      const clientSocket = createFakeSocket({
        timeout: () => ({ emitWithAck: (event: string, payload: unknown) =>
          new Promise(resolve => { void getSocketHandler(homeSocket, event)(payload, resolve); }) }),
      });
      const machineEnqueues: Pick<Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0], 'request' | 'options'>[] = [];
      const machineAdmissionTransport = (request: Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['request'],
        options?: Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['options']) => {
        machineEnqueues.push({ request, options });
        return enqueueSessionPendingByMachineOnSocket({
          socket: clientSocket as unknown as NonNullable<Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['socket']>,
          machineId, readInstallation: () => installation, request, options,
        });
      };
      const enqueueOriginalInput = () => enqueueWorkflowSessionInput({
        credentials, sessionId, workflow, targetMachineId: machineId, text: stopLaterInput ? 'Do the second job' : 'Do the first job',
        machineAdmissionTransport,
      });
      if (runner && runnerExited) {
        const pid = runner.pid!;
        const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
          childProcess: runner, ...runnerIdentity, scopedSessionRequester };
        const daemonCredentials = { token: signedInComputer
          ? await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })
          : token, encryption: null };
        const daemonSessionMutationCustody = createDaemonSessionMutationCustody({ credentials: daemonCredentials });
        onTestFinished(async () => await daemonSessionMutationCustody.close());
        const startControl = (trackedSessionsByKey: Map<typeof trackingKey, TrackedSession>) => startDaemonSessionControlRuntime({
          machineId, serverId: configuration.activeServerId, serverBaseUrl: origin, externalActionAccountId: owner.id,
          credentials: daemonCredentials, api: {} as never, daemonSessionMutationCustody,
          connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
          getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
          trackedSessionsByKey,
          spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
          getApiMachineForSessions: () => null, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
          connectedServicesRestartRequestedSessions: new Set(),
          startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
          beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {},
          processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
        });
        const control = await startControl(new Map([[trackingKey, tracked]]));
        let runningControl = control;
        onTestFinished(async () => await runningControl.stopControlServer());
        const inputWhere = { sessionId_localId: { sessionId, localId: originalId } };
        if (firstInputWaiting) {
          expect(await enqueueOriginalInput()).toMatchObject({ status: 'accepted', localId: originalId });
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: inputWhere })).toMatchObject({ status: 'queued' });
          expect(await db.sessionMessage.findUnique({ where: inputWhere })).toBeNull();
        }
        writeDaemonState({ pid: process.pid, httpPort: control.controlPort, controlToken: control.controlToken,
          startedAt: Date.now(), startedWithCliVersion: 'test' });
        const stop = vi.spyOn(daemonControl, 'stopDaemonSession');
        onTestFinished(() => { stop.mockRestore(); });

        const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
        const operation = { version: 1, operationId: randomUUID(), revision: 3, actionId, requestId,
          scope: { accountId: guest.id, machineId }, title: 'Create Session', state: 'succeeded', cancellation: 'supported',
          createdAt: 1, startedAt: 1, settledAt: 2, result: { sessionId } } satisfies ActionOperationSnapshotV1;
        const observe = createWorkflowInvocationRecoveryObserver({ credentials, machineId,
          actionExecutor: { execute: async () => { throw new Error('Stop starts nothing'); } },
          nativeActionOperations: { get: async () => ({ kind: 'found', operation }),
            cancel: async () => { throw new Error('The start already ended'); },
            wait: async () => { throw new Error('The start already ended'); } },
        });
        const outcome = await observe({ run: { id: workflow.runId, state: 'cancelled' },
          index: { id: workflow.invocationRecordId, lifecycle: 'admitting' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'first', scope: [] },
            attempt: '0', logicalInvocationRecordId: workflow.invocationRecordId,
            execution: { kind: 'action', actionId, actionRequestId: requestId, localInputId: requestId,
              input: { creationKey: requestId }, output: { operation },
              awaitedOperations: [{ key: 'startup', serverId: homeId, machineId, operationId: operation.operationId }] } },
          terminalParent: true, cancellationRequested: true,
        });
        expect(requests).toContainEqual({ method: 'POST', url: `/v2/sessions/${sessionId}/pending/${encodeURIComponent(originalId)}/discard`,
          status: firstInputWaiting ? 200 : 404, signed: !signedInComputer });
        await expect(stop.mock.results[0]?.value).resolves.toEqual({ status: 'stopped' });
        expect(outcome).toEqual({ kind: 'cancelled', code: 'workflow_startup_session_stopped', execution: { kind: 'session_ready', sessionId } });
        expect(runner.exitCode !== null || runner.signalCode !== null).toBe(true);
        // Home has not published the Session's exit. The local exit receipt still settles the step.
        await expect(db.session.findUnique({ where: { id: sessionId }, select: { active: true } }))
          .resolves.toEqual({ active: true });
        if (firstInputWaiting) {
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: inputWhere })).toMatchObject({
            status: 'discarded', discardedReason: 'session_input_cancelled',
          });
          expect(await db.sessionMessage.findUnique({ where: inputWhere })).toBeNull();
          const kept = await readKeptScopedSession(sessionId);
          expect(kept?.sessionId).toBe(sessionId);
          expect(kept?.personStoppedAt).toBeUndefined();

          const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId }));
          const recoveryHost = { token: daemonCredentials.token, serverId: configuration.activeServerId,
            serverHttpBaseUrl: origin, machineId, spawnSession };
          // Let the Home publish the dead runner's inactive projection, as it
          // can do after the exact exit receipt has settled the Run.
          await db.session.update({ where: { id: sessionId }, data: { active: false } });
          await reopenEndedScopedSession(recoveryHost, sessionId);
          const wakeEvidence = requests.filter(request => request.method === 'GET' && request.status === 200
            && request.url === `/v2/sessions/${sessionId}/pending`);
          expect(wakeEvidence).not.toHaveLength(0);
          expect(spawnSession).not.toHaveBeenCalled();

          await control.stopControlServer();
          runningControl = await startControl(new Map());
          const readsBeforeRestart = requests.length;
          await reopenWaitingScopedSessions(recoveryHost);
          expect(requests.slice(readsBeforeRestart)).toContainEqual({ method: 'GET', url: `/v2/sessions/${sessionId}`,
            status: 200, signed: true });
          expect(spawnSession).not.toHaveBeenCalled();
        }
        return;
      }
      const retiresWorkflowInput = phase === 'retire a refused Workflow step'
        || phase === 'retire a queued Workflow step on Stop' || phase === 'keep an accepted Workflow step';
      const deletedBeforeSuccessor = phase === 'delete the undispatched input while waiting for a successor';
      const refusedBeforeSuccessor = phase === 'refuse the undispatched input before the successor starts';
      const personStopsBeforeSuccessor = phase === 'person stops the Session while the undispatched input waits for a successor';
      const waitsForSignInRestart = phase === 'successor answers after a direct sign-in restart block';
      const stopsBeforeDispatch = deletedBeforeSuccessor || refusedBeforeSuccessor || personStopsBeforeSuccessor || waitsForSignInRestart
        || phase === 'successor answers the undispatched input with default policy'
        || phase === 'successor answers the undispatched input with continue policy';
      if (phase !== 'Stop, restart, and Try again' && !retiresWorkflowInput && !stopsBeforeDispatch) {
        const originalAdmission = await enqueueOriginalInput();
        expect(originalAdmission, JSON.stringify({ originalAdmission, requests })).toMatchObject({ status: 'accepted', localId: originalId });
      }

      const binding = { accountId: guest.id, sessionId, machineId };
      const publisher = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
        binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
      if (publisher.status !== 'registered') throw new Error(`Session publisher registration returned ${publisher.status}`);
      const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
      const provider = { actorUserId: guest.id, sessionId, publisherAuthority };
      const applyTurn = async (turnId: string, update: Record<string, unknown>) => {
        const result = await applySessionTurnMutation({ actorUserId: guest.id, authentication: createPresentUserSessionAccessAuthentication(),
          mutation: { v: 1, sessionId, turnId, mutationId: randomUUID(), observedAt: Date.now(), ...update },
        });
        expect(result, `Could not apply ${update.action}: ${JSON.stringify(result)}`).toMatchObject({ ok: true, didApply: true });
      };
      const accept = async (localId: string, turnId: string,
        begin?: (turnFacts: ReturnType<typeof stampTurnFacts>) => Promise<void>, delivery = provider) => {
        const claim = await materializeNextPendingMessage({ ...delivery, deliveryState: 'provider',
          deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        if (!claim.ok || !claim.didMaterialize || !claim.message.content) throw new Error('The exact Pending input was not delivered');
        expect(claim.message.localId).toBe(localId);
        const content = claim.message.content;
        const payload = openSessionMessageContent(mode === 'plain' ? { content, mode, ctx: null } : {
          content, mode, ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' },
        });
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected the readable Pending input');
        const meta = 'meta' in payload && payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
          ? payload.meta as Record<string, unknown> : undefined;
        const request = readSessionInputRequest(meta, 'stored');
        const inputAdmissionReceipt = claim.message.inputAdmissionReceipt;
        const authority = request && settleSessionInputRequest({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
        const settledMeta = request && authority
          ? projectSettledSessionInputMeta({ meta, request, authority, inputAdmissionReceipt, encryptionMode: mode }) : undefined;
        const finalContent = settledMeta ? body({ ...payload, meta: settledMeta }) : content;
        const turnFacts = stampTurnFacts({ sessionWorkDepth: 0,
          provenance: readSessionMessageProvenance(settledMeta ?? meta, 'stored') ?? undefined });
        const settlement = await settlePendingInputAdmission({ ...delivery, localId, decision: { kind: 'admit', finalContent,
          ...(request?.v === 2 && request.replyIntent ? { validation: { reply: { mode: request.replyIntent.mode, workflow: request.workflow } } } : {}),
        } });
        expect(settlement).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        if (begin) await begin(turnFacts);
        else await applyTurn(turnId, { action: 'begin', startingInputId: localId, ...turnFacts });
        expect(await resolveAcceptedPendingDelivery({ ...delivery, localId, acceptedTurn: { kind: 'newTurn', turnId } }))
          .toMatchObject({ ok: true, didResolve: true });
        const accepted = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
        expect(accepted).toMatchObject({ acceptedTurnId: turnId, acceptedTurnKind: 'newTurn' });
        return { seq: accepted.seq, turnFacts };
      };
      if (stopsBeforeDispatch) {
        const runId = workflow.runId;
        const project = { ...workspace, machineId };
        const first = definition.blocks[0];
        if (first.kind !== 'step') throw new Error('Expected an Agent step');
        const authored: WorkflowDefinitionV1 = { ...definition, blocks: [
          phase === 'successor answers the undispatched input with continue policy'
            ? { ...first, onFailure: { then: 'continue' } } : first,
        ] };
        const target = { runId, definition: authored, inputs: {}, executionTarget: { kind: 'session' }, authorization } as const;
        const { home, reopen } = await createPersistedWorkflow(false, authored, { runId, accountId: guest.id, workspace: project });
        const drain = createDaemonAdmissionDrain();
        const lifetime = new AbortController();
        const observing = Promise.withResolvers<string>();
        const releaseObserver = Promise.withResolvers<void>();
        const rejoined = Promise.withResolvers<void>();
        const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const socket = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
        const client = new ApiSessionClient(guestToken,
          createMockSession({ id: sessionId, encryptionMode: 'plain', encryptionKey: sessionKey }), {
            metadataAuthority: { kind: 'shared_editor' },
            authenticatedAccountId: guest.id,
            durableMutationDeliveryInitiallyActive: false,
            transport: { serverId: configuration.activeServerId, serverUrl: origin,
              createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
          });
        onTestFinished(() => client.close());
        const run = (store: DurableWorkflowCoordinatorStore, signal: AbortSignal, incumbent = false) => {
          const executeStep = createWorkflowSessionStepExecutor({
            credentials,
            prepareConversation: async () => ({ kind: 'workflow_session_conversation',
              existing: { ...project, sessionId, agentTarget } }),
            materializeConversation: async () => ({ sessionId, machineAdmissionTransport }),
            sessionInput: {
              enqueue: enqueueWorkflowSessionInput,
              observe: async request => {
                if (incumbent) {
                  observing.resolve(request.localId);
                  await releaseObserver.promise;
                  return observeWorkflowSessionInputResult({ ...request, snapshotAtMs: Date.now() });
                }
                expect(request).toMatchObject({ followSuccessor: true });
                rejoined.resolve();
                return observeWorkflowSessionInputResult({ ...request, observeThroughHomeReplyWait: true });
              },
            },
          });
          return createTestWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
            resolveWorkspace: async () => ({ ok: true, workspace: project, publishWithAdmission: true }), executeStep })
            .run({ ...target, signal });
        };
        let incumbent: DurableWorkflowCoordinatorStore | undefined;
        const boundary = createWorkflowClaimStopBoundary(home, drain, lifetime.signal, () => incumbent);
        incumbent = await reopen(0, { execute: boundary.execute });
        const running = run(incumbent, boundary.signal, true).catch((error: unknown) => error);
        onTestFinished(async () => {
          lifetime.abort();
          releaseObserver.resolve();
          await running;
          boundary.dispose();
        });
        const localId = await Promise.race([observing.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
        const record = home.rows().find(({ index }) => index.parentRecordId === rootRecordId);
        if (!record) throw new Error('Expected the step invocation');
        const input = { kind: 'session', sessionId, localInputId: localId };
        const prepared = await (await reopen()).readByLogicalInvocation(record.index.id);
        expect(prepared).toMatchObject({ lifecycle: 'running', execution: input });
        expect(prepared?.execution).not.toHaveProperty('turnId');
        const claim = await materializeNextPendingMessage({ ...provider, deliveryState: 'provider',
          deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        // The socket has delivered Home's exact claim to the client. The Agent is still preparing its input.
        (client as unknown as { materializationRuntime: { markPendingQueueMaterializedLocalId: (localId: string, action: string) => void } })
          .materializationRuntime.markPendingQueueMaterializedLocalId(localId, 'send');
        expect(client.holdsOnlyUndispatchedProviderInput([localId])).toBe(true);
        const unmarkedWait = deletedBeforeSuccessor ? observeWorkflowSessionInputResult({
          credentials, sessionId, localId, signal: lifetime.signal, observePublisherLoss: true, observeThroughHomeReplyWait: true,
        }) : undefined;
        void unmarkedWait?.catch(() => {});
        const control = createDaemonControlApp({
          admissionDrain: drain, machineId, controlToken: 'test-token',
          getChildren: () => [{ trackingKey, happySessionId: sessionId, pid: process.pid, startedBy: 'daemon' }],
          stopSession: async (_id, _intent, _signal, stop) => {
            expect(stop?.hostStopping).toBe(true);
            if (waitsForSignInRestart) {
              await expect(blockPendingDelivery({ ...provider, localId, reason: 'runtime_config_blocked',
                runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                  code: 'agent_signed_out', occurredAt: Date.now(),
                  failureCause: { phase: 'client_start', failureReason: 'authentication_required',
                    actionCause: { phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: 'Error',
                      errorCode: null, httpStatus: null } } },
              })).resolves.toMatchObject({ ok: true, didUpdate: true });
            } else {
              client.retireUndispatchedProviderInput();
              await client.waitForConnectedProviderInputSettlements();
            }
            releaseObserver.resolve();
            return { status: 'stopped' };
          },
          spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
          requestShutdown: () => {}, onHappySessionWebhook: () => {},
        });
        onTestFinished(() => control.close());
        const stopped = await control.inject({ method: 'POST', url: '/stop',
          headers: { 'x-happier-daemon-token': 'test-token' }, payload: { stopSessions: true } });
        expect(stopped.json()).toMatchObject({ status: 'stopping' });
        await expect(running).resolves.toMatchObject({ message: 'runtime_interrupted' });
        await drain.joinWorkflowStopFacts(lifetime.signal);
        const marked = await (await reopen()).readByLogicalInvocation(record.index.id);
        expect(marked).toMatchObject({ lifecycle: 'running', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON, execution: input });
        expect(marked?.execution).not.toHaveProperty('turnId');
        if (!waitsForSignInRestart) {
          expect(requests).toContainEqual({ method: 'POST', url: `/v2/sessions/${sessionId}/pending/${encodeURIComponent(localId)}/delivery/block`,
            status: 200, signed: false });
        }
        const heldReason = waitsForSignInRestart ? 'runtime_config_blocked' : 'host_retired_before_dispatch';
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } }))
          .toMatchObject({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: heldReason });
        const observed = await observeWorkflowSessionInputResult({ credentials, sessionId, localId,
          snapshotAtMs: Date.now(), observePublisherLoss: true, followSuccessor: true });
        expect(observed).toMatchObject({ ok: true, result: { kind: 'pending' } });
        expect(observed).not.toHaveProperty('replyOutcome');
        const unmarked = await observeWorkflowSessionInputResult({ credentials, sessionId, localId,
          snapshotAtMs: Date.now(), observePublisherLoss: true });
        expect(unmarked).toMatchObject({ ok: true, result: { kind: 'failed',
          runtimeIssueV1: { code: waitsForSignInRestart ? 'agent_signed_out' : 'host_retired_before_dispatch' } } });

        if (unmarkedWait) {
          await expect(unmarkedWait).resolves.toMatchObject({ ok: true, result: { kind: 'failed',
            runtimeIssueV1: { code: 'host_retired_before_dispatch' } } });
        }

        const reclaimed = await reopen();
        await expect(reclaimed.resumeDaemonStoppedSessions(credentials)).resolves.toBeUndefined();
        const resumed = run(reclaimed, lifetime.signal);
        void resumed.catch(() => {});
        await Promise.race([rejoined.promise, resumed.then(result => { throw new Error(JSON.stringify(result)); })]);
        expect((await reclaimed.readByLogicalInvocation(record.index.id))?.lifecycle).toBe('running');

        onTestFinished(async () => {
          lifetime.abort();
          if (personStopsBeforeSuccessor) {
            // Fastify injection does not close the held request on Axios cancellation.
            await deletePendingMessage({ actorUserId: guest.id, sessionId, localId,
              authentication: createPresentUserSessionAccessAuthentication() });
          }
          await resumed.catch(() => {});
        });
        if (personStopsBeforeSuccessor) {
          await removeSessionMarker(trackingKey);
          await expect(keepScopedSessionStoppedByPerson(sessionId)).resolves.toBe(true);
          await db.session.update({ where: { id: sessionId }, data: { active: false } });
          const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId }));
          await reopenEndedScopedSession({ token, serverId: configuration.activeServerId, serverHttpBaseUrl: origin,
            machineId, spawnSession }, sessionId);
          expect(spawnSession).not.toHaveBeenCalled();
          expect(await readKeptScopedSession(sessionId)).toMatchObject({ personStoppedAt: expect.any(Number) });
          expect(await observeWorkflowSessionInputResult({ credentials, sessionId, localId,
            snapshotAtMs: Date.now(), observePublisherLoss: true, followSuccessor: true }))
            .toMatchObject({ ok: true, result: { kind: 'pending' } });
          expect((await reclaimed.readByLogicalInvocation(record.index.id))?.lifecycle).toBe('running');
          expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([localId]);
          return;
        }

        const replyWait = waitForSessionMessageReplySettled({ credentials: { token: guestToken }, sessionId, localId, signal: lifetime.signal });
        void replyWait.catch(() => {});
        if (deletedBeforeSuccessor || refusedBeforeSuccessor) {
          if (deletedBeforeSuccessor) {
            await expect(deletePendingMessage({ actorUserId: guest.id, sessionId, localId,
              authentication: createPresentUserSessionAccessAuthentication(),
            })).resolves.toMatchObject({ ok: true, pendingCount: 0 });
          } else {
            // No publisher was started. The scoped reopen returns a named refusal for this exact input.
            await db.session.update({ where: { id: sessionId }, data: { active: false } });
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
            await expect(markPendingActivationFailed({ actorUserId: guest.id, sessionId, requestId: localId,
              requestedAt: pending.createdAt.getTime(), failureCode: 'runtime_start_failed', scopedReopen: true,
              failureDetails: { reason: 'spawn-rejected', runtimeReason: TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 },
            })).resolves.toMatchObject({ ok: true, didFail: true });
          }
          await expect(replyWait).resolves.toMatchObject({ settled: 'reply', reply: { status: 'available', progress: {
            outcome: deletedBeforeSuccessor ? { kind: 'cancelled' } : { kind: 'failed',
              runtimeIssueV1: { code: TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } },
          } } });
          await resumed;
          expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([localId]);
          return;
        }

        const successor = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
          binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (successor.status !== 'registered') throw new Error(`Session publisher registration returned ${successor.status}`);
        const delivery = { ...provider, publisherAuthority: { ...binding, committedFence: successor.committedFence } };
        const turnId = 'successor-turn';
        const attemptedInputs: string[] = [];
        const accepted = await accept(localId, turnId, async turnFacts => {
          attemptedInputs.push(localId);
          await applyTurn(turnId, { action: 'begin', startingInputId: localId, ...turnFacts });
        }, delivery);
        const replyId = randomUUID();
        expect(await createSessionMessage({ ...delivery, localId: replyId, messageRole: 'agent', inputAdmission: 'transcriptOnly',
          content: body({ role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'successor answer' } },
            meta: { runtimeTurnId: turnId, [WORKFLOW_ANSWER_META_KEY_V1]: accepted.turnFacts.workflowInvocation } }),
        })).toMatchObject({ ok: true });
        const reply = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: replyId } } });
        await applyTurn(turnId, { action: 'complete', transcriptAnchors: { startUserMessageSeq: accepted.seq,
          userMessageSeqs: [accepted.seq], startSeqInclusive: accepted.seq, endSeqInclusive: reply.seq, finalAssistantMessageSeq: reply.seq } });
        expect(await db.sessionTurn.findFirst({ where: { sessionId, turnId } })).toMatchObject({ status: 'completed' });
        expect(attemptedInputs).toEqual([localId]);
        expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([localId]);
        const afterAnswer = await observeWorkflowSessionInputResult({ credentials, sessionId, localId,
          snapshotAtMs: Date.now(), observePublisherLoss: true });
        expect(afterAnswer).toMatchObject({ ok: true, replyOutcome: { kind: 'answer' } });
        await expect(replyWait).resolves.toMatchObject({ settled: 'reply', reply: { status: 'available', progress: {
          outcome: { kind: 'answer' },
        } } });
        await expect(resumed).resolves.toMatchObject({ state: 'succeeded' });
        expect(await reclaimed.readByLogicalInvocation(record.index.id)).toMatchObject({
          lifecycle: 'completed', result: 'successor answer',
        });
        expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([localId]);
        return;
      }
      if (stopLaterInput) {
        const accepted = phase === 'stop accepted later input';
        const uncertain = phase === 'stop uncertain later input';
        const turnId = randomUUID();
        if (accepted) await accept(originalId, turnId);
        if (uncertain) {
          expect(await materializeNextPendingMessage({ ...provider, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
            .toMatchObject({ ok: true, didMaterialize: true, message: { localId: originalId } });
          expect(await blockPendingDelivery({ ...provider, localId: originalId, reason: 'delivery_outcome_uncertain' }))
            .toMatchObject({ ok: true, didUpdate: true });
        }
        const { session: retained, signed } = await openRestrictedQuotaContinuationSession({ sessionId, token });
        if (retained.material.mode === 'e2ee') retained.material.dataEncryptionKey.fill(0);
        const url = `/v2/sessions/${sessionId}/pending/${encodeURIComponent(originalId)}/discard`;
        const payload = { reason: 'session_input_cancelled' };
        const headers = await signed.authority.authorizeRequest({
          method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId), body: undefined,
        });
        expect(headers).not.toBeNull();
        const response = await app.inject({ method: 'POST', url, payload, headers: headers ?? undefined });
        const where = { sessionId_localId: { sessionId, localId: originalId } };
        if (accepted) {
          expect(response.statusCode, response.body).toBe(404);
          expect(response.json()).toEqual({ error: 'not-found' });
          expect(await db.sessionMessage.findUnique({ where })).toMatchObject({ acceptedTurnId: turnId });
        } else if (uncertain) {
          expect(response.statusCode, response.body).toBe(409);
          expect(response.json()).toEqual({ error: 'delivery-settlement-conflict' });
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where })).toMatchObject({
            status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain',
          });
        } else {
          expect(response.statusCode, response.body).toBe(200);
          expect(await db.sessionPendingMessage.findUnique({ where })).toMatchObject({
            status: 'discarded', discardedReason: payload.reason,
          });
        }
        return;
      }
      if (retiresWorkflowInput) {
        const runId = workflow.runId;
        const project = { ...workspace, machineId };
        const target = { runId, definition, inputs: {}, executionTarget: { kind: 'session' }, authorization } as const;
        const { home, reopen, accountEncryption } = await createPersistedWorkflow(false, definition, {
          runId, accountId: guest.id, workspace: project,
        });
        const control = new AbortController();
        const issue = {
          v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
          code: 'session_model_transition_apply_failed', occurredAt: Date.now(),
        } as const satisfies Parameters<typeof blockPendingDelivery>[0]['runtimeIssueV1'];
        const stopsQueued = phase === 'retire a queued Workflow step on Stop';
        const failsAfterAcceptance = phase === 'keep an accepted Workflow step';
        let firstId: string | undefined;
        const answer = async (localId: string, text: string) => {
          const turnId = randomUUID();
          const accepted = await accept(localId, turnId);
          const replyId = randomUUID();
          expect(await createSessionMessage({ ...provider, localId: replyId, messageRole: 'agent', inputAdmission: 'transcriptOnly',
            content: body({ role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: text } },
              meta: { runtimeTurnId: turnId, [WORKFLOW_ANSWER_META_KEY_V1]: accepted.turnFacts.workflowInvocation } }),
          })).toMatchObject({ ok: true });
          const reply = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: replyId } } });
          await applyTurn(turnId, { action: 'complete', transcriptAnchors: { startUserMessageSeq: accepted.seq,
            userMessageSeqs: [accepted.seq], startSeqInclusive: accepted.seq,
            endSeqInclusive: reply.seq, finalAssistantMessageSeq: reply.seq } });
        };
        const run = async (attempt: number) => {
          const executeStep = createWorkflowSessionStepExecutor({
            credentials,
            prepareConversation: async () => ({ kind: 'workflow_session_conversation',
              existing: { ...project, sessionId, agentTarget } }),
            materializeConversation: async () => ({ sessionId, machineAdmissionTransport }),
            sessionInput: {
              enqueue: enqueueWorkflowSessionInput,
              observe: async request => {
                if (request.snapshotAtMs !== undefined) return observeWorkflowSessionInputResult(request);
                if (attempt > 0) {
                  await answer(request.localId, 'second answer');
                } else if (firstId === undefined) {
                  firstId = request.localId;
                  await answer(request.localId, 'first answer');
                } else if (stopsQueued) {
                  expect(await db.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId: request.localId } },
                  })).toMatchObject({ status: 'queued' });
                  control.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
                } else if (failsAfterAcceptance) {
                  const turnId = randomUUID();
                  await accept(request.localId, turnId);
                  await applyTurn(turnId, { action: 'fail', issue });
                } else {
                  expect(await materializeNextPendingMessage({ ...provider, deliveryState: 'provider',
                    deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
                    .toMatchObject({ ok: true, didMaterialize: true, message: { localId: request.localId } });
                  expect(await blockPendingDelivery({ ...provider, localId: request.localId,
                    reason: 'provider_rejected_before_acceptance', runtimeIssueV1: issue }))
                    .toMatchObject({ ok: true, didUpdate: true });
                }
                return observeWorkflowSessionInputResult({ ...request, snapshotAtMs: Date.now() });
              },
            },
          });
          return createTestWorkflowCoordinator({ store: await reopen(attempt), rootInvocationRecordId: rootRecordId,
            resolveWorkspace: async () => ({ ok: true, workspace: project, publishWithAdmission: true }), executeStep })
            .run({ ...target, ...(attempt === 0 ? { signal: control.signal } : {}) });
        };
        const result = await run(0);
        if (!stopsQueued) expect(result).toMatchObject({ state: 'interrupted', reason: issue.code });
        const admittedIds = () => machineEnqueues.map(({ request }) => request.localId);
        expect(admittedIds()).toHaveLength(2);
        const secondId = admittedIds()[1];
        const where = { sessionId_localId: { sessionId, localId: secondId } };
        if (failsAfterAcceptance) {
          expect(await db.sessionMessage.findUniqueOrThrow({ where })).toMatchObject({ acceptedTurnKind: 'newTurn' });
          return;
        }

        const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const headers = { authorization: `Bearer ${guestToken}` };
        const basePath = `/v2/sessions/${sessionId}/pending`;
        const pending = await app.inject({ method: 'GET', url: `${basePath}?includeDiscarded=true`, headers });
        expect(pending.statusCode, pending.body).toBe(200);
        expect(pending.json().pending).toContainEqual(expect.objectContaining({
          localId: secondId, status: 'discarded', recovery: { canSendAsNew: false, restoreBlocked: true },
        }));
        const personId = randomUUID();
        const enqueued = await app.inject({ method: 'POST', url: basePath, headers,
          payload: { localId: personId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
            content: body({ role: 'user', content: { type: 'text', text: 'My next message' } }) } });
        expect(enqueued.statusCode, enqueued.body).toBe(200);
        await answer(personId, 'personal answer');
        if (stopsQueued) return;

        await home.execute({ operation: 'transition', runId, parentAttempt: 0,
          expectedRevision: home.run().revision, state: 'interrupted', checkpointEnvelope: home.checkpointEnvelope()! });
        const step = home.rows().find(({ index }) => index.lifecycle === 'failed' && index.parentRecordId !== null);
        if (!step) throw new Error('Expected the refused second step');
        const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' } as const;
        const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => guest.id, storage: home,
          definitions: { get: async () => { throw new Error('Retry must use the accepted definition'); } },
          resolveEncryption: async () => accountEncryption,
          observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }) });
        const { invocation } = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: step.index.id }, context,
        }));
        const retry = invocation.recoveryAvailability?.retry;
        if (retry?.kind !== 'available') throw new Error(`Expected Try again on the refused step: ${JSON.stringify(invocation.recoveryAvailability)}`);
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: home.run().revision, invocation: { recordId: step.index.id }, causalInvocationIds: retry.causalInvocationIds,
          conversation: 'same_conversation', input: { kind: 'original' },
        } })).resolves.toMatchObject({ disposition: 'accepted' });
        await home.execute({ operation: 'transition', runId, parentAttempt: 1,
          expectedRevision: home.run().revision, state: 'running', checkpointEnvelope: home.checkpointEnvelope()! });
        await expect(run(1)).resolves.toMatchObject({ state: 'succeeded' });
        expect(admittedIds()).toHaveLength(3);
        expect(new Set(admittedIds()).size).toBe(3);
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where })).toMatchObject({ status: 'discarded' });
        return;
      }
      if (phase === 'Stop, restart, and Try again') {
        const runId = workflow.runId;
        const project = { ...workspace, machineId };
        const target = { runId, definition, inputs: {}, executionTarget: { kind: 'session' }, authorization } as const;
        const { home, reopen, accountEncryption } = await createPersistedWorkflow(false, definition, {
          runId, accountId: guest.id, workspace: project,
        });
        const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' } as const;
        const newDaemon = async (parentAttempt: number) => {
          const store = await reopen(parentAttempt);
          const executeStep = createWorkflowSessionStepExecutor({
            credentials,
            prepareConversation: async () => ({ kind: 'workflow_session_conversation',
              existing: { ...project, sessionId, agentTarget } }),
            materializeConversation: async () => ({ sessionId, machineAdmissionTransport }),
            sessionInput: {
              enqueue: enqueueWorkflowSessionInput,
              observe: async request => {
                const turnId = randomUUID();
                if (parentAttempt === 0) {
                  const event = { sessionId, turnId, emittedAtMs: Date.now() };
                  let stop!: () => Promise<void>;
                  const { seq } = await accept(request.localId, turnId, async turnFacts => {
                    const lifecycle = createSessionTurnLifecycle({
                      classifyTurnFailure: () => { throw new Error('Expected the turn to start'); },
                      readTurnFacts: () => turnFacts,
                      readStartingInput: () => ({ turnId, inputId: request.localId }),
                      session: { sessionId, enqueueSessionTurnMutation: mutation => applyTurn(turnId, mutation) },
                    });
                    lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-start', startedBy: 'host', sequence: 1 });
                    await lifecycle.drainHomeLifecycle();
                    stop = async () => {
                      lifecycle.observeRuntimeEvent({ ...event, emittedAtMs: Date.now(),
                        kind: 'turn-cancelled', cause: 'user', sequence: 2 });
                      await lifecycle.drainHomeLifecycle();
                      lifecycle.dispose();
                    };
                  });
                  await request.onInputMaterialized?.(Date.now());
                  await applyTurn(turnId, { action: 'append_transcript_anchors',
                    transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq] } });
                  await stop();
                  throw new Error('daemon_restarted_before_observing_stop');
                }
                const accepted = await accept(request.localId, turnId);
                const replyId = randomUUID();
                expect(await createSessionMessage({ ...provider, localId: replyId, messageRole: 'agent', inputAdmission: 'transcriptOnly',
                  content: body({ role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'new answer' } },
                    meta: { runtimeTurnId: turnId, [WORKFLOW_ANSWER_META_KEY_V1]: accepted.turnFacts.workflowInvocation } }),
                })).toMatchObject({ ok: true });
                const reply = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: replyId } } });
                await applyTurn(turnId, { action: 'complete', transcriptAnchors: { startUserMessageSeq: accepted.seq,
                  userMessageSeqs: [accepted.seq], startSeqInclusive: accepted.seq,
                  endSeqInclusive: reply.seq, finalAssistantMessageSeq: reply.seq } });
                return observeWorkflowSessionInputResult({ ...request, snapshotAtMs: Date.now() });
              },
            },
          });
          return createTestWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
            resolveWorkspace: async () => ({ ok: true, workspace: project, publishWithAdmission: true }), executeStep });
        };
        await expect((await newDaemon(0)).run(target)).rejects.toThrow('daemon_restarted_before_observing_stop');
        const [oldInput] = machineEnqueues.map(({ request }) => request.localId);
        expect(oldInput).toBeTruthy();
        expect(machineEnqueues).toHaveLength(1);
        await home.execute({ operation: 'transition', runId, parentAttempt: 0,
          expectedRevision: home.run().revision, state: 'interrupted', checkpointEnvelope: home.checkpointEnvelope()! });
        const observer = createWorkflowInvocationRecoveryObserver({ credentials, machineId,
          actionExecutor: { execute: async () => { throw new Error('Recovery of an exact answer must not start work'); } } });
        await createWorkflowRunRecoveryReader({ accountId: guest.id, machineId,
          storage: { execute: (operation, options) => operation.operation === 'recovery.list'
            ? Promise.resolve({ candidates: [{ run: home.run(), parentAttempt: 0 }] }) : home.execute(operation, options) },
          resolveAccountEncryption: async () => accountEncryption,
          reconcileInvocation: observer,
        })('startup');
        expect(machineEnqueues).toHaveLength(1);
        const held = home.rows().map(({ index }) => index).find(index => index.lifecycle === 'needs_attention' && index.parentRecordId !== null);
        if (!held) throw new Error('Expected the restarted coordinator to hold the stopped step');
        const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => guest.id, storage: home,
          definitions: { get: async () => { throw new Error('Retry must use the accepted definition'); } },
          resolveEncryption: async () => accountEncryption,
          observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }) });
        const { invocation } = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: held.id }, context,
        }));
        expect(invocation.progress.reason).toMatchObject({ code: 'stopped_by_person' });
        const retry = invocation.recoveryAvailability?.retry;
        if (retry?.kind !== 'available') throw new Error('Expected Try again on the stopped step');
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: home.run().revision, invocation: { recordId: held.id }, causalInvocationIds: retry.causalInvocationIds,
          conversation: 'same_conversation', input: { kind: 'original' },
        } })).resolves.toMatchObject({ disposition: 'accepted' });
        await home.execute({ operation: 'transition', runId, parentAttempt: 1,
          expectedRevision: home.run().revision, state: 'running', checkpointEnvelope: home.checkpointEnvelope()! });
        await expect((await newDaemon(1)).run(target)).resolves.toMatchObject({ state: 'succeeded' });
        const admittedIds = machineEnqueues.map(({ request }) => request.localId);
        expect(admittedIds).toHaveLength(3);
        expect(new Set(admittedIds).size).toBe(3);
        expect(machineEnqueues.every(({ request }) => request.sessionId === sessionId)).toBe(true);
        return;
      }
      const stopQuestionWait = phase === 'person stops a question wait' || phase === 'Agent stops a question wait';
      if (phase === 'person stops the turn' || phase === 'the computer is lost' || phase === 'agent withdraws its question' || stopQuestionWait) {
        const turnId = randomUUID();
        const socket = createApiSessionSocketStub();
        const waitingClient = stopQuestionWait ? new ApiSessionClient(runToken,
          createMockSession({ id: sessionId, encryptionMode: 'plain', encryptionKey: sessionKey }), {
            metadataAuthority: { kind: 'shared_editor' },
            authenticatedAccountId: guest.id,
            durableMutationDeliveryInitiallyActive: false,
            transport: { serverId: configuration.activeServerId, serverUrl: origin,
              createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
          }) : undefined;
        if (waitingClient) onTestFinished(() => waitingClient.close());
        const event = { sessionId, turnId, emittedAtMs: Date.now() };
        let stopPersonTurn: (() => Promise<void>) | undefined;
        let yieldQuestion: (() => Promise<void>) | undefined;
        const { seq } = await accept(originalId, turnId, async turnFacts => {
          const lifecycle = createSessionTurnLifecycle({
            classifyTurnFailure: () => { throw new Error('Expected the turn to start'); },
            readTurnFacts: () => turnFacts,
            readStartingInput: () => ({ turnId, inputId: originalId }),
            session: { sessionId, enqueueSessionTurnMutation: mutation => applyTurn(turnId, mutation),
              ...(waitingClient ? { readQuestionWaitTurnId: () => waitingClient.readQuestionWaitTurnId() } : {}) },
          });
          lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-start', startedBy: 'host', sequence: 1 });
          await lifecycle.drainHomeLifecycle();
          if (waitingClient) {
            waitingClient.observeHostTurnFacts({ turnId, facts: turnFacts });
            waitingClient.setSessionRuntimeControls({ cancelActiveTurn: async () => {
              lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-cancelled', cause: 'providerCancelled', sequence: 2 });
              waitingClient.observeHostTurnFacts({ turnId, facts: null });
              await lifecycle.drainHomeLifecycle();
            } });
            yieldQuestion = async () => {
              await expect(waitingClient.prepareQuestionTurnYield(turnId)?.()).resolves.toBe(true);
            };
            onTestFinished(() => lifecycle.dispose());
          }
          if (phase === 'person stops the turn') {
            onTestFinished(() => lifecycle.dispose());
            stopPersonTurn = async () => {
              lifecycle.observeRuntimeEvent({ ...event, emittedAtMs: Date.now(), kind: 'turn-cancelled', cause: 'user', sequence: 2 });
              await lifecycle.drainHomeLifecycle();
            };
          } else if (!waitingClient) {
            lifecycle.dispose();
          }
        });
        await applyTurn(turnId, { action: 'append_transcript_anchors',
          transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq] } });
        if (phase === 'person stops the turn') {
          await stopPersonTurn?.();
        } else if (waitingClient) {
          await yieldQuestion?.();
          expect(await db.sessionTurn.findFirst({ where: { sessionId, turnId } })).toMatchObject({ status: 'waiting' });
          const permissions = new ProviderEnforcedPermissionHandler(waitingClient, { logPrefix: '[Question wait]' });
          const started = createDeferred<void>();
          const loop = createDeferred<void>();
          const base = createLifecycleParams({ sessionId, runPermissionModePromptLoopFn: async () => {
            started.resolve();
            await loop.promise;
          } });
          Object.assign(base.session, { rpcHandlerManager: waitingClient.rpcHandlerManager });
          const running = runSessionLoopLifecycle({ ...base, permissionHandler: permissions });
          try {
            await started.promise;
            await waitingClient.rpcHandlerManager.invokeLocal('abort', {}, {
              verifiedPeerAuthority: phase === 'person stops a question wait' ? 'present_user' : 'account_automation',
            });
            const journal = await loadSessionClientDurableMutationOutbox(sessionId);
            const settlements = journal.flatMap(entry => entry.kind === 'session_turn_mutation' ? [entry.payload] : []);
            expect(settlements).toEqual([expect.objectContaining({ action: 'cancel', turnId })]);
            for (const mutation of settlements) await applyTurn(turnId, mutation);
          } finally {
            loop.resolve();
            await running;
          }
        } else if (phase === 'agent withdraws its question') {
          await applyTurn(turnId, { action: 'wait' });
          await applyTurn(turnId, { action: 'cancel', reason: 'question_withdrawn' });
        } else {
          await stageObservedExit({
            trackedSession: { pid: 123, happySessionId: sessionId, activeTurnId: turnId },
            hostLost: true, observedAt: Date.now(),
            enqueueExactTurnEnd: mutation => applyTurn(turnId, mutation),
            releaseMarkerEvidence: async () => {},
          });
        }
        // Construct the observer after settlement, with no reference to the original Session host.
        const recover = createWorkflowInvocationRecoveryObserver({
          credentials, machineId,
          actionExecutor: { execute: async () => { throw new Error('Reading a settled turn does not start work'); } },
        });
        const observed = await recover({
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'first', scope: [] }, attempt: '0',
            logicalInvocationRecordId: workflow.invocationRecordId,
            execution: { kind: 'session', sessionId, localInputId: originalId } },
          terminalParent: false, cancellationRequested: false,
        });
        expect(observed).toMatchObject(phase === 'person stops the turn' || phase === 'person stops a question wait'
          ? { kind: 'cancelled', code: 'stopped_by_person' }
          : phase === 'the computer is lost'
            ? { kind: 'failed', code: 'session_host_lost' }
            : { kind: 'cancelled', code: 'session_input_cancelled' });
        return;
      }
      const failedTurnId = randomUUID();
      const refusedBeforeAcceptance = phase === 'refused before acceptance';
      let recoveryNow = Date.now();
      const makeIssue = (turnId?: string) => SessionRuntimeIssueV1Schema.parse({
        ...quota, agentTurnId: turnId, occurredAt: recoveryNow,
        usageLimit: { ...quota.usageLimit, limitCategory: 'usage_limit', recoverability: 'wait', resetAtMs: usesQuotaProbe ? null : recoveryNow + 30_000,
          ...(usesQuotaProbe ? { providerLimitId } : {}),
          connectedService: { serviceId: singleAccount.serviceId, profileId: singleAccount.profileId, groupId: null },
        },
      });
      const issue = makeIssue(refusedBeforeAcceptance ? undefined : usesNativeReader ? 'codex-provider-turn-1' : failedTurnId);
      const releasePath = `/v2/sessions/${sessionId}/pending/${encodeURIComponent(originalId)}/action`;
      if (refusedBeforeAcceptance) {
        expect(await materializeNextPendingMessage({ ...provider, deliveryState: 'provider',
          deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
          .toMatchObject({ ok: true, didMaterialize: true, message: { localId: originalId } });
        expect(await blockPendingDelivery({ ...provider, localId: originalId,
          reason: 'provider_rejected_before_acceptance', runtimeIssueV1: issue }))
          .toMatchObject({ ok: true, didUpdate: true });
        const { session: retained, signed } = await openRestrictedQuotaContinuationSession({ sessionId, token });
        if (retained.material.mode === 'e2ee') retained.material.dataEncryptionKey.fill(0);
        const requestRetry = async (path: string, expectedQuotaRefusalAtMs: number) => {
          const body = { requestedAction: { v: 1, kind: 'enqueue' }, expectedQuotaRefusalAtMs };
          const headers = await signed.authority.authorizeRequest({ method: 'PATCH', path, body });
          expect(headers).not.toBeNull();
          return await app.inject({ method: 'PATCH', url: path, headers: headers ?? undefined, payload: body });
        };
        expect((await requestRetry(releasePath, issue.occurredAt - 1)).statusCode).toBe(409);
        expect((await requestRetry(releasePath.replace(sessionId, randomUUID()), issue.occurredAt)).statusCode).toBe(403);
      } else {
        const { seq: originalSeq } = await accept(originalId, failedTurnId);
        await applyTurn(failedTurnId, { action: 'append_transcript_anchors',
          transcriptAnchors: { startUserMessageSeq: originalSeq, userMessageSeqs: [originalSeq] } });
        await applyTurn(failedTurnId, { action: 'fail', issue });
      }
      const observe = (localId: string) => observeWorkflowSessionInputResult({
        credentials, sessionId, localId, originalInputLocalId: originalId, snapshotAtMs: Date.now(),
      });
      const original = await observe(originalId);
      if (!original.ok) throw new Error(`The failed input observation returned ${original.code}`);
      const initial = classifyWorkflowSessionInputResult(original.result, original.replyOutcome);
      expect(initial).toMatchObject({ kind: 'needs_attention', runtimeIssueV1: { code: 'usage_limit', usageLimit: { quotaScope: 'account' } } });
      const quotaReads: { account: typeof quotaAccount; token: unknown }[] = [];
      const sealQuotaGrant = async (credentialRevision: string, token: string) => await sealMachineSessionSecretGrantV1({
          issuer: { homeId, accountId: guest.id },
          sessionCipher: mode === 'e2ee' ? createSessionDataKeyCipher(sessionKey) : null, randomBytes,
          installationXWingPublicKey: Buffer.from(installationXWingPk, 'base64url'),
          subject: { v: 1, kind: 'session', sessionId, machineId, installationId,
            credential: { kind: 'connectedService', ...quotaAccount } },
          content: { kind: 'connectedService', authenticationModeId: 'token',
            credentialRevision, payload: { v: 1, values: { token } } },
      });
      const quotaRuntime = usesQuotaProbe ? await (async () => {
        // Begin with the grant the requester published at Session start.
        const grant = await sealQuotaGrant(singleAccount.expectedCredentialRevision, originalToken);
        await db.machineSecretGrant.create({ data: {
          subjectKey: machineSecretGrantStorageKey(grant), kind: 'session', sessionId, machineId, installationId,
          providerPluginId: quotaAccount.service.pluginId, providerLocalId: quotaAccount.service.localId,
          connectedAccountId: quotaAccount.accountId, contentEnvelope: grant.sealedContent,
        } });
        const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({
          id: quotaAccount.service.localId, title: 'Quota account', authentication: { defaultModeId: 'token', modes: [{
            id: 'token', kind: 'manual', outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
          }] },
        });
        const runtime = {
          authentication: { modes: {} }, refresh: async () => ({ status: 'connected' as const }),
          revoke: async () => ({ status: 'remoteUnsupported' as const }), status: async () => ({ status: 'connected' as const }),
          materialize: async () => ({ kind: 'environment' as const, env: {} }),
          quota: async (context: Parameters<NonNullable<ConnectedAccountRuntime['quota']>>[0]) => {
            quotaReads.push({ account: context.account, token: await context.credentials.get('token') });
            return { observedAtMs: recoveryNow, limits: [{ id: providerLimitId, used: quotaReads.length === 1 ? 10 : 1, limit: 10 }] };
          },
        };
        const occurrenceId = createPluginRuntimeOccurrenceId(quotaAccount.service.pluginId);
        const sourceCustody = { kind: 'managed' as const, immutableGenerationId: 'fixture-quota', installSource: 'archive' as const };
        const contributions = createConnectedAccountContributionRegistry({
          descriptors: [{ provenance: 'external', source: { kind: 'path' }, pluginId: quotaAccount.service.pluginId,
            definition: descriptor }],
          activateOnDemand: async () => {},
          readRegistrations: () => [{ ...quotaAccount.service, occurrenceId, runtime }],
          readPluginOccurrenceId: () => occurrenceId, readPluginSourceCustody: () => sourceCustody,
          isPluginOccurrenceCurrent: () => true,
        });
        onTestFinished(() => contributions.dispose());
        const registry = {
          connectedAccountContributions: contributions, resolveConnectedAccountRuntime: contributions.resolve,
          connectedAccountRuntimeInvoker: createConnectedAccountHostRuntimeInvoker({
            resolveRuntime: contributions.resolve, resolvePlugin: () => ({ version: '1.0.0', hostAccessRequests: [] }),
            resolveHostPolicy: () => ({ hostAccess: [], serviceBinding: createPluginInvocationServiceBinding(occurrenceId, 'quota-probe') }),
            // The fake provider reads only its granted credential and uses no platform services.
            createServices: () => ({}) as PluginInvocationContext['services'], registerRawForRedaction() {},
          }),
        };
        return {
          acquireRuntimeRegistry: async () => ({ registry, release: async () => {} }),
          isRuntimeRegistryCurrent: (candidate: typeof registry) => candidate === registry,
        };
      })() : undefined;
      const resetOutcomes: Awaited<ReturnType<typeof continueSessionGrantUsageLimitReset>>[] = [];
      const subscribedForReport = Promise.withResolvers<void>();
      const selection = { kind: 'profile', serviceId: singleAccount.serviceId, profileId: singleAccount.profileId,
        credentialRevision: singleAccount.expectedCredentialRevision,
      } as const;
      const openScheduler = () => createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir: homeDir, nowMs: () => recoveryNow,
        readInputReportSource: (candidate, issue) => {
          if (candidate !== sessionId || usesNativeReader) return null;
          return !replyBeforeReport || hasConnectedServiceInputReportSource({
            selections: [selection], issue, declaredServiceIds: () => [selection.serviceId],
          }) ? provider : null;
        },
        subscribeInputReportSource: () => {
          subscribedForReport.resolve();
          return () => {};
        },
        recover: async () => ({ status: 'waiting' }),
        continueAfterUsageLimitReset: async (intent, context) => {
          const reset = { intent, ...context, credentials, machineId, scheduler, machineAdmissionTransport,
            nowMs: () => recoveryNow, readActiveBinding: () => undefined };
          const outcome = quotaRuntime ? await continueSessionGrantUsageLimitReset({
            ...reset, home: { serverId: configuration.activeServerId, serverHttpBaseUrl: origin }, reloadController: quotaRuntime,
          }) : await continueSingleAccountUsageLimitReset({
            ...reset, readAccount: async () => ({ scopedCredentialRevision: singleAccount.expectedCredentialRevision }),
          });
          resetOutcomes.push(outcome);
          return outcome;
        },
      });
      let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> = openScheduler();
      onTestFinished(() => scheduler.dispose());
      const beginWait = async (inputLocalId: string, failure: typeof issue) => {
        const classifiedFailure = classifySelectedConnectedServiceRuntimeFailure(
          { details: { usageLimit: failure.usageLimit } }, [selection], [selection.serviceId],
        );
        if (!classifiedFailure) throw new Error('Expected the selected account to own the quota refusal');
        const { resetsAtMs } = classifiedFailure;
        const { attemptId } = await scheduler.beginClassifiedFailure({
          sessionId, inputLocalId, reportId: `${inputLocalId}:${failure.occurredAt}`, usageLimitContinuation: true,
          classification: { ...classifiedFailure, ...(refusedBeforeAcceptance
            ? { rejectedInput: { localId: inputLocalId, occurredAt: failure.occurredAt } }
            : { runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(failure) }) },
        });
        if (!attemptId) throw new Error('Expected a single-account recovery attempt');
        await scheduler.settleResultByKey({ sessionId, serviceId: singleAccount.serviceId,
          profileId: singleAccount.profileId, groupId: null, expectedAttemptId: attemptId,
          classificationFailureKind: 'usage_limit', classificationResetsAtMs: resetsAtMs,
          result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
        });
        return { attemptId, resetsAtMs };
      };
      const wakeAfter = async (resetsAtMs: number) => {
        recoveryNow = resetsAtMs + 1;
        await scheduler.wake({ sessionId, reason: 'timer' });
      };
      const resume = async (inputLocalId: string, failure: typeof issue, resetsAtMs: number) => {
        if (refusedBeforeAcceptance) {
          const patch = axios.patch.bind(axios);
          const queuedResponses: object[] = [];
          let disconnected = false;
          const loseReleaseResponse = vi.spyOn(axios, 'patch').mockImplementation(async (url, body, config) => {
            if (!url.endsWith(releasePath)) return patch(url, body, config);
            expect(body).toMatchObject({ expectedQuotaRefusalAtMs: failure.occurredAt });
            const loseResponse = !disconnected;
            disconnected = true;
            if (loseResponse && mode === 'plain') throw new axios.AxiosError('Home disconnected', 'ECONNRESET');
            const response = await patch(url, body, config);
            queuedResponses.push(response.data);
            if (loseResponse) throw new axios.AxiosError('Home disconnected', 'ECONNRESET');
            return response;
          });
          try {
            await wakeAfter(resetsAtMs);
            expect(resetOutcomes.at(-1)).toEqual({ status: 'not_ready' });
            const waiting = scheduler.readForSession(sessionId).find(intent =>
              intent.inputContinuations?.some(entry => entry.localId === inputLocalId));
            expect(waiting?.status).toBe('waiting');
            expect(waiting?.inputContinuations?.at(-1)?.endedReason).toBeUndefined();
            const retryAt = waiting?.nextRetryAtMs;
            if (retryAt == null) throw new Error('Expected the scheduler to retry the release');
            await wakeAfter(retryAt);
            expect(queuedResponses).toEqual(mode === 'plain' ? [
              expect.objectContaining({ didUpdate: true }),
            ] : [
              expect.objectContaining({ didUpdate: true }),
              expect.objectContaining({ didUpdate: false }),
            ]);
            if (mode === 'e2ee') {
              expect(queuedResponses[1]).toEqual({ ...queuedResponses[0], didUpdate: false });
            }
          } finally {
            loseReleaseResponse.mockRestore();
          }
        } else {
          await wakeAfter(resetsAtMs);
        }
        const expected = refusedBeforeAcceptance ? inputLocalId
          : deriveRestrictedSessionContinuationLocalId(sessionId, inputLocalId, failure.agentTurnId!);
        expect(resetOutcomes.at(-1), JSON.stringify(machineEnqueues.map(({ request }) => request.localId)))
          .toMatchObject({ status: 'continuation_enqueued' });
        expect(scheduler.readForSession(sessionId)).toContainEqual(expect.objectContaining({
          status: 'resumed_awaiting_proof', inputContinuations: expect.arrayContaining([expect.objectContaining({ localId: expected })]),
        }));
        expect(await scheduler.readInputContinuation({ sessionId, inputLocalId, failureOccurredAt: failure.occurredAt,
          signal: new AbortController().signal,
        })).toEqual({ kind: 'continued', localId: expected });
        return expected;
      };
      const openNativeReader = () => createSessionInputUsageLimitRecovery({
        pool: scheduler, restrictedCredentials: credentials,
        withSession: async () => { throw new Error('The restricted installation has no Account context'); },
        subscribe: () => () => {},
      });
      let nativeRecovery = openNativeReader();
      const openNativeRunner = () => {
        const runner = createSessionUsageLimitRecoveryRuntime({
          sessionId, currentMachineId: machineId, getMetadata: () => metadata,
          updateMetadata: async update => {
            metadata = update(metadata);
            await db.session.update({ where: { id: sessionId }, data: { metadata: JSON.stringify(metadata) } });
          },
          readContext: async () => {
            const { session } = await openRestrictedQuotaContinuationSession({ sessionId, token });
            if (session.material.mode !== 'plain') throw new Error('Expected the plaintext native-reader fixture');
            return { credentials, rawSession: session.rawSession, mode: 'plain', ctx: null, metadata };
          },
          runRequest: async operation => await operation(),
          isFeatureEnabled: async () => true,
          getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
          readNativeReadiness: async () => ({ ok: true, status: 'ready' }),
          machineAdmissionTransport, nowMs: () => recoveryNow,
        });
        onTestFinished(() => runner.dispose());
        return runner;
      };
      const resumeNative = async (runner: ReturnType<typeof openNativeRunner>, failure: typeof issue, inputLocalId: string, turnId: string) => {
        const resetsAtMs = failure.usageLimit?.resetAtMs;
        if (resetsAtMs == null) throw new Error('Expected the native wait reset time');
        recoveryNow = resetsAtMs + 1;
        expect(await runner.controls.checkUsageLimitRecoveryNow({ sessionId })).toMatchObject({ ok: true });
        expect(metadata.sessionUsageLimitRecoveryV1?.status).toBe('cancelled');
        return deriveRestrictedSessionContinuationLocalId(sessionId, inputLocalId, turnId);
      };
      const continuationAnswered = Promise.withResolvers<void>();
      const workflowStore = createInMemoryWorkflowCoordinatorStore();
      const runningWorkflow = replyBeforeReport ? createTestWorkflowCoordinator({
        store: workflowStore,
        resolveWorkspace: async () => ({ ok: true, workspace: { ...workspace, machineId }, publishWithAdmission: true }),
        executeStep: async ({ step, input, beforeInputAdmission, onInputAccepted, signal }) => {
          await beforeInputAdmission();
          if (step.id === 'second') {
            expect(input.values).toContain('private reply');
            await onInputAccepted({ kind: 'session', sessionId: randomUUID(), localInputId: randomUUID() });
            return { kind: 'completed', result: 'second answer' };
          }
          await onInputAccepted({ kind: 'session', sessionId, localInputId: originalId });
          return await followWorkflowSessionInputContinuation<WorkflowStepExecutionResult>({
            sessionId, localId: originalId, initial, signal, readDeadlineMs: () => undefined,
            readContinuation: nativeRecovery.readInputContinuation,
            observe: async observedLocalId => {
              await continuationAnswered.promise;
              return await observe(observedLocalId);
            },
            settle: async (_localId, observation) => {
              if (observation.kind !== 'completed' && observation.kind !== 'needs_attention') {
                throw new Error(`Unexpected input result: ${observation.kind}`);
              }
              return observation;
            },
            abort: async () => ({ kind: 'cancelled' }), stopInput: async () => {}, shouldStopOnAbort: () => false,
            ended: code => ({ kind: 'failed', code }),
            unavailable: code => ({ kind: 'needs_attention', code }),
          });
        },
      }).run({ runId: workflow.runId, definition, inputs: {}, executionTarget: { kind: 'session' }, authorization }) : undefined;
      // The Home publishes the failed reply before the runner's failure reaches the daemon.
      if (runningWorkflow) {
        expect(await Promise.race([
          subscribedForReport.promise.then(() => 'waiting for report'),
          runningWorkflow.then(result => result.state),
        ])).toBe('waiting for report');
      }
      if (phase === 'unreadable input receipt') {
        // A newer Home can name a restriction this version does not know.
        const get = axios.get.bind(axios);
        let answered = false;
        const newerHome = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
          const response = await get(url, config);
          if (!url.includes(`/sessions/${sessionId}/messages`)) return response;
          answered = true;
          return { ...response, data: { ...response.data, messages: response.data.messages.map((message: object) => ({
            ...message, inputAdmissionReceipt: { v: 99 },
          })) } };
        });
        try {
          const wait = await beginWait(originalId, issue);
          if (wait.resetsAtMs === null) throw new Error('Expected the account limit reset time');
          await wakeAfter(wait.resetsAtMs);
        } finally {
          newerHome.mockRestore();
        }
        expect(answered).toBe(true);
        expect(resetOutcomes).not.toContainEqual(expect.objectContaining({ status: 'continuation_enqueued' }));
        expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([originalId]);
        return;
      }
      const nativeRunner = usesNativeReader ? openNativeRunner() : undefined;
      const firstId = nativeRunner ? await (async () => {
        await nativeRunner.observeFailure(issue);
        return await resumeNative(nativeRunner, issue, originalId, failedTurnId);
      })() : await (async () => {
        const finishReport = replyBeforeReport ? scheduler.trackInputFailureReport({
          sessionId, inputLocalId: originalId, failureOccurredAt: issue.occurredAt,
        }) : undefined;
        const wait = await beginWait(originalId, issue);
        finishReport?.({ kind: 'waiting' });
        if (usesQuotaProbe) {
          const wakeNextCheck = async () => {
            const retryAt = scheduler.readForSession(sessionId).find(intent => intent.attemptId === wait.attemptId)?.nextRetryAtMs;
            if (retryAt == null) throw new Error('Expected a quota check for the named provider limit');
            await wakeAfter(retryAt);
          };
          await wakeNextCheck();
          expect(resetOutcomes).toEqual([{ status: 'not_ready' }]);
          expect(quotaReads).toEqual([{ account: quotaAccount, token: originalToken }]);
          expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([originalId]);
          let expectedRevision = singleAccount.expectedCredentialRevision;
          if (originalCredential) {
            const renewed = await writeCredential(renewedToken, originalCredential);
            expectedRevision = renewed.credentialRevision;
            expect(expectedRevision).not.toBe(singleAccount.expectedCredentialRevision);
            const grant = await sealQuotaGrant(expectedRevision, renewedToken);
            const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const renewal = await app.inject({
              method: 'POST', url: `/v1/sessions/${sessionId}/machine-secret-grants`,
              headers: { authorization: `Bearer ${guestToken}` },
              payload: { operation: 'set', sessionId, machineId, installationId, grants: [grant] },
            });
            expect(renewal.statusCode, renewal.body).toBe(200);
          }
          await wakeNextCheck();
          expect(resetOutcomes).toEqual([{ status: 'not_ready' }, {
            status: 'continuation_enqueued',
            credentialRevision: expectedRevision,
          }]);
          expect(quotaReads).toEqual([
            { account: quotaAccount, token: originalToken }, { account: quotaAccount, token: renewsSignIn ? renewedToken : originalToken },
          ]);
          expect(requests).toContainEqual({ method: 'POST', url: `/v1/sessions/${sessionId}/machine-secret-grants`, status: 200, signed: true });
          expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([
            originalId, deriveRestrictedSessionContinuationLocalId(sessionId, originalId, failedTurnId),
          ]);
          return deriveRestrictedSessionContinuationLocalId(sessionId, originalId, failedTurnId);
        }
        if (wait.resetsAtMs === null) throw new Error('Expected the account limit reset time');
        return resume(originalId, issue, wait.resetsAtMs);
      })();
      if (phase === 'restarted') {
        scheduler.dispose();
        scheduler = openScheduler();
      }

      const secondReset = async () => {
        const secondFailedTurnId = randomUUID();
        const first = await accept(firstId, secondFailedTurnId);
        expect(first.turnFacts.workflowInvocation).toEqual({ runId: workflow.runId, invocationRecordId: workflow.invocationRecordId });
        await applyTurn(secondFailedTurnId, { action: 'append_transcript_anchors',
          transcriptAnchors: { startUserMessageSeq: first.seq, userMessageSeqs: [first.seq] } });
        const secondIssue = makeIssue(secondFailedTurnId);
        await applyTurn(secondFailedTurnId, { action: 'fail', issue: secondIssue });
        if (nativeRunner) {
          await nativeRunner.observeFailure(secondIssue);
          expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting' });
          nativeRunner.dispose();
          scheduler.dispose();
          scheduler = openScheduler();
          nativeRecovery = openNativeReader();
          expect(await nativeRecovery.readInputContinuation({
            sessionId, inputLocalId: originalId, issue, failureOccurredAt: issue.occurredAt,
            signal: new AbortController().signal,
          })).toEqual({ kind: 'continued', localId: firstId });
          const localId = await resumeNative(openNativeRunner(), secondIssue, firstId, secondFailedTurnId);
          return { localId, secondFailedTurnId, secondFailureAt: secondIssue.occurredAt, turnInvocation: first.turnFacts.workflowInvocation };
        }
        const secondWait = await beginWait(firstId, secondIssue);
        if (secondWait.resetsAtMs === null) throw new Error('Expected the second account limit reset time');
        if (phase === 'stop during second wait') {
          const control = new AbortController();
          const stopped = await followWorkflowSessionInputContinuation<{ kind: 'cancelled'; usage?: undefined }>({
            sessionId, localId: originalId, initial, signal: control.signal, readDeadlineMs: () => undefined,
            readContinuation: input => scheduler.readInputContinuation(input), observe,
            onWaiting: async failure => {
              expect(failure.occurredAt).toBe(secondIssue.occurredAt);
              control.abort();
            },
            stopInput: async (target, failure) => {
              expect(target).toBe(firstId);
              expect(failure?.occurredAt).toBe(secondIssue.occurredAt);
              await scheduler.cancelExact({ sessionId, attemptId: secondWait.attemptId });
            },
            shouldStopOnAbort: () => true,
            abort: async () => ({ kind: 'cancelled' }),
            settle: async () => { throw new Error('The Workflow should stop while waiting'); },
            ended: reason => { throw new Error(`The Workflow recovery ended with ${reason}`); },
            unavailable: code => { throw new Error(`The continuation Reply was unavailable with ${code}`); },
          });
          expect(stopped.kind).toBe('cancelled');
          expect(scheduler.readForSession(sessionId)).toContainEqual(expect.objectContaining({
            attemptId: secondWait.attemptId, status: 'cancelled',
          }));
          await wakeAfter(secondWait.resetsAtMs);
          expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([originalId, firstId]);
          return null;
        }
        const localId = await resume(firstId, secondIssue, secondWait.resetsAtMs);
        expect(localId).not.toBe(firstId);
        return { localId, secondFailedTurnId, secondFailureAt: secondIssue.occurredAt, turnInvocation: first.turnFacts.workflowInvocation };
      };
      const resumed = (nativeRunner && !restartsAfterSecondWait) || usesQuotaProbe || refusedBeforeAcceptance
        ? { localId: firstId, secondFailedTurnId: undefined, secondFailureAt: undefined, turnInvocation: workflow } : await secondReset();
      if (!resumed) return;
      const { localId, secondFailedTurnId, secondFailureAt, turnInvocation } = resumed;

      const continuedTurnId = randomUUID();
      const { seq: continuationSeq, turnFacts } = await accept(localId, continuedTurnId);
      expect(turnFacts.workflowInvocation).toMatchObject({ runId: turnInvocation?.runId, invocationRecordId: turnInvocation?.invocationRecordId });
      await applyTurn(continuedTurnId, { action: 'append_transcript_anchors',
        transcriptAnchors: { startUserMessageSeq: continuationSeq, userMessageSeqs: [continuationSeq] } });
      const replyId = randomUUID();
      expect(await createSessionMessage({ ...provider, localId: replyId, messageRole: 'agent', inputAdmission: 'transcriptOnly',
        content: body({ role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'private reply' } },
          meta: { runtimeTurnId: continuedTurnId, [WORKFLOW_ANSWER_META_KEY_V1]: turnFacts.workflowInvocation } }),
      })).toMatchObject({ ok: true });
      const { id: replyMessageId, seq } = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: replyId } } });
      await applyTurn(continuedTurnId, { action: 'complete', transcriptAnchors: {
        startSeqInclusive: continuationSeq, endSeqInclusive: seq, finalAssistantMessageSeq: seq,
      } });
      if (runningWorkflow) {
        continuationAnswered.resolve();
        await expect(runningWorkflow).resolves.toMatchObject({ state: 'succeeded' });
        expect(workflowStore.list()).toEqual(expect.arrayContaining([
          expect.objectContaining({ blockId: 'first', lifecycle: 'completed' }),
          expect.objectContaining({ blockId: 'second', lifecycle: 'completed' }),
        ]));
        expect(requests).toContainEqual({ method: 'GET', url: `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(localId)}/reply`, status: 200, signed: true });
        return;
      }
      const result = await followWorkflowSessionInputContinuation({ sessionId, localId: originalId, initial,
        readDeadlineMs: () => undefined,
        readContinuation: usesNativeReader ? nativeRecovery.readInputContinuation : input => scheduler.readInputContinuation(input),
        observe: async observedLocalId => {
          expect([firstId, localId]).toContain(observedLocalId);
          const observed = await observe(observedLocalId);
          expect(observed).toMatchObject({ ok: true, replyOutcome: secondFailedTurnId !== undefined && observedLocalId === firstId
            ? { kind: 'failed', runtimeIssueV1: { code: 'usage_limit', occurredAt: secondFailureAt } }
            : { kind: 'answer', result: { sessionId, messageId: replyMessageId } } });
          return observed;
        },
        settle: async (acceptedLocalId, observation) => ({ ...observation, acceptedLocalId }),
        abort: async () => { throw new Error('The Workflow observation aborted'); },
        stopInput: async () => {}, shouldStopOnAbort: () => false,
        ended: reason => { throw new Error(`The Workflow recovery ended with ${reason}`); },
        unavailable: code => { throw new Error(`The continuation Reply was unavailable with ${code}`); },
      });
      if (refusedBeforeAcceptance) {
        expect(machineEnqueues.map(({ request }) => request.localId)).toEqual([originalId]);
        expect(requests).toContainEqual({ method: 'PATCH', url: releasePath, status: 200, signed: true });
        if (mode === 'plain') {
          const localId = randomUUID();
          const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
          const enqueued = await app.inject({
            method: 'POST', url: `/v2/sessions/${sessionId}/pending`,
            headers: { authorization: `Bearer ${guestToken}` },
            payload: { localId, messageRole: 'user', reply: { mode: 'wait' }, requestedAction: { v: 1, kind: 'enqueue' },
              content: body({ role: 'user', content: { type: 'text', text: 'The person typed this' } }) },
          });
          expect(enqueued.statusCode, enqueued.body).toBe(200);
          expect(await materializeNextPendingMessage({ ...provider, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
            .toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
          expect(await blockPendingDelivery({ ...provider, localId, reason: 'provider_rejected_before_acceptance', runtimeIssueV1: issue }))
            .toMatchObject({ ok: true, didUpdate: true });
          const { session: retained, signed } = await openRestrictedQuotaContinuationSession({ sessionId, token });
          if (retained.material.mode === 'e2ee') retained.material.dataEncryptionKey.fill(0);
          const requestRetry = async (path: string, expectedQuotaRefusalAtMs: number) => {
            const body = { requestedAction: { v: 1, kind: 'enqueue' }, expectedQuotaRefusalAtMs };
            const headers = await signed.authority.authorizeRequest({ method: 'PATCH', path, body });
            expect(headers).not.toBeNull();
            return await app.inject({ method: 'PATCH', url: path, headers: headers ?? undefined, payload: body });
          };
          const where = { sessionId_localId: { sessionId, localId } };
          const before = await db.sessionPendingMessage.findUniqueOrThrow({ where });
          const reopen = await requestRetry(`/v2/sessions/${sessionId}/pending/${encodeURIComponent(localId)}/action`, issue.occurredAt);
          expect(reopen.statusCode, reopen.body).toBe(403);
          expect(reopen.json()).toMatchObject({ error: 'credential_scope_denied' });
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where })).toEqual(before);
        }
      } else {
        const enqueues = machineEnqueues.filter(({ request }) => request.localId === localId);
        expect(enqueues.map(({ request }) => request)).toMatchObject([
          { sessionId, localId, recovery: { kind: 'resume', turnId: secondFailedTurnId ?? failedTurnId,
            originalLocalId: secondFailedTurnId ? firstId : originalId } },
        ]);
        const admittedContinuation = enqueues[0];
        expect(await machineAdmissionTransport(admittedContinuation.request, admittedContinuation.options))
          .toEqual({ status: 'alreadyAccepted', localId });
        expect(requests).toContainEqual({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, status: 200, signed: true });
      }
      expect(requests).toContainEqual({ method: 'GET', url: `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(localId)}/reply`, status: 200, signed: true });
      expect(requests.filter(request => request.url === '/v1/account/encryption/currentness')).toHaveLength(0);
      expect(result).toMatchObject({ kind: 'completed', result: 'private reply', acceptedLocalId: localId });
    });
  });
});

it.each(['running', 'restart before acceptance', 'restart after acceptance'] as const)(
  'honors the first acceptance deadline after initial refusal (%s)', async phase => {
  const timeoutMs = 900;
  const world = await createWorkflow({ durable: true, refuseBeforeAcceptance: true, timeoutMs });
  const control = new AbortController();
  const recoveryControl = new AbortController();
  const waiting = Promise.withResolvers<string>();
  let attemptId: string | undefined;
  const running = world.run(async localId => {
    if (attemptId) waiting.resolve(attemptId);
    else attemptId = await world.settleRecovery(localId, true);
  }, control.signal);
  try {
    expect(await Promise.race([waiting.promise, running])).toBe(attemptId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    expect(await readStep()).toMatchObject({ lifecycle: 'running', reason: 'usage_limit_recovery_waiting' });
    expect((await readStep())?.observationDeadline).toBeUndefined();
    if (phase === 'restart before acceptance') {
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup', recoveryControl.signal);
    }
    const localId = world.sent[0].localId;
    const admit = await world.reserveContinuation(localId, localId, attemptId);
    const acceptedAt = await admit('in_progress');
    await world.reading;
    const observationDeadline = { kind: 'at', expiresAt: new Date(acceptedAt + timeoutMs).toISOString() };
    if (phase === 'restart after acceptance') {
      await vi.waitFor(async () => expect(await readStep()).toMatchObject({ lifecycle: 'running', observationDeadline }));
      control.abort();
      await expect(running).rejects.toThrow('runtime_interrupted');
      world.restart();
      await world.createRecovery()('startup', recoveryControl.signal);
    }
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({
      lifecycle: 'failed', reason: 'workflow_step_timeout',
      execution: { kind: 'session', localInputId: localId },
      observationDeadline,
    }), { timeout: 1_900 });
    expect(world.sent).toHaveLength(1);
  } finally {
    recoveryControl.abort();
    control.abort();
    await Promise.allSettled([running]);
  }
});

it('keeps the first acceptance deadline when an accepted continuation requires another switch', async () => {
  const timeoutMs = 1_200;
  const world = await createWorkflow({ durable: true, refuseBeforeAcceptance: true, timeoutMs });
  const control = new AbortController();
  const next = Promise.withResolvers<string>();
  let acceptedAt: number | undefined;
  const running = world.run(async localId => {
    if (acceptedAt === undefined) {
      acceptedAt = await world.admitContinuation(localId, localId, 'in_progress');
      return;
    }
    await world.admitContinuation(localId, 'second-switch', 'in_progress');
    next.resolve('second-switch');
  }, control.signal);
  try {
    expect(await Promise.race([world.reading, running])).toBe(world.sent[0].localId);
    const { home, reopen } = world.persisted!;
    const first = home.rows().find(row => row.index.parentRecordId === rootRecordId)!;
    const readStep = async () => (await reopen()).readByLogicalInvocation(first.index.id);
    const observationDeadline = { kind: 'at', expiresAt: new Date(acceptedAt! + timeoutMs).toISOString() };
    await vi.waitFor(async () => expect(await readStep()).toMatchObject({ lifecycle: 'running', observationDeadline }));
    world.failAcceptedInput(world.sent[0].localId);
    expect(await Promise.race([next.promise, running])).toBe('second-switch');
    await expect(running).resolves.toMatchObject({ reason: 'workflow_step_timeout' });
    expect(await readStep()).toMatchObject({ lifecycle: 'failed', observationDeadline });
    expect(world.sent).toHaveLength(1);
  } finally {
    control.abort();
    await Promise.allSettled([running]);
  }
});
