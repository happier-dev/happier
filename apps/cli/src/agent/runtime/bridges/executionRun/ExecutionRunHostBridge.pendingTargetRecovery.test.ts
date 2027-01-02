import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyScmRefineSavedSessionV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import axios from 'axios';
import nacl from 'tweetnacl';
import { z } from 'zod/mini';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { ComposerAttachmentInputV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SessionPendingMessageComposerAdmissionPrepareResponseV1Schema } from '@happier-dev/protocol/sessions/userMessageRpc';
import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { SessionAttachmentHandleV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/index';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { waitForSessionMessageReplySettled } from '@/session/services/sessionMessageReply';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2, SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2 } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { openSession } from '@/testkit/engines/host';
import { openServedSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import fastify from 'fastify';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, reloadConfiguration } from '@/configuration';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { type StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

import { withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type { ExecutionRunManagerStartParams, ExecutionRunState } from './executionRunTypes';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { composeExecutionRunWorkerUpdate, deriveExecutionRunWorkerUpdateLocalId } from './executionRunWorkerUpdate';
import { projectExecutionRunSessionUpdateState } from './publicState';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createEmptyBackendExecutionSurfaces, type EngineAdapterResolution, type ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import { createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createLazyExecutionRunHostRuntime } from './hostRuntime/lazy';
import { createNativeSessionBoundary, createVoiceSessionContextLease, createVoiceSessionRuntimeThroughNativeFactory } from './testkit/nativeSessionContext';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { scmRpcOperationContextStorage } from '@/scm/rpc/operationContext';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { buildReviewEngineInventoryItems } from '@/session/actions/inventory/buildReviewEngineInventoryItems';
import type { ExecutionRunAdmittedPendingInputV1, ExecutionRunPendingInputBinding } from '@/api/session/client/transport/sessionClientInteractionApi';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { FeaturesResponseSchema, ScmComparisonSchema, SessionInputAdmissionResultV1Schema, ScmDiffSummaryRefineInputSchema, ExecutionRunGetResponseSchema, readBackendTargetRefV2,
  type SessionInputAdmissionResultV1, type ScmActionExecute } from '@happier-dev/protocol';
import { getAgentStaticModels } from '@happier-dev/agents';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { ReviewProfile } from '@/agent/executionRuns/profiles/review/ReviewProfile';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import type { ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import { ReviewCommentCreateRequestV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ExecutionRunProfileContributionCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { readCliSessionEngineBaselineV1, resolveCliAgentStartContextV1 } from '@/session/actions/resolveCliAgentStartContextV1';
import { createCommittedExecutionRunTranscriptPublisher, type ExecutionRunTranscriptPublisher } from './executionRunTranscriptPublisher';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRetainedPendingHome } from './testkit/retainedPendingHome';
import { SessionMessageReplyPendingHintV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { SessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeBase64, decrypt, encodeBase64, encrypt, encryptLegacy, getRandomBytes } from '@/api/encryption';
import { UserMessageSchema } from '@/api/types';
import { createActionExecutor, ExternalActionRequestEnvelopeV2Schema, openExternalActionRequestV2, prepareExternalActionResponseV2,
  type ActionExecutorContext } from '@happier-dev/protocol';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeExternalActionRequestEnvelopeDigestV1, decodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewWalkthroughResponseSchema } from '@happier-dev/protocol/reviews/reviewNarration';
import { listExecutionRunMarkersForRehydration, readRetainedExecutionRunRecords, reconcileRetainedExecutionRunRecords, releaseRetainedExecutionRunHost, retainExecutionRunStartedSession, writeExecutionRunMarker, retainExecutionRunState, retainExecutionRunWorkerUpdate } from '@/daemon/executionRunRegistry';
import { resolveDaemonExecutionRunBrokerAuthority } from '@/daemon/executionRunBrokerAuthority';
import { restartSessionRunnerOnCurrentRuntime } from '@/daemon/plannedRunnerRestart/restartSessionRunnerOnCurrentRuntime';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { requestConnectedServiceSessionRestartSignal } from '@/daemon/connectedServices/sessionAuthSwitch/requestConnectedServiceSessionRestartSignal';
import type { TrackedSession } from '@/daemon/types';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import { commitRuntimeSessionEvent } from '@/agent/runtime/session/transcripts/publishRuntimeSessionEvent';
import { createHostWorkerUpdatePublication } from '@/agent/runtime/session/contextOnly/hostWorkerUpdatePublication';
import { ApiSessionClient, type ApiSessionClientOptions } from '@/api/session/sessionClient';
import { ApiMachineClient } from '@/api/apiMachine';
import * as installationIdentity from '@/daemon/identity/store';
import { createPlainSessionFixture, createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import * as sessionSockets from '@/api/session/sockets';
import { createStartedSessionReturnObserver } from './startedSessionReturns';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import type { SessionMessageContent } from '@/api/types';
import {
  SessionExecutionRunPendingEnqueueRequestV1Schema,
  SessionPendingExecutionRunEnqueueByMachineRequestV2Schema,
  SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2,
  type SessionExecutionRunPendingEnqueueRequestV1,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

const nativeOpen = vi.hoisted(() => vi.fn<(request: AgentSessionOpenRequest) => Promise<AgentSessionRuntime>>());
const nativeModule = vi.hoisted(() => ({
  cancel: false,
  ready: undefined as Promise<void> | undefined,
  stopOwnedProcess: undefined as (() => Promise<void>) | undefined,
}));
const retainedReadFailure = vi.hoisted(() => ({ armed: false, failed: false }));
const requestRunMaterialization = vi.hoisted(() => vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>());
let nativeComposedSession: ApiSessionClient | undefined;

// The runner-to-daemon transport is the boundary; selection and resume stay real.
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: requestRunMaterialization,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: async (...args: Parameters<typeof actual.readdir>) => {
    if (retainedReadFailure.armed && !retainedReadFailure.failed
      && String(args[0]).endsWith('daemon-execution-runs')) {
      retainedReadFailure.failed = true;
      throw Object.assign(new Error('Transient retained-state read failure'), { code: 'EIO' });
    }
    return actual.readdir(...args);
  } };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

vi.mock('./createExecutionRunBridgeRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./createExecutionRunBridgeRuntime')>();
  return {
    createExecutionRunBridgeRuntime: (options: Parameters<typeof actual.createExecutionRunBridgeRuntime>[0]) => createLazyExecutionRunHostRuntime({
      resolveRuntime: async () => {
        await nativeModule.ready;
        const registry = options.engineRegistry ?? await resolveCliEngineRegistry();
        // The external Agent factory supplies native open/send. Keep the real
        // launch owner, including model/configuration and credential assembly.
        // This synthetic registry has no catalog. Service bindings are checked against the real Agent.
        const catalogEntry = options.connectedServices
          ? (await resolveMergedContributionRegistry({ happyHomeDir: configuration.happyHomeDir })).catalogEntriesById[options.backendId] : undefined;
        const agent: EngineAdapterResolution['agent'] = {
          id: options.backendId, provenance: 'external', source: { kind: 'path' },
          definition: { kindVersion: 1, id: options.backendId, ownedBackendIds: [] },
          ...(catalogEntry ? { catalogEntry } : {}),
        };
        const resolveNativeEngine = async (): Promise<EngineAdapterResolution> => ({
          backendId: options.backendId, agentId: options.backendId, provenance: 'external',
          runtimeOwner: { backendId: options.backendId, selected: {
            kind: 'plugin_engine', ownerId: 'test.agent', provenance: 'external',
          }, candidates: [] },
          backend: projectEngineRuntimeContributionFromAgent(agent, agent.id),
          agent,
          engineAdapter: { runtimeCore: {
            createSessionRuntime: () => { throw new Error('Unexpected parent Session runtime in native child-Run fixture'); },
            createExecutionRunBackend: nativeOptions => {
              if (nativeComposedSession) return createVoiceSessionRuntimeThroughNativeFactory({
                runtime: { sessions: { open: nativeOpen } },
                capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
                modelId: nativeOptions.modelId ?? 'native-default',
                session: nativeComposedSession, runtimeOptions: nativeOptions,
              });
              const runtime = createNativeAgentSessionInteractionHostRuntime({
                runtime: { sessions: { open: nativeOpen } }, options: nativeOptions,
                lease: { pluginId: 'test.agent', pluginVersion: '1.0.0', agentId: 'test.agent', localAgentId: 'agent',
                  occurrenceId: 'native-test-occurrence', isCurrent: () => true },
                sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: nativeModule.cancel },
                createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
              });
              const stopOwnedProcess = nativeModule.stopOwnedProcess;
              return stopOwnedProcess ? { ...runtime, stopOwnedProcesses: stopOwnedProcess } : runtime;
            },
          } },
          executionSurfaces: createEmptyBackendExecutionSurfaces(), diagnostics: [],
        });
        return actual.createExecutionRunBridgeRuntime({ ...options, engineRegistry: {
          ...registry, resolveForBackendId: resolveNativeEngine, resolveForAgentTarget: resolveNativeEngine,
        } });
      },
    }),
  };
});

const TEST_BACKEND_ID = `${'test'}.${'agent'}` as never;
let fixtureRoot: string;
let directory: string;
const bridges: ExecutionRunHostBridge[] = [];
let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtimeFixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
});
afterAll(async () => { await runtimeFixture?.dispose(); });
beforeEach(() => {
  nativeOpen.mockReset();
  requestRunMaterialization.mockReset();
  requestRunMaterialization.mockResolvedValue({ ok: false, error: 'No daemon materialization in this fixture' });
  nativeModule.ready = undefined;
  nativeModule.cancel = false;
  nativeModule.stopOwnedProcess = undefined;
  nativeComposedSession = undefined;
  retainedReadFailure.armed = false;
  retainedReadFailure.failed = false;
  fixtureRoot = mkdtempSync(join(tmpdir(), 'happier-pending-target-'));
  directory = join(fixtureRoot, 'workspace');
  mkdirSync(directory);
  // Keep the Run's changing state outside the Git working tree under review.
  vi.stubEnv('HAPPIER_HOME_DIR', join(fixtureRoot, 'home'));
  // Native startup is the mocked boundary; model admission uses the real offered catalog.
  vi.stubEnv('HAPPIER_CLAUDE_PATH', process.execPath);
  vi.stubEnv('HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED', '0');
  reloadConfiguration();
});
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((manager) => manager.dispose()));
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(fixtureRoot, { recursive: true, force: true });
});


function runState(overrides: Partial<ExecutionRunState> = {}): ExecutionRunState {
  return {
    runId: 'run-1',
    callId: 'call-1',
    sidechainId: 'sidechain-1',
    sessionId: 'session-1',
    depth: 0,
    intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
    backendId: TEST_BACKEND_ID,
    instructions: 'Continue.',
    permissionMode: 'read_only',
    retentionPolicy: 'resumable',
    runClass: 'long_lived',
    ioMode: 'streaming',
    status: 'running',
    startedAtMs: 1,
    resumeHandle: {
      kind: 'provider_session.v1',
      backendTarget: { kind: 'backend', backendId: TEST_BACKEND_ID, sourceKind: 'built_in' },
      providerSessionId: 'provider-session-1',
    },
    ...overrides,
  };
}

type PendingSession = NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['session'];

function createHarness(detached = false, reviewerRole = false, sendAcp: ExecutionRunTranscriptPublisher = async () => {}, sessionId = 'session-1',
  parentSession?: ApiSessionClient,
  onPublicStateUpdated?: ConstructorParameters<typeof ExecutionRunHostBridge>[0]['onPublicStateUpdated'],
  parentPermissionHandler?: ProviderEnforcedPermissionHandler,
  resolution?: { engineRegistry: ResolvedCliEngineRegistry; profileCatalog: ExecutionRunProfileContributionCatalog;
    nativeModelRegistry?: ResolvedCliEngineRegistry['contributions'];
    runtimeAccountId?: string;
    parentModelId?: string | null;
    readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
  }, reviewComments?: ReturnType<typeof createReviewRunCommentService>, runtimeAccountId = resolution?.runtimeAccountId,
  resolveComposerAttachmentForDispatch?: NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['resolveComposerAttachmentForDispatch'],
  returnHome?: { credentials: StoredCredentials; origin: string },
  checkConnectedServicesGenerationCurrent?: ConstructorParameters<typeof ExecutionRunHostBridge>[0]['checkConnectedServicesGenerationCurrent'],
  parentAgentId: 'claude' | 'codex' = 'claude') {
  const reviewer = reviewerRole ? resolveExecutionRunRoleV1({ roleId: 'reviewer',
    accountRoleOverrides: { status: 'ready', overrides: {} } }) : undefined;
  if (reviewerRole && !reviewer) throw new Error('Expected the reviewer role');
  // A bound, admitted Session has readable metadata. Missing metadata cannot
  // prove that the Session is free of an explicit Stop hold.
  const metadata = createTestMetadata(reviewer ? { work: { sessionRolesV1: {
    overrides: {}, notes: '', sessionRoles: { reviewer },
  } } } : {});
  let consume: ExecutionRunPendingInputBinding['consume'] | undefined;
  let wakePendingInput: (() => void) | undefined;
  const acceptedInputs = new Set<string>();
  const inputOutcomes: SessionProviderInputOutcome[] = [];
  const pendingInputs: ExecutionRunAdmittedPendingInputV1[] = [];
  const enqueueSessionUserMessageWithDisposition = vi.fn<ApiSessionClient['enqueueSessionUserMessageWithDisposition']>(
    async (input) => ({ status: 'accepted', localId: input.localId }));
  let observeFirstEnqueuedInput: () => void = () => undefined;
  const firstEnqueuedInput = new Promise<void>(resolve => { observeFirstEnqueuedInput = resolve; });
  const listExecutionRunPendingDeliveryStatuses = vi.fn<NonNullable<PendingSession['listExecutionRunPendingDeliveryStatuses']>>(async () => [
    { localId: 'queued-1', status: 'queued' as const, deliveryStatus: { status: 'queued' as const } },
    { localId: 'blocked-1', status: 'blocked' as const, deliveryStatus: { status: 'blocked' as const, reason: 'session_input_target_unavailable' as const } },
  ]);
  const blockExecutionRunPendingDelivery = vi.fn(async () => true);
  const repeatUntilHomeAnswersImplementation: NonNullable<PendingSession['repeatUntilHomeAnswers']> =
    async (_id, exchange) => await exchange();
  const repeatUntilHomeAnswers = vi.fn<NonNullable<PendingSession['repeatUntilHomeAnswers']>>(repeatUntilHomeAnswersImplementation);
  const runPendingInputWithAdmission: ReturnType<ApiSessionClient['bindExecutionRunPendingInput']>['runPendingInputWithAdmission'] =
    async (signal, operation) => signal.aborted ? undefined : await operation();
  // This online Session boundary acknowledges the publication before the host
  // admits another input; use the same publisher for held-publication scenarios.
  const enqueueAgentMessageCommitted = vi.fn(async (...args: Parameters<ExecutionRunTranscriptPublisher>) => {
    await sendAcp(...args);
    return { persisted: true, delivered: true };
  });
  const manager = new ExecutionRunHostBridge({
    ...(reviewComments ? { reviewComments } : {}),
    checkConnectedServicesGenerationCurrent,
    ...(resolution ? { resolveExecutionRunProfileCatalog: async () => resolution } : {}),
    ...(runtimeAccountId ? { runtimeAccountId } : {}),
    ...(onPublicStateUpdated ? { onPublicStateUpdated } : {}),
    // External Account preference input for this recovery fixture.
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    parentProvider: TEST_BACKEND_ID,
    resolveAccountSettings: async () => ({}),
    cwd: detached || reviewerRole ? directory : process.cwd(),
    // A real parent Session publishes Run rows as its host does.
    ...(parentSession ? { streamedTranscriptSession: parentSession } : {}),
    sendAcp: parentSession ? createCommittedExecutionRunTranscriptPublisher({
      enqueueAgentMessageCommitted: (provider, body, options) => parentSession.enqueueAgentMessageCommitted(provider, body, options),
      readParentToolNormalizationSource: () => null,
    }) : sendAcp,
    ...(!detached ? { sessionInteractionHost: {
      resolveComposerAttachmentForDispatch,
      ...(returnHome ? { readOwnerAccountCredentials: async () => returnHome.credentials } : {}),
      // Parent Agent configuration is an external runtime observation; child selection stays real.
      readAppliedChildSelection: async () => ({ status: 'applied' as const, backendTarget: { kind: 'builtInAgent' as const, agentId: parentAgentId },
        modelId: resolution?.parentModelId === undefined
          ? getAgentStaticModels(parentAgentId, { catalogOnly: true })[0]?.id ?? null
          : resolution.parentModelId,
        connectedServices: null }),
      session: parentSession ?? {
        sessionId,
        ownAccountId: runtimeAccountId ?? 'account-1',
        ...(returnHome ? { getServerBinding: () => ({ serverId: 'return-home', serverUrl: returnHome.origin }) } : {}),
        getMetadataSnapshot: () => metadata,
        updateMetadata: vi.fn(),
        updateAgentState: vi.fn(),
        enqueueAgentMessageCommitted,
        enqueueSessionUserMessageWithDisposition: async input => {
          try {
            return await enqueueSessionUserMessageWithDisposition(input);
          } finally {
            observeFirstEnqueuedInput();
          }
        },
        bindExecutionRunPendingInput: (binding: ExecutionRunPendingInputBinding) => {
          wakePendingInput = () => { if (binding.isCurrent()) binding.wake?.(); };
          consume = input => {
            const admitted = binding.consume(input);
            binding.wake?.();
            return admitted;
          };
          return { getMetadataSnapshot: () => metadata, waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
            shouldAttemptPendingMaterialization: () => pendingInputs.length > 0, reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
            materializeNextPendingMessageSafely: async () => {
              const input = pendingInputs.shift();
              if (!input) return { type: 'no_pending' as const };
              binding.consume(input);
              return { type: 'materialized' as const, localId: input.localId!, seq: null, content: null };
            },
            observeProviderInputSettlement: async (outcome: SessionProviderInputOutcome) => {
              inputOutcomes.push(outcome);
              if (outcome.kind === 'accepted') acceptedInputs.add(outcome.localId);
              return true;
            },
            readHomeConnection: () => 1,
            waitForHomeConnection: async () => {},
            runPendingInputWithAdmission,
            releaseUndeliveredInput: () => {},
            returnInputForPreparation: async () => true,
            readDurableProviderInputAcceptanceV1: async (localId: string) => acceptedInputs.has(localId) ? 'accepted' as const : 'unknown' as const,
            dispose() {} };
        },
        listExecutionRunPendingDeliveryStatuses,
        blockExecutionRunPendingDelivery,
        repeatUntilHomeAnswers,
        // A new process holds no message from before.
        hasPendingProviderInput: () => false,
      },
      machineId: 'machine-1',
      permissionHandler: parentSession
        ? parentPermissionHandler ?? new ProviderEnforcedPermissionHandler(parentSession, { logPrefix: '[Waiter fixture]' })
        : { handleToolCall: vi.fn() },
    } } : {}),
  });
  bridges.push(manager);
  const runs = (manager as unknown as { runs: Map<string, ExecutionRunState> }).runs;
  const controllers = (manager as unknown as { controllers: Map<string, unknown> }).controllers;
  return {
    manager,
    runs,
    controllers,
    listExecutionRunPendingDeliveryStatuses,
    blockExecutionRunPendingDelivery,
    repeatUntilHomeAnswers,
    enqueueAgentMessageCommitted,
    enqueueSessionUserMessageWithDisposition,
    firstEnqueuedInput,
    inputOutcomes,
    pendingInputs,
    notifyPendingTarget: async (runId: string) => {
      // SessionClient.notifyExecutionRunPendingTarget wakes a live binding before
      // notifying the bridge's target-reconciliation listener.
      wakePendingInput?.();
      await manager.reconcilePendingExecutionRunTarget(runId);
    },
    consume: (input: ExecutionRunAdmittedPendingInputV1) => consume?.(input),
  };
}

async function createNarrationHarness(detached: boolean, sendAcp?: ExecutionRunTranscriptPublisher, parentModelId?: string | null) {
  const narrator = 'claude';
  const modelId = getAgentStaticModels(narrator, { catalogOnly: true })[0]!.id;
  const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: runtimeFixture.registry });
  const nativeModelRegistry = await resolveMergedContributionRegistry({ happyHomeDir: configuration.happyHomeDir });
  const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({ resolveAgentIdentity: agentId => {
    const contribution = nativeModelRegistry.agentDefinitionsById.get(agentId);
    return contribution?.pluginId ? { pluginId: contribution.pluginId, localId: contribution.definition.id } : null;
  } });
  // The selected Agent's offered models, its native default included, are an external runtime fact.
  const offered = new Set<string>(['default', ...getAgentStaticModels(narrator, { catalogOnly: true }).map(model => model.id)]);
  const readNativeOfferedModel: NonNullable<ExecutionRunManagerStartParams['readNativeOfferedModel']> = async ({ modelId: requested }) =>
    requested && offered.has(requested) ? { id: requested, name: requested, capabilities: { structuredOutput: 'supported' } } : undefined;
  const harness = createHarness(detached, !detached, sendAcp, undefined, undefined, undefined, undefined, {
    engineRegistry, profileCatalog, nativeModelRegistry, runtimeAccountId: 'account-1', parentModelId, readNativeOfferedModel,
  });
  const listReviewEngines = () => buildReviewEngineInventoryItems({ registrySnapshot: nativeModelRegistry });
  return { harness, narrator, modelId, listReviewEngines };
}

describe('ExecutionRunHostBridge pending target recovery', () => {
  it('does not give back a message of a Run that ended before a restart when its Agent may have taken it', async () => {
    const harness = createHarness();
    harness.runs.set('run-1', runState({ runClass: 'bounded', status: 'cancelled', resumeHandle: null }));
    harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValue([
      { localId: 'maybe-answered', status: 'delivering', deliveryStatus: { status: 'delivering' } },
      { localId: 'never-taken', status: 'queued', deliveryStatus: { status: 'queued' } },
    ]);
    await harness.notifyPendingTarget('run-1');
    expect(harness.blockExecutionRunPendingDelivery.mock.calls).toEqual([['run-1', 'never-taken']]);
  });

  it('ends a retained Run before the replacement host has loaded it, without ending other Runs', async () => {
    const { manager, runs } = createHarness();
    const resting = runState({ admittedAccountId: 'account-1' });
    const colleague = runState({ runId: 'colleague-run', admittedAccountId: 'colleague' });
    const anotherSession = runState({ runId: 'another-session-run', sessionId: 'session-2', admittedAccountId: 'account-1' });
    await Promise.all([resting, colleague, anotherSession].map(releaseRetainedExecutionRunHost));
    runs.set(colleague.runId, colleague);
    expect(runs.has(resting.runId)).toBe(false);

    await manager.dispose('session_closed', true);

    expect(await readRetainedExecutionRunRecords()).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: expect.objectContaining({ runId: resting.runId, status: 'cancelled' }) }),
      expect.objectContaining({ state: expect.objectContaining({ runId: colleague.runId, status: 'running' }) }),
      expect.objectContaining({ state: expect.objectContaining({ runId: anotherSession.runId, status: 'running' }) }),
    ]));
  });

  it('returns input queued for an ended Run while its encrypted Session had no publisher', async () => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const session = await home.createSession('', {
        enqueueImmediately: false, pairedTerminal: true, executionRunPending: true, encrypted: true,
      });
      const { sessionId } = session;
      let unsubscribe: (() => void) | undefined;
      try {
        const original = createHarness(false, false, undefined, sessionId, session.client);
        const occurrenceId = 'resting-occurrence';
        const turnId = 'finished-turn';
        const result = { kind: 'text', value: 'The previous answer' } as const;
        const run = runState({ sessionId, admittedAccountId: session.client.ownAccountId, launch: { cwd: directory }, turnInFlight: false,
          inputTurns: { occurrenceId, last: { turnId, state: 'completed', inputIds: ['finished-input'], result } },
          publishedTurn: { occurrenceId, turnId, status: 'succeeded' },
          latestToolResult: result.value,
        });
        original.runs.set(run.runId, run);
        await retainExecutionRunState(run);
        const waitingId = 'input-before-stop';
        const waitingText = 'This was already waiting';
        await session.enqueueSharedInput(waitingText, { runId: run.runId, localId: waitingId });
        await original.manager.dispose('session_closed', true);
        expect(original.manager.getPublic(run.runId)).toMatchObject({
          status: 'cancelled', inputTurns: { last: { turnId, state: 'completed', result } },
        });
        expect(await session.readPending()).toEqual([expect.objectContaining({ localId: waitingId,
          deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' })]);

        const localId = 'input-between-publishers';
        const text = 'The sender keeps these words';
        await session.restartPublisher({
          retireBeforeDispatch: true,
          readPendingRunTargets: true,
          beforeReplacement: async () => {
            await session.enqueueSharedInput(text, { runId: run.runId, localId });
            expect(await session.readPending()).toEqual(expect.arrayContaining([
              expect.objectContaining({ localId, status: 'queued', deliveryState: null }),
            ]));
          },
        });

        const replacement = createHarness(false, false, undefined, sessionId, session.client);
        unsubscribe = session.client.subscribeExecutionRunPendingTarget(
          runId => replacement.manager.reconcilePendingExecutionRunTarget(runId));
        await vi.waitFor(async () => {
          const pending = await session.readPending();
          expect(pending).toHaveLength(2);
          for (const [id, originalText] of [[waitingId, waitingText], [localId, text]]) {
            const row = pending.find(entry => entry.localId === id);
            expect(row).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' });
            expect(session.openTranscriptContent(row!.content)).toMatchObject({ content: { text: originalText } });
          }
        });
        expect(nativeOpen).not.toHaveBeenCalled();
      } finally {
        unsubscribe?.();
        await session.close();
      }
    } finally { await home.close(); }
  }, 120_000);

  it.each([
    { ending: 'person-stop', status: 'cancelled' },
    { ending: 'person-stop-signal', status: 'cancelled' },
    { ending: 'end-open-runs', status: 'cancelled' },
    { ending: 'idle-exit', status: 'failed' },
    { ending: 'host-signal', status: 'failed' },
  ] as const)('settles a working child Run on $ending as $status', async ({ ending, status }) => {
    const { manager, runs, blockExecutionRunPendingDelivery } = createHarness();
    runs.set('run-1', runState({ admittedAccountId: 'account-1' }));
    const base = createLifecycleParams();
    const session = Object.assign(base.session, {
      wasStoppedByPerson: () => ending === 'person-stop-signal',
      disposeExecutionRuns: manager.dispose.bind(manager),
    });
    let stop: (() => Promise<void>) | undefined;
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let releaseLoop: () => void = () => undefined;
    const promptLoop = new Promise<void>(resolve => { releaseLoop = resolve; });
    const running = runSessionLoopLifecycle({ ...base, session, runtimeDirectory: directory,
      config: { ...base.config, onRuntimeStopReady: value => { stop = value; } },
      deps: { ...base.deps, runPermissionModePromptLoopFn: async () => { await promptLoop; },
        registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller',
            sessionExitReport: null, exit: releaseLoop });
          return termination;
        },
      },
    });
    try {
      await vi.waitFor(() => expect(stop).toBeTypeOf('function'));
      if (!stop || !termination) throw new Error('Expected the runner Stop controls');
      if (ending === 'person-stop') await stop();
      else {
        termination.requestTermination(ending === 'idle-exit' ? { kind: 'exit', code: 0 } : { kind: 'signal', signal: 'SIGTERM',
          ...(ending === 'end-open-runs' ? { endOpenRuns: true as const } : {}) });
        await termination.whenTerminated;
      }
      expect(manager.getPublic('run-1')).toMatchObject({ status });
      if (ending === 'end-open-runs') {
        await vi.waitFor(() => expect(blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1'));
        expect(base.session.settleExplicitStopTurn).not.toHaveBeenCalled();
        expect(base.runtime.resetOrDisposeRuntime).toHaveBeenCalledWith('host_shutdown');
      }
      if (status === 'failed') {
        expect(manager.getPublic('run-1')?.error?.code).toBe('execution_run_host_lost');
      } else {
        expect(manager.getPublic('run-1')?.error).toBeUndefined();
      }
    } finally {
      releaseLoop();
      await running;
    }
  });

  it('retains a typed pre-effect refusal for explicit recovery of an unavailable bounded Run', async () => {
    const harness = createHarness();
    harness.runs.set('run-1', runState({ runClass: 'bounded', status: 'failed', resumeHandle: null,
      error: { code: 'agent_isolation_unavailable', message: 'Agent placement unavailable' } }));
    const recoveryStatus = {
      localId: 'recovery-input', status: 'queued' as const, deliveryStatus: { status: 'queued' as const },
      requestedAction: { v: 2 as const, kind: 'recover_execution_run' as const },
    };
    harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValue([recoveryStatus]);
    expect(harness.manager.getPublic('run-1')).toMatchObject({ lifecycle: { state: 'unavailable' } });
    await harness.notifyPendingTarget('run-1');
    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledExactlyOnceWith('run-1', 'recovery-input');
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'failed', error: { code: 'agent_isolation_unavailable' } });
  });

  it.each([true, false])('delivers explicit recovery queued during retirement only when native process exit is verified (%s)', async (exitVerified) => {
    const harness = createHarness();
    const { manager } = harness;
    const retireProcess = Promise.withResolvers<void>();
    const releaseStarted = Promise.withResolvers<void>();
    const providerDisposed = Promise.withResolvers<void>();
    const startTurn = Promise.withResolvers<void>();
    const localId = 'explicit-recovery-during-exit';
    const ordinaryLocalId = 'ordinary-input-during-exit';
    let homeExchangeTail = Promise.resolve();
    const repeatUntilHomeAnswers: NonNullable<PendingSession['repeatUntilHomeAnswers']> = async (_id, exchange) => {
      // The Home transport serializes exchanges in the Session's publication order.
      const answer = homeExchangeTail.then(() => exchange());
      homeExchangeTail = answer.catch(() => {});
      await answer;
    };
    harness.repeatUntilHomeAnswers.mockImplementation(repeatUntilHomeAnswers);
    const requestedAction = { v: 2, kind: 'recover_execution_run' } as const;
    const observedInputs: string[][] = [];
    const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
    let starter: Awaited<ReturnType<typeof manager.start>>;
    let finishInitialTurn: (() => void) | undefined;
    let requestedStop = false;
    nativeModule.stopOwnedProcess = async () => {
      if (requestedStop) return;
      requestedStop = true;
      // A person sends explicit recovery while the old native process is exiting.
      harness.pendingInputs.push({ role: 'user', content: { type: 'text', text: 'Continue the work' }, localId,
        authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send', pendingRequestedAction: requestedAction });
      if (!exitVerified) harness.pendingInputs.push({ role: 'user', content: { type: 'text', text: 'One more detail' },
        localId: ordinaryLocalId, authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' });
      releaseStarted.resolve();
      await retireProcess.promise;
      if (!exitVerified) throw new Error('Could not verify process exit');
    };
    harness.listExecutionRunPendingDeliveryStatuses.mockImplementation(async () => harness.pendingInputs.map(input => ({
      localId: input.localId!, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction: input.pendingRequestedAction,
    })));
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) {
          emit = listener;
          emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          observedInputs.push([...input.inputIds]);
          const { turnId } = input.delivery;
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
          const finishTurn = () => {
            emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({
              runRef: { runId: starter.runId, callId: starter.callId, backendId: 'claude', backendTarget },
              summary: 'Completed', deliverables: [], generatedAtMs: 1,
            }) });
            emit?.({ ...event(), kind: 'turn-complete', turnId });
          };
          if (input.inputIds.includes('initial-input')) {
            finishInitialTurn = finishTurn;
            startTurn.resolve();
          } else {
            finishTurn();
          }
          return { status: 'admitted' };
        },
        async dispose() { if (request.kind === 'create') providerDisposed.resolve(); },
      };
    });
    try {
      starter = await manager.start({ sessionId: 'session-1', cwd: directory, intent: 'delegate', backendTarget,
        instructions: 'Initial input', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'request_response', localInputId: 'initial-input' });
      await startTurn.promise;
      const terminal = manager.waitForTerminal(starter.runId);
      finishInitialTurn!();
      await releaseStarted.promise;
      await providerDisposed.promise;
      expect(observedInputs).toEqual([['initial-input']]);
      expect(manager.getPublic(starter.runId)).toMatchObject({ status: 'succeeded', lifecycle: { state: 'recovering' } });
      let laterWriteCommitted = false;
      void harness.repeatUntilHomeAnswers('later-session-write', async () => { laterWriteCommitted = true; });
      await vi.waitFor(() => expect(laterWriteCommitted).toBe(true));
      retireProcess.resolve();
      await terminal;
      if (exitVerified) await vi.waitFor(() => expect(observedInputs).toEqual([['initial-input'], [localId]]));
      else {
        expect(observedInputs).toEqual([['initial-input']]);
        expect(harness.pendingInputs[0]).toMatchObject({ localId });
        await vi.waitFor(() => expect(harness.blockExecutionRunPendingDelivery)
          .toHaveBeenCalledExactlyOnceWith(starter.runId, ordinaryLocalId));
        expect(manager.getPublic(starter.runId)).toMatchObject({ lifecycle: { state: 'recovering' } });
      }
    } finally {
      retireProcess.resolve();
    }
  });

  it.each([
    { kind: 'helper returns', count: 2, gap: 0 },
    { kind: 'helper returns', count: 3, gap: 0 },
    { kind: 'helper returns', count: 2, gap: 0, outage: 502, stopBeforeRestart: true, end: 'after Stop, restart and HTTP 502' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 503, stopBeforeRestart: true, end: 'after Stop, restart and HTTP 503' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 504, stopBeforeRestart: true, end: 'after Stop, restart and HTTP 504' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 'no connection', stopBeforeRestart: true, end: 'after Stop, restart and lost connection' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 502, stopBeforeRestart: false, end: 'after restart and HTTP 502' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 503, stopBeforeRestart: false, end: 'after restart and HTTP 503' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 504, stopBeforeRestart: false, end: 'after restart and HTTP 504' },
    { kind: 'helper returns', count: 2, gap: 0, outage: 'no connection', stopBeforeRestart: false, end: 'after restart and lost connection' },
    { kind: 'person follow-ups', count: 2, gap: 0 },
    { kind: 'person follow-ups', count: 2, gap: 1500 },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'normally' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from cancel turn' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with Home silent' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with a waiting helper' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with a waiting helper after host replacement', outage: 503 },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with a waiting helper and an Automation' },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with report first queued', queuedOrder: 'report first', replaceHost: false },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with person first queued', queuedOrder: 'person first', replaceHost: false },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with report first queued across host replacement', queuedOrder: 'report first', replaceHost: true },
    { kind: 'person follow-ups', count: 2, gap: 0, end: 'from Stop with person first queued across host replacement', queuedOrder: 'person first', replaceHost: true },
  ] as const)('answers $count $kind sent $gap ms apart after a bounded Run rests ($end)', async ({ kind, count, gap, ...scenario }) => {
    const end = 'end' in scenario ? scenario.end : undefined;

    const queuedOrder = 'queuedOrder' in scenario ? scenario.queuedOrder : undefined;
    const replaceHost = 'replaceHost' in scenario ? scenario.replaceHost : end === 'from Stop with a waiting helper after host replacement';
    const automationAfterStop = end === 'from Stop with a waiting helper and an Automation';
    const outage = 'outage' in scenario ? scenario.outage : undefined;
    const restartBeforeReturns = 'stopBeforeRestart' in scenario;
    const stoppedBeforeReturns = restartBeforeReturns && scenario.stopBeforeRestart === true;
    const failNextStopRead = (sessionId: string, sidechainId: string) => {
      const get = vi.mocked(axios.get).getMockImplementation()!;
      let failed = false;
      vi.mocked(axios.get).mockImplementation(async (url, ...args) => {
        const { pathname, searchParams } = new URL(String(url));
        if (!failed && pathname === `/v1/sessions/${sessionId}/messages` && searchParams.get('sidechainId') === sidechainId
          && searchParams.get('roles')?.includes('event')) {
          failed = true;
          if (outage === 'no connection') throw Object.assign(new Error('Home connection lost'), {
            code: 'ECONNRESET', isAxiosError: true,
          });
          return { status: outage, data: 'Home unavailable' };
        }
        return await get(url, ...args);
      });
      return () => failed;
    };
    const hasWaitingHelper = queuedOrder !== undefined || replaceHost || automationAfterStop || end === 'from Stop with a waiting helper';
    nativeModule.cancel = Boolean(end && kind === 'person follow-ups') || stoppedBeforeReturns;
    let oldPublisherCannotClaim = false;
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
        executionRunPending: true, hostReturnedAnswers: true,
        dropSocketRequest: event => oldPublisherCannotClaim && event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2 });
      const { sessionId } = session;
      const openHost = () => createHarness(false, false, undefined, sessionId, session.client,
        undefined, undefined, undefined, undefined, session.accountId);
      let { manager, notifyPendingTarget } = openHost();
      // The test owns the Run bridge. Keep the client's normal wake of its live binding.
      session.client['executionRunPendingTargetListeners'].clear();
      let noticeError: unknown;
      let replacingPublisher = false;
      const previousQueue = new Map<string, string>();
      const notices = setInterval(() => {
        void session.readPending().then(rows => {
          if (replacingPublisher) return;
          const runIds = new Set(rows.map(row => row.targetExecutionRunId));
          for (const id of runIds) {
            if (!id) continue;
            const queue = JSON.stringify(rows.filter(row => row.targetExecutionRunId === id)
              .map(row => [row.localId, row.deliveryState]));
            if (previousQueue.get(id) === queue) continue;
            previousQueue.set(id, queue);
            session.client['notifyExecutionRunPendingTarget'](id);
            void notifyPendingTarget(id).catch(error => { noticeError ??= error; });
          }
        }).catch(error => { noticeError ??= error; });
      }, 150);
      const provider = new Map<string, ReturnType<typeof createNativeSessionBoundary>>();
      nativeOpen.mockImplementation(request => {
        if (request.kind === 'resume') return provider.get(request.providerSessionId)!.open(request);
        const id = `provider-run-${provider.size}`;
        const native = createNativeSessionBoundary(() => id);
        provider.set(id, native);
        return native.open(request);
      });
      const start = async (label: string, parentRunId?: string) => {
        const run = await manager.start({ sessionId, cwd: directory, instructions: label, intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
          retentionPolicy: parentRunId ? 'ephemeral' : 'resumable', runClass: 'bounded', ioMode: 'request_response',
          localInputId: `start-${label}`, launchOrigin: { kind: 'session', sessionId, startedBy: {} },
          ...(parentRunId ? { workerUpdateParentRunId: parentRunId } : {}) });
        const findNative = () => [...provider.values()].find(native => native.inputs.some(input => input.inputIds.includes(`start-${label}`)));
        await vi.waitFor(() => expect(findNative()).toBeDefined(), { timeout: 8000 });
        return { runId: run.runId, native: findNative()! };
      };
      const answer = (summary: string) => JSON.stringify({
        runRef: { runId: 'native-run', callId: 'native-call', backendId: 'claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
        summary, deliverables: [], generatedAtMs: 1,
      });
      try {
        const starter = await start('starter');
        const helpers = [];
        if (kind === 'helper returns' && !restartBeforeReturns) {
          for (let index = 0; index < count; index++) helpers.push(await start(`helper-${index}`, starter.runId));
        }
        const original = manager.get(starter.runId)!;
        if (stoppedBeforeReturns) {
          expect(await manager.stop(starter.runId, original, { stoppedByPerson: true })).toMatchObject({ ok: true });
        } else {
          starter.native.complete(answer('First answer'));
        }
        await manager.waitForTerminal(starter.runId);
        expect(manager.getPublic(starter.runId)?.status).toBe(stoppedBeforeReturns ? 'cancelled' : 'succeeded');
        await starter.native.whenDisposed();
        let sawFailedRead: (() => boolean) | undefined;
        if (restartBeforeReturns) {
          await manager.dispose();
          await session.restartPublisher({ retireBeforeDispatch: true });
          session.client['executionRunPendingTargetListeners'].clear();
          ({ manager, notifyPendingTarget } = openHost());
          await manager.recoverRetainedRuns();
          for (let index = 0; index < count; index++) helpers.push(await start(`helper-${index}`, starter.runId));
          sawFailedRead = failNextStopRead(sessionId, original.sidechainId);
        }
        const messages = Array.from({ length: count }, (_, index) => `returning-message-${index}`);
        if (kind === 'helper returns') {
          for (const [index, helper] of helpers.entries()) {
            helper.native.complete(answer(messages[index]!));
            if (stoppedBeforeReturns) await manager.waitForTerminal(helper.runId);
          }
          await Promise.all(helpers.map(helper => manager.waitForTerminal(helper.runId)));
          if (sawFailedRead) await vi.waitFor(() => expect(sawFailedRead!()).toBe(true), { timeout: 8000 });
          if (stoppedBeforeReturns) {
            expect(manager.getPublic(starter.runId)?.status).toBe('cancelled');
            expect(starter.native.inputs).toHaveLength(1);
            expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId)).toEqual([]);
            const personId = 'person-resumes-after-outage';
            await session.enqueueOwnerInput(personId, undefined,
              withParticipantRecipientV1({}, { kind: 'execution_run', runId: starter.runId }),
              { v: 2, kind: 'recover_execution_run' }, { runId: starter.runId, localId: personId });
            await vi.waitFor(() => {
              expect(starter.native.inputs).toHaveLength(2);
              const resumed = starter.native.inputs[1]!;
              expect(resumed.inputIds).toContain(personId);
              expect(resumed.input.text.match(/returning-message-\d+/gu)).toEqual(messages);
            }, { timeout: 8000 });
            starter.native.complete(answer('Resumed answer'));
            await manager.waitForTerminal(starter.runId);
            expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId)).toEqual([]);
            return;
          }
        } else {
          const send = async (localId: string, recover = true) => {
            expect(await session.client.enqueueSessionUserMessageWithDisposition({
              localId, text: localId, recipient: { kind: 'execution_run', runId: starter.runId },
              requestedAction: recover ? { v: 2, kind: 'recover_execution_run' } : { v: 1, kind: 'enqueue' },
            })).toMatchObject({ status: 'accepted' });
          };
          const first = send(messages[0]!);
          if (end) {
            await first;
            await vi.waitFor(async () => {
              expect(starter.native.inputs).toHaveLength(2);
              expect(await session.client.readDurableProviderInputAcceptanceV1(messages[0]!, starter.runId)).toBe('accepted');
              expect(manager.getPublic(starter.runId)?.inputTurns?.current?.state).toBe('active');
            }, { timeout: 8000 });
            expect(starter.native.opens.at(-1)).toMatchObject({ kind: 'resume' });
            const stopAsPerson = () => {
              const admittedRun = manager.get(starter.runId);
              if (!admittedRun) throw new Error('Expected the reopened Run before stopping it');
              return manager.stop(starter.runId, admittedRun, { stoppedByPerson: true });
            };
            if (end === 'from Stop with Home silent') {
              const pendingCount = Promise.withResolvers<Awaited<ReturnType<typeof session.client.listExecutionRunPendingDeliveryStatuses>>>();
              // The Home call started by Stop has no answer until after Stop returns.
              const count = vi.spyOn(session.client, 'listExecutionRunPendingDeliveryStatuses').mockImplementationOnce(() => pendingCount.promise);
              const stopped = vi.fn();
              const stopping = stopAsPerson().then(stopped);
              try {
                await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith({ ok: true }));
                expect(count).toHaveBeenCalledWith(starter.runId);
              } finally {
                pendingCount.resolve([]);
                await stopping;
                count.mockRestore();
              }
              await manager.waitForTerminal(starter.runId);
              await starter.native.whenDisposed();
              await send(messages[1]!);
            } else if (hasWaitingHelper) {
              const enqueuePersonBeforeStop = () => session.enqueueOwnerInput(messages[1]!, undefined,
                withParticipantRecipientV1({}, { kind: 'execution_run', runId: starter.runId }),
                { v: 1, kind: 'enqueue' }, { runId: starter.runId, localId: messages[1]! });
              if (queuedOrder === 'person first') await enqueuePersonBeforeStop();
              const helper = await start('waiting-helper', starter.runId);
              helper.native.complete(answer('Helper answer'));
              await manager.waitForTerminal(helper.runId);
              await vi.waitFor(async () => {
                expect(await session.client.listExecutionRunPendingDeliveryStatuses(starter.runId)).toEqual(expect.arrayContaining([
                  expect.objectContaining({ startedWorkReturnAdmitted: true, deliveryStatus: { status: 'queued' } }),
                ]));
              }, { timeout: 8000 });
              if (queuedOrder === 'report first') await enqueuePersonBeforeStop();
              if (queuedOrder) {
                const queue = await session.client.listExecutionRunPendingDeliveryStatuses(starter.runId);
                const person = expect.objectContaining({ localId: messages[1], personMessageAt: expect.any(Number),
                  status: 'queued', requestedAction: { v: 1, kind: 'enqueue' } });
                const report = expect.objectContaining({ startedWorkReturnAdmitted: true, status: 'queued' });
                expect(queue).toEqual(queuedOrder === 'report first' ? [report, person] : [person, report]);
                if (replaceHost) {
                  // Lose old-host claim requests at the transport, while letting the Stop reach Home.
                  oldPublisherCannotClaim = true;
                  replacingPublisher = true;
                }
                expect(await stopAsPerson()).toMatchObject({ ok: true });
                if (replaceHost) {
                  await vi.waitFor(() => expect(manager.getPublic(starter.runId)?.status).toBe('cancelled'), { timeout: 8000 });
                  await starter.native.whenDisposed();
                  expect(starter.native.inputs).toHaveLength(2);
                  const unclaimed = queue.map(({ localId }) => expect.objectContaining({ localId, deliveryState: null }));
                  const expectUnclaimed = async (stage: string) => {
                    expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId), stage)
                      .toEqual(unclaimed);
                  };
                  await expectUnclaimed('after the old Run stops, before publisher retirement');
                  await manager.dispose();
                  await session.restartPublisher({ retireBeforeDispatch: true, beforeReplacement: async () => {
                    await expectUnclaimed('after publisher retirement, before a replacement can claim');
                    oldPublisherCannotClaim = false;
                  } });
                  session.client['executionRunPendingTargetListeners'].clear();
                  ({ manager, notifyPendingTarget } = openHost());
                  await manager.recoverRetainedRuns();
                  previousQueue.delete(starter.runId);
                  replacingPublisher = false;
                }
              } else {
                expect(await stopAsPerson()).toMatchObject({ ok: true });
                await vi.waitFor(() => {
                  expect(starter.native.inputs).toHaveLength(2);
                  expect(manager.getPublic(starter.runId)?.status).toBe('cancelled');
                }, { timeout: 8000 });
                await starter.native.whenDisposed();
                if (replaceHost) {
                  const sidechainId = manager.get(starter.runId)?.sidechainId;
                  if (!sidechainId) throw new Error('Expected the lead Run sidechain');
                  const signal = new AbortController().signal;
                  await expect(session.client.readWhetherPersonStoppedSinceInput(signal, { sidechainId })).resolves.toBe(true);
                  const expectQueuedReport = async (stage: string) => {
                    expect(await session.client.listExecutionRunPendingDeliveryStatuses(starter.runId), stage).toEqual([
                      expect.objectContaining({ startedWorkReturnAdmitted: true, deliveryStatus: { status: 'queued' } }),
                    ]);
                  };
                  replacingPublisher = true;
                  await expectQueuedReport('before disposing the Run host');
                  await manager.dispose();
                  await expectQueuedReport('after disposing the Run host');
                  const retained = (await readRetainedExecutionRunRecords()).find(record => record.state.runId === starter.runId);
                  expect(retained?.state).toMatchObject({ status: 'cancelled', terminalOccurrenceId: expect.any(String),
                    resumeHandle: { kind: 'provider_session.v1' } });
                  await session.restartPublisher({ retireBeforeDispatch: true, beforeReplacement: async () => {
                    expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId),
                      'after closing the old publisher').toEqual([expect.objectContaining({ deliveryState: null })]);
                  } });
                  session.client['executionRunPendingTargetListeners'].clear();
                  await expectQueuedReport('after registering the new publisher');
                  await expect(session.client.readWhetherPersonStoppedSinceInput(signal, { sidechainId })).resolves.toBe(true);
                  ({ manager, notifyPendingTarget } = openHost());
                  await manager.recoverRetainedRuns();
                  expect(manager.getPublic(starter.runId)).toMatchObject({ status: 'cancelled', lifecycle: { state: 'recoverable_with_input' } });
                  const sawFailure = failNextStopRead(sessionId, sidechainId);
                  await notifyPendingTarget(starter.runId);
                  expect(sawFailure()).toBe(true);
                  await expectQueuedReport('after reconciling on the new Run host');
                  replacingPublisher = false;
                }
                const stored = await session.client.listExecutionRunPendingDeliveryStatuses(starter.runId);
                expect(stored).toEqual([
                  expect.objectContaining({ startedWorkReturnAdmitted: true, deliveryStatus: { status: 'queued' } }),
                ]);
                expect(starter.native.inputs).toHaveLength(2);
                if (automationAfterStop) {
                  const automationId = await session.enqueueOwnerAutomationInput('Automation follow-up', {
                    runId: starter.runId,
                    messageMeta: withParticipantRecipientV1({}, { kind: 'execution_run', runId: starter.runId }),
                  });
                  await notifyPendingTarget(starter.runId);
                  expect(await session.readPending()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ localId: automationId, deliveryState: 'blocked',
                      deliveryBlockedReason: 'session_input_target_unavailable' }),
                  ]));
                  expect((await session.client.listExecutionRunPendingDeliveryStatuses(starter.runId))
                    .filter(entry => entry.startedWorkReturnAdmitted)).toEqual(stored);
                  expect(starter.native.inputs).toHaveLength(2);
                  return;
                }
                await session.enqueueOwnerInput(messages[1]!, undefined,
                  withParticipantRecipientV1({}, { kind: 'execution_run', runId: starter.runId }),
                  { v: 2, kind: 'recover_execution_run' }, { runId: starter.runId, localId: messages[1]! });
              }
            } else {
              await send(messages[1]!, false);
              expect(await session.readPending()).toEqual(expect.arrayContaining([
                expect.objectContaining({ localId: messages[1], deliveryState: null }),
              ]));
              if (end === 'from Stop') {
                expect(await stopAsPerson()).toMatchObject({ ok: true });
              } else if (end === 'from cancel turn') {
                const { occurrenceId, current } = manager.getPublic(starter.runId)!.inputTurns!;
                expect(await manager.cancelCurrentTurn(starter.runId, {
                  occurrenceId: occurrenceId!, turnId: current!.turnId, stoppedByPerson: true,
                })).toMatchObject({ ok: true });
              } else {
                starter.native.complete(answer('Second answer'));
              }
            }
          } else if (gap) {
            await first;
            await new Promise(resolve => setTimeout(resolve, gap));
            await send(messages[1]!);
          } else {
            await Promise.all([first, send(messages[1]!)]);
          }
        }
        for (let index = end && kind === 'person follow-ups' ? 1 : 0; index < count; index++) {
          await vi.waitFor(async () => {
            expect(noticeError).toBeUndefined();
            expect(manager.getPublic(starter.runId)?.status).not.toBe('failed');
            const queued = (await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId);
            expect(starter.native.inputs, JSON.stringify(queued.map(row => [row.localId, row.deliveryState, row.deliveryBlockedReason])))
              .toHaveLength(index + 2);
          }, { timeout: 8000 });
          if (queuedOrder === 'report first') {
            expect(starter.native.inputs.at(-1)?.input.text).toContain('Helper answer');
          } else if (queuedOrder === 'person first') {
            expect(starter.native.inputs.at(-1)?.inputIds).toContain(messages[1]);
          }
          // Give Home time to send further notices while the reopened turn is still active.
          await new Promise(resolve => setTimeout(resolve, 750));
          expect(manager.getPublic(starter.runId)?.status).toBe('running');
          expect(starter.native.inputs).toHaveLength(index + 2);
          starter.native.complete(answer(`Answer ${index}`));
        }
        if (hasWaitingHelper) {
          await vi.waitFor(async () => {
            const remaining = (await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId);
            expect(starter.native.inputs, JSON.stringify(remaining.map(row => [row.localId, row.deliveryState, row.deliveryBlockedReason])))
              .toHaveLength(count + 2);
            if (queuedOrder === 'report first') {
              expect(starter.native.inputs.at(-1)?.inputIds).toContain(messages[1]);
            } else {
              expect(starter.native.inputs.at(-1)?.input.text).toContain('Helper answer');
            }
            expect(await session.client.readDurableProviderInputAcceptanceV1(messages[1]!, starter.runId)).toBe('accepted');
          }, { timeout: 8000 });
          starter.native.complete(answer('Answer to the next queued message'));
        }
        await manager.waitForTerminal(starter.runId);
        expect(manager.getPublic(starter.runId)?.status).toBe('succeeded');
        if (queuedOrder) {
          expect(session.packets.filter(packet => packet.event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2
            && JSON.stringify(packet.request).includes('session_input_target_unavailable'))).toEqual([]);
        }
        const delivered = starter.native.inputs.slice(1).map(input => input.input.text);
        expect(delivered.flatMap(text => text.match(/returning-message-\d+/gu) ?? []).sort()).toEqual(messages);
        if (hasWaitingHelper) expect(delivered.flatMap(text => text.match(/Helper answer/gu) ?? [])).toEqual(['Helper answer']);
        expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId)).toEqual([]);
      } finally {
        clearInterval(notices);
        await manager.dispose();
        await session.close();
      }
    } finally {
      await home.close();
    }
  }, 50_000);

  it.each([
    { kind: 'helper returns', count: 1, saveDelay: 0, attempt: 1 },
    { kind: 'helper returns', count: 1, saveDelay: 4000, attempt: 1 },
    { kind: 'helper returns', count: 3, saveDelay: 4000, attempt: 1 },
    { kind: 'helper returns', count: 3, saveDelay: 4000, attempt: 2 },
    { kind: 'helper returns', count: 3, saveDelay: 4000, attempt: 3 },
    { kind: 'helper return during preparation', count: 2, saveDelay: 0, attempt: 1 },
  ] as const)('answers $count $kind from a bounded Run (save $saveDelay ms, attempt $attempt)', async ({ kind, count, saveDelay }) => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const withPreparation = kind === 'helper return during preparation';
      const attachment = ComposerAttachmentInputV1Schema.parse({
        v: 1, instanceId: 'review-quote', attachment: { pluginId: 'happier.review', localId: 'comment' },
        key: 'quote', value: { comment: 'Quoted review detail' }, presentation: { label: 'Review', typeLabel: 'Comment' },
      });
      const transformSessionInputBeforeCommit: ApiSessionClientOptions['transformSessionInputBeforeCommit'] = withPreparation
        ? async payload => ({ ...payload, preparedComposerAttachments: [attachment] }) : undefined;
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
        executionRunPending: true, hostReturnedAnswers: true,
        // The plugin prepared the attachment when the person composed the message.
        transformSessionInputBeforeCommit,
      });
      const { sessionId } = session;
      let preparationAttempted = false;
      let attachmentReady = false;
      const { manager, notifyPendingTarget } = createHarness(false, false, undefined, sessionId, session.client,
        undefined, undefined, undefined, undefined, undefined, withPreparation ? async () => {
          if (attachmentReady) return { attachments: [{ instanceId: attachment.instanceId, status: 'ready', context: 'Quoted review detail' }] };
          preparationAttempted = true;
          return { attachments: [{ instanceId: attachment.instanceId, status: 'unavailable', retryable: true }] };
        } : undefined);
      // The test owns the Run bridge. Keep the client's normal wake of its live binding.
      session.client['executionRunPendingTargetListeners'].clear();
      const initialAnswer = 'The starter saves this initial answer';
      const saving = Promise.withResolvers<void>();
      const saved = Promise.withResolvers<void>();
      const commit = session.client.enqueueAgentMessageCommitted.bind(session.client);
      const enqueueAgentMessageCommitted: NonNullable<ApiSessionClient['enqueueAgentMessageCommitted']> = async (provider, body, options) => {
        if (saveDelay && (body.type === 'message' || body.type === 'tool-result') && JSON.stringify(body).includes(initialAnswer)) {
          saving.resolve();
          await saved.promise;
        }
        return await commit(provider, body, options);
      };
      const transcript = vi.spyOn(session.client, 'enqueueAgentMessageCommitted').mockImplementation(enqueueAgentMessageCommitted);
      let targetRun: string | undefined;
      let noticeError: unknown;
      const previousQueue = new Map<string, string>();
      const notices = setInterval(() => {
        void session.readPending().then(rows => {
          const runIds = new Set(rows.map(row => row.targetExecutionRunId));
          if (saveDelay && targetRun) runIds.add(targetRun);
          for (const id of runIds) {
            if (!id) continue;
            const queue = JSON.stringify(rows.filter(row => row.targetExecutionRunId === id)
              .map(row => [row.localId, row.deliveryState]));
            if (!saveDelay && previousQueue.get(id) === queue) continue;
            previousQueue.set(id, queue);
            session.client['notifyExecutionRunPendingTarget'](id);
            void notifyPendingTarget(id).catch(error => { noticeError ??= error; });
          }
        }).catch(error => { noticeError ??= error; });
      }, 150);
      const provider = new Map<string, ReturnType<typeof createNativeSessionBoundary>>();
      nativeOpen.mockImplementation(request => {
        if (request.kind === 'resume') return provider.get(request.providerSessionId)!.open(request);
        const id = `provider-run-${provider.size}`;
        const native = createNativeSessionBoundary(() => id);
        provider.set(id, native);
        return native.open(request);
      });
      const start = async (label: string, parentRunId?: string) => {
        const run = await manager.start({ sessionId, cwd: directory, instructions: label, intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
          retentionPolicy: parentRunId ? 'ephemeral' : 'resumable', runClass: 'bounded', ioMode: 'request_response',
          localInputId: `start-${label}`, launchOrigin: { kind: 'session', sessionId, startedBy: {} },
          ...(parentRunId ? { workerUpdateParentRunId: parentRunId } : {}) });
        const findNative = () => [...provider.values()].find(native => native.inputs.some(input => input.inputIds.includes(`start-${label}`)));
        await vi.waitFor(() => expect(findNative()).toBeDefined(), { timeout: 8000 });
        return { runId: run.runId, native: findNative()! };
      };
      const answer = (summary: string) => JSON.stringify({
        runRef: { runId: 'native-run', callId: 'native-call', backendId: 'claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
        summary, deliverables: [], generatedAtMs: 1,
      });
      try {
        const starter = await start('starter');
        targetRun = starter.runId;
        const helpers = [];
        const helperCount = withPreparation ? 1 : count;
        for (let index = 0; index < helperCount; index++) helpers.push(await start(`helper-${index}`, starter.runId));
        starter.native.complete(answer(initialAnswer));
        if (saveDelay) {
          await saving.promise;
          expect(manager.getPublic(starter.runId)?.status).toBe('running');
        } else {
          await manager.waitForTerminal(starter.runId);
          expect(manager.getPublic(starter.runId)?.status).toBe('succeeded');
          await starter.native.whenDisposed();
        }
        const messages = Array.from({ length: count }, (_, index) => `returning-message-${index}`);
        if (!withPreparation) {
          for (const [index, helper] of helpers.entries()) helper.native.complete(answer(messages[index]!));
          if (saveDelay) {
            await new Promise(resolve => setTimeout(resolve, saveDelay));
            expect(starter.native.inputs).toHaveLength(1);
            expect(manager.getPublic(starter.runId)?.status).toBe('running');
            saved.resolve();
          }
          await Promise.all(helpers.map(helper => manager.waitForTerminal(helper.runId)));
        } else {
          const firstInputId = messages[0]!;
          expect(await session.client.enqueueSessionUserMessageWithDisposition({
            localId: firstInputId, text: firstInputId, recipient: { kind: 'execution_run', runId: starter.runId },
            requestedAction: { v: 2, kind: 'recover_execution_run' },
            meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments: [attachment] } },
          })).toMatchObject({ status: 'accepted' });
          await vi.waitFor(() => expect(preparationAttempted).toBe(true), { timeout: 5000 });
          const queuedForStarter = async () => (await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId);
          await vi.waitFor(async () => expect(await queuedForStarter()).toEqual([
            expect.objectContaining({ localId: firstInputId, deliveryState: null }),
          ]));
          const helper = helpers[0]!;
          helper.native.complete(answer(messages[1]!));
          await manager.waitForTerminal(helper.runId);
          await vi.waitFor(async () => expect(await queuedForStarter()).toEqual(expect.arrayContaining([
            expect.objectContaining({ localId: firstInputId, deliveryState: null }),
            expect.objectContaining({ deliveryState: null,
              inputAdmissionReceipt: expect.objectContaining({ startedWorkReturn: expect.objectContaining({ runId: helper.runId }) }),
            }),
          ])));
          expect(starter.native.inputs).toHaveLength(1);
          attachmentReady = true;
          session.client['notifyExecutionRunPendingTarget'](starter.runId);
          await notifyPendingTarget(starter.runId);
        }
        for (let index = 0; index < count; index++) {
          await vi.waitFor(async () => {
            expect(noticeError).toBeUndefined();
            expect(manager.getPublic(starter.runId)?.status).not.toBe('failed');
            const queued = (await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId);
            expect(starter.native.inputs, JSON.stringify(queued.map(row => [row.localId, row.deliveryState, row.deliveryBlockedReason])))
              .toHaveLength(index + 2);
          }, { timeout: 8000 });
          // Give Home time to send further notices while the reopened turn is still active.
          await new Promise(resolve => setTimeout(resolve, 750));
          expect(manager.getPublic(starter.runId)?.status).toBe('running');
          expect(starter.native.inputs).toHaveLength(index + 2);
          starter.native.complete(answer(`Answer ${index}`));
        }
        await manager.waitForTerminal(starter.runId);
        expect(manager.getPublic(starter.runId)?.status).toBe('succeeded');
        const delivered = starter.native.inputs.slice(1).map(input => input.input.text.match(/returning-message-\d+/u)?.[0]);
        expect(withPreparation ? delivered : delivered.sort()).toEqual(messages);
        if (withPreparation) {
          expect(starter.native.inputs[1]?.input.text).toContain('Quoted review detail');
          const transcriptRows = await session.readTranscript();
          for (const index of messages.keys()) {
            expect(transcriptRows.filter(row => row.messageRole === 'agent' && JSON.stringify(row.content).includes(`Answer ${index}`))).toHaveLength(1);
          }
        }
        expect((await session.readPending()).filter(row => row.targetExecutionRunId === starter.runId)).toEqual([]);
      } finally {
        clearInterval(notices);
        saved.resolve();
        transcript.mockRestore();
        await manager.dispose();
        await session.close();
      }
    } finally {
      await home.close();
    }
  }, 50_000);

  it.each([
    { title: 'takes a waiting person message when Run history is permanently unreadable before claim', beforeClaim: true, transient: false },
    { title: 'takes a claimed person message when Run history is permanently unreadable', beforeClaim: false, transient: false },
    { title: 'keeps a person message waiting during a Home outage after claim and takes it after recovery', beforeClaim: false, transient: true },
  ])('recovery with unreadable Stop history: $title', async ({ beforeClaim, transient }) => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      let claimStarted = false;
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
        executionRunPending: true, hostReturnedAnswers: true,
        beforeSocketRequest: event => {
          if (event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) claimStarted = true;
        },
      });
      const { sessionId } = session;
      const { manager, notifyPendingTarget } = createHarness(false, false, undefined, sessionId, session.client,
        undefined, undefined, undefined, undefined, session.accountId);
      session.client['executionRunPendingTargetListeners'].clear();
      const native = createNativeSessionBoundary(() => 'stop-history-thread');
      nativeOpen.mockImplementation(request => native.open(request));
      const http = vi.mocked(axios.get);
      const get = http.getMockImplementation()!;
      try {
        const run = await manager.start({ sessionId, cwd: directory, instructions: 'starter', intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', localInputId: 'start-starter' });
        await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]));
        const answer = JSON.stringify({ runRef: { runId: 'native-run', callId: 'native-call', backendId: 'claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' } }, summary: 'Answer', deliverables: [], generatedAtMs: 1 });
        native.complete(answer);
        await manager.waitForTerminal(run.runId);
        await native.whenDisposed();
        expect(manager.getPublic(run.runId)).toMatchObject({ status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } });
        const sidechainId = manager.get(run.runId)!.sidechainId;
        claimStarted = false;
        let unavailable = true;
        const refusedAtClaim: boolean[] = [];
        http.mockImplementation(async (url, ...args) => {
          const { pathname, searchParams } = new URL(String(url));
          if (unavailable && (beforeClaim || claimStarted) && pathname === `/v1/sessions/${sessionId}/messages`
            && searchParams.get('sidechainId') === sidechainId && searchParams.get('roles')?.includes('event')) {
            refusedAtClaim.push(claimStarted);
            return { status: 503, data: transient ? {} : { error: 'session_transcript_stored_content_unavailable' } };
          }
          return await get(url, ...args);
        });
        const localId = 'person-follow-up';
        await session.enqueueOwnerInput('Next question', undefined,
          withParticipantRecipientV1({}, { kind: 'execution_run', runId: run.runId }),
          { v: 2, kind: 'recover_execution_run' }, { runId: run.runId, localId });
        expect(await session.readPending()).toEqual([expect.objectContaining({ localId, deliveryState: null })]);
        await notifyPendingTarget(run.runId);
        await vi.waitFor(() => expect(refusedAtClaim[0]).toBe(!beforeClaim));
        if (transient) {
          const pending = await session.readPending();
          expect(pending).toEqual([expect.objectContaining({ localId })]);
          expect([null, 'delivering']).toContain(pending[0]?.deliveryState);
          expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]);
          unavailable = false;
        }
        await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds))
          .toEqual([['start-starter'], [localId]]), { timeout: 8000 });
        native.complete(answer);
        await manager.waitForTerminal(run.runId);
        expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter'], [localId]]);
        expect(manager.getPublic(run.runId)?.status).toBe('succeeded');
        await vi.waitFor(async () => expect(await session.readPending()).toEqual([]));
      } finally {
        http.mockImplementation(get);
        await manager.dispose();
        await session.close();
      }
    } finally { await home.close(); }
  }, 50_000);

  it.each([
    { title: 'returns a waiting message to the Agent after a failed rejoin without Stop', stop: false },
    { title: 'keeps a waiting message blocked when Stop overlaps a failed rejoin', stop: true },
  ])('$title', async ({ stop }) => {
    const home = await createProtectedFirstInputHomeHarness();
    const blockRequested = Promise.withResolvers<void>();
    const deliverBlock = Promise.withResolvers<void>();
    const failRejoin = Promise.withResolvers<void>();
    try {
      const attachment = ComposerAttachmentInputV1Schema.parse({
        v: 1, instanceId: 'review-quote', attachment: { pluginId: 'happier.review', localId: 'comment' },
        key: 'quote', value: { comment: 'Quoted review detail' }, presentation: { label: 'Review', typeLabel: 'Comment' },
      });
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
        executionRunPending: true, hostReturnedAnswers: true,
        transformSessionInputBeforeCommit: async payload => ({ ...payload, preparedComposerAttachments: [attachment] }),
        beforeSocketRequest: (event, request) => {
          if (!stop || event !== SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2
            || !request || typeof request !== 'object' || !('reason' in request)
            || request.reason !== 'session_input_target_unavailable') return;
          blockRequested.resolve();
          return deliverBlock.promise;
        },
      });
      let manager: ExecutionRunHostBridge | undefined;
      const homeGet = vi.mocked(axios.get).getMockImplementation()!;
      const http = vi.spyOn(axios, 'get');
      let notifyPendingTarget!: (runId: string) => Promise<void>;
      try {
        const { sessionId } = session;
        let preparationAttempted = false;
        let attachmentReady = false;
        ({ manager, notifyPendingTarget } = createHarness(false, false, undefined, sessionId, session.client,
          undefined, undefined, undefined, undefined, undefined, async () => {
            preparationAttempted = true;
            return { attachments: [attachmentReady ? { instanceId: attachment.instanceId, status: 'ready', context: 'Quoted review detail' }
              : { instanceId: attachment.instanceId, status: 'unavailable', retryable: true }] };
          }));
        session.client['executionRunPendingTargetListeners'].clear();
        const provider = new Map<string, ReturnType<typeof createNativeSessionBoundary>>();
        nativeOpen.mockImplementation(request => {
          if (request.kind === 'resume') return provider.get(request.providerSessionId)!.open(request);
          const id = `provider-run-${provider.size}`;
          const native = createNativeSessionBoundary(() => id);
          provider.set(id, native);
          return native.open(request);
        });
        const starter = await manager.start({ sessionId, cwd: directory, instructions: 'starter', intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', localInputId: 'start-starter' });
        let native: ReturnType<typeof createNativeSessionBoundary> | undefined;
        await vi.waitFor(() => {
          native = [...provider.values()].find(value => value.inputs.some(input => input.inputIds.includes('start-starter')));
          expect(native).toBeDefined();
        }, { timeout: 5000 });
        native!.complete(JSON.stringify({ runRef: { runId: 'native-run', callId: 'native-call', backendId: 'claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' } }, summary: 'Initial answer', deliverables: [], generatedAtMs: 1 }));
        await manager.waitForTerminal(starter.runId);
        await native!.whenDisposed();
        const pendingPath = `/v2/sessions/${sessionId}/execution-runs/${starter.runId}/pending`;
        const rejoinRequested = Promise.withResolvers<void>();
        let rejoinFailed = false;
        http.mockImplementation(async (url, ...args) => {
          if (preparationAttempted && !rejoinFailed && new URL(String(url)).pathname === pendingPath) {
            rejoinFailed = true;
            rejoinRequested.resolve();
            await failRejoin.promise;
            throw new Error('Pending read failed during preparation rejoin');
          }
          return await homeGet(url, ...args);
        });
        const localId = 'rejoin-lost';
        expect(await session.client.enqueueSessionUserMessageWithDisposition({ localId, text: localId,
          recipient: { kind: 'execution_run', runId: starter.runId }, requestedAction: { v: 2, kind: 'recover_execution_run' },
          meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments: [attachment] } },
        })).toMatchObject({ status: 'accepted' });
        await notifyPendingTarget(starter.runId);
        await rejoinRequested.promise;
        expect(await session.readPending()).toEqual([expect.objectContaining({ localId, deliveryState: null })]);
        const bindings = session.client['executionRunPendingBindings'];
        expect(bindings.get(starter.runId)?.foregroundState?.()).toBe('active_unsteerable');

        if (stop) {
          expect(await manager.stop(starter.runId, manager.get(starter.runId) ?? undefined, { stoppedByPerson: true }))
            .toMatchObject({ ok: true });
          await blockRequested.promise;
        }
        failRejoin.resolve();
        // Drain the rejected HTTP request before replaying the Pending target notice.
        await setImmediate();
        expect(bindings.has(starter.runId)).toBe(false);
        attachmentReady = true;
        session.client['notifyExecutionRunPendingTarget'](starter.runId);
        await manager.reconcilePendingExecutionRunTarget(starter.runId);

        if (stop) {
          expect(bindings.has(starter.runId), 'Pending target replay while the Stop block is in flight').toBe(false);
          deliverBlock.resolve();
          const blocked = [expect.objectContaining({ localId, deliveryState: 'blocked',
            deliveryBlockedReason: 'session_input_target_unavailable' })];
          await vi.waitFor(async () => expect(await session.readPending()).toEqual(blocked));
          await manager.reconcilePendingExecutionRunTarget(starter.runId);
          expect(await session.readPending()).toEqual(blocked);
          expect(native!.inputs.map(input => input.inputIds)).toEqual([['start-starter']]);
        } else {
          await vi.waitFor(() => expect(native!.inputs.map(input => input.inputIds)).toEqual([['start-starter'], [localId]]));
          expect(native!.inputs[1]?.input.text).toContain('Quoted review detail');
          await vi.waitFor(async () => expect(
            await session.client.readDurableProviderInputAcceptanceV1(localId, starter.runId),
          ).toBe('accepted'));
          expect(await session.readPending()).toEqual([]);
        }
      } finally {
        failRejoin.resolve();
        deliverBlock.resolve();
        http.mockImplementation(homeGet);
        await manager?.dispose();
        await session.close();
      }
    } finally { await home.close(); }
  }, 50_000);

  it.each(['Home returns 503 during rejoin', 'Home stays available', 'the replacement Agent accepts', 'the claim has no local outcome'] as const)(
    'settles a claimed message when stopping a long-lived Run after account rotation: %s', async scenario => {
      const home = await createProtectedFirstInputHomeHarness();
      const deliverReplacementClaim = Promise.withResolvers<void>();
      const localId = 'waiting-after-rotation';
      const accepted = scenario === 'the replacement Agent accepts';
      const unknown = scenario === 'the claim has no local outcome';
      let generationChecks = 0;
      try {
        const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
          executionRunPending: true, hostReturnedAnswers: true,
          async deliverSocketReply({ event, response }) {
            if (!accepted && (unknown || generationChecks > 0) && event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2
              && response && typeof response === 'object' && 'message' in response
              && response.message && typeof response.message === 'object' && 'localId' in response.message
              && response.message.localId === localId) {
              await deliverReplacementClaim.promise;
            }
            return response;
          },
        });
        const homeGet = vi.mocked(axios.get).getMockImplementation()!;
        const http = vi.spyOn(axios, 'get');
        const { sessionId } = session;
        const { manager, runs } = createHarness(false, false, undefined, sessionId, session.client,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          async () => ({ current: ++generationChecks > 1 }));
        session.client['executionRunPendingTargetListeners'].clear();
        const native = createNativeSessionBoundary(() => 'provider-run');
        nativeOpen.mockImplementation(request => native.open(request));
        try {
          const { runId } = await manager.start({ sessionId, cwd: directory, instructions: 'starter', intent: 'agent',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', localInputId: 'start-starter' });
          await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]), { timeout: 5000 });
          native.complete('Initial answer');
          await vi.waitFor(() => expect(manager.getPublic(runId)).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
          }), { timeout: 5000 });
          const run = runs.get(runId)!;
          if (!unknown) runs.set(runId, { ...run, launch: { ...run.launch, cwd: directory,
            connectedServicesRegistration: { v: 1, runKey: runId, agentId: 'claude', materializationKey: 'before-rotation',
              connectedServicesBindings: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {} }),
              connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null },
          } });
          expect(await session.client.enqueueSessionUserMessageWithDisposition({ localId, text: localId,
            recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'enqueue' },
          })).toMatchObject({ status: 'accepted' });

          if (accepted) {
            await vi.waitFor(async () => expect(
              await session.client.readDurableProviderInputAcceptanceV1(localId, runId),
            ).toBe('accepted'), { timeout: 8000 });
          } else {
            await vi.waitFor(async () => {
              if (!unknown) expect(generationChecks).toBeGreaterThan(0);
              expect(session.client.hasPendingProviderInput(localId)).toBe(false);
              expect(await session.readPending()).toEqual([expect.objectContaining({ localId, deliveryState: 'delivering' })]);
              expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]);
            }, { timeout: 8000 });
          }

          let readsWhileAway = 0;
          let away = scenario === 'Home returns 503 during rejoin';
          const pendingPath = `/v2/sessions/${sessionId}/execution-runs/${runId}/pending`;
          http.mockImplementation(async (url, ...args) => {
            if (away && new URL(String(url)).pathname === pendingPath) {
              readsWhileAway++;
              throw Object.assign(new Error('Home is unavailable'), { isAxiosError: true, response: { status: 503 } });
            }
            return await homeGet(url, ...args);
          });
          if (away) {
            await expect(manager.reconcilePendingExecutionRunTarget(runId)).rejects.toMatchObject({ response: { status: 503 } });
          }
          expect(await manager.stop(runId, manager.get(runId) ?? undefined, { stoppedByPerson: true })).toMatchObject({ ok: true });
          expect(manager.getPublic(runId)).toMatchObject({ status: 'cancelled' });
          if (away) {
            await vi.waitFor(() => expect(readsWhileAway).toBeGreaterThan(1));
            expect(await session.readPending()).toEqual([expect.objectContaining({ localId, deliveryState: 'delivering' })]);
          }
          away = false;
          deliverReplacementClaim.resolve();
          if (accepted) {
            expect(await session.client.readDurableProviderInputAcceptanceV1(localId, runId)).toBe('accepted');
            expect(await session.readPending()).toEqual([]);
            expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter'], [localId]]);
            expect(session.packets.filter(packet => packet.event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2)).toEqual([]);
          } else {
            await vi.waitFor(async () => expect(await session.readPending()).toEqual([expect.objectContaining({ localId,
              deliveryState: 'blocked', deliveryBlockedReason: unknown ? 'delivery_outcome_uncertain' : 'session_input_target_unavailable',
            })]), { timeout: 8000 });
            await manager.reconcilePendingExecutionRunTarget(runId);
            expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]);
          }
        } finally {
          deliverReplacementClaim.resolve();
          http.mockImplementation(homeGet);
          await manager.dispose();
          await session.close();
        }
      } finally { await home.close(); }
    }, 40_000,
  );

  it.each((['claude', 'codex'] as const).flatMap(agentId =>
    (['before result', 'before queue', 'queued locally', 'handed to Agent'] as const).map(stopAt => ({ agentId, stopAt })),
  ))('settles the reopened claim on Stop for $agentId while $stopAt', async ({ agentId, stopAt }) => {
    const home = await createProtectedFirstInputHomeHarness();
    const localId = 'reopened-pending-input';
    const claimRequest = Promise.withResolvers<void>();
    const claimReply = Promise.withResolvers<void>();
    const preparation = Promise.withResolvers<void>();
    let claims = 0;
    let replacementClaimRequested = false;
    let preparationHeld = false;
    let generationChecks = 0;
    let away = false;
    try {
      const attachment = ComposerAttachmentInputV1Schema.parse({
        v: 1, instanceId: 'review-quote', attachment: { pluginId: 'happier.review', localId: 'comment' },
        key: 'quote', value: { comment: 'Quoted review detail' }, presentation: { label: 'Review', typeLabel: 'Comment' },
      });
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true,
        executionRunPending: true, hostReturnedAnswers: true,
        transformSessionInputBeforeCommit: async payload => ({ ...payload, preparedComposerAttachments: [attachment] }),
        async deliverSocketReply({ event, response }) {
          if (event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2
            && response && typeof response === 'object' && 'message' in response
            && response.message && typeof response.message === 'object' && 'localId' in response.message
            && response.message.localId === localId && ++claims === 2) {
            await claimReply.promise;
          }
          return response;
        },
        beforeSocketRequest(event) {
          if (claims === 1 && event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) {
            replacementClaimRequested = true;
            return claimRequest.promise;
          }
          return undefined;
        },
      });
      const homeGet = vi.mocked(axios.get).getMockImplementation()!;
      const http = vi.spyOn(axios, 'get');
      const { sessionId } = session;
      let stopBeforeQueue: (() => void) | undefined;
      let stoppedBeforeQueue: ReturnType<ExecutionRunHostBridge['stop']> | undefined;
      let heldBeforeQueue: boolean | undefined;
      if (stopAt === 'before queue') {
        const bind = session.client.bindExecutionRunPendingInput.bind(session.client);
        vi.spyOn(session.client, 'bindExecutionRunPendingInput').mockImplementation(binding => {
          const port = bind(binding);
          return {
            ...port,
            materializeNextPendingMessageSafely: options => port.materializeNextPendingMessageSafely!({
              ...options,
              onDiagnosticPhase: phase => {
                options?.onDiagnosticPhase?.(phase);
                if (phase === 'materialize.input_admission' && claims === 2 && !stoppedBeforeQueue) {
                  heldBeforeQueue = session.client.hasPendingProviderInput(localId);
                  stopBeforeQueue?.();
                }
              },
            }),
          };
        });
      }
      const { manager, runs } = createHarness(false, false, undefined, sessionId, session.client,
        undefined, undefined, undefined, undefined, undefined, async () => {
          if (stopAt === 'queued locally' && claims === 2) {
            preparationHeld = true;
            await preparation.promise;
          }
          return { attachments: [{ instanceId: attachment.instanceId, status: 'ready', context: 'Quoted review detail' }] };
        }, undefined, async () => ({ current: ++generationChecks > 1 }), agentId);
      session.client['executionRunPendingTargetListeners'].clear();
      const native = createNativeSessionBoundary(() => 'provider-run', (input, accept) => {
        if (!input.inputIds.includes(localId)) accept();
      });
      nativeOpen.mockImplementation(request => native.open(request));
      try {
        const { runId } = await manager.start({ sessionId, cwd: directory, instructions: 'starter', intent: 'agent',
          backendTarget: { kind: 'builtInAgent', agentId }, permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', localInputId: 'start-starter' });
        await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([['start-starter']]), { timeout: 5000 });
        native.complete('Initial answer');
        await vi.waitFor(() => expect(manager.getPublic(runId)).toMatchObject({
          status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
        }), { timeout: 5000 });
        const run = runs.get(runId)!;
        runs.set(runId, { ...run, launch: { ...run.launch, cwd: directory,
          connectedServicesRegistration: { v: 1, runKey: runId, agentId, materializationKey: 'before-rotation',
            connectedServicesBindings: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {} }),
            connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null },
        } });
        const pendingPath = `/v2/sessions/${sessionId}/execution-runs/${runId}/pending`;
        http.mockImplementation(async (url, ...args) => {
          if (away && new URL(String(url)).pathname === pendingPath) {
            throw Object.assign(new Error('Home is unavailable'), { isAxiosError: true, response: { status: 503 } });
          }
          return await homeGet(url, ...args);
        });
        expect(await session.client.enqueueSessionUserMessageWithDisposition({ localId, text: localId,
          recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'enqueue' },
          meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments: [attachment] } },
        })).toMatchObject({ status: 'accepted' });
        await vi.waitFor(() => expect(replacementClaimRequested).toBe(true), { timeout: 8000 });
        expect(native.opens.map(open => open.kind)).toEqual(['create', 'resume']);
        away = true;
        await expect(manager.reconcilePendingExecutionRunTarget(runId)).rejects.toMatchObject({ response: { status: 503 } });
        claimRequest.resolve();
        await vi.waitFor(() => expect(claims).toBe(2), { timeout: 8000 });
        const stop = () => manager.stop(runId, manager.get(runId) ?? undefined, { stoppedByPerson: true });
        expect(await session.readPending()).toEqual([expect.objectContaining({ localId, deliveryState: 'delivering' })]);
        stopBeforeQueue = () => { stoppedBeforeQueue = stop(); };
        if (stopAt !== 'before result') claimReply.resolve();
        if (stopAt === 'before queue') {
          await vi.waitFor(() => expect(heldBeforeQueue).toBe(false), { timeout: 5000 });
        }
        if (stopAt === 'queued locally') await vi.waitFor(() => expect(preparationHeld).toBe(true), { timeout: 5000 });
        if (stopAt === 'handed to Agent') await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 5000 });
        expect(session.client.hasPendingProviderInput(localId)).toBe(stopAt === 'queued locally' || stopAt === 'handed to Agent');
        expect(native.inputs.map(input => input.inputIds)).toEqual(stopAt === 'handed to Agent'
          ? [['start-starter'], [localId]] : [['start-starter']]);

        expect(await (stoppedBeforeQueue ?? stop())).toMatchObject({ ok: true });
        expect(manager.getPublic(runId)).toMatchObject({ status: 'cancelled' });
        away = false;
        claimReply.resolve();
        preparation.resolve();
        await vi.waitFor(async () => expect(await session.readPending()).toEqual([expect.objectContaining({
          localId, deliveryState: 'blocked',
          deliveryBlockedReason: stopAt === 'handed to Agent' ? 'delivery_outcome_uncertain' : 'session_input_target_unavailable',
        })]), { timeout: 8000 });
        expect(native.inputs.map(input => input.inputIds)).toEqual(stopAt === 'handed to Agent'
          ? [['start-starter'], [localId]] : [['start-starter']]);
        if (agentId === 'codex' && stopAt === 'queued locally') {
          const unsubscribe = session.client.subscribeExecutionRunPendingTarget(id => manager.reconcilePendingExecutionRunTarget(id));
          try {
            const refusedLocalId = await session.enqueueOwnerInput('To the stopped Run', undefined, undefined,
              { v: 1, kind: 'enqueue' }, { runId, localId: 'after-stop' });
            await vi.waitFor(async () => expect((await session.readPending()).find(row => row.localId === refusedLocalId))
              .toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' }), { timeout: 5000 });
            await withClaudeEngine(async engine => {
              const foreground = await openSession(engine, null, undefined, undefined, session);
              try {
                const foregroundLocalId = await session.enqueueOwnerInput('To the foreground Session');
                await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text))
                  .toEqual(['To the foreground Session']), { timeout: 5000 });
                await engine.vendor.say('Foreground answer');
                await engine.vendor.finishTurn();
                await vi.waitFor(async () => {
                  const rows = await session.readTranscript();
                  expect(rows.filter(row => row.localId === foregroundLocalId))
                    .toMatchObject([{ deliveryResolution: { kind: 'provider_accepted' } }]);
                  expect(rows.filter(row => JSON.stringify(row.content).includes('Foreground answer'))).toHaveLength(1);
                }, { timeout: 5000 });
                expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual(['To the foreground Session']);
              } finally { await foreground.dispose(); }
            });
          } finally { unsubscribe(); }
        }
      } finally {
        claimRequest.resolve();
        claimReply.resolve();
        preparation.resolve();
        http.mockImplementation(homeGet);
        await manager.dispose();
        await session.close();
      }
    } finally { await home.close(); }
  }, 35_000);

  it('leaves a resting bounded Run closed when its queued return was removed before claim, including after reconnect', async () => {
    const harness = createHarness();
    const runId = 'run-1';
    const starter = runState({ runClass: 'bounded', status: 'succeeded', finishedAtMs: 2,
      latestToolResult: 'Earlier answer', launch: { cwd: directory } });
    const terminalOccurrenceId = 'child-result';
    const localId = deriveExecutionRunWorkerUpdateLocalId(terminalOccurrenceId);
    harness.runs.set(runId, starter);
    harness.runs.set('child-run', runState({ runId: 'child-run', parentRunId: runId,
      status: 'succeeded', finishedAtMs: 2, terminalOccurrenceId, latestToolResult: 'Child answer' }));
    // The host received the Pending admission result. Home has not handed the row back for provider dispatch.
    const requestedAction = { v: 2, kind: 'recover_execution_run' } as const;
    expect(await harness.manager.stop(runId, starter)).toMatchObject({ ok: true, status: 'succeeded', outcome: 'already_finished' });
    harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValueOnce([
      { localId, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction },
    ]).mockResolvedValue([]);
    // Home successfully removed the row after the list snapshot but before materialization.
    // The list alone did not pass the row to the provider.
    await harness.notifyPendingTarget(runId);
    await harness.manager.dispose();
    await retainExecutionRunState(starter);
    const reconnected = createHarness();
    await reconnected.notifyPendingTarget(runId);
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(reconnected.manager.getPublic(runId)).toMatchObject({ status: 'succeeded' });
    expect(reconnected.manager.getLatestToolResult(runId)).toBe('Earlier answer');
  });

  it.each([
    { title: 'replays the same child return on host reopen after its last delivery failed', outcome: 'return' },
    { title: 'leaves a completed child return pending when the served Session key differs', outcome: 'key' },
    { title: 'settles an archived child after a successful read finds no Turns', outcome: 'archive' },
  ] as const)('$title', async ({ outcome }) => {
    let substitutedKey = outcome === 'key';
    const accountId = 'child-return-account';
    const machineKey = getRandomBytes(32);
    const contentRoot = getRandomBytes(32);
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const credentials: StoredCredentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: { type: 'dataKey', machineKey, contentRoot, publicKey },
    };
    const origin = 'http://return-home.test';
    const childId = 'child-session';
    const home = fastify();
    const metadata = createTestMetadata();
    const stored = createEncryptedSessionContentFixture({ sessionId: childId, metadata, machineKey, contentRoot, keyMadeByAccount: true });
    const child = createSessionRecordFixture({ id: childId, ...stored });
    const namedKey = (await openServedSessionDataEncryptionKey({ credential: credentials, session: child }))?.key;
    if (!namedKey) throw new Error('Expected the key of the child Session');
    const otherKey = getRandomBytes(32);
    const alternative = { ...child,
      dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', dataKey: otherKey,
        predecessorPublicKey: publicKey, randomBytes: getRandomBytes })),
      metadata: encodeBase64(encrypt(otherKey, 'dataKey', projectSessionSharedMetadataV1({ metadata }))),
    };
    if (substitutedKey) {
      expect((await openServedSessionDataEncryptionKey({ credential: credentials, session: alternative }))?.key)
        .toEqual(new Uint8Array(otherKey));
    }
    let terminal = false;
    let turnsReadFails = false;
    const readTurn = vi.fn(() => {
      const turn = { turnId: 'child-turn', startedAt: 1 } as const;
      return terminal ? { ...turn, status: 'completed', terminalAt: 2, updatedAt: 2, transcriptAnchors: { finalAssistantMessageSeq: 2 } }
        : { ...turn, status: 'in_progress', updatedAt: 1 };
    });
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    home.get('/v1/account/encryption/currentness', async () => (await readCurrentness()).data);
    home.get<{ Querystring: { after?: string } }>('/v2/changes', async request => ({
      changes: terminal && Number(request.query.after ?? 0) < 1
        ? [{ cursor: 1, kind: 'session', entityId: childId, changedAt: 2 }] : [],
      nextCursor: terminal ? 1 : 0,
    }));
    home.get('/v2/sessions/:id', async () => ({
      session: terminal && substitutedKey ? alternative : { ...child, archivedAt: terminal ? 2 : null },
    }));
    home.get('/v1/sessions/:id/turns', async (_request, reply) => {
      if (turnsReadFails) return reply.code(503).send();
      const turn = readTurn();
      return { v: 1, sessionId: childId, updatedAt: 2, turns: outcome === 'archive' ? [] : [turn] };
    });
    home.get('/v1/sessions/:id/messages', async () => ({
      messages: [{ id: 'child-report', seq: 2, localId: null, createdAt: 2, updatedAt: 2, messageRole: 'agent',
        content: { t: 'encrypted', c: encodeBase64(encrypt(substitutedKey ? otherKey : namedKey, 'dataKey', {
          ...buildAcpAgentMessageEnvelope({ provider: 'claude', body: { type: 'message', message: 'Child answer' } }),
        })) } }],
      hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    }));
    await home.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin });
    const socket = createApiSessionSocketStub();
    const accountSocket = vi.spyOn(sessionSockets, 'createUserScopedSocketConnection').mockImplementation(() => ({
      socket: socket as unknown as ReturnType<typeof sessionSockets.createUserScopedSocketConnection>['socket'],
      transport: createSocketTransportAdapter(socket),
    }));
    onTestFinished(async () => { accountSocket.mockRestore(); restoreHttp(); await home.close(); });
    if (outcome !== 'return') {
      const controller = new AbortController();
      try {
        const publish = vi.fn(async () => 'accepted' as const);
        const setProgress = vi.fn(async (_runId: string, _sessionId: string,
          _progress: { sourceTurn?: { id: string; status: string }; delivered?: true }) => {});
        const observer = createStartedSessionReturnObserver({
          signal: controller.signal, readScope: async () => ({ accountId, credentials, serverBaseUrl: origin }),
          recoverReturns: () => {}, publish, setProgress,
        });
        observer.add('run-1', { sessionId: childId });
        await vi.waitFor(() => expect(socket.getHandler('update')).toBeDefined());
        await observer.recover();
        terminal = true;
        turnsReadFails = outcome === 'archive';
        await observer.recover();
        expect(publish).not.toHaveBeenCalled();
        expect(setProgress).not.toHaveBeenCalled();
        if (outcome === 'key') {
          substitutedKey = false;
          await observer.recover();
          expect(setProgress.mock.calls).toEqual([
            ['run-1', childId, { sourceTurn: { id: 'child-turn', status: 'completed' } }],
            ['run-1', childId, { delivered: true }],
          ]);
          expect(publish).toHaveBeenCalledOnce();
        } else {
          turnsReadFails = false;
          await observer.recover();
          expect(setProgress).toHaveBeenCalledExactlyOnceWith('run-1', childId, { delivered: true });
          expect(publish).not.toHaveBeenCalled();
        }
      } finally {
        controller.abort();
      }
      return;
    }
    const { manager, runs, enqueueSessionUserMessageWithDisposition } = createHarness(
      false, false, undefined, 'session-1', undefined, undefined, undefined, undefined, undefined, accountId,
      undefined, { credentials, origin });
    onTestFinished(() => manager.dispose());
    const starter = runState({ admittedAccountId: accountId, runClass: 'bounded', status: 'succeeded', finishedAtMs: 1, launch: { cwd: directory } });
    runs.set(starter.runId, starter);
    await retainExecutionRunState(starter);
    await retainExecutionRunStartedSession(starter.runId, { sessionId: childId });
    enqueueSessionUserMessageWithDisposition.mockRejectedValueOnce(new Error('Home delivery unavailable'));

    const closePublication = manager.setWorkerUpdatePublisher('session-1', async () => {});
    await vi.waitFor(() => {
      expect(socket.getHandler('update')).toBeDefined();
      expect(readTurn).toHaveBeenCalled();
    });
    expect(enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
    terminal = true;
    socket.trigger('update', { id: 'terminal-child-turn', seq: 1, createdAt: 2,
      body: { t: 'account-change', changeKinds: ['session'], entityIds: [childId] } });
    await vi.waitFor(() => expect(enqueueSessionUserMessageWithDisposition).toHaveBeenCalledTimes(1));
    const first = enqueueSessionUserMessageWithDisposition.mock.calls[0]![0];
    expect(first?.recipient).toEqual({ kind: 'execution_run', runId: starter.runId });
    expect(first?.text).toContain('Child answer');
    expect(first?.inputAdmission?.request).toMatchObject({ returnedAnswer: { finishedAtMs: 2 } });

    closePublication();
    manager.setWorkerUpdatePublisher('session-1', async () => {});
    await vi.waitFor(() => expect(enqueueSessionUserMessageWithDisposition).toHaveBeenCalledTimes(2));
    expect(enqueueSessionUserMessageWithDisposition.mock.calls[1]![0]).toEqual(first);
    await manager.prepareWorkerUpdates('session-1', { signal: new AbortController().signal });
    expect(enqueueSessionUserMessageWithDisposition).toHaveBeenCalledTimes(2);
  });

  it.each(['finished', 'stopped', 'finished before Stop', 'faces a second person using its result ID',
    'finished with a child Session report', 'stopped with a child Session report', 'finished with a report from an unretained Session',
    'finished with an unobserved terminal Turn from its child Session',
  ] as const)('settles an ordinary report queued at Home before its bounded starter %s', async (ending) => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const releaseMaterialization = Promise.withResolvers<void>();
      let recovery: Promise<void> | undefined;
      let disposeBridge: (() => Promise<void>) | undefined;
      const session = await home.createSession('', { enqueueImmediately: false, pairedTerminal: true, executionRunPending: true,
        hostReturnedAnswers: true, deliverSocketReply: async ({ event, response }) => {
          if (ending === 'finished before Stop' && event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2
            && typeof response === 'object' && response !== null && 'didMaterialize' in response && response.didMaterialize === true) {
            await releaseMaterialization.promise;
          }
          return response;
        },
      });
      try {
        const { sessionId } = session;
        const secondPerson = ending === 'faces a second person using its result ID';
        
        const unretained = ending === 'finished with a report from an unretained Session';
        const unobserved = ending === 'finished with an unobserved terminal Turn from its child Session';
        const childSessionReport = ending === 'finished with a child Session report' || ending === 'stopped with a child Session report' || unretained || unobserved;
        // A Session returns to the Run of the person it works for.
        const starter = runState({ sessionId, runClass: 'bounded', launch: { cwd: directory },
          ...(childSessionReport ? { admittedAccountId: session.accountId } : {}) });
        const { runId } = starter;
        const terminalOccurrenceId = 'result-before-starter-finishes';
        const source = { sourceSessionId: 'started-by-the-run', sourceTurn: { id: 'committed-child-turn', status: 'completed' } } as const;
        const localId = childSessionReport ? deriveStartedSessionTurnReturnLocalIdV1(source)
          : deriveExecutionRunWorkerUpdateLocalId(terminalOccurrenceId);
        const requestedAction = { v: 1, kind: 'enqueue' } as const;
        await retainExecutionRunState(starter);
        const child = runState({ sessionId, runId: 'reporting-child', parentRunId: runId,
          status: 'succeeded', finishedAtMs: 2, terminalOccurrenceId, latestToolResult: 'Child answer' });
        await retainExecutionRunState(child);
        const harness = createHarness(false, false, undefined, sessionId, session.client, undefined, undefined, undefined, undefined,
          childSessionReport ? session.accountId : undefined);
        disposeBridge = () => harness.manager.dispose();
        harness.runs.set(runId, starter);
        const startedWork = childSessionReport ? { kind: 'session', sessionId, ...source, localId } as const
          : { kind: 'execution_run', sessionId, runId: child.runId, localId } as const;
        if (secondPerson) {
          await session.enqueueSharedInput('Second person’s ordinary input', { runId, localId });
        } else if (childSessionReport) {
          const requestLocalId = 'original-run-request';
          await retainExecutionRunStartedSession(runId, {
            sessionId: unretained ? 'another-child-session' : source.sourceSessionId, requestLocalId,
            ...(unobserved ? {} : { sourceTurn: source.sourceTurn }),
          });
          const admission = buildTrustedHostSessionInputAdmissionV1(null);
          expect(await session.client.enqueueSessionUserMessageWithDisposition({
            localId, text: 'Child Session report', recipient: { kind: 'execution_run', runId }, requestedAction,
            inputAdmission: { ...admission, request: { ...admission.request, returnedAnswer: {
              outcome: 'answer', delivery: 'wake', requestSessionId: sessionId, requestLocalId, startedWork,
            } } },
          })).toMatchObject({ status: 'accepted' });
        } else {
          const report = composeExecutionRunWorkerUpdate(child, terminalOccurrenceId);
          if (!report) throw new Error('Expected the child host to retain an addressed terminal result');
          await retainExecutionRunWorkerUpdate(report);
          await harness.manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
        }
        expect(await session.readPending()).toEqual([expect.objectContaining({ localId, requestedAction, targetExecutionRunId: runId,
          ...(secondPerson ? {} : { inputAdmissionReceipt: expect.objectContaining({ issuer: 'authenticatedMachine', startedWorkReturn: startedWork }) }),
        })]);

        if ((ending === 'stopped' || ending === 'stopped with a child Session report')) {
          expect(await harness.manager.stop(runId, harness.runs.get(runId))).toMatchObject({ ok: true, status: 'cancelled' });
          await harness.notifyPendingTarget(runId);
          expect(await session.readPending()).toEqual([expect.objectContaining({ localId, requestedAction,
            deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' })]);
          expect(nativeOpen).not.toHaveBeenCalled();
          return;
        }

        const rested = { ...starter, status: 'succeeded', finishedAtMs: 3, latestToolResult: 'Earlier answer' } as const;
        await retainExecutionRunState(rested);
        const ordinaryId = 'unrelated-person-input';
        expect(await session.client.enqueueSessionUserMessageWithDisposition({ localId: ordinaryId, text: 'Unrelated input',
          recipient: { kind: 'execution_run', runId }, requestedAction })).toMatchObject({ status: 'accepted' });
        const providerInputs: string[][] = [];
        nativeOpen.mockImplementation(async request => {
          let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
          let sequence = 0;
          const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
          return {
            watch(listener) {
              emit = listener;
              emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
              return { dispose() { emit = undefined; } };
            },
            async send(input) {
              providerInputs.push([...input.inputIds]);
              const { turnId } = input.delivery;
              emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
              emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({
                runRef: { runId, callId: starter.callId, backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
                summary: 'Continuation', deliverables: [], generatedAtMs: 1,
              }) });
              emit?.({ ...event(), kind: 'turn-complete', turnId });
              return { status: 'admitted' };
            },
            async dispose() { emit = undefined; },
          };
        });
        recovery = harness.notifyPendingTarget(runId);
        if (secondPerson) {
          await recovery;
          await vi.waitFor(async () => expect(await session.readPending()).toEqual(expect.arrayContaining([
            expect.objectContaining({ localId, deliveryState: 'blocked' }),
          ])));
          expect(providerInputs).toEqual([]);
          expect(nativeOpen).not.toHaveBeenCalled();
          return;
        }
        await vi.waitFor(() => expect(session.packets).toEqual(expect.arrayContaining([expect.objectContaining({
          event: SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2,
          response: expect.objectContaining({ ok: true, didMaterialize: true, message: expect.objectContaining({ localId,
            inputAdmissionReceipt: expect.objectContaining({ issuer: 'authenticatedMachine', startedWorkReturn: startedWork }),
          }) }),
        })])), { timeout: 5000 });
        if (ending === 'finished before Stop') {
          expect(await harness.manager.stop(runId, harness.runs.get(runId))).toMatchObject({
            ok: true, status: 'succeeded', outcome: 'already_finished',
          });
          releaseMaterialization.resolve();
        }
        await recovery;
        if (unretained || unobserved) {
          await vi.waitFor(async () => expect(await session.readPending()).toEqual(expect.arrayContaining([
            expect.objectContaining({ localId, deliveryState: 'blocked' }),
          ])));
          expect(providerInputs).toEqual([]);
          return;
        }
        await vi.waitFor(async () => {
          const pending = await session.readPending();
          expect({ providerInputs, blocked: pending.find(row => row.localId === localId)?.deliveryBlockedReason }).toEqual({ providerInputs: [[localId]], blocked: undefined });
        }, { timeout: 5000 });
        await vi.waitFor(async () => expect(await session.readPending()).toEqual([expect.objectContaining({
          localId: ordinaryId, requestedAction, deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable',
        })]));
        await harness.manager.waitForTerminal(runId);
        expect(harness.manager.getPublic(runId)).toMatchObject({ status: 'succeeded' });
        expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([
          { kind: 'resume', providerSessionId: 'provider-session-1' },
        ]);
      } finally {
        releaseMaterialization.resolve();
        try {
          await recovery;
          await disposeBridge?.();
        } finally {
          await session.close();
        }
      }
    } finally { await home.close(); }
  // The composed fixture can initialize the SQLite migration template on cold workers.
  }, 120_000);

  it.each([
    { exitVerified: true, matchesReturn: true },
    { exitVerified: false, matchesReturn: true },
    { exitVerified: true, matchesReturn: false },
  ])('delivers a queued return only after verified exit ($exitVerified) and a matching materialized ID ($matchesReturn)', async ({ exitVerified, matchesReturn }) => {
    const harness = createHarness();
    const { manager } = harness;
    const retireProcess = Promise.withResolvers<void>();
    const releaseStarted = Promise.withResolvers<void>();
    const providerDisposed = Promise.withResolvers<void>();
    const startTurn = Promise.withResolvers<void>();
    const terminalOccurrenceId = 'returned-during-release';
    const returnLocalId = deriveExecutionRunWorkerUpdateLocalId(terminalOccurrenceId);
    const localId = matchesReturn ? returnLocalId : 'ordinary-queued-during-release';
    const requestedAction = { v: 1, kind: 'enqueue' } as const;
    const observedInputs: string[][] = [];
    const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
    let starter: Awaited<ReturnType<typeof manager.start>>;
    let finishInitialTurn: (() => void) | undefined;
    let requestedStop = false;
    nativeModule.stopOwnedProcess = async () => {
      if (requestedStop) return;
      requestedStop = true;
      // The response to a previous Home enqueue arrives during the old Run's release.
      harness.pendingInputs.push({ role: 'user', content: { type: 'text', text: 'Child answer' }, localId,
        authorAccountId: 'account-1', inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({
          v: 1, issuer: 'authenticatedMachine', startedWorkReturn: { kind: 'execution_run', sessionId: 'session-1',
            runId: 'returning-child', localId: returnLocalId },
        }), pendingProviderAction: 'send', pendingRequestedAction: requestedAction });
      releaseStarted.resolve();
      await retireProcess.promise;
      if (!exitVerified) throw new Error('Could not verify process exit');
    };
    harness.listExecutionRunPendingDeliveryStatuses.mockImplementation(async () => harness.pendingInputs.map(input => ({
      localId: input.localId!, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction, startedWorkReturnAdmitted: true,
    })));
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) {
          emit = listener;
          emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          observedInputs.push([...input.inputIds]);
          const { turnId } = input.delivery;
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
          const finishTurn = () => {
            emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({
              runRef: { runId: starter.runId, callId: starter.callId, backendId: 'claude', backendTarget },
              summary: 'Completed', deliverables: [], generatedAtMs: 1,
            }) });
            emit?.({ ...event(), kind: 'turn-complete', turnId });
          };
          if (input.inputIds.includes('initial-input')) {
            finishInitialTurn = finishTurn;
            startTurn.resolve();
          } else {
            finishTurn();
          }
          return { status: 'admitted' };
        },
        async dispose() { if (request.kind === 'create') providerDisposed.resolve(); },
      };
    });
    try {
      starter = await manager.start({ sessionId: 'session-1', cwd: directory, intent: 'delegate', backendTarget,
        instructions: 'Initial input', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'request_response', localInputId: 'initial-input' });
      await startTurn.promise;
      await retainExecutionRunState(runState({ runId: 'returning-child', parentRunId: starter.runId,
        status: 'succeeded', finishedAtMs: 2, terminalOccurrenceId, latestToolResult: 'Child answer' }));
      const terminal = manager.waitForTerminal(starter.runId);
      finishInitialTurn!();
      await releaseStarted.promise;
      await providerDisposed.promise;
      expect(observedInputs).toEqual([['initial-input']]);
      expect(manager.getPublic(starter.runId)).toMatchObject({ status: 'succeeded', lifecycle: { state: 'recovering' } });
      retireProcess.resolve();
      await terminal;
      if (!matchesReturn) {
        await vi.waitFor(() => expect(harness.inputOutcomes).toContainEqual(expect.objectContaining({
          localId, kind: 'rejected_before_effect', diagnostic: expect.objectContaining({ code: 'execution_run_not_allowed' }),
        })));
        expect(observedInputs).toEqual([['initial-input']]);
      } else if (exitVerified) {
        await vi.waitFor(() => expect(observedInputs).toEqual([['initial-input'], [localId]]));
      } else {
        expect(observedInputs).toEqual([['initial-input']]);
        expect(harness.pendingInputs).toEqual([expect.objectContaining({ localId })]);
        expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
        expect(manager.getPublic(starter.runId)).toMatchObject({ lifecycle: { state: 'recovering' } });
      }
    } finally {
      retireProcess.resolve();
    }
  });

  it('resumes the exact bounded starter once after losing Home admission, with the original request in the native turn', async () => {
    const runId = 'run-1';
    const childRunId = 'returning-child';
    const requestLocalId = 'person-input';
    const terminalOccurrenceId = 'returning-child-terminal';
    const localId = deriveExecutionRunWorkerUpdateLocalId(terminalOccurrenceId);
    const requester = { serverId: 'home', accountId: 'other-person' };
    const actionRequestAttributionV1 = { requestRef: 'child-action-invocation', requester,
      persona: { serverId: 'home', sessionId: 'session-1' }, origin: null };
    const starter = runState({ runClass: 'bounded', status: 'succeeded', finishedAtMs: 2,
      latestToolResult: 'Earlier answer', launch: { cwd: directory, actionRequestAttributionV1 } });
    const child = runState({ runId: childRunId, parentRunId: runId, status: 'succeeded', finishedAtMs: 3,
      terminalOccurrenceId, latestToolResult: 'Child answer', launch: { cwd: directory, actionRequestAttributionV1,
        launchOrigin: { kind: 'session', sessionId: 'session-1', startedBy: { requestLocalId } } } });
    await retainExecutionRunState(starter);
    await retainExecutionRunState(child);
    const home = new Map<string, ExecutionRunAdmittedPendingInputV1>();
    const open = () => {
      const harness = createHarness();
      const enqueueSessionUserMessageWithDisposition: NonNullable<ApiSessionClient['enqueueSessionUserMessageWithDisposition']> = async input => {
        if (home.has(input.localId)) return { status: 'alreadyAccepted', localId: input.localId };
        const request = input.inputAdmission?.request;
        const startedWork = request?.v === 1 ? request.returnedAnswer?.startedWork : undefined;
        home.set(input.localId, { role: 'user', content: { type: 'text', text: input.text }, localId: input.localId,
          authorAccountId: 'account-1', inputAdmissionReceipt: startedWork
            ? SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine', startedWorkReturn: startedWork })
            : null, pendingProviderAction: 'send',
          actionRequestAttributionV1: request?.v === 1 ? request.actionRequestAttributionV1 : undefined,
          pendingRequestedAction: input.requestedAction });
        return { status: 'outcomeUnknown', localId: input.localId, code: 'settlement_unavailable' };
      };
      harness.enqueueSessionUserMessageWithDisposition.mockImplementation(enqueueSessionUserMessageWithDisposition);
      harness.listExecutionRunPendingDeliveryStatuses.mockImplementation(async () => [...home.keys()].map(localId => ({
        localId, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction: { v: 2, kind: 'recover_execution_run' },
        startedWorkReturnAdmitted: true,
      })));
      return harness;
    };
    const report = composeExecutionRunWorkerUpdate(child, terminalOccurrenceId);
    if (!report) throw new Error('Expected the child host to retain an addressed terminal result');
    await retainExecutionRunWorkerUpdate(report);
    const signal = new AbortController().signal;
    const original = open();
    await original.manager.prepareWorkerUpdates('session-1', { signal });
    expect([...home.keys()]).toEqual([localId]);
    await original.manager.dispose();
    const reconnected = open();
    const observed: unknown[] = [];
    const controller = () => reconnected.controllers.get(runId) as ExecutionRunBackendController | undefined;
    let sequence = 0;
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) {
          emit = listener;
          emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          const turnId = input.delivery.turnId;
          emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
          observed.push(controller()?.backend.readActiveTurnAdmissionWitness?.());
          emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({
            runRef: { runId, callId: 'call-1', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
            summary: 'Recovered result',
            deliverables: [],
            generatedAtMs: 1,
          }) });
          emit?.({ ...event(), kind: 'turn-complete', turnId });
          return { status: 'admitted' };
        },
        async dispose() { emit = undefined; },
      };
    });
    await reconnected.manager.prepareWorkerUpdates('session-1', { signal });
    const admittedCalls: Parameters<NonNullable<ApiSessionClient['enqueueSessionUserMessageWithDisposition']>>[] =
      reconnected.enqueueSessionUserMessageWithDisposition.mock.calls;
    const admitted = admittedCalls.map(([input]) => input.localId);
    expect(admitted).toEqual([localId]);
    expect([...home.keys()]).toEqual([localId]);
    reconnected.pendingInputs.push(home.get(localId)!);
    await reconnected.notifyPendingTarget(runId);
    home.delete(localId);
    await vi.waitFor(() => expect(reconnected.inputOutcomes).toContainEqual(expect.objectContaining({ localId, kind: 'accepted' })));
    await reconnected.notifyPendingTarget(runId);
    expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
    expect(observed).toEqual([expect.objectContaining({ inputId: localId, requestLocalId, actionRequestAttributionV1 })]);
  });

  it('accepts a new bounded recovery message after refusing restricted input', async () => {
    const harness = createHarness();
    const runId = 'run-1';
    harness.runs.set(runId, runState({
      runClass: 'bounded', status: 'failed',
      error: { code: 'execution_run_host_lost', message: 'Execution host lost' },
    }));
    let sequence = 0;
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) {
          emit = listener;
          emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          const turnId = input.delivery.turnId;
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
          emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: 'Recovered' });
          emit?.({ ...event(), kind: 'turn-complete', turnId });
          return { status: 'admitted' };
        },
        async dispose() { emit = undefined; },
      };
    });
    const requestedAction = { v: 2, kind: 'recover_execution_run' } as const;
    const queueRecovery = async (
      localId: string,
      inputAdmissionReceipt: ExecutionRunAdmittedPendingInputV1['inputAdmissionReceipt'],
    ) => {
      harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValue([
        { localId, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction },
      ]);
      harness.pendingInputs.push({ role: 'user', content: { type: 'text', text: 'Continue the work' }, localId,
        authorAccountId: 'account-1', inputAdmissionReceipt, pendingProviderAction: 'send', pendingRequestedAction: requestedAction });
      await harness.notifyPendingTarget(runId);
    };
    expect(harness.manager.getPublic(runId)).toMatchObject({ lifecycle: { state: 'recoverable_with_input' } });
    await queueRecovery('refused-input', SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account-1', sessionRelationship: 'owner',
      callerInputConstraints: { models: null, permissionModes: ['yolo'] },
      admittedTarget: { homeId: 'home', accountId: 'account-1', sessionId: 'session-1',
        machineId: 'machine-1', installationId: 'test-installation' },
    }));
    await vi.waitFor(() => expect(harness.inputOutcomes).toContainEqual(expect.objectContaining({
      localId: 'refused-input', kind: 'rejected_before_effect', diagnostic: { code: 'permission_mode_not_granted', severity: 'error' },
    })));
    expect(nativeOpen).not.toHaveBeenCalled();
    await queueRecovery('accepted-input', null);
    await vi.waitFor(() => expect(harness.inputOutcomes).toContainEqual(expect.objectContaining({
      localId: 'accepted-input', kind: 'accepted',
    })));
    expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([
      { kind: 'resume', providerSessionId: 'provider-session-1' },
    ]);
  });

  it.each([
    'service', 'bound_action', 'external_cli', 'external_cli_revoked', 'cli_entry', 'encrypted_idle_exit',
    'attached_bounded_recovery', 'attached_bounded_finished', 'attached_bounded_stopped', 'attached_bounded_launch_failure', 'attached_bounded_turn_failure',
    'attached_bounded_undecodable', 'attached_bounded_no_transcript', 'attached_bounded_streamed',
    'attached_bounded_home_refusal', 'running_home_refusal',
    'running_plugins_away', 'running_home_away', 'attached_bounded_plugins_away', 'attached_bounded_home_away',
    'running_stop_while_away', 'attached_bounded_stop_while_away', 'running_missing_attachment',
    'running_withdraw_while_away', 'attached_bounded_withdraw_while_away',
  ] as const)('settles a fresh input after Ensure through real materialization via %s', async entryPoint => {
    const stoppedBeforeRead = entryPoint === 'attached_bounded_stopped';
    const homeRefusal = entryPoint === 'attached_bounded_home_refusal' || entryPoint === 'running_home_refusal';
    const withdrawing = entryPoint.endsWith('_withdraw_while_away');
    const preparation = entryPoint.endsWith('_away') || entryPoint === 'running_missing_attachment';
    const initiallyFinished = entryPoint === 'attached_bounded_finished' || entryPoint === 'attached_bounded_home_refusal' || stoppedBeforeRead
      || (preparation && entryPoint.startsWith('attached_bounded_'));
    const authoredRecovery = !preparation && ((initiallyFinished && !homeRefusal) || entryPoint === 'attached_bounded_recovery');
    const launchFailure = entryPoint === 'attached_bounded_launch_failure';
    const turnFailure = entryPoint === 'attached_bounded_turn_failure';
    const undecodable = entryPoint === 'attached_bounded_undecodable';
    const noTranscript = entryPoint === 'attached_bounded_no_transcript';
    const streamed = entryPoint === 'attached_bounded_streamed';
    const boundedRecovery = entryPoint.startsWith('attached_bounded_');
    const completionIds: string[] = [];
    let replayInitialFailure: (() => void) | undefined;
    const parentNotificationAbort = new AbortController();
    let secondCompletionWake: Promise<boolean> | undefined;
    const cliEntry = entryPoint === 'cli_entry';
    const encryptedIdleExit = entryPoint === 'encrypted_idle_exit';
    const encrypted = cliEntry || encryptedIdleExit || homeRefusal;
    const external = entryPoint === 'external_cli' || entryPoint === 'external_cli_revoked' || cliEntry;
    let requesterCurrent = true;
    const sessionId = 'c123456789012345678901234';
    const origin = 'http://waiter-home.test';
    const serverIdentityId = cliEntry || authoredRecovery ? 'srv_waiter' : 'waiter-home';
    if (cliEntry) {
      vi.stubEnv('HAPPIER_SERVER_URL', origin);
      reloadConfiguration();
    }
    const legacySecret = new Uint8Array(32).fill(27);
    const ctx = { encryptionKey: legacySecret, encryptionVariant: 'legacy' as const };
    const mode = encrypted ? 'e2ee' : 'plain';
    const recipient = { kind: 'execution_run' as const, runId: 'run-1' };
    let sidechainId = 'sidechain-1';
    let initialOccurrence = 'pre-ensure';
    const localId = 'fresh-after-ensure';
    const refusedLocalId = 'home-refused-input';
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQazwCAAI8AWyGmJYeAAAAAElFTkSuQmCC', 'base64');
    const capture = `.happier/uploads/artifacts/${sessionId}/capture`;
    const pictureHash = createHash('sha256').update(pixel).digest('hex');
    const recoveryMessage = authoredRecovery ? '@Release plan check this' : 'Fresh input';
    const authorAccountId = entryPoint === 'attached_bounded_recovery' ? 'account-2' : 'account-1';
    const quote = 'The quoted review detail';
    let preparationReady = false;
    let preparationAttempts = 0;
    const returnInFlight = Promise.withResolvers<void>();
    const letHomeReturn = Promise.withResolvers<void>();
    const returnedToQueue = Promise.withResolvers<void>();
    const letHomeAcknowledgeReturn = Promise.withResolvers<void>();
    let holdFirstPreparationReturn = withdrawing;
    const reviewAttachment = ComposerAttachmentInputV1Schema.parse({
      v: 1, instanceId: 'review-quote', attachment: { pluginId: 'happier.review', localId: 'comment' },
      key: 'quote', value: { comment: quote }, presentation: { label: 'Review', typeLabel: 'Comment' },
    });
    const preparationAttachment = entryPoint.endsWith('_plugins_away') ? ComposerAttachmentInputV1Schema.parse({
      v: 1, instanceId: 'task-1', attachment: { pluginId: 'happier.tasks', localId: 'task' },
      key: 'task-1', value: { taskId: 't1' }, presentation: { label: 'Task', typeLabel: 'Task' },
    }) : reviewAttachment;
    const resolveQuote = async () => ({
      attachments: [{ instanceId: preparationAttachment.instanceId, status: 'ready' as const, context: quote }],
    });
    let recoveryProviderInput: unknown;
    let stoppedDuringPreparation = false;
    // Home's network response follows buildSessionInputAdmissionReceipt:
    // Machine-authored protected attribution retains its Machine issuer.
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1,
      ...(external ? { issuer: 'authenticatedMachine' }
        : { issuer: 'authenticatedAccount', actorAccountId: authorAccountId, sessionRelationship: 'owner' }),
      // A collaborator restarts the Run within what sharing lets them choose.
      ...(entryPoint === 'attached_bounded_recovery'
        ? { sessionRelationship: 'sharedEditor', callerInputConstraints: { models: null, permissionModes: ['read-only'] } } : {}),
      admittedTarget: { homeId: serverIdentityId, accountId: 'account-1', sessionId,
        machineId: 'machine-1', installationId: 'waiter-installation' } });
    const credentials = { token: 'fixture', encryption: null };
    const jwt = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const runtimeCredentials: StoredCredentials = encrypted ? {
      token: `${jwt({ alg: 'none' })}.${jwt({ sub: 'account-1', tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`,
      encryption: { type: 'legacy', secret: legacySecret }, credentialProvenance: 'stored_session',
    } : credentials;
    type Row = { id: string; seq: number; localId: string | null; sidechainId?: string; authorAccountId?: string | null;
      content: SessionMessageContent; deliveryResolution?: SessionMessageDeliveryResolutionV1; createdAt: number; updatedAt: number };
    const rows: Row[] = [];
    let nativeSequence = 0;
    const nativeInputs: string[][] = [];
    const nativeTurnIds: string[] = [];
    const publishedAnswers = new Map<string, { sidechainId?: string; text: string }>();
    let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const observedPaths: string[] = [];
    const observedRuns: string[] = [];
    let finishNativeTurn: (() => void) | undefined;
    let failNativeTurn: (() => void) | undefined;
    const boundaryFailures: unknown[] = [];
    const installation = installationKeyPairFixture();
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: randomUUID(), binding: {
      serverIdentityId, accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'terminal', tokenEpoch: 1 }, machineId: 'machine-1',
      accountEncryptionMode: 'plain',
      installationId: 'waiter-installation', actionId: 'session.message.send',
      requestId: 'waiter-request', requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'session', sessionId },
    } });
    const observers: ReturnType<typeof createApiSessionSocketStub>[] = [];
    // Socket.IO is the boundary; the canonical stub implements the surface used here.
    const asSessionSocket = (stub: ReturnType<typeof createApiSessionSocketStub>) =>
      stub as unknown as ReturnType<typeof sessionSockets.createSessionScopedSocketConnection>['socket'];
    const notify = () => observers.forEach(socket => socket.trigger('ephemeral', {
      type: 'activity', id: sessionId, active: true, activeAt: Date.now(), thinking: false,
    }));
    const pendingHome = createRetainedPendingHome({ sessionId, authorAccountId: external ? null : authorAccountId,
      inputAdmissionReceipt,
      ...(homeRefusal ? { refuseClaimAdmissionForLocalId: refusedLocalId } : {}),
      onMaterialize: request => expect(request).toMatchObject({ recipient, sidechainId }),
      onRejected: code => boundaryFailures.push({ decision: 'reject', code }),
      onEnqueued: (_runId, pendingVersion) => socket.trigger('update', { id: `pending-${pendingVersion}`, seq: pendingVersion, createdAt: 1,
        body: { t: 'pending-changed', sid: sessionId, recipient,
          pendingCount: 1, pendingBlockedCount: 0, pendingVersion } }),
      commit: input => {
        const message = { id: `committed-${input.localId}`, seq: rows.length + 1, localId: input.localId,
          content: input.content, authorAccountId: input.authorAccountId, ...(input.deliveryResolution ? { deliveryResolution: input.deliveryResolution } : {}), createdAt: 1, updatedAt: 1 };
        rows.push({ ...message, sidechainId: input.sidechainId });
        return message;
      },
      onAccepted: notify,
      onReplySettled: requestLocalId => {
        const hint = SessionMessageReplyPendingHintV1Schema.parse({
          type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId,
        });
        observers.forEach(socket => socket.trigger('ephemeral', hint));
      },
    });
    const socket = createApiSessionSocketStub({ emit: (event, args) => {
      if (!boundedRecovery || event !== 'execution-run-updated') return;
      const packet = z.object({ sid: z.string(), run: z.unknown() }).parse(args[0]);
      const update = EphemeralUpdateSchema.parse({ type: 'execution-run-updated', sessionId: packet.sid, run: packet.run });
      observers.forEach(observer => observer.trigger('ephemeral', update));
    }, emitWithAck: async (event, raw) => {
      if (holdFirstPreparationReturn && event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2) {
        expect(raw).toMatchObject({ localId, reason: 'preparation_pending' });
        holdFirstPreparationReturn = false;
        // Hold the transport before the return reaches Home, then hold its acknowledgement
        // so the test can withdraw the returned row before the host can reclaim it.
        returnInFlight.resolve();
        await letHomeReturn.promise;
        const answer = pendingHome.answer(event, raw);
        expect(answer).toMatchObject({ result: { ok: true, didUpdate: true } });
        returnedToQueue.resolve();
        await letHomeAcknowledgeReturn.promise;
        return answer;
      }
      const pendingAnswer = pendingHome.answer(event, raw);
      if (pendingAnswer !== null) return pendingAnswer;
      return resolveApiSessionSocketDefaultAck(event, raw);
    } });
    const connection = () => {
      const observer = createApiSessionSocketStub();
      observers.push(observer);
      return { socket: asSessionSocket(observer), transport: createSocketTransportAdapter(observer) };
    };
    const observe = vi.spyOn(sessionSockets, 'createSessionScopedSocketConnection').mockImplementation(connection);
    // A reply wait settles through Home's reply custody and opens no Run RPC.
    const rpcObservation = vi.spyOn(sessionSockets, 'createUserScopedSocketConnection').mockImplementation(() => {
      throw new Error('Unexpected Run RPC while waiting for a reply');
    });
    const app = fastify();
    app.setErrorHandler((error, _request, reply) => {
      const failure = error instanceof Error ? error : new Error('Fixture boundary failure');
      boundaryFailures.push({ name: failure.name,
        refusal: /^CLI ingress refused: ([a-z_]+)$/.exec(failure.message)?.[1],
        at: failure.stack?.split('\n').slice(1, 4).filter(line => !/token|secret|key|bearer|password|credential/i.test(line)),
      });
      return reply.code(500).send({ error: 'fixture_boundary_failure' });
    });
    const homePaths: string[] = [];
    const homeStatuses: { path: string; status: number }[] = [];
    app.addHook('onRequest', async request => { homePaths.push(new URL(request.url, origin).pathname); });
    app.addHook('onResponse', async (request, reply) => { homeStatuses.push({ path: new URL(request.url, origin).pathname, status: reply.statusCode }); });
    const metadata = createTestMetadata({ machineId: 'machine-1', path: directory,
      ...(entryPoint === 'attached_bounded_recovery' ? { permissionMode: 'yolo', permissionModeUpdatedAt: 1 } : {}) });
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(runtimeCredentials);
    app.get('/v1/account/encryption/currentness', async () => (await readCurrentness()).data);
    app.get(`/v2/sessions/${sessionId}/messages/reply-capability`, async () => ({ v: 1, protocolVersions: [1] }));
    app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 0 }));
    app.get('/v1/account/profile', async () => ({ id: 'account-1' }));
    app.get('/v1/auth/ping', async () => ({}));
    app.get('/v2/account/settings', async () => ({ content: encrypted ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings', material: { type: 'legacy', secret: legacySecret }, payload: {}, randomBytes: size => new Uint8Array(size).fill(7),
    }) } : { t: 'plain', v: {} }, version: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({ id: sessionId,
      active: true, encryptionMode: mode, metadata: encrypted ? encryptSessionPayload({ payload: metadata, ctx }) : JSON.stringify(metadata) }) }));
    let runCliIngress: ((body: unknown) => Promise<unknown>) | undefined;
    app.post('/v1/actions/session.message.send', async request => {
      if (!runCliIngress) throw new Error('CLI ingress is not ready');
      homePaths.push('fixture_ingress_handler');
      return await runCliIngress(request.body);
    });
    app.post('/v1/actions/session.message.send/execution-authorization/verify', async (request, reply) => {
      expect(request.body).toMatchObject({ v: 1, binding: { serverIdentityId, accountId: 'account-1',
        actionId: 'session.message.send', target: { kind: 'session', sessionId } } });
      return requesterCurrent ? { ok: true } : reply.code(403).send({ error: 'not_authenticated' });
    });
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/:localId/reply`, async (request, reply) => {
      if (!requesterCurrent) return reply.code(403).send({ error: 'not_authenticated' });
      const read = pendingHome.readReply((request.params as { localId: string }).localId);
      // Access ends between learning that an answer exists and reading it.
      if (entryPoint === 'external_cli_revoked' && read.status === 'available' && read.progress.outcome) requesterCurrent = false;
      return read;
    });
    app.post(`/v2/sessions/${sessionId}/messages/by-local-id/:localId/reply`, async (request, reply) => requesterCurrent
      ? pendingHome.observeReply((request.params as { localId: string }).localId, request.body)
      : reply.code(403).send({ error: 'not_authenticated' }));
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/:localId`, async (request, reply) => {
      const id = (request.params as { localId: string }).localId;
      const message = rows.find(row => row.localId === id);
      return message ? { message } : reply.code(404).send({ error: 'Message not found' });
    });
    app.post(`/v2/sessions/${sessionId}/execution-runs/:runId/pending/:localId/withdraw`, async request => {
      const { runId, localId } = request.params as { runId: string; localId: string };
      return { ok: true, outcome: pendingHome.withdraw(runId, localId) };
    });
    app.get(`/v2/sessions/${sessionId}/execution-runs/:runId/pending`, async () => ({ recipient,
      pending: encryptedIdleExit || authoredRecovery || preparation ? pendingHome.readRows(recipient.runId)
        : boundedRecovery && pendingHome.readPending(recipient.runId)
          ? [{ ...pendingHome.readPending(recipient.runId), status: 'queued', deliveryStatus: { status: 'queued' } }] : [] }));
    app.get(`/v1/sessions/${sessionId}/messages`, async (request, reply) => {
      if (!requesterCurrent) return reply.code(403).send({ error: 'not_authenticated' });
      observedPaths.push(request.url);
      const query = new URL(request.url, origin).searchParams;
      return { hasMore: false, messages: rows.filter(row => row.seq > Number(query.get('afterSeq') ?? 0)
        && (!query.has('messageId') || row.id === query.get('messageId'))
        && (query.get('scope') === 'sidechain'
          ? row.sidechainId === query.get('sidechainId') : row.sidechainId === undefined)) };
    });
    let session: ApiSessionClient | undefined;
    let manager: ExecutionRunHostBridge | undefined;
    let recoveryPhase = 'session_setup';
    onTestFailed(() => {
      const pending = pendingHome.readPending(recipient.runId);
      console.info(JSON.stringify({ recoveryPhase, nativeOpens: nativeOpen.mock.calls.length,
        nativeInputCount: nativeInputs.length, claimCount: pendingHome.readClaimCount(recipient.runId), pending: Boolean(pendingHome.readPending(recipient.runId)),
        pendingEnvelopeValid: pending?.content.t === 'plain' && UserMessageSchema.safeParse(pending.content.v).success,
        runStatus: manager?.getPublic(recipient.runId)?.status, observedRunCount: observedRuns.length }));
    });
    let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
    let restoreIdentity: (() => void) | undefined;
    let retirePendingTarget: (() => void) | undefined;
    let retireWorkerPublication: (() => void) | undefined;
    const admitPending = (input: Parameters<typeof pendingHome.admit>[1]) => pendingHome.admit(recipient.runId, input);
    app.post(`/v2/sessions/${sessionId}/execution-runs/:runId/pending`, async request =>
      pendingHome.enqueue(recipient.runId, request.body));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin, restoreSignedRequests: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId }, session: {
      pendingInput: { protocolVersion: 3 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 },
    } } }), { status: 200 })));
    nativeOpen.mockImplementation(async request => {
      if (launchFailure && request.kind === 'resume') {
        throw Object.assign(new Error('Provider connection is unavailable'), { code: 'provider_connection_not_found' });
      }
      return {
      watch(next) { emit = next; next({ kind: 'provider-session-id', providerSessionId: 'provider-session-1',
        sessionId: request.sessionId, sequence: ++nativeSequence, emittedAtMs: nativeSequence }); return { dispose() { emit = undefined; } }; },
      async send(input) {
        nativeInputs.push([...input.inputIds]);
        if (input.inputIds.includes(localId)) recoveryProviderInput = input.input;
        nativeTurnIds.push(input.delivery.turnId);
        const base = () => ({ sessionId: request.sessionId, sequence: ++nativeSequence, emittedAtMs: nativeSequence });
        emit?.({ ...base(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
        emit?.({ ...base(), kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
        const structuredAnswer = JSON.stringify({ summary: 'Recovered reply', deliverables: [] });
        // What the first turn already showed before its Agent died stays visible, so it needs its own words.
        const answer = boundedRecovery && !initiallyFinished && nativeTurnIds.length === 1 ? 'Interrupted reply'
          : undecodable ? 'Provider returned non-structured text'
          : streamed ? `Recovered reply\n\n${structuredAnswer}`
          : noTranscript ? 'Private memory hint' : boundedRecovery ? structuredAnswer : 'Recovered reply';
        emit?.({ ...base(), kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: answer });
        finishNativeTurn = () => emit?.({ ...base(), kind: 'turn-complete', turnId: input.delivery.turnId });
        failNativeTurn = () => emit?.({ ...base(), kind: 'turn-failed', turnId: input.delivery.turnId,
          diagnostic: { code: 'native_process_exited', severity: 'error' } });
        if (turnFailure && input.inputIds.includes(localId)) {
          replayInitialFailure!();
          expect(manager?.getPublic(recipient.runId)).toMatchObject({ status: 'running' });
          queueMicrotask(() => {
            failNativeTurn?.();
            failNativeTurn?.();
          });
        }
        if (entryPoint !== 'service' && !boundedRecovery || boundedRecovery && !turnFailure && request.kind === 'resume') {
          queueMicrotask(() => finishNativeTurn?.());
        }
        return { status: 'admitted' };
      },
      async dispose() {},
      };
    });
    try {
      const targetSubscriptions = boundedRecovery || encryptedIdleExit || preparation
        ? vi.spyOn(ApiSessionClient.prototype, 'subscribeExecutionRunPendingTarget') : null;
      const nativeSession = createPlainSessionFixture({ id: sessionId, metadata });
      const transformSessionInputBeforeCommit: ApiSessionClientOptions['transformSessionInputBeforeCommit'] = authoredRecovery
        ? async payload => ({ ...payload, preparedComposerAttachments: [reviewAttachment] }) : undefined;
      session = new ApiSessionClient(runtimeCredentials.token, encrypted ? { ...nativeSession,
        encryptionMode: 'e2ee', encryptionKey: legacySecret, encryptionVariant: 'legacy',
      } : nativeSession, {
        ...(authoredRecovery ? {
          workingDirectory: directory,
          // The mounted review contribution owns preparation; Session admission still validates its result.
          transformSessionInputBeforeCommit,
          getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
            features: FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } }) }),
          startAttachmentRequester: { sessionId, homeServerIdentityId: serverIdentityId,
            identity: { kind: 'isolated', separationRequired: false, presentPerson: true,
              requester: { serverId: serverIdentityId, accountId: authorAccountId, machineId: 'machine-1', installationId: 'waiter-installation' } },
          },
        } : {}),
        metadataAuthority: { kind: 'owner', credentials: runtimeCredentials }, localMachineId: 'machine-1',
        durableMutationDeliveryInitiallyActive: false,
        transport: { serverId: 'waiter-home', serverUrl: origin,
          createSessionSocketTransport: () => ({ socket: asSessionSocket(socket), transport: createSocketTransportAdapter(socket) }),
          createAccountUpdatesSocket: () => createApiSessionSocketStub(),
        },
      });
      const sessionContractReady = new Promise<void>(resolve => session!.once('session-sync-server-contract', resolve));
      nativeComposedSession = session;
      // Home publication is a network boundary. Keep the host transcript producer,
      // envelopes, exact-turn metadata and real Pending materializer beneath it.
      const enqueueAgentMessageCommitted: NonNullable<ApiSessionClient['enqueueAgentMessageCommitted']> = async (provider, body, options) => {
        if (body.type === 'message' && options?.localId) {
          publishedAnswers.set(options.localId, { sidechainId: body.sidechainId, text: body.message });
        }
        rows.push({ id: `reply-${rows.length}`, seq: rows.length + 1, localId: options?.localId ?? null,
          sidechainId: body.sidechainId, createdAt: 2, updatedAt: 2,
          content: encrypted ? { t: 'encrypted', c: encryptSessionPayload({ payload: buildAcpAgentMessageEnvelope({ provider, body, meta: options?.meta }), ctx }) }
            : { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider, body, meta: options?.meta }) } });
        notify();
        return { persisted: true, delivered: true };
      };
      vi.spyOn(session, 'enqueueAgentMessageCommitted').mockImplementation(enqueueAgentMessageCommitted);
      const parentPermissionHandler = boundedRecovery
        ? new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Recovery fixture]' }) : undefined;
      const recoveryBindings = boundedRecovery ? vi.spyOn(session, 'bindExecutionRunPendingInput') : null;
      if (targetSubscriptions) {
        // This in-process host has no daemon snapshot IPC. Retire the Session's
        // dormant default owner before constructing the fixture's single host.
        await session.disposeExecutionRuns();
        for (const result of targetSubscriptions?.mock.results ?? []) {
          if (result.type === 'return' && typeof result.value === 'function') result.value();
        }
      }
      if (parentPermissionHandler) {
        parentPermissionHandler.setPermissionMode('read-only');
        session.setSessionRuntimeControls({ readPermissionHandler: () => parentPermissionHandler,
          readAppliedChildSelection: async () => ({ status: 'applied',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id, connectedServices: null }),
        });
      }
      const harness = createHarness(false, false, async () => {}, sessionId, session, run => {
        // Home is the network boundary: mirror the existing Session runtime
        // publisher and sessionUpdateHandler's schema-validated Run hint.
        const update = EphemeralUpdateSchema.parse({ type: 'execution-run-updated', sessionId, run: projectExecutionRunSessionUpdateState(run) });
        observers.forEach(observer => observer.trigger('ephemeral', update));
      }, parentPermissionHandler, undefined, undefined, undefined, preparation ? async () => {
        preparationAttempts += 1;
        if (preparationReady) return resolveQuote();
        if (entryPoint.endsWith('_plugins_away')) {
          throw new PluginError({ code: 'plugin_generation_stale', message: 'Plugin is restarting', retryable: true });
        }
        return { attachments: [entryPoint === 'running_missing_attachment'
          ? { instanceId: 'review-quote', status: 'notFound', retryable: false }
          : { instanceId: 'review-quote', status: 'unavailable', retryable: true }] };
      } : authoredRecovery ? async () => {
        if (stoppedBeforeRead) {
          expect(await manager!.stop(recipient.runId)).toMatchObject({ ok: true });
          stoppedDuringPreparation = true;
        }
        return resolveQuote();
      } : undefined);
      manager = harness.manager;
      if (boundedRecovery) {
        // Same public composition as registerSessionClientRuntimeHandlers:
        // mount the sole host owner and retain its subscription's cleanup.
        session.setExecutionRunWorkerUpdateSource(manager);
        if (turnFailure) {
          const publication = createHostWorkerUpdatePublication({ getSession: () => session!, agentId: TEST_BACKEND_ID });
          publication.bind(session);
          retireWorkerPublication = publication.dispose;
        }
      }
      if (boundedRecovery || encryptedIdleExit || homeRefusal || preparation) {
        const reconcilePendingTarget: Parameters<ApiSessionClient['subscribeExecutionRunPendingTarget']>[0] =
          runId => harness.manager.reconcilePendingExecutionRunTarget(runId);
        retirePendingTarget = session.subscribeExecutionRunPendingTarget(reconcilePendingTarget);
      }
      await sessionContractReady;
      // The Session host opens ordered delivery once it owns the Session.
      await session.activateDurableMutationDelivery();
      recoveryPhase = 'session_contract_ready';
      if (boundedRecovery) {
        recoveryPhase = 'initial_start';
        const started = await manager.start({ sessionId, cwd: directory, intent: noTranscript ? 'memory_hints' : 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Initial input',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
          ioMode: streamed ? 'streaming' : 'request_response', localInputId: 'initial-input' });
        recipient.runId = started.runId;
        sidechainId = started.sidechainId;
        recoveryPhase = 'initial_input';
        await vi.waitFor(() => expect(nativeInputs).toEqual([['initial-input']]));
        expect(nativeOpen).toHaveBeenCalledOnce();
        initialOccurrence = manager.getPublic(recipient.runId)!.inputTurns!.occurrenceId;
        // The sole external provider exits. Host failure/custody and retained
        // checkpoint classification are production logic, not seeded state.
        // Native process adapters fail the active turn before ending the runtime
        // (Codex appServer/runtime.ts attachClientHandlers is one producer).
        if (initiallyFinished) {
          finishNativeTurn!();
        } else {
          replayInitialFailure = failNativeTurn;
          failNativeTurn!();
          if (!turnFailure) {
            emit!({ kind: 'runtime-ended', sessionId, sequence: ++nativeSequence, emittedAtMs: nativeSequence,
              cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
          }
        }
        recoveryPhase = 'native_exit_settlement';
        await manager.waitForTerminal(recipient.runId);
        await vi.waitFor(() => expect(harness.controllers.has(recipient.runId)).toBe(false));
        expect(manager.getPublic(recipient.runId)).toMatchObject({
          status: initiallyFinished ? 'succeeded' : 'failed', lifecycle: { state: 'recoverable_with_input' },
        });
        if (launchFailure || turnFailure) {
          const reports = await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
          expect(reports).toHaveLength(1);
          expect(reports[0]!.update).toMatchObject({ ownerState: 'failed', workerId: recipient.runId });
          completionIds.push(reports[0]!.localId);
          if (turnFailure) {
            await vi.waitFor(() => expect(rows.filter(row => completionIds.includes(row.localId ?? ''))).toHaveLength(1));
          }
          await reports[0]!.acknowledgeAccepted();
          expect(await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal })).toEqual([]);
          if (turnFailure) secondCompletionWake = manager.waitForWorkerUpdateChange(sessionId, parentNotificationAbort.signal);
        }
        expect(await manager.send(recipient.runId, { message: 'Ordinary input', localInputId: 'ordinary-input' }))
          .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
        expect(await manager.send(recipient.runId, { message: 'Duplicate recovery', localInputId: 'initial-input', resume: true }))
          .toMatchObject({ ok: false, errorCode: 'execution_run_invalid_action_input' });
        const failed = harness.runs.get(recipient.runId)!;
        harness.runs.set('unrecoverable', { ...failed, runId: 'unrecoverable', retentionPolicy: 'ephemeral' });
        expect(await manager.send('unrecoverable', { message: 'Cannot recover', localInputId: 'fresh-unrecoverable', resume: true }))
          .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
        expect(nativeOpen).toHaveBeenCalledOnce();
        expect(requestRunMaterialization).not.toHaveBeenCalled();
        recoveryPhase = 'refusal_controls_complete';
      } else {
        harness.runs.set('run-1', runState({ sessionId, status: 'failed', finishedAtMs: 2,
          inputTurns: { occurrenceId: 'pre-ensure', last: { turnId: 'initial-turn', inputIds: ['initial-input'], state: 'completed' } },
          launch: { cwd: directory }, error: { code: 'codex_runtime_ended', message: 'Native process ended' } }));
      }
      expect(manager.getPublic(recipient.runId)).toMatchObject({ lifecycle: { state: boundedRecovery ? 'recoverable_with_input' : 'recoverable' } });
      if (!boundedRecovery) expect(await manager.ensure(recipient.runId, { resume: true })).toEqual({ ok: true, resumedByRequest: true });
      if (preparation) {
        const earlierInputs = boundedRecovery ? [['initial-input']] : [];
        const enqueue = async (inputId: string) => {
          const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/execution-runs/${recipient.runId}/pending`,
            payload: { v: 1, localId: inputId, targetMachineId: 'machine-1',
              requestedAction: boundedRecovery ? { v: 2, kind: 'recover_execution_run' } : { v: 1, kind: 'enqueue' },
              content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Read this attachment' },
                meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments: [preparationAttachment] } } } } } });
          expect(response.statusCode).toBe(200);
        };
        await enqueue(localId);
        const readPending = () => pendingHome.readRows(recipient.runId).find(row => row.localId === localId);
        if (entryPoint === 'running_missing_attachment') {
          await vi.waitFor(() => expect(readPending()?.deliveryStatus).toMatchObject({
            status: 'blocked', runtimeIssueV1: { code: 'composer_attachment_resolution_not_found' },
          }));
          expect(nativeInputs).toEqual(earlierInputs);
          return;
        }
        const stopping = entryPoint.endsWith('_stop_while_away');
        if (withdrawing) {
          const withdraw = () => app.inject({ method: 'POST',
            url: `/v2/sessions/${sessionId}/execution-runs/${recipient.runId}/pending/${localId}/withdraw`, payload: {} });
          await returnInFlight.promise;
          expect(readPending()?.deliveryStatus.status).toBe('delivering');
          const whileClaimed = await withdraw();
          expect(whileClaimed.statusCode).toBe(200);
          expect(whileClaimed.json()).toMatchObject({ ok: true, outcome: 'delivery_unknown' });

          letHomeReturn.resolve();
          await returnedToQueue.promise;
          expect(readPending()?.deliveryStatus.status).toBe('queued');
          const afterReturn = await withdraw();
          expect(afterReturn.statusCode).toBe(200);
          expect(afterReturn.json()).toMatchObject({ ok: true, outcome: 'removed' });
          expect(readPending()).toBeUndefined();
          letHomeAcknowledgeReturn.resolve();
        } else {
          await vi.waitFor(() => expect(preparationAttempts).toBeGreaterThan(0));
          await vi.waitFor(() => expect(readPending()?.deliveryStatus.status).toBe('queued'));
        }
        expect(nativeInputs).toEqual(earlierInputs);
        if (stopping) {
          await expect(manager.stop(recipient.runId)).resolves.toMatchObject({ ok: true });
        }
        preparationReady = true;
        socket.trigger('update', { id: 'preparation-recovered', seq: 100, createdAt: 1,
          body: { t: 'pending-changed', sid: sessionId, recipient, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 100 } });
        if (stopping) {
          await vi.waitFor(() => expect(readPending()?.deliveryStatus.status).toBe('blocked'));
          expect(nativeInputs).toEqual(earlierInputs);
          return;
        }
        if (withdrawing) {
          const nextLocalId = 'after-withdrawal';
          await enqueue(nextLocalId);
          await vi.waitFor(() => expect(nativeInputs).toEqual([...earlierInputs, [nextLocalId]]), { timeout: 5000 });
          expect(rows.every(row => row.localId !== localId)).toBe(true);
          return;
        }
        await vi.waitFor(() => {
          expect(nativeInputs).toEqual([...earlierInputs, [localId]]);
          expect(manager?.getPublic(recipient.runId)?.inputTurns?.last)
            .toMatchObject({ state: 'completed', inputIds: [localId] });
          expect(readPending()).toBeUndefined();
        }, { timeout: 5000 });
        expect(JSON.stringify(recoveryProviderInput)).toContain(quote);
        expect(rows.filter(row => row.localId === localId)).toHaveLength(1);
        return;
      }
      if (homeRefusal) {
        const queue = async (inputId: string) => {
          const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/execution-runs/${recipient.runId}/pending`,
            payload: { v: 1, localId: inputId, targetMachineId: 'machine-1', reply: { mode: 'wait' },
              requestedAction: boundedRecovery ? { v: 2, kind: 'recover_execution_run' } : { v: 1, kind: 'enqueue' },
              content: { t: 'encrypted', c: encryptSessionPayload({ ctx,
                payload: { role: 'user', content: { type: 'text', text: inputId } } }) } } });
          expect(response.statusCode).toBe(200);
        };
        const blocked = () => pendingHome.readRows(recipient.runId).filter(row => row.deliveryStatus.status === 'blocked');
        await queue(refusedLocalId);
        await vi.waitFor(() => expect(blocked()).toEqual([expect.objectContaining({ localId: refusedLocalId,
          deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance' } })]));
        for (const inputId of [localId, 'third-input']) {
          await queue(inputId);
          await vi.waitFor(() => {
            expect(blocked().map(row => row.localId)).toEqual([refusedLocalId]);
            expect(pendingHome.readReply(inputId)).toMatchObject({ status: 'available',
              progress: { outcome: { kind: 'answer' } } });
            expect(manager?.getPublic(recipient.runId)).toMatchObject({
              status: boundedRecovery ? 'succeeded' : 'running',
              inputTurns: { last: { state: 'completed', inputIds: [inputId] } },
            });
          });
        }
        expect(nativeInputs).toEqual([...(boundedRecovery ? [['initial-input']] : []), [localId], ['third-input']]);
        expect(rows.filter(row => [refusedLocalId, localId, 'third-input'].includes(row.localId ?? ''))
          .map(row => row.localId)).toEqual([localId, 'third-input']);
        expect(nativeOpen).toHaveBeenCalledTimes(boundedRecovery ? 3 : 1);
        return;
      }
      if (encryptedIdleExit) {
        const queue = async (inputId: string, text: string) => {
          const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/execution-runs/${recipient.runId}/pending`,
            payload: { v: 1, localId: inputId, targetMachineId: 'machine-1', requestedAction: { v: 1, kind: 'enqueue' },
              content: { t: 'encrypted', c: encryptSessionPayload({ ctx,
                payload: { role: 'user', content: { type: 'text', text } } }) } } });
          expect(response.statusCode).toBe(200);
          await vi.waitFor(() => expect(manager?.getPublic(recipient.runId)).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed', inputIds: [inputId] } },
          }));
          expect(rows.find(row => row.localId === inputId)?.content.t).toBe('encrypted');
        };
        recoveryPhase = 'encrypted_answer_before_idle_exit';
        await queue('initial-input', 'Complete before the idle exit.');
        await vi.waitFor(() => expect(rows.some(row => row.localId === `${nativeTurnIds[0]}:task_complete`)).toBe(true));
        recoveryPhase = 'encrypted_idle_exit';
        emit!({ kind: 'runtime-ended', sessionId, sequence: ++nativeSequence, emittedAtMs: nativeSequence,
          cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
        await vi.waitFor(() => expect(harness.controllers.has(recipient.runId)).toBe(false));
        expect(manager.getPublic(recipient.runId)).toMatchObject({ status: 'running', lifecycle: { state: 'recoverable' } });
        expect(nativeOpen).toHaveBeenCalledOnce();

        recoveryPhase = 'encrypted_answer_after_idle_exit';
        await queue(localId, 'Answer in the same conversation.');
        expect(nativeInputs).toEqual([['initial-input'], [localId]]);
        expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject(
          Array.from({ length: 2 }, () => ({ kind: 'resume', providerSessionId: 'provider-session-1' })));
        expect(pendingHome.readClaimCount(recipient.runId)).toBe(2);
        return;
      }
      const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId, cwd: directory },
        isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
      const readExecutionRun = async (request: Readonly<{ sessionId: string; runId: string; signal?: AbortSignal }>) => {
        observedRuns.push(request.runId);
        const result = await rpc.executionRunGet!(request.sessionId, { runId: request.runId }, { signal: request.signal });
        if (observedRuns.length === 1) {
          expect(manager?.getPublic(request.runId)?.inputTurns?.current?.state).toBe('active');
          finishNativeTurn?.();
        }
        return result;
      };
      requester = external && !cliEntry ? await runWithServerHttpBaseUrl(origin, () => admitRequesterAccountActionContext({
        authorization, credentials, serverId: 'waiter-home', serverIdentityId: 'waiter-home', serverHttpBaseUrl: origin,
        isCurrent: async () => requesterCurrent,
      })).catch(() => { throw new Error(`Requester admission failed at Home paths: ${JSON.stringify(homePaths)}`); }) : null;
      if (external && !cliEntry) expect(requester).not.toBeNull();
      const identity = vi.spyOn(installationIdentity, 'readInstallationIdentityIfExistsSync').mockReturnValue({
        version: 1, installationId: 'waiter-installation', createdAt: 1,
        publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url'),
      });
      const machine = new ApiMachineClient(runtimeCredentials.token, { id: 'machine-1', encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, raw) => {
        expect(event).toBe(SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2);
        const input = SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse(raw);
        expect(input).toMatchObject({ sessionId, recipient, targetMachineId: 'machine-1' });
        expect(input.externalAction?.authorization.binding).toMatchObject(cliEntry
          ? { actionId: 'session.message.send', accountId: 'account-1', target: { kind: 'session', sessionId } }
          : authorization.binding);
        admitPending(input);
        return { v: 2, result: { status: 'accepted', localId: input.localId } };
      } }));
      restoreIdentity = () => identity.mockRestore();
      if (cliEntry) {
        const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
        const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
        const { executeExternalAction } = await import('@/daemon/externalActions/executeExternalAction');
        const { prepareInstalledRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
        const createReceiver = (receiverCredentials: StoredCredentials) => createCliActionExecutorFromCredentials({
          credentials: receiverCredentials, readCredentials: async () => receiverCredentials,
          serverId: configuration.activeServerId, serverApiUrl: origin, serverIdentityId,
          pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: createActionSettingsProvider(),
          machineAdmissionTransport: (request, options) => machine.enqueueSessionPendingByMachine(request, options),
          externalActionMachineInstallationId: 'waiter-installation', externalActionMachineRequestPrivateKey: installation.secretKey,
        });
        // Home minting/verification and installed Session placement are boundaries;
        // ingress, credentialed executors and original-requester admission stay real.
        runCliIngress = async body => {
          const envelope = ExternalActionRequestEnvelopeV2Schema.parse(body);
          const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: { serverIdentityId, accountId: 'account-1',
            authentication: { kind: 'account', tokenEpoch: 0 }, actionId: 'session.message.send', requestId: envelope.requestId,
            target: { kind: 'session', sessionId } }, material: {
              type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(legacySecret),
            } });
          expect(opened?.input).toMatchObject({ sessionId, recipient, localId, reply: 'wait', timeoutSeconds: 1 });
          const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: randomUUID(), binding: {
            ...authorization.binding, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'e2ee',
            requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          } });
          const response = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'session.message.send', envelope, executionAuthorization: root,
            principal: { accountId: 'account-1', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
            currentMachineId: 'machine-1', currentServerId: configuration.activeServerId, currentAccountId: 'account-1',
            currentServerHttpBaseUrl: origin, currentInstallationId: 'waiter-installation',
            externalActionMachineRequestPrivateKey: installation.secretKey, isInstallationCurrent: () => true,
            surface: 'cli', executor: createReceiver(runtimeCredentials),
            resolveEncryption: async () => ({ serverIdentityId, material: {
              type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(legacySecret),
            } }),
            resolveTarget: async request => request.target?.kind === 'session' && request.target.sessionId === sessionId ? request.target : null,
            verifyExecutionAuthorization: async request => request.authorization.token === root.token && requesterCurrent,
            prepareRequesterAccountContext: async request => {
              homePaths.push('fixture_requester_prepare');
              try {
                const prepared = await prepareInstalledRequesterAccountActionContext({ ...request, purpose: { kind: 'external_action' },
                  machineId: 'machine-1', serverId: configuration.activeServerId, serverHttpBaseUrl: origin, ownCredentials: runtimeCredentials,
                  resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine-1', serverIdentityId }),
                  resolveRequesterSessionBootstrap: async (id, attribution) => id === sessionId ? {
                    credentials: runtimeCredentials, attribution, serverHttpBaseUrl: origin, getBoundSessionId: () => sessionId,
                    isCurrent: async () => requesterCurrent, release: async () => {},
                  } : null,
                  createExecutor: context => createReceiver(context.credentials),
                });
                homePaths.push(prepared ? 'fixture_requester_ready' : 'fixture_requester_refused');
                return prepared;
              } catch (error) {
                const failure = error instanceof Error ? error : new Error('Requester boundary failure');
                boundaryFailures.push({ stage: 'requester_prepare', name: failure.name,
                  at: failure.stack?.split('\n').slice(1, 5).filter(line => !/token|secret|key|bearer|password|credential/i.test(line)) });
                throw error;
              }
            },
          });
          if (response.kind !== 'response') throw new Error(`CLI ingress refused: ${response.errorCode}`);
          return response.prepared.response;
        };
      }
      let recoveryUpload: ReturnType<typeof SessionAttachmentHandleV1Schema.parse> | undefined;
      let preparedRecoveryMeta: Record<string, unknown> | undefined;
      if (authoredRecovery) {
        mkdirSync(join(directory, capture), { recursive: true });
        writeFileSync(join(directory, capture, 'screen.png'), pixel);
        const callSessionRpc = (method: string, params: unknown) => new Promise<unknown>(resolve => {
          socket.trigger(SOCKET_RPC_EVENTS.REQUEST, { method: `${sessionId}:${method}`, params, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId: authorAccountId, custodianAccountId: 'account-1', machineId: 'machine-1',
              installationId: 'waiter-installation', role: 'use', encryptionMode: 'plain' } }, resolve);
        });
        const payload = Buffer.from('Release notes');
        const uploaded = await callSessionRpc(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, { t: 'session_attachment_upload_v1', sessionId,
            messageLocalId: localId, fileName: 'release-notes.txt', sizeBytes: payload.length, uploadLocation: 'workspace',
            workspaceRelativeDir: '.happier/uploads', vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false });
        expect(uploaded).toMatchObject({ success: true });
        const init = z.object({ uploadId: z.string() }).parse(uploaded);
        expect(await callSessionRpc(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, { uploadId: init.uploadId, index: 0,
          contentBase64: payload.toString('base64') })).toMatchObject({ success: true });
        recoveryUpload = z.object({ success: z.literal(true), attachmentHandle: SessionAttachmentHandleV1Schema }).parse(
          await callSessionRpc(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: init.uploadId })).attachmentHandle;
        // Exercise the same full Composer preparation RPC as the App, keeping the
        // actual upload descriptor together with the other prepared input.
        const prepared = SessionPendingMessageComposerAdmissionPrepareResponseV1Schema.parse(
          await callSessionRpc(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1, {
            localId, text: recoveryMessage,
            structuredInput: { v: 1, sessionAttachments: [recoveryUpload],
              mentions: [{ kind: MENTION_KIND_V1.session, ref: buildMentionRefForKindV1(MENTION_KIND_V1.session, 'release-session'),
                token: '@Release plan', start: 0, end: 13 }],
              composerAttachments: [reviewAttachment],
              browserContext: { contexts: [{ v: 1, contextId: 'screenshot', sourceViewId: 'browser', sourceAdapterKind: 'chromiumSidecar',
                fidelity: 'cdp', capturedAtMs: 1, navigationGeneration: 2, lifecycleState: 'available', redactionLevel: 'metadataOnly',
                kind: 'browserScreenshot', media: { mediaId: 'capture', mediaKind: 'image', width: 1, height: 1, sizeBytes: pixel.length,
                  file: { sessionId, storage: 'session', path: `${capture}/screen.png`,
                    sha256: pictureHash, mimeType: 'image/png' } } }],
                attachments: [{ v: 1, attachmentId: 'browser-attachment', contextId: 'screenshot', sourceViewId: 'browser',
                  capturedNavigationGeneration: 2, currentNavigationGeneration: 2, state: 'available' }] },
            }
          }),
        );
        if (!prepared.ok) throw new Error(prepared.error);
        expect(prepared.text).toBe(recoveryMessage);
        expect(prepared.sessionAttachmentMetadata).toBeDefined();
        preparedRecoveryMeta = {
          [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: prepared.structuredInput,
          ...(prepared.sessionAttachmentMetadata
            ? { [prepared.sessionAttachmentMetadata.key]: prepared.sessionAttachmentMetadata.envelope } : {}),
        };
      }
      const sendingCredentials = external ? { ...credentials, token: randomUUID() } : credentials;
      const result = await runWithServerHttpBaseUrl<unknown>(origin, async () => {
        if (boundedRecovery) {
          recoveryPhase = 'recovery_action';
          const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
            serverId: 'waiter-home', serverIdentityId, serverHttpBaseUrl: origin,
            resolveServerFeaturesSnapshot: () => undefined,
            invokeBoundSessionRpc: async (method, input, signal) => {
              expect(method).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_GET);
              expect(input).toEqual({ runId: recipient.runId });
              return readExecutionRun({ sessionId, runId: recipient.runId, signal });
            },
          });
          const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            sessionSendMessage: args => deps.sessionSendMessage!({
              ...args, ...(preparedRecoveryMeta ? { messageMeta: preparedRecoveryMeta } : {}),
            }),
          });
          return executor.execute('session.message.send', { sessionId, recipient, localId, message: recoveryMessage,
            reply: stoppedBeforeRead ? 'none' : 'wait', timeoutSeconds: authoredRecovery ? 10 : 1, requestedAction: { v: 2, kind: 'recover_execution_run' } },
          { surface: 'cli', authority: 'present_user' });
        }
        if (cliEntry) {
          const { handleSessionCommand } = await import('@/cli/commands/session');
          const output = captureConsoleJsonOutput();
          const previousExitCode = process.exitCode;
          try {
            await handleSessionCommand(['send', sessionId, 'Fresh input', '--run', recipient.runId,
              '--local-id', localId, '--wait', '--timeout', '1', '--json'], { readCredentialsFn: async () => runtimeCredentials });
            return output.json<unknown>();
          } finally {
            output.restore();
            process.exitCode = previousExitCode;
          }
        }
        return entryPoint === 'service' ? sendSessionMessage({ credentials,
        idOrPrefix: sessionId, recipient, localId, message: 'Fresh input', wait: true, timeoutMs: 1_000,
        resolveAuthorizationHeaders: () => ({ 'x-fixture-authority': 'original-requester' }),
        readExecutionRun,
      }) : createCliActionDeps({ token: sendingCredentials.token, credentials: sendingCredentials,
        sessionId: external ? 'cli-global' : sessionId, mode: 'plain', ctx: null,
        serverId: 'waiter-home', serverIdentityId: 'waiter-home', serverHttpBaseUrl: origin,
        externalActionMachineInstallationId: 'waiter-installation',
        externalActionMachineRequestPrivateKey: installation.secretKey,
        machineAdmissionTransport: (request, options) => machine.enqueueSessionPendingByMachine(request, options),
        resolveServerFeaturesSnapshot: () => undefined,
        invokeBoundSessionRpc: async (method, input, signal) => {
          expect(external).toBe(false);
          expect(method).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_GET);
          expect(input).toEqual({ runId: recipient.runId });
          return readExecutionRun({ sessionId, runId: recipient.runId, signal });
        },
      }).sessionSendMessage!({ sessionId, recipient, localId, message: 'Fresh input', reply: 'wait', timeoutSeconds: 1,
        callerSurface: 'cli', actionCaller: { kind: 'host' },
        requestedAction: { v: 1, kind: 'enqueue' },
        context: { surface: 'cli', authority: 'present_user', ...(external
          ? { externalActionExecutionAuthorization: requester!.authorization, externalActionTarget: { kind: 'session' as const, sessionId } } : {}) },
        });
      });
      const diagnostic = JSON.stringify({ result,
        ...(boundedRecovery ? { reply: pendingHome.readReply(localId), nativeTurnIds,
          replyEvents: socket.emitWithAck.mock.calls.filter(([event]) => event.includes('delivery-accepted') || event.includes('reply-mutate')) } : {}),
        claimCount: pendingHome.readClaimCount(recipient.runId), pending: Boolean(pendingHome.readPending(recipient.runId)), claimed: Boolean(pendingHome.readClaimed(recipient.runId)), boundaryFailures, observedRuns, observedPaths, homePaths, homeStatuses,
        socketEvents: socket.emitWithAck.mock.calls.map(([event]) => event), rows: rows.map(row => ({ seq: row.seq, localId: row.localId })) });
      if (stoppedBeforeRead) {
        expect(result, diagnostic).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(pendingHome.readRows(recipient.runId)).toContainEqual(
          expect.objectContaining({ localId, deliveryStatus: expect.objectContaining({
            status: 'blocked', reason: 'host_retired_before_dispatch',
            runtimeIssueV1: expect.objectContaining({ code: 'session_input_cancelled' }),
          }) })), { timeout: 10_000 });
        expect(stoppedDuringPreparation).toBe(true);
        expect(pendingHome.readClaimCount(recipient.runId)).toBe(1);
        expect(nativeInputs).toEqual([['initial-input']]);
        expect(rows.filter(row => row.localId === localId)).toEqual([]);
        return;
      }
      if (turnFailure) {
        expect(nativeInputs, diagnostic).toEqual([['initial-input'], [localId]]);
        expect(rows.filter(row => row.localId === localId)).toHaveLength(1);
        const replayRecoveredFailure = failNativeTurn!;
        await manager.waitForTerminal(recipient.runId);
        await vi.waitFor(() => expect(harness.controllers.has(recipient.runId)).toBe(false));
        expect(await secondCompletionWake).toBe(true);
        expect(manager.getPublic(recipient.runId)).toMatchObject({ status: 'failed',
          error: { code: 'native_process_exited' }, inputTurns: { last: { state: 'failed', inputIds: [localId] } } });
        const reports = await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
        expect(reports).toHaveLength(1);
        expect((await session.takeExecutionRunWorkerUpdate(parentNotificationAbort.signal))?.localId).toBe(reports[0]!.localId);
        expect(reports[0]!.update).toMatchObject({ ownerState: 'failed', workerId: recipient.runId,
          runtimeIssueV1: { code: 'native_process_exited' } });
        completionIds.push(reports[0]!.localId);
        expect(new Set(completionIds).size).toBe(2);
        await vi.waitFor(() => expect(rows.filter(row => completionIds.includes(row.localId ?? ''))).toHaveLength(2));
        const completionRows = rows.filter(row => completionIds.includes(row.localId ?? ''));
        expect(completionRows).toHaveLength(2);
        expect(completionRows[1]!.seq).toBeGreaterThan(completionRows[0]!.seq);
        replayRecoveredFailure();
        replayInitialFailure!();
        expect((await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal }))
          .map(item => item.localId)).toEqual([completionIds[1]]);
        // A replaced host recovers the sealed attempt identity; reconnecting
        // the parent source cannot publish another row or consume its wake.
        const replayed = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID,
          cwd: directory, happyHomeDir: configuration.happyHomeDir, sendAcp: async () => {} });
        session.setExecutionRunWorkerUpdateSource(replayed);
        expect((await replayed.prepareWorkerUpdates(sessionId, { signal: parentNotificationAbort.signal }))
          .map(item => item.localId)).toEqual([completionIds[1]]);
        expect(rows.filter(row => completionIds.includes(row.localId ?? ''))).toHaveLength(2);
        session.setExecutionRunWorkerUpdateSource(manager);
        await reports[0]!.acknowledgeAccepted();
        expect(await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal })).toEqual([]);
        return;
      }
      if (launchFailure) {
        expect(nativeOpen.mock.calls.map(([request]) => request.kind)).toEqual(['create', 'resume']);
        expect(manager.getPublic(recipient.runId), diagnostic).toMatchObject({ status: 'failed',
          error: { code: 'provider_connection_not_found' } });
        await vi.waitFor(() => expect(harness.controllers.has(recipient.runId)).toBe(false));
        const reports = await manager.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
        expect(reports).toHaveLength(1);
        expect(reports[0]!.update).toMatchObject({ ownerState: 'failed', workerId: recipient.runId,
          runtimeIssueV1: { code: 'provider_connection_not_found' } });
        // The report names the typed cause and leaves the provider's own text out.
        expect(JSON.stringify(reports[0]!.update)).not.toContain('Provider connection is unavailable');
        expect(nativeInputs).toEqual([['initial-input']]);
        return;
      }
      expect(boundaryFailures, diagnostic).toEqual([]);
      // The recovery itself; a Run that takes messages also connects at its start and again once recovered.
      if (boundedRecovery) expect(recoveryBindings, diagnostic).toHaveBeenCalledTimes(noTranscript ? 1 : 3);
      if (undecodable || noTranscript) {
        const outcome = undecodable
          ? { kind: 'answer', text: 'Provider returned non-structured text' }
          : { kind: 'terminal_no_result' };
        expect(result, diagnostic).toMatchObject({ ok: true, result: { status: 'replied', localId, outcome } });
        expect(pendingHome.readReply(localId)).toMatchObject({ status: 'available',
          progress: { disposition: 'inline', acceptedTurnId: nativeTurnIds[1], outcome: { kind: outcome.kind } } });
        expect(manager.getPublic(recipient.runId), diagnostic).toMatchObject({
          status: 'succeeded', inputTurns: { last: { state: 'completed', inputIds: [localId] } },
        });
        expect(pendingHome.readClaimCount(recipient.runId)).toBe(1);
        if (undecodable) {
          expect(nativeInputs).toEqual([['initial-input'], [localId]]);
          expect(rows.filter(row => row.localId === localId)).toHaveLength(1);
        }
        if (noTranscript) expect([...publishedAnswers.values()].filter(answer => answer.sidechainId === sidechainId)).toHaveLength(0);
        return;
      }
      if (streamed) {
        const recoveredRows = [...publishedAnswers.values()]
          .filter(answer => answer.sidechainId === sidechainId && answer.text.trim() === 'Recovered reply');
        expect(recoveredRows, diagnostic).toHaveLength(1);
      }
      expect(manager.getPublic(recipient.runId), diagnostic).toMatchObject({ inputTurns: { last: { state: 'completed', inputIds: [localId] } } });
      expect(manager.getPublic(recipient.runId)?.inputTurns?.occurrenceId).not.toBe(initialOccurrence);
      if (boundedRecovery) {
        expect(manager.getPublic(recipient.runId)?.inputTurns?.last?.turnId).toBe(nativeTurnIds[1]);
        expect(nativeTurnIds[1]).not.toBe(nativeTurnIds[0]);
      }
      const replied = { status: 'replied', localId, outcome: { kind: 'answer', text: 'Recovered reply' } };
      expect(result, diagnostic).toMatchObject(boundedRecovery ? { ok: true, result: replied }
        : cliEntry ? { ok: true, data: replied }
        // The input stays accepted, but its answer never reaches a sender whose access ended.
        : entryPoint === 'external_cli_revoked' ? { ok: false, details: { admission: { status: 'accepted', localId } } }
        : entryPoint === 'service' ? { ok: true, waited: true, localId } : replied);
      if (entryPoint === 'external_cli_revoked') expect(JSON.stringify(result)).not.toContain('Recovered reply');
      expect(nativeInputs).toEqual(boundedRecovery ? [['initial-input'], [localId]] : [[localId]]);
      if (boundedRecovery) {
        expect(manager.getPublic(recipient.runId)).toMatchObject({ status: 'succeeded' });
        if (entryPoint === 'attached_bounded_recovery') {
          expect((await readRetainedExecutionRunRecords()).find(record => record.state.runId === recipient.runId)?.state.launch?.workPermissionAuthority)
            .toEqual({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' });
        }
      }
      expect(pendingHome.readClaimCount(recipient.runId)).toBe(1);
      expect(rows.filter(row => row.localId === localId)).toHaveLength(1);
      // The service wait observes the Run; a reply wait reads its one exact answer from Home.
      expect(observedRuns.length > 1).toBe(entryPoint === 'service');
      expect(observedRuns.every(runId => runId === recipient.runId)).toBe(true);
      expect(observedPaths, diagnostic).toHaveLength(entryPoint === 'service' || entryPoint === 'external_cli_revoked' ? 0 : 1);
      // The host files the finished turn's answer once; only then can further notifications be told apart from it.
      await vi.waitFor(() => expect(socket.emitWithAck.mock.calls.map(([event]) => event))
        .toContain('session-message-reply-release-source-turn-v1'));
      const settledReads = [observedRuns.length, homePaths.length];
      for (let index = 0; index < 100; index += 1) notify();
      await Promise.resolve();
      expect([observedRuns.length, homePaths.length]).toEqual(settledReads);
      expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject(boundedRecovery
        ? [{ kind: 'create' }, { kind: 'resume', providerSessionId: 'provider-session-1' }]
        : [{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
      if (authoredRecovery) {
        expect(recoveryProviderInput).toMatchObject({ structuredInput: { v: 1,
          imageInputs: [expect.objectContaining({ id: 'browser-media:capture', kind: 'localImage',
            path: `${capture}/screen.png`, mimeType: 'image/png', sha256: pictureHash })] } });
        const providerInput = JSON.stringify(recoveryProviderInput);
        for (const context of ['release-session', quote, 'release-notes.txt']) {
          expect(providerInput).toContain(context);
        }
        if (initiallyFinished) {
          const replay = await runWithServerHttpBaseUrl(origin,
            () => waitForSessionMessageReplySettled({ credentials, sessionId, localId }));
          expect(replay).toMatchObject({ settled: 'reply', reply: { status: 'available',
            progress: { acceptedTurnId: nativeTurnIds[1], outcome: { kind: 'answer' } } } });
        }
        const reopened = await app.inject(`/v1/sessions/${sessionId}/messages?scope=sidechain&sidechainId=${sidechainId}`);
        expect(reopened.statusCode).toBe(200);
        const authoredRows = reopened.json<{ messages: Row[] }>().messages.filter(row => row.localId === localId);
        expect(authoredRows).toEqual([
          expect.objectContaining({ authorAccountId, content: { t: 'plain', v: expect.objectContaining({
            role: 'user', content: { type: 'text', text: recoveryMessage },
            meta: expect.objectContaining({
              happierStructuredInputV1: expect.objectContaining({ mentions: expect.any(Array), browserContext: expect.any(Object) }),
            }),
          }) } }),
        ]);
        const reopenedContent = authoredRows[0]!.content;
        if (reopenedContent.t !== 'plain') throw new Error('Expected the plain Session response');
        expect(readSessionAttachmentDescriptorsV1(UserMessageSchema.parse(reopenedContent.v).meta))
          .toEqual([expect.objectContaining({ name: 'release-notes.txt', attachmentHandle: recoveryUpload })]);
        expect(nativeInputs).toEqual([['initial-input'], [localId]]);
        expect(pendingHome.readClaimCount(recipient.runId)).toBe(1);
      }
    } finally {
      letHomeReturn.resolve();
      letHomeAcknowledgeReturn.resolve();
      parentNotificationAbort.abort();
      retireWorkerPublication?.();
      retirePendingTarget?.();
      await requester?.dispose();
      restoreIdentity?.();
      await manager?.dispose();
      await session?.close();
      nativeComposedSession = undefined;
      restore();
      observe.mockRestore();
      rpcObservation.mockRestore();
      vi.unstubAllGlobals();
      await app.close();
    }
  });

  it.each(['account-1', 'account-2'])('follows up a settled attached Review admitted for %s', async accountId => {
    const installedAccountId = 'account-1';
    const sessionId = 'session-1';
    const serverId = 'review-home';
    const machineId = 'machine-1';
    const credentials: StoredCredentials = { token: `review-${accountId}`, encryption: null };
    const home = fastify();
    const origin = 'http://review-home.test';
    const homeStatuses: Array<{ path: string; status: number }> = [];
    home.addHook('onResponse', async (request, reply) => {
      homeStatuses.push({ path: request.url.split('?')[0]!, status: reply.statusCode });
    });
    home.get('/v1/account/profile', async (request, reply) => request.headers.authorization === `Bearer ${credentials.token}`
      ? { id: accountId } : reply.code(403).send());
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }));
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
    home.get('/v1/auth/ping', async () => ({}));
    home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    home.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    await home.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin, restoreSignedRequests: true });
    const accountObservation = vi.spyOn(sessionSockets, 'createUserScopedSocketConnection').mockImplementation(options => {
      expect(options.token).toBe(credentials.token);
      const boundary = createApiSessionSocketStub();
      // The stub supplies the Socket.IO surface used by the Account observer.
      const socket = boundary as unknown as ReturnType<typeof sessionSockets.createUserScopedSocketConnection>['socket'];
      return { socket, transport: createSocketTransportAdapter(boundary) };
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return url.origin === origin && url.pathname.startsWith('/v1/features')
        ? Promise.resolve(Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: serverId } } }))
        : originalFetch(input, init);
    });
    onTestFinished(async () => { accountObservation.mockRestore(); vi.unstubAllGlobals(); restoreHttp(); await home.close(); });
    onTestFailed(() => { console.info('Review requester Home responses', homeStatuses); });

    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    writeFileSync(join(directory, 'code.ts'), 'export const enabled = true;\n');
    const installedComments = vi.fn<NonNullable<ReviewCommentActionExecutor['createBatch']>>(async items => items.map(({ input }) => {
      const { eventEnvelope, clientMutationId, authorIntent, appearance, ...content } = ReviewCommentCreateRequestV1Schema.parse(input);
      const id = `saved-${content.findingId}`;
      return { ok: true, replayed: false, comment: ReviewCommentV1Schema.parse({ ...content, v: 1, id, threadId: id,
        accountId: installedAccountId, bodyVersion: 1, author: { kind: 'agent', agentId: 'claude', sessionId },
        state: 'proposed', flags: {}, dispositions: {}, edits: [], transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 }) };
    }));
    const comments = createReviewRunCommentService({ cwd: directory, scope: { workspace: { machineId, path: directory } },
      execute: Object.assign(async () => { throw new Error('Expected batched Review comment publication'); }, { createBatch: installedComments }),
    });
    // The daemon prepares another person's private Agent home; it is a separate process.
    requestRunMaterialization.mockImplementation(async input => {
      const connectedServicesBindings = ConnectedServiceBindingsV2Schema.parse(input.connectedServices);
      return { ok: true, result: { activationId: 'requester-home', env: {}, connectedServicesBindings, registration: {
        v: 1, runKey: input.runId, agentId: input.agentId, materializationKey: input.runId, connectedServicesBindings,
        connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null } } };
    });
    const harness = createHarness(false, true, undefined, sessionId, undefined, undefined, undefined, undefined, comments, installedAccountId);
    const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
    const resolvedBackend = readBackendTargetRefV2(backendTarget);
    const appliedChildSelection = { status: 'applied', backendTarget, connectedServices: null,
      modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id } as const;
    const { defaultEngine } = readCliSessionEngineBaselineV1({ backendTarget: resolvedBackend, appliedChildSelection });
    const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} }, defaultEngine });
    if (!role) throw new Error('Review Role unavailable');
    const makeRpc = (manager: ExecutionRunHostBridge) => {
      const executor = createExecutionRunRpcActionExecutor({ manager,
        isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy(),
        context: { sessionId, serverId, serverUrl: origin, machineId, cwd: directory, runtimeAccountId: installedAccountId,
          resolveAgentStartContext: async context => resolveCliAgentStartContextV1({ sessionId, machineId, directory,
            metadata: {}, roles: { reviewer: role }, backendTarget: resolvedBackend, appliedChildSelection,
            callerPermissionMode: context.callerPermissionMode ?? 'read-only',
            starterDepth: 0, turnDepth: 0, settings: null }),
        },
      });
      const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
      registerExecutionRunActionRpcHandlers(rpc, { executor, defaultSessionId: sessionId, machineId, serverId, runtimeAccountId: installedAccountId });
      return rpc;
    };
    const admit = async (actionId: 'execution.run.start' | 'execution.run.action') => {
      const requestId = randomUUID();
      const custody = await admitRequesterAccountActionContext({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `admitted-${requestId}`, binding: {
          accountId, custodianAccountId: installedAccountId,
          ...(accountId === installedAccountId ? {} : { admittedMachineRole: 'use' }),
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
          serverIdentityId: serverId, machineId, installationId: 'review-installation', actionId, requestId,
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId },
        } }),
        credentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin, isCurrent: async () => true,
      });
      if (!custody) throw new Error('Requester Account custody was not admitted');
      onTestFinished(() => custody.dispose());
      return { verifiedPeerAuthority: 'present_user' as const,
        localActionContext: { surface: 'cli' as const, externalActionExecutionAuthorization: custody.authorization } };
    };
    let sequence = 0;
    const deliver = vi.fn<(kind: AgentSessionOpenRequest['kind']) => void>();
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) { emit = listener; emit({ ...event(), kind: 'provider-session-id', providerSessionId: 'admitted-review-thread' });
          return { dispose() { emit = undefined; } }; },
        async send(input) {
          const turnId = input.delivery.turnId;
          deliver(request.kind);
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...event(), kind: 'turn-start', turnId, startedBy: 'host' });
          const ordinary = input.input.text.includes('Inspect the new finding.');
          emit?.({ ...event(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify(request.kind === 'resume' && !ordinary
            ? { answerMarkdown: 'The condition controls authorization.', updatedFindings: [], questions: [], assumptions: [] }
            : { summary: 'Reviewed the changes.', reviewOutcome: 'complete', findings: ordinary
              ? [{ id: 'new-finding', title: 'Handle missing input', severity: 'high', category: 'correctness', summary: 'Reject missing input.' }]
              : [] }) });
          emit?.({ ...event(), kind: 'turn-complete', turnId });
          return { status: 'admitted' };
        },
        async dispose() { emit = undefined; },
      };
    });
    const initialPrompt = 'Review the changes.';
    const started = await makeRpc(harness.manager).invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      sessionId, cwd: directory, intent: 'review', backendTarget, roleId: 'reviewer', modelSelection: null,
      instructions: initialPrompt, permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    }, await admit('execution.run.start'));
    expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
    if (!started || typeof started !== 'object' || !('runId' in started) || typeof started.runId !== 'string') throw new Error('Run start failed');
    const runId = started.runId;
    expect(harness.manager.get(runId)?.requesterReviewPorts).toBeDefined();
    await harness.firstEnqueuedInput;
    const initialInput = harness.enqueueSessionUserMessageWithDisposition.mock.calls[0]![0];
    await vi.waitFor(() => expect(harness.consume({ role: 'user', content: { type: 'text', text: initialInput.text },
      localId: initialInput.localId, authorAccountId: accountId, inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true));
    await vi.waitFor(() => expect(harness.manager.getStructuredMeta(runId)?.kind).toBe('review_findings.v2'));
    // The replacement host takes over from the persisted Run, whose requester
    // attribution survives without the departing host's live ports.
    await harness.manager.dispose();
    expect(harness.manager.getPublic(runId)).toMatchObject({ status: 'running' });
    const retained = (await readRetainedExecutionRunRecords()).find(record => record.state.runId === runId);
    expect(retained).toMatchObject({ ownerPid: null, state: { status: 'running' } });
    expect(retained?.state).not.toHaveProperty('requesterReviewPorts');
    const replacement = createHarness(false, true, undefined, sessionId, undefined, undefined, undefined, undefined, comments, installedAccountId);
    const followUp = await makeRpc(replacement.manager).invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, {
      runId, actionId: 'review.follow_up', input: { findingIds: [], messageMarkdown: 'Why does this matter?' },
    }, await admit('execution.run.action'));
    expect.soft(followUp, JSON.stringify(followUp)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
    if (followUp && typeof followUp === 'object' && 'result' in followUp && followUp.result
      && typeof followUp.result === 'object' && 'runId' in followUp.result && typeof followUp.result.runId === 'string') {
      await replacement.manager.waitForTerminal(followUp.result.runId);
      expect(replacement.manager.getStructuredMeta(followUp.result.runId)).toMatchObject({ kind: 'review_follow_up.v1',
        payload: { answerMarkdown: 'The condition controls authorization.' } });
      expect(deliver.mock.calls.flat()).toEqual(['create', 'resume']);
    }
    expect(installedComments).not.toHaveBeenCalled();
    if (accountId === installedAccountId) {
      expect(await replacement.manager.ensure(runId, { resume: true })).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(replacement.consume({ role: 'user', content: { type: 'text', text: 'Inspect the new finding.' },
        localId: 'ordinary-review-input', authorAccountId: accountId, inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true));
      await vi.waitFor(() => expect(replacement.manager.getStructuredMeta(runId)).toMatchObject({ kind: 'review_findings.v2',
        payload: { findings: [{ id: 'new-finding', comment: { id: 'saved-new-finding', sessionId } }] } }));
    }
  });

  it.each([
    { ioMode: 'request_response', continuation: 'pending' },
    { ioMode: 'streaming', continuation: 'direct' },
    { ioMode: 'request_response', continuation: 'direct_unkeyed' },
  ] as const)('publishes initial and continued retained Agent answers once ($ioMode, $continuation)', async ({ ioMode, continuation }) => {
    const native = createNativeSessionBoundary();
    nativeOpen.mockImplementation(native.open);
    const publications: Parameters<ExecutionRunTranscriptPublisher>[1][] = [];
    const harness = createHarness(false, false, async (_provider, body) => { publications.push(body); });
    const started = await harness.manager.start({ sessionId: 'session-1', intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelSelection: null,
      instructions: 'Answer the first question.', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode, localInputId: 'agent-initial' });
    await vi.waitFor(() => expect(harness.enqueueSessionUserMessageWithDisposition).toHaveBeenCalled());
    const controller = harness.controllers.get(started.runId) as ExecutionRunBackendController;
    await controller.provisioningPromise;
    try {
      for (const [index, localId, prompt, answer] of [
        [0, 'agent-initial', 'Answer the first question.', 'First answer.'],
        [1, 'agent-continuation', 'Answer the follow-up.', 'Continued answer.'],
      ] as const) {
        if (index > 0 && continuation !== 'pending') {
          expect(await harness.manager.send(started.runId, { message: prompt,
            ...(continuation === 'direct' ? { localInputId: localId } : {}),
          })).toMatchObject({ ok: true });
        } else {
          if (index > 0) expect(await harness.enqueueSessionUserMessageWithDisposition({ text: prompt, localId }))
            .toMatchObject({ status: 'accepted' });
          await vi.waitFor(() => expect(harness.consume({ role: 'user', content: { type: 'text', text: prompt },
            localId, authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true));
        }
        await vi.waitFor(() => expect(native.inputs).toHaveLength(index + 1));
        native.complete(answer);
        await vi.waitFor(() => expect(harness.manager.getPublic(started.runId)).toMatchObject({
          status: 'running', turnInFlight: false,
          inputTurns: { last: { inputIds: native.inputs[index]!.inputIds, state: 'completed' } },
        }));
        await controller.pendingHostBarrier;
        expect.soft(publications.filter(body => body.type === 'message')).toEqual(
          ['First answer.', ...(index > 0 ? ['Continued answer.'] : [])].map(message => ({
            type: 'message', message, sidechainId: started.sidechainId,
          })),
        );
        expect.soft(harness.enqueueAgentMessageCommitted.mock.calls).toContainEqual([
          expect.any(String), { type: 'message', message: answer, sidechainId: started.sidechainId },
          expect.objectContaining({ localId: expect.any(String), admission: expect.objectContaining({ requireDelivery: true }),
            meta: expect.objectContaining({ runtimeTurnId: native.inputs[index]!.delivery.turnId }) }),
        ]);
      }
      expect(native.opens).toHaveLength(1);
      expect(native.inputs).toHaveLength(2);
      expect(harness.manager.get(started.runId)?.summary).toBe('Continued answer.');
    } finally { await harness.manager.dispose(); }
  });

  it.each([
    { outcome: 'complete', operation: 'retire', holdPublication: false, narration: false, unavailableCatalog: true },
    { outcome: 'complete', operation: 'retire', holdPublication: true, narration: false, unavailableCatalog: false },
    { outcome: 'complete', operation: 'stop', holdPublication: false, narration: false, unavailableCatalog: false },
    { outcome: 'failed', operation: 'retire', holdPublication: false, narration: false, unavailableCatalog: false },
    { outcome: 'complete', operation: 'retire', holdPublication: false, narration: true, unavailableCatalog: true },
    { outcome: 'complete', operation: 'restart', holdPublication: false, narration: true, unavailableCatalog: true },
  ] as const)('resumes a completed idle retained review after runner disposal and replacement ($outcome, $operation, publication held=$holdPublication, narration=$narration, catalog unavailable=$unavailableCatalog)', async ({ outcome, operation, holdPublication, narration, unavailableCatalog }) => runWithScmAccountScope('account-1', async () => {
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    writeFileSync(join(directory, 'code.ts'), 'export const enabled = true;\n');
    const comparison = narration ? await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' } }) : null;
    let sequence = 0;
    const requests: AgentSessionOpenRequest[] = [];
    const disposedThreads: AgentSessionOpenRequest[] = [];
    let brokerManager: ExecutionRunHostBridge | undefined;
    let resumedRunId: string | undefined;
    nativeOpen.mockImplementation(async request => {
      requests.push(request);
      if (request.kind === 'resume') {
        const executionRunId = resumedRunId;
        if (!executionRunId || !brokerManager) throw new Error('Missing replacement Review owner');
        const markers = await listExecutionRunMarkersForRehydration();
        expect(markers.find(marker => marker.runId === executionRunId)).toMatchObject({ status: 'running' });
        // Native open is the external boundary. Keep marker discovery, resumed
        // controller publication and live authority real across this call.
        expect(await resolveDaemonExecutionRunBrokerAuthority({ v: 1,
          requestNonce: '11111111-1111-4111-8111-111111111111', serverIdentityId: 'review-home',
          requestingAccountId: 'account-1', workerMachineId: 'machine-1', executionRunId,
          expectedIntent: 'review', expectedOccurrenceId: null,
        }, {
          currentIdentity: { serverIdentityId: 'review-home', machineId: 'machine-1' },
          listMarkers: async () => markers,
          resolveLiveAuthority: async input => brokerManager!.resolveLiveBrokerAuthority({ v: 1,
            executionRunId: input.executionRunId,
            ...(input.expectedIntent !== undefined ? { expectedIntent: input.expectedIntent } : {}),
            expectedOccurrenceId: input.expectedOccurrenceId }),
        })).toMatchObject({ status: 'current', parentSessionId: 'session-1', intent: 'review' });
      }
      let nativeTurns = 0;
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const base = () => ({ sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(listener) {
          emit = listener;
          emit({ ...base(), kind: 'provider-session-id', providerSessionId: 'retained-review-thread' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          const turnId = input.delivery.turnId;
          emit?.({ ...base(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...base(), kind: 'turn-start', turnId, startedBy: 'host' });
          emit?.({ ...base(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify(
            request.kind === 'resume' ? { answerMarkdown: 'The condition controls authorization.', updatedFindings: [], questions: [], assumptions: [] }
              : ++nativeTurns === 1 ? { summary: 'Reviewed the changes.', reviewOutcome: outcome, findings: [] }
                : { walkthrough: { title: 'Condition update', intro: 'One changed condition',
                  stops: [{ id: 'condition', title: 'Condition', explanationMarkdown: 'The flag changed', changeRefs: ['c1'] }], otherChangeRefs: [] } },
          ) });
          emit?.({ ...base(), kind: 'turn-complete', turnId });
          return { status: 'admitted' as const };
        },
        async dispose() { disposedThreads.push(request); emit = undefined; },
      };
    });
    let releasePublication!: () => void;
    const publication = new Promise<void>(resolve => { releasePublication = resolve; });
    let publicationEntered!: () => void;
    const publishing = new Promise<void>(resolve => { publicationEntered = resolve; });
    let retiringCallId: string | undefined;
    const original = createHarness(false, true, async (_provider, body, options) => {
      if (operation === 'restart' && body.type === 'tool-result' && body.callId === retiringCallId) {
        publicationEntered();
        await publication;
      }
      const meta = options?.meta?.happier;
      if (holdPublication && meta && typeof meta === 'object' && 'kind' in meta && meta.kind === 'review_findings.v2') {
        publicationEntered();
        await publication;
      }
    });
    const contributor = { requestRef: 'contributor-turn', requester: { serverId: 'home', accountId: 'contributor' },
        persona: { serverId: 'home', sessionId: 'session-1' }, origin: null };
    const started = await original.manager.start({ sessionId: 'session-1', cwd: directory, intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelSelection: null, actionRequestAttributionV1: contributor,
      instructions: 'Review.', permissionMode: 'read_only',
      ...(narration || unavailableCatalog ? { modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id,
        readNativeOfferedModel: async () => {
          throw Object.assign(new Error('Model catalog unavailable'), { code: 'model_catalog_unavailable' });
        } } : {}),
      ...(comparison ? { intentInput: { comparisonId: comparison.comparison.id, outputs: ['walkthrough'] } } : {}),
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', localInputId: 'review-initial' });
    await Promise.race([original.firstEnqueuedInput, original.manager.waitForTerminal(started.runId).then(() => {
      throw new Error(`Review ended before its first input: ${JSON.stringify(original.manager.get(started.runId)?.error)}`);
    })]);
    const initialController = original.controllers.get(started.runId) as ExecutionRunBackendController;
    await initialController.provisioningPromise;
    expect(original.manager.getPublic(started.runId)).toMatchObject({ turnInFlight: true });
    await vi.waitFor(() => expect(original.consume({ role: 'user', content: { type: 'text', text: 'Review.' },
      localId: 'review-initial', authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true));
    if (narration) {
      await vi.waitFor(() => expect(original.enqueueSessionUserMessageWithDisposition.mock.calls).toHaveLength(2));
      // The host's own inputs stay with the person the Run works for.
      expect(original.enqueueSessionUserMessageWithDisposition.mock.calls).toMatchObject([contributor, contributor]
        .map(actionRequestAttributionV1 => [{ inputAdmission: { request: { actionRequestAttributionV1 } } }]));
      await initialController.pendingHostBarrier;
      // Native findings have finished, but their admitted walkthrough has not
      // reached the provider. A capability refresh must retain this host.
      expect.soft(original.manager.getPublic(started.runId)).toMatchObject({ turnInFlight: true });
      const input = original.enqueueSessionUserMessageWithDisposition.mock.calls[1]![0];
      expect(original.consume({ role: 'user', content: { type: 'text', text: input.text }, localId: input.localId,
        authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true);
    }
    let retiring: Promise<void> | undefined;
    if (holdPublication) {
      await publishing;
      // Host publication is part of the admitted work, including the gap after
      // native turn-complete. It must hold the same canonical restart gate.
      expect.soft(original.manager.getPublic(started.runId)).toMatchObject({ turnInFlight: true });
      retiring = original.manager.dispose();
      releasePublication();
    }
    await vi.waitFor(() => {
      expect(original.manager.getStructuredMeta(started.runId)?.kind).toBe(narration ? 'scm_diff_summary.v1' : 'review_findings.v2');
      if (!holdPublication) expect(original.manager.getPublic(started.runId)).toMatchObject({ status: 'running', turnInFlight: false,
        inputTurns: { last: { state: 'completed' } } });
    });
    const findings = original.manager.getStructuredMeta(started.runId);
    if (!narration) expect(findings).toMatchObject({ payload: { reviewOutcome: outcome } });
    if (operation === 'stop') expect(await original.manager.stop(started.runId)).toMatchObject({ ok: true });
    if (operation === 'restart') {
      retiringCallId = started.callId;
      // The daemon signals a real runner lifecycle, whose process boundary is
      // in-process here. A non-replying Home publisher is the network boundary.
      const processEvents = new EventEmitter();
      let terminateRunner!: () => void;
      let runnerReady!: () => void;
      const ready = new Promise<void>(resolve => { runnerReady = resolve; });
      let runnerExited!: () => void;
      const exited = new Promise<void>(resolve => { runnerExited = resolve; });
      let releaseLoop!: () => void;
      const promptLoop = new Promise<void>(resolve => { releaseLoop = resolve; });
      let childrenDisposed!: () => void;
      const disposed = new Promise<void>(resolve => { childrenDisposed = resolve; });
      const base = createLifecycleParams();
      const session = Object.assign(base.session, {
        disposeExecutionRuns: async (reason: Parameters<typeof original.manager.dispose>[0]) => {
          expect(reason).toBe('host_shutdown');
          await original.manager.dispose(reason);
          childrenDisposed();
        },
      });
      const running = runSessionLoopLifecycle({ ...base, session,
        runtimeDirectory: directory,
        deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
          runPermissionModePromptLoopFn: async () => { await promptLoop; },
          registerRunnerTerminationHandlersFn: input => {
            const handlers = registerRunnerTerminationHandlers({ ...input, process: processEvents,
              sessionExitReport: null, exit: () => { runnerExited(); releaseLoop(); } });
            terminateRunner = () => handlers.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
            runnerReady();
            return handlers;
          },
        },
      });
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(4242), startedBy: 'daemon', pid: 4242, happySessionId: 'session-1',
        processStartTimeMs: 1, processCommandHash: 'runner-hash', vendorResumeId: 'parent-native-thread',
        processCommand: '/runtime/cli-dev/versions/0.3.0/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
        spawnOptions: { directory, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, resume: 'parent-native-thread' },
      };
      const end = vi.fn(async () => {
        terminateRunner();
        return { status: 'termination_requested' } as const;
      });
      tracked.hostedSession = hostedSessionFixture({ end });
      try {
        await ready;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        expect(await restartSessionRunnerOnCurrentRuntime({
          request: { sessionId: 'session-1', mode: 'force_current_cli', reason: 'ui_stale_runner_banner' },
          tracked, currentIdentity: { status: 'known', source: 'launch_spec', comparableId: 'version:0.3.0', entrypointVersion: '0.3.0' },
          requestRestart: async input => await requestPlannedRunnerRestart({
            sessionId: input.sessionId, tracked, reason: input.reason, canSignal: input.canSignal,
            deferral: { kind: 'none' }, restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
            isProcessSafeToSignal: async () => true,
            requestSignal: request => requestConnectedServiceSessionRestartSignal({ pid: tracked.pid, delayMs: 0,
              hostedSession: tracked.hostedSession, shouldSignal: request.shouldSignal, onSignalFailure: request.onSignalFailure,
              onProcessAlreadyMissing: request.onProcessAlreadyMissing }),
          }),
        })).toMatchObject({ ok: true, status: 'restarted' });
        expect(end.mock.calls).toEqual([[]]);
        const publicationBlocked = await Promise.race([publishing.then(() => true), disposed.then(() => false)]);
        // Exercise the runner's own existing termination budget only when the
        // network stalls disposal. Do not invent another completion timeout.
        if (publicationBlocked) await vi.runOnlyPendingTimersAsync();
        await exited;
        vi.useRealTimers();
        await reconcileRetainedExecutionRunRecords({ nowMs: Date.now(), isPidAlive: () => false });
        const record = (await readRetainedExecutionRunRecords()).find(record => record.state.runId === started.runId);
        expect(record, 'Completed narrated Review must survive runner exit and host-loss reconciliation').toMatchObject({
          ownerPid: null, state: { status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } } },
        });
        expect(disposedThreads).toHaveLength(1);
        // Both runners share this test process. On disk the marker names the runner that ended.
        const left = (await listExecutionRunMarkersForRehydration()).find(marker => marker.runId === started.runId);
        if (!left) throw new Error('Missing marker of the ended runner');
        await writeExecutionRunMarker({ ...left, pid: tracked.pid });
      } finally {
        vi.useRealTimers();
        releasePublication();
        releaseLoop();
        await original.manager.dispose();
        await running;
      }
    } else await (retiring ?? original.manager.dispose());
    const replacement = createHarness(false, true);
    brokerManager = replacement.manager;
    resumedRunId = started.runId;
    const followUp = await replacement.manager.applyAction(started.runId, {
      actionId: 'review.follow_up', input: { findingIds: [], messageMarkdown: 'Why does this matter?' },
    });
    if (operation === 'stop') {
      expect(followUp, JSON.stringify(followUp)).toMatchObject({ ok: false, errorCode: 'review_follow_up_ended' });
      expect(requests.map(request => request.kind)).toEqual(['create']);
      return;
    }
    expect(followUp, JSON.stringify(followUp)).toMatchObject({ ok: true });
    expect(replacement.manager.getStructuredMeta(started.runId)).toEqual(findings);
    if (!followUp.ok || !followUp.result || typeof followUp.result !== 'object' || !('runId' in followUp.result)
      || typeof followUp.result.runId !== 'string') throw new Error('Expected follow-up Run identity');
    await replacement.manager.waitForTerminal(followUp.result.runId);
    expect(requests).toMatchObject([{ kind: 'create' }, { kind: 'resume', providerSessionId: 'retained-review-thread' }]);
    expect(replacement.manager.getStructuredMeta(followUp.result.runId)?.kind).toBe('review_follow_up.v1');
  }));

  it.each([
    { recovered: false, settlement: 'complete' },
    { recovered: false, settlement: 'stop-child' },
    { recovered: true, settlement: 'stop-parent' },
    { recovered: false, settlement: 'complete', readFailure: true },
    { recovered: false, settlement: 'fail-child', readFailure: true },
    { recovered: true, settlement: 'stop-parent', readFailure: true },
    { recovered: false, settlement: 'complete', missingHandle: true },
  ])('keeps follow-up, ordinary recipient and narration input in the retained reviewer turn custody (recovered=$recovered, $settlement, readFailure=$readFailure, missingHandle=$missingHandle)', async ({ recovered, settlement, readFailure, missingHandle }) => runWithScmAccountScope('account-1', async () => {
    let releasePublication!: () => void;
    const publication = new Promise<void>(resolve => { releasePublication = resolve; });
    let publicationStarted = false;
    let followUpCallId: string | undefined;
    let verified = false;
    try {
      execFileSync('git', ['init', directory], { stdio: 'ignore' });
      const emitters: ((event: AgentSessionRuntimeEvent) => void)[] = [];
      const sent = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
      nativeOpen.mockImplementation(async () => ({
        watch(next) { emitters.push(next); next({ kind: 'provider-session-id', providerSessionId: 'provider-session-1', sequence: 1,
          sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
        send: sent, async dispose() {},
      }));
      const { harness } = await createNarrationHarness(false, async (_provider, body) => {
        if (readFailure && body.type === 'tool-call') retainedReadFailure.armed = true;
        if (body.type === 'tool-result' && body.callId === followUpCallId) {
          publicationStarted = true;
          await publication;
        }
      });
      const captured = await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' }, sessionId: 'session-1' });
      const findings = { runRef: { runId: 'run-1', callId: 'call-1', backendId: 'claude' },
        summary: 'Retained review', overviewMarkdown: '', findings: [], questions: [], assumptions: [], generatedAtMs: 2 };
      harness.runs.set('run-1', runState({ intent: 'review', status: 'succeeded', finishedAtMs: 2,
        ...(recovered ? { runClass: 'bounded' as const } : {}),
        backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        intentInput: { cwd: directory, comparisonId: captured.comparison.id },
        resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          providerSessionId: 'provider-session-1' }, structuredMeta: { kind: 'review_findings.v2', payload: findings },
      }));
      if (!recovered) {
        expect(await harness.manager.ensure('run-1', { resume: true })).toMatchObject({ ok: true });
        expect(harness.manager.getPublic('run-1')).toMatchObject({ turnInFlight: false, lifecycle: { state: 'current' } });
        if (missingHandle) harness.runs.set('run-1', { ...harness.runs.get('run-1')!, resumeHandle: null });
      }
      const input = { messageMarkdown: 'First?', findingIds: [], threadId: 'finding-thread' };
      const first = await harness.manager.applyAction('run-1', { actionId: 'review.follow_up', input });
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { threadId: input.threadId } });
      if (!first.ok) throw new Error('Follow-up was refused');
      const childId = (first.result as { runId: string }).runId;
      followUpCallId = (first.result as { callId: string }).callId;
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
      // The child uses the incumbent native conversation, including when no
      // provider resume identity was published. Reopening it is a different path.
      expect(nativeOpen).toHaveBeenCalledOnce();
      if (readFailure) {
        // Local terminal observation must not depend on this global discovery.
        // The old observer consumes the EIO itself; a local join leaves it for
        // this independent discovery, which still reports the real read failure.
        if (!retainedReadFailure.failed) {
          await expect(harness.manager.recoverRetainedRuns()).rejects.toMatchObject({ code: 'EIO' });
        }
        expect(retainedReadFailure.failed).toBe(true);
      }
      expect(await harness.manager.applyAction('run-1', { actionId: 'review.follow_up', input: { ...input, messageMarkdown: 'Second?' } }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
      expect(harness.manager.getPublic('run-1')).toMatchObject({ turnInFlight: true });
      expect(await harness.manager.send('run-1', { message: 'Ordinary prompt' })).toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
      expect(await harness.manager.send('run-1', { message: 'Intervention', delivery: 'interrupt' })).toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
      expect(harness.consume({ role: 'user', content: { type: 'text', text: 'Ordinary recipient' }, localId: 'ordinary-during-follow-up',
        authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true);
      await vi.waitFor(() => expect(harness.inputOutcomes).toContainEqual(expect.objectContaining({
        kind: 'rejected_before_effect', localId: 'ordinary-during-follow-up', diagnostic: expect.objectContaining({ code: 'execution_run_busy' }),
      })));
      expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
        reviewRunIds: ['run-1'], comparisonId: captured.comparison.id,
      } })).toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
      expect(sent).toHaveBeenCalledOnce();
      let stopping: ReturnType<ExecutionRunHostBridge['stop']> | undefined;
      if (settlement === 'complete' || settlement === 'fail-child') {
        const delivery = sent.mock.calls[0]![0];
        if (delivery.delivery.kind !== 'newTurn') throw new Error('Follow-up must be a native turn');
        const emit = emitters.at(-1)!;
        const turnId = delivery.delivery.turnId;
        emit({ kind: 'input-accepted', sessionId: 'session-parent', sequence: 2, emittedAtMs: 2, inputIds: delivery.inputIds, delivery: delivery.delivery });
        emit({ kind: 'turn-start', sessionId: 'session-parent', sequence: 3, emittedAtMs: 3, turnId, startedBy: 'host' });
        if (settlement === 'fail-child') {
          emit({ kind: 'turn-failed', sessionId: 'session-parent', sequence: 4, emittedAtMs: 4, turnId,
            diagnostic: { code: 'native_turn_failed', message: 'Native turn failed', severity: 'error' } });
        } else {
          emit({ kind: 'message-delta', sessionId: 'session-parent', sequence: 4, emittedAtMs: 4, turnId, channel: 'assistant', text: JSON.stringify({ answerMarkdown: 'Answer.' }) });
          emit({ kind: 'turn-complete', sessionId: 'session-parent', sequence: 5, emittedAtMs: 5, turnId });
        }
      } else {
        stopping = harness.manager.stop(settlement === 'stop-parent' ? 'run-1' : childId);
      }
      let parentStopped = false;
      if (stopping) void stopping.then(() => { parentStopped = true; });
      await vi.waitFor(() => expect(publicationStarted).toBe(true));
      // Terminal projection precedes durable transcript settlement. Custody is still exclusive.
      expect(await harness.manager.applyAction('run-1', { actionId: 'review.follow_up', input }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
      expect(harness.manager.getPublic('run-1')).toMatchObject({ turnInFlight: true });
      expect(parentStopped).toBe(false);
      releasePublication();
      if (stopping) expect(await stopping).toMatchObject({ ok: true });
      await harness.manager.waitForTerminal(childId);
      if (settlement === 'complete') {
        expect(harness.runs.get(childId)).toMatchObject({ status: 'succeeded', structuredMeta: { kind: 'review_follow_up.v1',
          payload: { parentRunRef: findings.runRef, threadId: input.threadId, answerMarkdown: 'Answer.' } } });
        const signal = new AbortController().signal;
        // The Session's own finished worker wakes it, and the same inbox
        // retains the full Run pointer until the report is accepted.
        expect((await harness.manager.takeWorkerUpdate('session-1', signal))?.update).toMatchObject({ workerId: childId, wake: 'finished' });
        const reports = await harness.manager.prepareWorkerUpdates('session-1', { signal });
        const report = reports.find(({ update }) => update.workerId === childId);
        expect(report?.update).toMatchObject({
          ownerState: 'succeeded', result: 'Answer.', canInspect: true,
          transcriptPointer: { kind: 'execution_run', sessionId: 'session-1', runId: childId },
        });
        expect(await harness.manager.prepareWorkerUpdates('foreign-session', { signal })).toEqual([]);
        report!.acknowledgeAccepted();
        expect((await harness.manager.prepareWorkerUpdates('session-1', { signal }))
          .some(({ update }) => update.workerId === childId)).toBe(false);
      } else expect(harness.runs.get(childId)).toMatchObject({ status: settlement === 'fail-child' ? 'failed' : 'cancelled' });
      expect(harness.runs.get('run-1')?.structuredMeta).toEqual({ kind: 'review_findings.v2', payload: findings });
      if (settlement === 'stop-parent') {
        expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'cancelled' });
      } else {
        await vi.waitFor(() => expect(harness.manager.getPublic('run-1')).toMatchObject({ turnInFlight: false }));
        expect(await harness.manager.applyAction('run-1', { actionId: 'review.follow_up', input: { ...input, messageMarkdown: 'After settlement?' } }))
          .toMatchObject({ ok: true });
        await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
        expect(nativeOpen).toHaveBeenCalledOnce();
      }
      verified = true;
    } finally {
      releasePublication();
      if (!verified) {
        // A failed custody assertion must not strand teardown of this disposable fixture.
        for (const manager of bridges) {
          const controller = (manager as unknown as { controllers: Map<string, ExecutionRunBackendController> }).controllers.get('run-1');
          if (controller) controller.delegatedTurn = undefined;
        }
      }
    }
  }));
  it.each([
    ...([
      { surface: 'cli', authority: 'present_user', ioMode: 'streaming', completed: false, restricted: false },
      { surface: 'cli', authority: 'account_automation', ioMode: 'streaming', completed: false, restricted: false },
      { surface: 'cli', authority: 'present_user', ioMode: 'request_response', completed: false, restricted: false },
      { surface: 'cli', authority: 'present_user', ioMode: 'streaming', completed: true, restricted: false },
      { surface: 'cli', authority: 'account_automation', ioMode: 'streaming', completed: true, restricted: true },
      { surface: 'ui', authority: 'present_user', ioMode: 'streaming', completed: true, restricted: false },
    ] as const).map(row => ({ ...row, actionId: 'scm.diffSummary.refine' as const })),
    ...(['scm.diffSummary.addOutputs', 'scm.diffSummary.discuss'] as const).flatMap(actionId =>
      (['cli', 'ui'] as const).map(surface => ({ actionId, surface, authority: 'present_user' as const,
        ioMode: 'streaming' as const, completed: true, restricted: false }))),
  ])('admits $actionId through $surface credentials ($authority, $ioMode, completed=$completed, restricted=$restricted)', async ({ surface, authority, ioMode, completed, restricted, actionId }) => runWithScmAccountScope('account-1', async () => {
    const instructions = actionId === 'scm.diffSummary.addOutputs'
      ? 'Add the requested outputs: summary. Use the saved comparison and existing outputs. Publish the requested structured outputs.'
      : 'Shorten it.';
    const sessionId = 'c123456789012345678901234';
    const origin = 'http://refinement-home.test';
    const secret = new Uint8Array(32).fill(21);
    const tokenPart = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${tokenPart({ alg: 'none' })}.${tokenPart({ sub: 'account-1', tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
    const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: { type: 'legacy' as const, secret } };
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'e2ee',
      metadata: encodeBase64(encryptLegacy({ machineId: 'machine-1', path: directory }, secret)) });
    let releaseNative!: () => void;
    nativeModule.ready = new Promise<void>(resolve => { releaseNative = resolve; });
    const nativeSend = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
    nativeOpen.mockImplementation(async () => ({
      watch(next) { next({ kind: 'provider-session-id', providerSessionId: 'provider-session-1', sequence: 1,
        sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
      send: nativeSend, async dispose() {},
    }));
    const harness = createHarness(false, false, async () => {}, sessionId);
    const comparison = ScmComparisonSchema.parse({ id: 'recovered-comparison', source: { kind: 'workingTree' },
      repository: { rootPath: directory }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
    const saved = await scmDiffSummaryResultStore.create({ cwd: directory, sessionId, output: {
      success: true, sourceKey: comparison.id, comparison, runId: 'run-1', requestedOutputs: ['walkthrough'],
      metadata: { source: comparison.source, sourceKey: comparison.id },
      analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
      outputs: { walkthrough: { state: 'complete', value: { title: 'Saved', intro: '', stops: [], otherChangeRefs: [] } } },
    } });
    harness.runs.set('run-1', runState({ sessionId, status: 'failed', finishedAtMs: 2, intent: 'scm_diff_summary', ioMode,
      error: { code: 'execution_run_host_lost', message: 'Host lost' },
      launch: { cwd: directory }, intentInput: { cwd: directory, comparisonId: comparison.id, resultId: saved.resultId,
        comparison, metadata: saved.output.metadata, sourceKey: comparison.id, outputs: ['walkthrough'] },
      structuredMeta: { kind: 'scm_diff_summary.v1', payload: saved.output },
    }));
    const installation = installationKeyPairFixture();
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [
      actionId, 'execution.run.get', 'execution.run.ensure',
    ] }, targets: { sessions: [sessionId], machines: ['machine-1'] } };
    const externalActionCredential = { accountId: 'account-1', principalId: 'refine-principal', credentialId: 'refine-pat', grant };
    const authorization = completed ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: randomUUID(), binding: {
      serverIdentityId: 'srv_refinement', accountId: 'account-1', custodianAccountId: 'account-1',
      ...(restricted ? externalActionCredential : { authentication: { kind: surface === 'ui' ? 'account' : 'terminal', tokenEpoch: 1 } }),
      machineId: 'machine-1', accountEncryptionMode: 'e2ee',
      installationId: 'refine-installation', actionId, requestId: 'refine-request',
      requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine-1' },
    } }) : undefined;
    const app = fastify();
    const admitted: string[] = [];
    const boundaryFailures: unknown[] = [];
    const receivedAuthorities: ActionExecutorContext['authority'][] = [];
    let standaloneSessionDispatches = 0;
    let recovery: Promise<void> | undefined;
    harness.listExecutionRunPendingDeliveryStatuses.mockImplementation(async () => harness.pendingInputs.map(input => ({
      localId: input.localId!, status: 'queued' as const, deliveryStatus: { status: 'queued' as const },
    })));
    const deps = (machineAdmissionTransport?: Parameters<typeof createCliActionDeps>[0]['machineAdmissionTransport']) => createCliActionDeps({
      token, credentials, sessionId, mode: 'e2ee', ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, rawSession,
      serverId: 'cloud', serverHttpBaseUrl: origin, serverIdentityId: 'srv_refinement',
      ...(authorization ? { externalActionMachineInstallationId: 'refine-installation',
        externalActionMachineRequestPrivateKey: installation.secretKey,
        invokeBoundSessionRpc: async (method, input) => method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
          ? { run: harness.manager.getPublic((input as { runId: string }).runId) }
          : { ok: false, errorCode: 'unsupported_method' } } : {}),
      resolveServerFeaturesSnapshot: () => undefined,
      ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
    });
    // HTTP is the boundary. Home's signed-root contract rejects a substituted
    // child effect; verify actual producer signatures, not a canned header.
    app.addHook('preHandler', async (request, reply) => {
      if (!authorization) return;
      const effect = request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
      const encodedTarget = request.headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER];
      const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      const target = typeof encodedTarget === 'string' ? decodeExternalActionResolvedTargetV1(encodedTarget) : null;
      if (effect !== authorization.binding.actionId || target?.kind !== 'machine' || target.machineId !== 'machine-1' || typeof signature !== 'string'
        || request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== authorization.token
        || !verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: effect,
          target, installationId: 'refine-installation', requestId: authorization.binding.requestId,
          method: request.method, path: request.url, signature, publicKey: installation.publicKey })) {
        return reply.code(401).send({ error: 'invalid_token' });
      }
    });
    const admitRunInput = (request: Pick<SessionExecutionRunPendingEnqueueRequestV1, 'targetMachineId' | 'requestedAction' | 'content' | 'localId'>) => {
      try {
        expect(request).toMatchObject({ targetMachineId: 'machine-1',
          requestedAction: { v: 1, kind: actionId === 'scm.diffSummary.refine' ? 'send_now' : 'steer_if_active' } });
        if (request.content.t !== 'encrypted') throw new Error('Expected encrypted Pending input');
        const message = UserMessageSchema.parse(decrypt(secret, 'legacy', decodeBase64(request.content.c)));
        expect(message.meta).toMatchObject(surface === 'ui'
          ? { happierProvenanceV1: { kind: 'host', producer: 'happierApp' },
            happierInputRequestV1: { producer: 'happierApp', caller: { kind: 'host' } } }
          : { happierProvenanceV1: { kind: 'cli' },
            happierInputRequestV1: { producer: 'cli', caller: { kind: 'host' } } });
        // The admitted receiver carries the host-only presentation fact in the
        // encrypted Pending record, never as a public Session-send input field.
        expect(readMessageDisplayText({ text: message.content.text, displayText: message.meta?.displayText }) === instructions).toBe(true);
        expect(message.content.text.includes(saved.resultId)).toBe(true);
        expect(message.content.text.includes(instructions)).toBe(true);
        harness.pendingInputs.push({ ...message, localId: request.localId, authorAccountId: 'account-1', inputAdmissionReceipt: null,
          pendingProviderAction: 'send' });
        admitted.push(request.localId);
        // The Session pending-change boundary schedules reconciliation after durable admission.
        recovery = harness.notifyPendingTarget('run-1');
      } catch (error) { boundaryFailures.push(error); throw error; }
    };
    const daemonDeps = deps(async (request, options) => {
      const signed = options?.callerInputAuthorization;
      if (authorization) {
        if (!signed) throw new Error('Expected the signed Refine root on Machine admission');
        expect(signed.token).toBe(authorization.token);
        expect(signed.binding).toBe(authorization.binding);
        expect(signed.scmRefineSession?.sessionId).toBe(sessionId);
        expect(verifyScmRefineSavedSessionV1(signed, installation.publicKey)).toBe(true);
      } else {
        expect(authority).toBe('account_automation');
        expect(signed).toBeUndefined();
      }
      expect(request).toMatchObject({ v: 2, sessionId, recipient: { kind: 'execution_run', runId: 'run-1' } });
      admitRunInput(request);
      return { status: 'accepted', localId: request.localId };
    });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'e2ee', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: rawSession }));
    app.post<{ Params: { runId: string } }>(`/v2/sessions/${sessionId}/execution-runs/:runId/pending`, async (request, reply) => {
      if (request.params.runId !== 'run-1') return reply.code(404).send({ error: 'session-not-found' });
      expect(authorization).toBeUndefined();
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const input = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(request.body);
      admitRunInput(input);
      return { didWrite: true, pending: { localId: input.localId } };
    });
    app.post('/v1/actions/session.message.send', async () => {
      standaloneSessionDispatches++;
      throw new Error('An admitted SCM receiver must use its Machine input transport');
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin, restoreSignedRequests: true });
    let response: unknown;
    let settled = false;
    let action: Promise<void> | undefined;
    try {
      const caller = deps();
      if (completed) {
        // Install the real retained controller, rather than labelling an orphaned
        // Run "running" with no interaction capabilities.
        releaseNative();
        expect(await harness.manager.ensure('run-1', { resume: true })).toMatchObject({ ok: true });
        const controller = harness.controllers.get('run-1') as ExecutionRunBackendController | undefined;
        if (controller?.kind !== 'backend') throw new Error('Expected the retained backend controller');
        // A live controller, not the persisted Run snapshot, owns its last turn.
        controller.lastInputTurn = { turnId: 'original-turn', inputIds: ['original-input'], state: 'completed' };
        expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'running', turnInFlight: false,
          inputTurns: { last: { state: 'completed', inputIds: ['original-input'] } },
          interaction: { kind: 'retained_agent_session.v1' } });
      }
      // A signed Refine root brings its installed Machine transport; the person's
      // own Account send uses the Run's Pending route on Home.
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort('account-1'), sessionSendMessage: async input => {
        receivedAuthorities.push(input.context?.authority);
        return daemonDeps.sessionSendMessage(input);
      },
        executionRunGet: async () => ({ run: harness.manager.getPublic('run-1') }),
        executionRunEnsure: async () => await harness.manager.ensure('run-1', { resume: true }),
        scmActionExecute: async ({ actionId, input, context, executeCanonicalAction }) => executeScmActionOperation({ actionId, input,
          workingDirectory: directory, sessionId, authorizeSession: async id => id === sessionId, actionContext: context, executeCanonicalAction }),
      });
      action = runWithServerHttpBaseUrl(origin, () => executor.execute(actionId, {
        cwd: directory, resultId: saved.resultId, expectedRevision: saved.revision,
        ...(actionId === 'scm.diffSummary.refine' ? { output: 'walkthrough', instructions }
          : actionId === 'scm.diffSummary.addOutputs' ? { outputs: ['summary'] } : { message: instructions }),
      }, { surface, authority, serverIdentityId: 'srv_refinement',
        ...(restricted ? { externalActionCredential } : {}),
        ...(authorization ? { externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
          signExternalActionApprovalInput: (args: Parameters<NonNullable<ActionExecutorContext['signExternalActionApprovalInput']>>[0]) => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
            actionId: args.actionId, target: args.target, input: args.input, privateKey: installation.secretKey }) } : {}) })).then(result => {
        response = result;
        settled = true;
      });
      if (completed) {
        await action;
        expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { success: true, runId: 'run-1', inputId: expect.any(String) } });
      } else {
        await vi.waitFor(() => expect(harness.controllers.has('run-1')).toBe(true));
        expect(settled).toBe(false);
        expect(admitted).toHaveLength(0);
        expect(nativeOpen).not.toHaveBeenCalled();
        expect(nativeSend).not.toHaveBeenCalled();
      }
      releaseNative();
      await action;
      expect(boundaryFailures).toEqual([]);
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { success: true, runId: 'run-1' } });
      expect(admitted).toHaveLength(1);
      expect(response).toMatchObject({ result: { inputId: admitted[0] } });
      expect(receivedAuthorities).toEqual([authority]);
      expect(standaloneSessionDispatches).toBe(0);
      if (restricted) {
        expect(await executor.execute('session.message.send', { sessionId, message: 'Direct send is not Refine',
          localId: 'direct', recipient: { kind: 'execution_run', runId: 'run-1' }, requestedAction: { v: 1, kind: 'send_now' } },
        { surface: 'api', authority, externalActionCredential,
          externalActionExecutionAuthorization: authorization, externalActionTarget: authorization!.binding.target }))
          .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
      }
      // A standalone request for an absent Run must leave the recovered Run's input untouched.
      if (!completed) {
        const refused = await runWithServerHttpBaseUrl(origin, () => caller.sessionSendMessage({
          sessionId, message: 'Wrong target', recipient: { kind: 'execution_run', runId: 'missing-run' }, localId: 'wrong-target',
          requestedAction: { v: 1, kind: 'send_now' },
          callerSurface: 'cli', actionCaller: { kind: 'host' }, context: { surface: 'cli', authority: 'present_user' },
        }));
        expect(refused).toMatchObject({ status: 'rejected', code: 'session_input_target_unavailable' });
      }
      expect(admitted).toHaveLength(1);
      await recovery;
      expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(nativeSend, JSON.stringify({ run: harness.manager.getPublic('run-1'),
        outcomes: harness.inputOutcomes })).toHaveBeenCalledOnce());
      expect(nativeSend.mock.calls[0]![0].inputIds).toEqual(admitted);
      expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
      expect(harness.runs.size).toBe(1);
      expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'running', lifecycle: { state: 'current' } });
    } finally {
      releaseNative();
      await action;
      await recovery;
      restore();
      await app.close();
    }
  }));

  it.each([false, true])('reads retained original review findings after narration without disclosing them across Run scope (detached=%s)', async detached => {
    const harness = createHarness(detached);
    const sessionId = detached ? null : 'session-1';
    // A detached Run belongs to its requester; every read names that Account.
    const requester = { serverId: 'home-1', accountId: 'account-1', machineId: 'machine-1', installationId: 'installation-1' };
    const asRequester = detached ? { requesterWorkAttributionV1: requester } : {};
    const finding = { runRef: { runId: 'run-1', callId: 'call-1', backendId: TEST_BACKEND_ID },
      generatedAtMs: 2, summary: 'Original review', overviewMarkdown: 'Original review', findings: [{ id: 'f1', title: 'Original finding',
        category: 'correctness', severity: 'high', summary: 'Original diagnosis' }] };
    harness.runs.set('run-1', runState({ sessionId, ...asRequester, intent: 'review', status: 'succeeded',
      launch: { cwd: directory }, intentInput: { reviewNarration: { reviewFindings: [finding] } },
      structuredMeta: { kind: 'scm_diff_summary.v1', payload: {} } }));
    const rpc = createExecutionRunRpcActionDeps({ manager: harness.manager, context: { sessionId, cwd: directory },
      isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
        reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
    const observed = ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!(sessionId, { runId: 'run-1', includeStructured: true }, asRequester));
    expect(observed).toMatchObject({ structuredMeta: { kind: 'scm_diff_summary.v1' },
      reviewFindings: { runRef: finding.runRef, findings: [{ id: 'f1' }] } });
    expect(await rpc.executionRunGet!(sessionId, { runId: 'run-1' }, asRequester)).not.toHaveProperty('reviewFindings');
    expect(await rpc.executionRunGet!(detached ? 'private-session' : null, { runId: 'run-1', includeStructured: true }))
      .toMatchObject({ ok: false, errorCode: 'execution_run_scope_mismatch' });
    if (detached) {
      expect(await rpc.executionRunGet!(null, { runId: 'run-1', includeStructured: true },
        { requesterWorkAttributionV1: { ...requester, accountId: 'account-2' } })).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    }
    harness.runs.set('run-1', { ...harness.runs.get('run-1')!, intentInput: {
      reviewNarration: { reviewFindings: [{ ...finding, runRef: { ...finding.runRef, runId: 'other-run' } }] } } });
    expect(await rpc.executionRunGet!(sessionId, { runId: 'run-1', includeStructured: true }, asRequester)).not.toHaveProperty('reviewFindings');
  });
  it.each([
    { walkthrough: false }, { walkthrough: true }, { walkthrough: true, modelId: 'claude-haiku-5-5' },
  ])('admits a Review with its native default or explicit model through composed Action admission (walkthrough=$walkthrough, model=$modelId)', async ({ walkthrough, modelId }) => runWithScmAccountScope('account-1', async () => {
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    writeFileSync(join(directory, 'code.ts'), 'export const enabled = false;\n');
    const captured = await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' }, sessionId: 'session-1' });
    const nativeSend = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
    nativeOpen.mockImplementation(async () => ({ watch() { return { dispose() {} }; }, send: nativeSend, async dispose() {} }));
    // An attached Run takes over its parent's applied model; this parent runs on its Agent's native default.
    const { harness, listReviewEngines } = await createNarrationHarness(false, undefined, null);
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const rpc = createExecutionRunRpcActionDeps({ manager: harness.manager, context: { sessionId: 'session-1', cwd: directory, runtimeAccountId: 'account-1' },
      isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
        reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...rpc,
      reviewEnginesList: async () => ({ items: await listReviewEngines() }), reviewRecords: () => reviewRecords,
      sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, title: 'Reviewed Session', createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: directory, machineId: 'machine-1' } }),
      scmActionExecute: async ({ actionId, input, context, executeCanonicalAction }) => executeScmActionOperation({ actionId, input,
        workingDirectory: directory, sessionId: 'session-1', authorizeSession: async id => id === 'session-1', actionContext: context, executeCanonicalAction }),
    });
    const input = ReviewStartInputSchema.parse({ sessionId: 'session-1', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review these changes.',
      comparisonId: captured.comparison.id,
      ...(modelId ? { modelId } : {}), ...(walkthrough ? { outputs: ['walkthrough'] } : {}),
    });
    const result = await executor.execute('review.start', input, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'account-1' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
    await vi.waitFor(() => expect(harness.runs.size).toBe(1));
    const run = [...harness.runs.values()][0]!;
    expect(run.backendId).toBe('claude');
    expect(run.launch?.modelId).toBe(modelId);
    await vi.waitFor(() => expect(nativeOpen, JSON.stringify(harness.manager.getPublic(run.runId)?.error)).toHaveBeenCalledOnce());
    expect(nativeOpen.mock.calls[0]![0].configuration?.model?.value ?? null).toBe(modelId ?? null);
    if (walkthrough) expect(harness.enqueueSessionUserMessageWithDisposition).toHaveBeenCalledOnce();
    else await vi.waitFor(() => expect(nativeSend).toHaveBeenCalledOnce());
  }));

  it('delivers attached Review JSON guidance and prepares a findings-first detached review using the same runtime fixture', async () => runWithScmAccountScope('account-1', async () => {
    {
      execFileSync('git', ['init', directory], { stdio: 'ignore' });
      execFileSync('git', ['-C', directory, 'config', 'user.name', 'Review fixture']);
      execFileSync('git', ['-C', directory, 'config', 'user.email', 'review@example.invalid']);
      writeFileSync(join(directory, 'code.ts'), 'export const enabled = false;\n');
      execFileSync('git', ['-C', directory, 'add', 'code.ts']);
      execFileSync('git', ['-C', directory, 'commit', '-m', 'fixture'], { stdio: 'ignore' });
      // An added line has an unambiguous after-side location. A replacement
      // at line one would correctly remain unmapped without a side anchor.
      writeFileSync(join(directory, 'code.ts'), 'export const enabled = false;\nexport const additional = true;\n');
      const captured = await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' } });
      const prepared = await ReviewProfile.prepareStartParams!({ cwd: directory, sessionId: null, request: {
        intent: 'review', instructions: 'Review.', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        intentInput: { cwd: '/untrusted-root', comparisonId: captured.comparison.id, outputs: ['walkthrough'] },
      } });
      expect(prepared).toMatchObject({ intentInput: { cwd: directory, comparison: captured.comparison, outputs: ['walkthrough'] } });
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const sent = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
      nativeOpen.mockImplementation(async () => ({
        watch(next) { emit = next; next({ kind: 'provider-session-id', providerSessionId: 'provider-review', sequence: 1,
          sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; }, send: sent, async dispose() {},
      }));
      const { harness } = await createNarrationHarness(true);
      const contributor = { requestRef: 'contributor-turn', requester: { serverId: 'home', accountId: 'contributor' },
          persona: { serverId: 'home', sessionId: 'shared-session' }, origin: null };
      const started = await harness.manager.start({ sessionId: null, cwd: directory, intent: 'review', actionRequestAttributionV1: contributor,
        resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } }),
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id,
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', instructions: 'Review.',
        intentInput: { comparisonId: captured.comparison.id, outputs: ['walkthrough'] } });
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
      let sequence = 1;
      const finishTurn = (request: Parameters<AgentSessionRuntime['send']>[0], text: string) => {
        if (request.delivery.kind !== 'newTurn') throw new Error('Expected native review turn');
        const turnId = request.delivery.turnId;
        emit!({ kind: 'input-accepted', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: sequence, inputIds: request.inputIds, delivery: request.delivery });
        emit!({ kind: 'turn-start', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: sequence, turnId, startedBy: 'host' });
        const { backend } = harness.controllers.get(started.runId) as ExecutionRunBackendController;
        expect(backend.readActiveTurnAdmissionWitness?.()).toMatchObject({ actionRequestAttributionV1: contributor });
        emit!({ kind: 'message-delta', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: sequence, turnId, channel: 'assistant', text });
        emit!({ kind: 'turn-complete', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: sequence, turnId });
      };
      finishTurn(sent.mock.calls[0]![0], JSON.stringify({ summary: 'A changed condition', findings: [
        { id: 'f1', title: 'Changed condition', category: 'correctness', severity: 'high', summary: 'Check the changed condition', filePath: 'code.ts', startLine: 2 },
      ] }));
      await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
      finishTurn(sent.mock.calls[1]![0], JSON.stringify({ walkthrough: { title: 'Condition update', intro: 'One changed condition',
        stops: [{ id: 'condition', title: 'Condition', explanationMarkdown: 'The flag changed', changeRefs: ['c1'] }], otherChangeRefs: [] } }));
      const input = harness.runs.get(started.runId)!.intentInput as { resultId: string };
      await vi.waitFor(async () => expect(await scmDiffSummaryResultStore.read({ cwd: directory, resultId: input.resultId })).toMatchObject({ success: true,
        result: { output: { runId: started.runId, producer: { kind: 'review' }, outputs: { walkthrough: { value: { title: 'Condition update' } } } } } }));
      const saved = await scmDiffSummaryResultStore.read({ cwd: directory, resultId: input.resultId });
      if (!saved.success) throw new Error('Detached review result was not saved');
      // Detached turn completion publishes outside pendingHostBarrier. The
      // saved artifact can become readable before that completion loop projects
      // the Run, so wait at the public observation boundary itself.
      const rpc = createExecutionRunRpcActionDeps({ manager: harness.manager, context: { sessionId: null, cwd: directory },
        isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
      await vi.waitFor(async () => {
        const observed = ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!(null, { runId: started.runId, includeStructured: true },
          { requesterWorkAttributionV1: { serverId: 'home', accountId: 'account-1', machineId: 'machine-1', installationId: 'installation-1' } }));
        expect(observed).toMatchObject({ structuredMeta: { kind: 'scm_diff_summary.v1' },
          reviewFindings: { runRef: { runId: started.runId }, findings: [{ id: 'f1' }] } });
      });
      const explanation = await harness.manager.applyAction(started.runId, { actionId: 'review.explain_findings', input: {
        reviewRunIds: [started.runId], cwd: directory, resultId: input.resultId, expectedRevision: saved.result.revision,
        findingIds: [{ runId: started.runId, findingId: 'f1' }],
      } });
      expect(explanation, JSON.stringify(explanation)).toMatchObject({ ok: true, result: { refinement: { input: { stopIds: ['condition'] } } } });
      expect(harness.runs.size).toBe(1);
      expect(harness.runs.get(started.runId)?.sessionId).toBeNull();
      expect(harness.enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
      // Exercise attached Pending after the exact repository comparison has
      // published, so the attached Run's activity files cannot enter that diff.
      const attachedSent = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
      nativeOpen.mockImplementation(async () => ({ watch() { return { dispose() {} }; }, send: attachedSent, async dispose() {} }));
      const attached = createHarness();
      await attached.manager.start({ sessionId: 'session-1', cwd: directory, intent: 'review',
        resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } }),
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        instructions: 'Inspect the changed condition.' });
      await attached.firstEnqueuedInput;
      const pending = attached.enqueueSessionUserMessageWithDisposition.mock.calls[0]![0];
      await vi.waitFor(() => expect(attached.consume({ role: 'user', content: { type: 'text', text: pending.text },
        localId: pending.localId, authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true));
      await vi.waitFor(() => expect(attachedSent).toHaveBeenCalledOnce());
      const text = attachedSent.mock.calls[0]![0].input.text;
      expect(text).toContain('Inspect the changed condition.');
      expect(text).toContain('"findings":{"type":"array"');
      expect(text).toContain('"overviewMarkdown":{"type":"string"');
    }
  }));
  it.each([
    ['continued_review', 'admitted'],
    ['seeded_narrator', 'admitted'],
    ['seeded_narrator', 'rejected'],
    ['seeded_narrator', 'lost_ack'],
  ] as const)('settles a detached %s walkthrough through native Run input custody (%s)', async (mode, outcome) => {
    let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const requesterAccountId = 'account-1';
    const refusalCode = 'provider_request_rejected';
    const failureCause = ActionFailureCauseV1Schema.parse({ phase: 'agent.input', errorClass: 'HttpStatusError',
      errorCode: 'invalid_input', httpStatus: 400, nativeErrorCode: 'invalid_request' });
    const sessionCause = SessionRuntimeFailureCauseV1Schema.parse({ phase: 'turn_start',
      failureReason: 'unclassified_provider_error', actionCause: failureCause });
    const sent = vi.fn<AgentSessionRuntime['send']>(async request => {
      if (outcome === 'admitted') return { status: 'admitted' };
      const event = { sessionId: 'session-parent', sequence: 2, emittedAtMs: 2, inputIds: request.inputIds };
      if (outcome === 'rejected') {
        const diagnostic = { code: refusalCode, severity: 'error' as const, details: { failureCause: sessionCause } };
        emit!({ ...event, kind: 'input-rejected', diagnostic, retryable: false });
        return { status: 'rejected', diagnostic, retryable: false };
      }
      const diagnostic = { code: 'codex_send_outcome_unknown', severity: 'error' as const };
      emit!({ ...event, kind: 'input-custody-unknown', issue: diagnostic });
      return { status: 'unavailable', diagnostic, retryable: false };
    });
    nativeOpen.mockImplementation(async () => ({
      watch(next) { emit = next; next({ kind: 'provider-session-id', providerSessionId: 'provider-session-1', sequence: 1,
        sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
      send: sent, async dispose() {},
    }));
    const { harness, narrator, modelId } = await createNarrationHarness(true);
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    const captured = await runWithScmAccountScope(requesterAccountId,
      () => captureScmComparison({ cwd: directory, source: { kind: 'workingTree' } }));
    const review = runState({ sessionId: null, intent: 'review', status: 'succeeded', runClass: 'bounded', finishedAtMs: 2,
      requesterWorkAttributionV1: { serverId: 'home-1', accountId: requesterAccountId, machineId: 'machine-1', installationId: 'installation-1' },
      resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: narrator, sourceKind: 'built_in' }, providerSessionId: 'provider-session-1' },
      ...(mode === 'seeded_narrator' ? { retentionPolicy: 'ephemeral' as const, resumeHandle: undefined } : {}),
      backendId: narrator, backendTarget: { kind: 'builtInAgent', agentId: narrator },
      launch: { cwd: directory, modelId }, intentInput: { cwd: directory, comparisonId: captured.comparison.id },
      structuredMeta: { kind: 'review_findings.v2', payload: { runRef: { runId: 'run-1', callId: 'call-1', backendId: narrator },
        summary: 'Findings', overviewMarkdown: 'Completed review', findings: [], questions: [], assumptions: [], generatedAtMs: 2 } } });
    harness.runs.set('run-1', review);
    const acted = await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1'], comparisonId: captured.comparison.id, narrator: { engineId: narrator, modelId },
    } });
    expect(acted, JSON.stringify(acted)).toMatchObject({ ok: true });
    if (!acted.ok) throw new Error('Detached narration was refused');
    const response = ReviewWalkthroughResponseSchema.parse(acted.result);
    expect(response).toMatchObject({ mode, comparison: captured.comparison });
    const runId = response.runId;
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(harness.enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
    expect(harness.runs.get(runId)).toMatchObject({ sessionId: null, launch: { cwd: directory },
      requesterWorkAttributionV1: review.requesterWorkAttributionV1 });
    if (outcome !== 'admitted') {
      const rejected = outcome === 'rejected';
      await vi.waitFor(() => expect(harness.manager.get(runId)).toMatchObject({
        error: rejected ? { code: refusalCode, failureCause } : { code: 'execution_run_send_outcome_unknown' },
      }));
      const { resultId } = harness.runs.get(runId)!.intentInput as { resultId: string };
      await vi.waitFor(async () => expect(await runWithScmAccountScope(requesterAccountId,
        () => scmDiffSummaryResultStore.read({ cwd: directory, resultId }))).toMatchObject({ success: true,
        result: { output: { outputs: { walkthrough: { state: rejected ? 'failed' : 'pending' } } } },
      }));
      expect(sent).toHaveBeenCalledOnce();
      return;
    }
    const delivery = sent.mock.calls[0]![0];
    expect(JSON.stringify(delivery)).toContain(mode === 'continued_review' ? 'Do not repeat the review' : 'reading the diffs, not reviewing them');
    if (delivery.delivery.kind !== 'newTurn') throw new Error('Detached narration must be a native turn');
    const turnId = delivery.delivery.turnId;
    emit!({ kind: 'input-accepted', sessionId: 'session-parent', sequence: 2, emittedAtMs: 2, inputIds: delivery.inputIds, delivery: delivery.delivery });
    emit!({ kind: 'turn-start', sessionId: 'session-parent', sequence: 3, emittedAtMs: 3, turnId, startedBy: 'host' });
    emit!({ kind: 'message-delta', sessionId: 'session-parent', sequence: 4, emittedAtMs: 4, turnId, channel: 'assistant',
      text: JSON.stringify({ walkthrough: { title: 'Detached narration', intro: '', stops: [], otherChangeRefs: [] } }) });
    emit!({ kind: 'turn-complete', sessionId: 'session-parent', sequence: 5, emittedAtMs: 5, turnId });
    const input = harness.runs.get(runId)!.intentInput as { resultId: string };
    await vi.waitFor(async () => expect(await runWithScmAccountScope(requesterAccountId,
      () => scmDiffSummaryResultStore.read({ cwd: directory, resultId: input.resultId }))).toMatchObject({ success: true,
      result: { output: { runId, producer: { kind: 'review' }, outputs: { walkthrough: { value: { title: 'Detached narration' } } } } } }));
    const savedScope = await runWithScmAccountScope(requesterAccountId,
      () => scmDiffSummaryResultStore.readStoredScope({ cwd: directory, resultId: input.resultId }));
    expect(savedScope).toMatchObject({ cwd: directory });
    expect(savedScope?.sessionId).toBeUndefined();
    const privateCapture = await runWithScmAccountScope(requesterAccountId,
      () => captureScmComparison({ cwd: directory, source: { kind: 'session', sessionId: 'private-session' }, sessionId: 'private-session' }));
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1'], comparisonId: privateCapture.comparison.id,
    } })).toMatchObject({ ok: false, errorCode: 'comparison_unavailable' });
    harness.runs.set('foreign-root', { ...review, runId: 'foreign-root', launch: { cwd: join(directory, 'other') }, intentInput: { cwd: join(directory, 'other') } });
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1', 'foreign-root'], comparisonId: captured.comparison.id,
    } })).toMatchObject({ ok: false, errorCode: 'review_context_unavailable' });
    harness.runs.set('foreign-home', { ...review, runId: 'foreign-home', requesterWorkAttributionV1: { ...review.requesterWorkAttributionV1!, serverId: 'home-2' } });
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1', 'foreign-home'], comparisonId: captured.comparison.id,
    } })).toMatchObject({ ok: false, errorCode: 'review_context_unavailable' });
    harness.runs.set('legacy-owner', { ...review, runId: 'legacy-owner', requesterWorkAttributionV1: undefined });
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1', 'legacy-owner'], comparisonId: captured.comparison.id,
    } })).toMatchObject({ ok: false, errorCode: 'review_context_unavailable' });
    const privateResult = await runWithScmAccountScope(requesterAccountId, () => scmDiffSummaryResultStore.create({
      cwd: directory, sessionId: 'private-session', output: {
      success: true, sourceKey: captured.comparison.id, comparison: captured.comparison, metadata: captured.metadata,
      requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'pending' } },
      analysis: { suppliedChangeRefs: captured.comparison.inventory.files.flatMap(file => file.occurrences.map(change => change.id)),
        analysedChangeRefs: [], remainingChangeRefs: captured.comparison.inventory.files.flatMap(file => file.occurrences.map(change => change.id)) },
    } }));
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.explain_findings', input: {
      reviewRunIds: ['run-1'], cwd: directory, resultId: privateResult.resultId, expectedRevision: privateResult.revision,
      findingIds: [{ runId: 'run-1', findingId: 'finding-1' }],
    } })).toMatchObject({ ok: false, errorCode: 'review_context_unavailable' });
  });
  it.each([false, true])('explains only exact current host findings in their matching saved stops (detached=%s)', async detached => runWithScmAccountScope('account-1', async () => {
    const harness = createHarness(detached);
    const sessionScope = detached ? {} : { sessionId: 'session-1' };
    const comparison = ScmComparisonSchema.parse({ id: 'captured', source: { kind: 'workingTree' }, repository: { rootPath: directory },
      endpoints: {}, inventory: { state: 'complete', reasons: [], files: [{ path: 'new.ts', previousPath: 'old.ts', changeKind: 'renamed',
        binary: false, generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: '@@ -20,2 +10,2 @@' },
        occurrences: [{ id: 'change-1', alias: 'c1', path: 'new.ts', position: 0, before: { startLine: 20, lineCount: 2 }, after: { startLine: 10, lineCount: 2 } },
          { id: 'change-2', alias: 'c2', path: 'new.ts', position: 1, before: { startLine: 40, lineCount: 2 }, after: { startLine: 30, lineCount: 2 } }] }] } });
    const saved = await scmDiffSummaryResultStore.create({ cwd: directory, ...sessionScope, output: { success: true,
      sourceKey: comparison.id, comparison, runId: 'run-1', metadata: { source: comparison.source, sourceKey: comparison.id }, requestedOutputs: ['walkthrough'],
      analysis: { suppliedChangeRefs: ['change-1', 'change-2'], analysedChangeRefs: ['change-1', 'change-2'], remainingChangeRefs: [] },
      outputs: { walkthrough: { state: 'complete', value: { title: 'Changes', intro: '', stops: [
        { id: 'target', title: 'Target', explanationMarkdown: 'Original', changeRefs: ['change-1'], findingRefs: ['run-1:f1'] },
        { id: 'unrelated', title: 'Keep me', explanationMarkdown: 'Unrelated prose', changeRefs: ['change-2'] }], otherChangeRefs: [] } } } } });
    const runRef = { runId: 'run-1', callId: 'call-1', backendId: TEST_BACKEND_ID };
    await scmDiffSummaryResultStore.beginInput({ cwd: directory, ...sessionScope, resultId: saved.resultId,
      inputId: 'published-narration', outputs: ['walkthrough'], reviewFindingCitations: [{ alias: 'F1', runId: 'run-1', findingId: 'f1' }] });
    await scmDiffSummaryResultStore.abandonInput({ cwd: directory, ...sessionScope, resultId: saved.resultId, inputId: 'published-narration' });
    const finding = { id: 'f1', title: 'Issue', category: 'correctness', severity: 'high', summary: 'Old diagnosis', filePath: 'new.ts', startLine: 10 };
    const review = runState({ sessionId: detached ? null : 'session-1', intent: 'review', launch: { cwd: directory },
      structuredMeta: { kind: 'scm_diff_summary.v1', payload: saved.output },
      intentInput: { cwd: directory, comparisonId: comparison.id, reviewNarration: { reviewStatus: 'succeeded', reviewFindings: [{ runRef,
        summary: 'Findings', overviewMarkdown: 'Findings', findings: [finding], questions: [], assumptions: [], generatedAtMs: 1 }] } } });
    harness.runs.set('run-1', review);
    harness.runs.set('follow-up', { ...review, runId: 'follow-up', callId: 'follow-up-call', status: 'succeeded', structuredMeta: {
      kind: 'review_follow_up.v1', payload: { parentRunRef: runRef, threadId: 'thread', findingIds: ['f1'], requestMarkdown: 'Clarify',
        answerMarkdown: 'Clarified', generatedAtMs: 2, updatedFindings: [{ ...finding, summary: 'Current diagnosis' }] } } });
    const input = { reviewRunIds: ['run-1'], cwd: directory, resultId: saved.resultId, expectedRevision: saved.revision,
      findingIds: [{ runId: 'run-1', findingId: 'f1' }], instructions: 'Keep this human request unchanged.' };
    const privateSource = await scmDiffSummaryResultStore.create({ cwd: directory, ...sessionScope, output: {
      ...saved.output,
      success: true, sourceKey: comparison.id, comparison: { ...comparison, source: { kind: 'session', sessionId: 'private-session' } },
      metadata: { source: { kind: 'session', sessionId: 'private-session' }, sourceKey: comparison.id },
    } });
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.explain_findings', input: {
      ...input, resultId: privateSource.resultId, expectedRevision: privateSource.revision,
    } })).toMatchObject({ ok: false, errorCode: 'review_context_unavailable' });
    const acted = await harness.manager.applyAction('run-1', { actionId: 'review.explain_findings', input });
    expect(acted).toMatchObject({ ok: true, result: { refinement: { actionId: 'scm.diffSummary.refine', input: { output: 'walkthrough', stopIds: ['target'] } } } });
    expect(JSON.stringify(acted)).toContain('Current diagnosis');
    expect(JSON.stringify(acted)).not.toContain('Old diagnosis');
    if (!acted.ok) throw new Error('Finding explanation preparation failed');
    const refinement = ScmDiffSummaryRefineInputSchema.parse((acted.result as { refinement: { input: unknown } }).refinement.input);
    expect(refinement.instructions).toContain('"id":"F1"');
    expect(refinement.instructions).not.toContain('"id":"f1"');
    expect(refinement.instructions).toContain(input.instructions);
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.explain_findings', input: { ...input,
      findingIds: [{ runId: 'foreign-run', findingId: 'f1' }] } })).toMatchObject({ ok: false, errorCode: 'review_finding_unmapped' });
    expect(await scmDiffSummaryResultStore.read({ cwd: directory, ...sessionScope, resultId: saved.resultId })).toMatchObject({ success: true,
      result: { revision: saved.revision, output: { outputs: { walkthrough: { value: { stops: [{ id: 'target', explanationMarkdown: 'Original' },
        { id: 'unrelated', explanationMarkdown: 'Unrelated prose' }] } } } } } });
    let sent: { message: string; localId: string } | undefined;
    // RPC transport is the boundary; the generic Action's prompt, admission and saved writer remain real.
    const executeCanonicalAction: Parameters<ScmActionExecute>[0]['executeCanonicalAction'] = async (actionId, actionInput) => {
      if (actionId === 'execution.run.get') return { ok: true, result: ExecutionRunGetResponseSchema.parse({ run: {
        runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1', intent: 'review', status: 'running', startedAtMs: 1,
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', lifecycle: { v: 1, state: 'current' },
        interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
      } }) };
      if (actionId !== (detached ? 'execution.run.send' : 'session.message.send')) throw new Error('Explanation must target the saved generator');
      const message = actionInput as { message: string; localId?: string; localInputId?: string };
      sent = { message: message.message, localId: (message.localId ?? message.localInputId)! };
      if (detached) return { ok: true, result: { ok: true } };
      return { ok: true, result: { status: 'accepted', localId: sent.localId } };
    };
    await updateMachineRegistration(registration => ({
      ...registration,
      machineId: 'machine-1',
    }));
    // review.explain_findings returns a request, not authority. Its host child
    // retains the person/agent caller (protocol actionExecutor.ts). The real SCM
    // receiver consumes signed requester custody or the admitted Machine stamp
    // projected by registerActionSpecRpcHandlers.ts. Exercise that owner rather
    // than an authorizeSession callback that always denies detached provenance.
    const scm = createCliActionDeps({ token: 'finding-explanation-requester',
      credentials: { token: 'finding-explanation-requester', encryption: null },
      sessionId: '', mode: 'plain', ctx: null,
      scmFilesystemAccessPolicy: { kind: 'restrictedRoots', roots: [directory] },
    }).scmActionExecute;
    if (!scm) throw new Error('Canonical SCM Action owner unavailable');
    const context: RpcActionExecutorContext = { surface: 'rpc', authority: 'present_user',
      serverId: configuration.activeServerId, runtimeAccountId: 'account-1',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory } },
      ...(detached ? {
        machineAdmission: { actorAccountId: 'account-1', custodianAccountId: 'account-1', machineId: 'machine-1',
          installationId: 'installation-1', role: 'manage', encryptionMode: 'plain' },
        // Home currentness is the transport boundary, not a replacement domain decision.
        verifyMachineAdmissionCurrent: async () => true,
      } : { defaultSessionId: 'session-1', rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session-1' } }),
    };
    // The Machine's SCM RPC receiver runs this Action inside its operation scope.
    const refine = (caller: RpcActionExecutorContext) => scmRpcOperationContextStorage.run({
      context: { signal: new AbortController().signal }, workingDirectory: directory,
      accessPolicy: { kind: 'restrictedRoots', roots: [directory] },
    }, () => scm({ actionId: 'scm.diffSummary.refine', input: refinement, context: caller, executeCanonicalAction }));
    if (detached) {
      for (const denied of [
        { ...context, machineAdmission: undefined },
        { ...context, verifyMachineAdmissionCurrent: async () => false },
        { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: 'shared-member', role: 'use' as const } },
        { ...context, rpcSessionAuthorization: { kind: 'session.write' as const, sessionId: 'unrelated-session' } },
      ]) {
        expect(await refine(denied)).toMatchObject({ success: false, errorCode: 'result_unavailable' });
      }
      expect(sent).toBeUndefined();
    }
    const refined = await refine(context);
    expect(refined, JSON.stringify(refined)).toMatchObject({ success: true, runId: 'run-1' });
    expect(sent?.message).toContain('"id":"F1"');
    expect(sent?.message).not.toContain('"id":"f1"');
    expect(await scmDiffSummaryResultStore.publish({ cwd: directory, ...sessionScope, resultId: saved.resultId, inputId: sent!.localId,
      modelOutput: { reviewExplanations: [{ stopId: 'target', markdown: '[current](finding:F1)' }] } }))
      .toMatchObject({ success: true, result: { output: { outputs: { walkthrough: { value: { stops: [
        { explanationMarkdown: 'Original', reviewExplanations: [{ markdown: '[current](finding:run-1:f1)' }] },
        { id: 'unrelated', explanationMarkdown: 'Unrelated prose' },
      ] } } } } } });
  }));
  it.each(['collect', 'cancel', 'rejected', 'outcomeUnknown'] as const)('returns one deferred narrator identity immediately and owns %s through its existing lifetime', async (outcome) => runWithScmAccountScope('account-1', async () => {
    nativeOpen.mockImplementation(async () => ({
      watch(next) { next({ kind: 'provider-session-id', providerSessionId: 'narrator-session', sequence: 1, sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
      async send() { return { status: 'admitted' as const }; }, async dispose() {},
    }));
    const { harness, narrator, modelId } = await createNarrationHarness(false);
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    writeFileSync(join(directory, 'finding.ts'), 'export const observed = true;\n');
    const captured = await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' }, sessionId: 'session-1' });
    const finding = { id: 'finding-1', title: 'Original', severity: 'high', category: 'correctness', summary: 'Original diagnosis' };
    const review = runState({ intent: 'review', status: 'succeeded', runClass: 'bounded', retentionPolicy: 'ephemeral', finishedAtMs: 2,
      backendId: narrator, backendTarget: { kind: 'builtInAgent', agentId: narrator },
      launch: { cwd: directory, modelId },
      intentInput: { cwd: directory, comparisonId: captured.comparison.id,
        reviewRound: { reviewId: 'original-review', roundOrdinal: 1 } },
      structuredMeta: { kind: 'review_findings.v2', payload: { runRef: { runId: 'run-1', callId: 'call-1', backendId: narrator },
        summary: 'One finding', overviewMarkdown: 'Review completed.', findings: [finding], questions: [], assumptions: [], generatedAtMs: 2,
        reviewedFingerprint: 'host-reviewed-basis', commentIds: ['persisted-comment-1'], materialization: { kind: 'complete' } } } });
    harness.runs.set('run-1', review);
    harness.runs.set('run-2', { ...review, runId: 'run-2', callId: 'call-2', sidechainId: 'sidechain-2',
      status: 'running', structuredMeta: undefined, intentInput: { cwd: directory, comparisonId: captured.comparison.id,
        reviewRound: { reviewId: 'later-review', roundOrdinal: 2 } } });
    const acted = await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1', 'run-2'], comparisonId: captured.comparison.id, narrator: { engineId: narrator, modelId },
      launchFailures: [{ engineId: 'failed-engine', errorCode: 'engine_unavailable', error: 'Engine never started' }],
    } });
    expect(acted, JSON.stringify(acted)).toMatchObject({ ok: true, result: { mode: 'seeded_narrator', state: 'collecting' } });
    if (!acted.ok) throw new Error('Narrator admission failed');
    const result = acted.result as { runId: string };
    await vi.waitFor(() => expect(nativeOpen).toHaveBeenCalledOnce());
    expect(harness.enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
    if (outcome === 'cancel') {
      await harness.manager.stop(result.runId);
      await harness.manager.stop('run-2');
      expect(harness.manager.get(result.runId)).toMatchObject({ status: 'cancelled' });
      expect(harness.enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
      expect(harness.manager.get('run-1')?.structuredMeta).toEqual(review.structuredMeta);
      return;
    }
    if (outcome === 'rejected' || outcome === 'outcomeUnknown') {
      const enqueueSessionUserMessageWithDisposition: NonNullable<ApiSessionClient['enqueueSessionUserMessageWithDisposition']> = async input => (
        SessionInputAdmissionResultV1Schema.parse(outcome === 'rejected'
          ? { status: 'rejected', code: 'session_input_target_unavailable' }
          : { status: 'outcomeUnknown', localId: input.localId, code: 'narrator_transport_failure' })
      );
      harness.enqueueSessionUserMessageWithDisposition.mockImplementation(enqueueSessionUserMessageWithDisposition);
    }
    harness.runs.set('follow-up', { ...review, runId: 'follow-up', callId: 'follow-up-call', structuredMeta: {
      kind: 'review_follow_up.v1', payload: { parentRunRef: { runId: 'run-1', callId: 'call-1', backendId: narrator }, threadId: 'thread-1',
        findingIds: ['finding-1'], requestMarkdown: 'Clarify', answerMarkdown: 'Latest answer', generatedAtMs: 3,
        updatedFindings: [{ ...finding, title: 'Current', summary: 'Current diagnosis' }] },
    } });
    await harness.manager.stop('run-2');
    await harness.firstEnqueuedInput;
    expect(harness.enqueueSessionUserMessageWithDisposition).toHaveBeenCalledOnce();
    // Nobody named their limits, so the narrator's report may do no more in the Session than the narrator itself.
    expect(harness.enqueueSessionUserMessageWithDisposition.mock.calls[0]![0]).toMatchObject({
      inputAdmission: { request: { permission: { requestedPermissionCeiling: 'read-only' } } } });
    if (outcome === 'rejected' || outcome === 'outcomeUnknown') {
      await vi.waitFor(() => expect(harness.manager.get(result.runId)).toMatchObject({ error: {
        code: outcome === 'outcomeUnknown' ? 'execution_run_send_outcome_unknown' : 'session_input_target_unavailable' } }));
      if (outcome === 'rejected') await vi.waitFor(() => expect(harness.manager.get(result.runId)?.structuredMeta).toMatchObject({
        kind: 'scm_diff_summary.v1', payload: { outputs: { walkthrough: { state: 'failed' } } } }));
      await harness.manager.waitForOutput(result.runId, { kind: 'review_walkthrough', comparisonId: captured.comparison.id });
      expect(harness.manager.get('run-1')?.structuredMeta).toEqual(review.structuredMeta);
      expect(nativeOpen.mock.calls.map(([request]) => request.kind)).toEqual(['create']);
      return;
    }
    const input = harness.enqueueSessionUserMessageWithDisposition.mock.calls[0]![0];
    expect(input).toMatchObject({ recipient: { kind: 'execution_run', runId: result.runId } });
    expect(input.text).toContain('reading the diffs, not reviewing them');
    expect(input.text).toContain('Current diagnosis');
    expect(input.text).not.toContain('Original diagnosis');
    expect(nativeOpen.mock.calls.map(([request]) => request.kind)).toEqual(['create']);
    expect(harness.manager.get(result.runId)?.intentInput).toMatchObject({ reviewNarration: { provenance: {
      narrationMode: 'seeded_narrator', reviewedRuns: [{ runId: 'run-1', status: 'succeeded',
        reviewRound: { reviewId: 'original-review', roundOrdinal: 1 },
        reviewedFingerprint: 'host-reviewed-basis', commentIds: ['persisted-comment-1'], materialization: { kind: 'complete' } },
        { runId: 'run-2', status: 'cancelled', hasOutput: false, reviewRound: { reviewId: 'later-review', roundOrdinal: 2 } }],
      launchFailures: [{ engineId: 'failed-engine', errorCode: 'engine_unavailable', error: 'Engine never started' }],
    } } });
    expect(acted).toMatchObject({ result: { comparison: captured.comparison } });
  }));

  it.each(['succeeded', 'failed'] as const)('continues a finished %s bounded review with an explicitly requested walkthrough and keeps later chat from rewriting it', async (reviewStatus) => runWithScmAccountScope('account-1', async () => {
    let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const sent = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' as const }));
    nativeOpen.mockImplementation(async () => ({
      watch(next) { emit = next; next({ kind: 'provider-session-id', providerSessionId: 'provider-session-1', sequence: 1, sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
      send: sent, async dispose() {},
    }));
    const { harness, narrator, modelId } = await createNarrationHarness(false);
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
    writeFileSync(join(directory, 'selected.ts'), 'export const selected = true;\n');
    writeFileSync(join(directory, 'excluded.ts'), 'export const excluded = true;\n');
    const captured = await captureScmComparison({ cwd: directory, source: { kind: 'workingTree' }, sessionId: 'session-1' });
    const selected = captured.comparison.inventory.files.find(file => file.path === 'selected.ts')!.occurrences[0]!;
    const excluded = captured.comparison.inventory.files.find(file => file.path === 'excluded.ts')!.occurrences[0]!;
    const prepared = await ReviewProfile.prepareStartParams!({ cwd: directory, sessionId: 'session-1', request: {
      intent: 'review', instructions: 'Review the selected file.', backendTarget: { kind: 'builtInAgent', agentId: narrator },
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      intentInput: { comparisonId: captured.comparison.id, scope: 'changes', selectedPaths: ['selected.ts'] },
    } });
    const review = runState({ intent: 'review', status: reviewStatus, runClass: 'bounded', finishedAtMs: 2,
      ...(reviewStatus === 'failed' ? { error: { code: 'review_comment_materialization_failed', message: 'Finding retained despite materialization failure' } } : {}),
      backendId: narrator, backendTarget: { kind: 'builtInAgent', agentId: narrator },
      launch: { cwd: directory, modelId },
      resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: narrator, sourceKind: 'built_in' }, providerSessionId: 'provider-session-1' },
      intentInput: prepared?.intentInput,
      structuredMeta: { kind: 'review_findings.v2', payload: { runRef: { runId: 'run-1', callId: 'call-1', backendId: narrator },
        summary: 'One finding', overviewMarkdown: 'Review completed.', findings: [{ id: 'finding-1', title: 'Original finding', severity: 'high', category: 'correctness', summary: 'Original diagnosis' }],
        questions: [], assumptions: [], generatedAtMs: 2, reviewOutcome: reviewStatus === 'failed' ? 'partial' : 'complete',
        reviewedFingerprint: 'host-reviewed-basis', commentIds: ['persisted-comment-1'],
        materialization: reviewStatus === 'failed' ? { kind: 'partial', errorCode: 'review_comment_materialization_failed' } : { kind: 'complete' } } } });
    harness.runs.set('run-1', review);
    harness.runs.set('follow-up', { ...review, runId: 'follow-up', callId: 'follow-up-call', status: 'succeeded', structuredMeta: {
      kind: 'review_follow_up.v1', payload: { parentRunRef: { runId: 'run-1', callId: 'call-1', backendId: narrator },
        threadId: 'thread-1', findingIds: ['finding-1'], requestMarkdown: 'Clarify', answerMarkdown: 'Latest answer', generatedAtMs: 3,
        updatedFindings: [{ id: 'finding-1', title: 'Current finding', severity: 'high', category: 'correctness', summary: 'Current diagnosis' }] },
    } });
    const acted = await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1'], comparisonId: captured.comparison.id,
    } });
    expect(acted, JSON.stringify(acted)).toMatchObject({ ok: true, result: { runId: 'run-1', mode: 'continued_review', state: 'writing' } });
    expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
    expect(harness.runs.size).toBe(2);
    expect(harness.runs.get('run-1')).toMatchObject({ runClass: 'long_lived', intent: 'review', intentInput: { reviewNarration: { phase: 'writing' } } });
    const pending = harness.enqueueSessionUserMessageWithDisposition.mock.calls[0]?.[0];
    expect(pending).toMatchObject({ recipient: { kind: 'execution_run', runId: 'run-1' }, requestedAction: { kind: 'enqueue' } });
    expect(pending?.text).toContain('Do not repeat the review');
    expect(pending?.text).toContain('selected.ts');
    expect(pending?.text).not.toContain('excluded.ts');
    expect(pending?.text).toContain('Current diagnosis');
    expect(pending?.text).not.toContain('Original diagnosis');
    expect(pending?.text).toContain('"id":"F1"');
    expect(pending?.text).not.toContain('finding-1');
    const input = harness.runs.get('run-1')?.intentInput as { resultId: string };
    expect(await scmDiffSummaryResultStore.read({ cwd: directory, sessionId: 'session-1', resultId: input.resultId })).toMatchObject({ success: true, result: { output: { runId: 'run-1' } } });
    expect(harness.consume({ role: 'user', content: { type: 'text', text: pending!.text }, localId: pending!.localId,
      authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(JSON.stringify(sent.mock.calls)).toContain('Current diagnosis');
    expect(JSON.stringify(sent.mock.calls)).not.toContain('Original diagnosis');
    expect(JSON.stringify(sent.mock.calls)).not.toContain('finding-1');
    expect(harness.runs.get('run-1')?.intentInput).toMatchObject({ reviewNarration: { reviewStatus, provenance: { reviewedRuns: [
      { runId: 'run-1', status: reviewStatus, reviewOutcome: reviewStatus === 'failed' ? 'partial' : 'complete',
        reviewedFingerprint: 'host-reviewed-basis', commentIds: ['persisted-comment-1'],
        materialization: reviewStatus === 'failed' ? { kind: 'partial', errorCode: 'review_comment_materialization_failed' } : { kind: 'complete' } }] } } });
    expect(acted).toMatchObject({ result: { comparison: captured.comparison } });
    const delivery = sent.mock.calls[0]![0].delivery;
    if (delivery.kind !== 'newTurn') throw new Error('The narration was not admitted as a new native turn');
    emit!({ kind: 'input-accepted', sessionId: 'session-parent', sequence: 2, emittedAtMs: 2,
      inputIds: sent.mock.calls[0]![0].inputIds, delivery });
    emit!({ kind: 'turn-start', sessionId: 'session-parent', sequence: 3, emittedAtMs: 3, turnId: delivery.turnId, startedBy: 'host' });
    expect(await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1'], comparisonId: captured.comparison.id } })).toMatchObject({ ok: false, errorCode: 'execution_run_busy' });
    const controller = harness.controllers.get('run-1') as ExecutionRunBackendController;
    emit!({ kind: 'message-delta', sessionId: 'session-parent', sequence: 4, emittedAtMs: 4, turnId: delivery.turnId,
      channel: 'assistant', text: JSON.stringify({ walkthrough: { title: 'Saved narration', intro: 'One selected change',
        stops: [], otherChangeRefs: [selected.alias] } }) });
    emit!({ kind: 'turn-complete', sessionId: 'session-parent', sequence: 5, emittedAtMs: 5, turnId: delivery.turnId });
    let publicationBeforeNextDelivery: unknown;
    sent.mockImplementationOnce(async request => {
      publicationBeforeNextDelivery = await scmDiffSummaryResultStore.read({ cwd: directory, sessionId: 'session-1', resultId: input.resultId });
      if (request.delivery.kind !== 'newTurn') throw new Error('The next narration was not a new native turn');
      emit!({ kind: 'input-accepted', sessionId: 'session-parent', sequence: 6, emittedAtMs: 6,
        inputIds: request.inputIds, delivery: request.delivery });
      emit!({ kind: 'turn-start', sessionId: 'session-parent', sequence: 7, emittedAtMs: 7, turnId: request.delivery.turnId, startedBy: 'host' });
      emit!({ kind: 'message-delta', sessionId: 'session-parent', sequence: 8, emittedAtMs: 8, turnId: request.delivery.turnId,
        channel: 'assistant', text: JSON.stringify({ walkthrough: { title: 'Next narration', intro: '', stops: [], otherChangeRefs: [] } }) });
      emit!({ kind: 'turn-complete', sessionId: 'session-parent', sequence: 9, emittedAtMs: 9, turnId: request.delivery.turnId });
      return { status: 'admitted' };
    });
    expect(harness.consume({ role: 'user', content: { type: 'text', text: 'Why keep these findings?' }, localId: 'next-narration',
      authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(publicationBeforeNextDelivery).toMatchObject({ success: true,
      result: { output: { comparison: captured.comparison,
        outputs: { walkthrough: { value: { title: 'Saved narration', otherChangeRefs: [selected.id, excluded.id] } } },
        analysis: { suppliedChangeRefs: [selected.id], analysedChangeRefs: [selected.id], remainingChangeRefs: [excluded.id] },
      } } }));
    await controller.pendingHostBarrier;
    await vi.waitFor(() => expect(harness.manager.getPublic('run-1')).toMatchObject({ turnInFlight: false }));
    // Chat has no admitted output scope. Even unsolicited structured model output
    // cannot grant itself permission to replace the saved walkthrough.
    expect(await scmDiffSummaryResultStore.read({ cwd: directory, sessionId: 'session-1', resultId: input.resultId }))
      .toEqual(publicationBeforeNextDelivery);
    expect(harness.manager.get('run-1')).toMatchObject({ status: 'running' });
    const again = await harness.manager.applyAction('run-1', { actionId: 'review.walkthrough', input: {
      reviewRunIds: ['run-1'], comparisonId: captured.comparison.id } });
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { runId: 'run-1', mode: 'continued_review' } });
    expect(nativeOpen).toHaveBeenCalledOnce();
    expect(harness.runs.size).toBe(2);
  }));
  it.each(['ordinary', 'matching return', 'mismatched materialized ID'] as const)('opens a kept Run and delivers %s input with its own request context', async (inputKind) => {
    nativeOpen.mockReset();
    const harness = createHarness();
    const childRunId = 'answering-child';
    const childTerminalOccurrenceId = 'kept-run-child-ended';
    const returnLocalId = deriveExecutionRunWorkerUpdateLocalId(childTerminalOccurrenceId);
    const requestLocalId = 'original-child-request';
    const inputLocalId = inputKind === 'matching return' ? returnLocalId : 'ordinary-input';
    const deliveredInputs: { inputIds: readonly string[]; requestLocalId?: string }[] = [];
    nativeOpen.mockImplementation(async request => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const event = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: sequence });
      return {
        watch(next) {
          emit = next;
          next({ ...event(), kind: 'provider-session-id', providerSessionId: 'provider-session-1' });
          return { dispose() { emit = undefined; } };
        },
        async send(input) {
          emit?.({ ...event(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit?.({ ...event(), kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          const controller = harness.controllers.get('run-1') as ExecutionRunBackendController | undefined;
          deliveredInputs.push({ inputIds: input.inputIds, requestLocalId: controller?.backend.readActiveTurnAdmissionWitness?.()?.requestLocalId });
          emit?.({ ...event(), kind: 'turn-complete', turnId: input.delivery.turnId });
          return { status: 'admitted' };
        },
        async dispose() { emit = undefined; },
      };
    });
    harness.runs.set('run-1', runState({ status: 'succeeded', finishedAtMs: 2 }));
    harness.runs.set(childRunId, runState({ runId: childRunId, parentRunId: 'run-1', status: 'succeeded',
      terminalOccurrenceId: childTerminalOccurrenceId,
      launch: { launchOrigin: { kind: 'session', sessionId: 'session-1', startedBy: { requestLocalId } } },
    }));
    try {
      await harness.manager.reconcilePendingExecutionRunTarget('run-1');
      expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
      expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
      expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'running', lifecycle: { state: 'current' } });
      const inputAdmissionReceipt = inputKind === 'ordinary' ? null : SessionInputAdmissionReceiptV1Schema.parse({
        v: 1, issuer: 'authenticatedMachine',
        startedWorkReturn: { kind: 'execution_run', sessionId: 'session-1', runId: childRunId, localId: returnLocalId },
      });
      expect(harness.consume({ role: 'user', content: { type: 'text', text: 'One more thing' }, localId: inputLocalId,
        authorAccountId: 'account-1', inputAdmissionReceipt, pendingProviderAction: 'send' })).toBe(true);
      await vi.waitFor(() => expect(deliveredInputs).toEqual([{
        inputIds: [inputLocalId], requestLocalId: inputKind === 'matching return' ? requestLocalId : undefined,
      }]));
    } finally { await harness.manager.dispose(); }
  });

  it.each(['failed', 'cancelled', 'timeout'] as const)('requires explicit recovery before ordinary input to a %s exact target', async status => {
    nativeOpen.mockReset();
    let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const deliveredInputs: string[] = [];
    nativeOpen.mockImplementation(async () => {
      let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 1;
      return { watch(next) { emit = listener = next; listener({ kind: 'provider-session-id', providerSessionId: 'provider-session-1',
        sequence: 1, sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() { listener = undefined; } }; },
        async send(input) {
          deliveredInputs.push(...input.inputIds);
          listener!({ kind: 'input-accepted', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: 2,
            inputIds: input.inputIds, delivery: input.delivery });
          listener!({ kind: 'turn-start', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: 2,
            turnId: input.delivery.turnId, startedBy: 'host' });
          listener!({ kind: 'turn-complete', sessionId: 'session-parent', sequence: ++sequence, emittedAtMs: 3,
            turnId: input.delivery.turnId });
          return { status: 'admitted' as const };
        }, async dispose() {} };
    });
    const harness = createHarness();
    harness.runs.set('run-1', runState({ status: status === 'failed' ? 'running' : status, finishedAtMs: 2 }));
    try {
      if (status === 'failed') {
        expect(await harness.manager.ensure('run-1', { resume: true })).toMatchObject({ ok: true });
        emit!({ kind: 'runtime-ended', sessionId: 'session-parent', sequence: 2, emittedAtMs: 2,
          cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
        await harness.manager.waitForTerminal('run-1');
        await vi.waitFor(() => expect(harness.controllers.has('run-1')).toBe(false));
        nativeOpen.mockClear();
      }
      await harness.manager.reconcilePendingExecutionRunTarget('run-1');
      expect(nativeOpen).not.toHaveBeenCalled();
      // A Run that failed says why beside the waiting message.
      expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1',
        ...(status === 'failed' ? [expect.objectContaining({ status: 'failed', code: 'native_process_exited' })] : []));
      expect(await harness.manager.send('run-1', { message: 'Ordinary input', localInputId: 'before-recovery' }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
      expect(harness.manager.getPublic('run-1')).toMatchObject({ status, lifecycle: { state: 'recoverable' } });
      expect(await harness.manager.ensure('run-1', { resume: 'if_running' }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed', resumeFailureKind: 'permanent' });
      harness.blockExecutionRunPendingDelivery.mockClear();
      expect(await harness.manager.ensure('run-1', { resume: true })).toMatchObject({ ok: true });
      expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
      expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'running', lifecycle: { state: 'current' } });
      await harness.manager.reconcilePendingExecutionRunTarget('run-1');
      expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
      expect(harness.consume({ role: 'user', content: { type: 'text', text: 'Fresh input' }, localId: 'after-recovery',
        authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' })).toBe(true);
      await vi.waitFor(() => expect(deliveredInputs).toContain('after-recovery'));
      await vi.waitFor(() => expect(harness.manager.getPublic('run-1')).toMatchObject({
        inputTurns: { last: { state: 'completed', inputIds: ['after-recovery'] } },
      }));
    } finally { await harness.manager.dispose(); }
  });

  it.each(['failed', 'cancelled'] as const)('refuses %s Run ordinary input before any connected-service materialization request', async status => {
    const harness = createHarness();
    harness.runs.set('run-1', runState({ status, finishedAtMs: 2, backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        providerSessionId: 'provider-session-1' },
      launch: { connectedServicesSelection: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'profile-1' },
      } } },
      inputTurns: { occurrenceId: 'original-occurrence', last: { turnId: 'completed-turn', inputIds: ['completed-input'],
        state: 'completed', result: { kind: 'text', value: 'Saved result' } } },
    }));
    await harness.manager.reconcilePendingExecutionRunTarget('run-1');
    expect(requestRunMaterialization).not.toHaveBeenCalled();
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1');
    expect(harness.controllers.has('run-1')).toBe(false);
    expect(harness.manager.getPublic('run-1')).toMatchObject({ status, lifecycle: { state: 'recoverable' },
      inputTurns: { occurrenceId: 'original-occurrence', last: { state: 'completed', inputIds: ['completed-input'] } } });
    // Prove the same real selection reaches the transport when recovery is explicit.
    expect(await harness.manager.ensure('run-1', { resume: true })).toMatchObject({ ok: false, errorCode: 'connected_service_run_materialization_failed' });
    expect(requestRunMaterialization).toHaveBeenCalledOnce();
    expect(requestRunMaterialization.mock.calls[0]![0]).toMatchObject({ runId: 'run-1', controllerOccurrenceId: expect.any(String) });
  });
  it('blocks pending input when connected-service materialization is terminal', async () => {
    requestRunMaterialization.mockResolvedValue({
      ok: false,
      errorCode: 'connected_service_run_materialization_blocked',
      errorMessage: 'Connected Account purpose is unavailable',
    });
    const harness = createHarness();
    harness.runs.set('run-1', runState({
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        providerSessionId: 'provider-session-1' },
      launch: { connectedServicesSelection: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'profile-1' },
      } } },
    }));

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(requestRunMaterialization).toHaveBeenCalledOnce();
    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith(
      'run-1', 'queued-1', expect.objectContaining({ code: 'connected_service_run_materialization_blocked' }),
    );
  });
  it.each(['missing', 'in another Session', 'alive in another Session\'s host'] as const)('refuses Pending input for a Run %s', async (location) => {
    const harness = createHarness();
    if (location === 'in another Session') harness.runs.set('run-1', runState({ sessionId: 'session-2' }));
    // Each Session's host keeps its own Runs; another host's live Run is known only from its saved record.
    if (location === 'alive in another Session\'s host') {
      await retainExecutionRunState(runState({ sessionId: 'session-2', status: 'running' }));
    }

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledExactlyOnceWith(
      'run-1', 'queued-1', expect.objectContaining({ code: 'execution_run_not_found' }),
    );
  });

  it.each([
    { ioMode: 'streaming', retentionPolicy: 'resumable' },
    { ioMode: 'request_response', retentionPolicy: 'resumable' },
    { ioMode: 'request_response', retentionPolicy: 'ephemeral' },
  ] as const)('keeps the first input queued before Home sees a newly started Run ($ioMode, $retentionPolicy)', async ({ ioMode, retentionPolicy }) => {
    let releaseModule!: () => void;
    nativeModule.ready = new Promise<void>(resolve => { releaseModule = resolve; });
    nativeOpen.mockImplementation(async () => ({
      watch(next) { next({ kind: 'provider-session-id', providerSessionId: 'new-provider-session', sequence: 1,
        sessionId: 'session-parent', emittedAtMs: 1 }); return { dispose() {} }; },
      async send() { return { status: 'admitted' as const }; }, async dispose() {},
    }));
    let releasePublication!: () => void;
    const publishWhenHomeReceives = new Promise<void>(resolve => { releasePublication = resolve; });
    const homeRunIds = new Set<string>();
    const publishRun = vi.fn(({ runId }: { runId: string }) => {
      void publishWhenHomeReceives.then(() => { homeRunIds.add(runId); });
    });
    const harness = createHarness(false, false, undefined, 'session-1', undefined, publishRun);
    try {
      const started = await harness.manager.start({ sessionId: 'session-1', cwd: directory, intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy, runClass: 'long_lived', ioMode, instructions: '',
        initialInput: { kind: 'deferred_session_pending' } });
      expect(nativeOpen).not.toHaveBeenCalled();
      expect(publishRun).toHaveBeenCalledWith(expect.objectContaining({ runId: started.runId }));
      expect(homeRunIds.has(started.runId)).toBe(false);
      await harness.manager.reconcilePendingExecutionRunTarget(started.runId);
      expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
      releaseModule();
      await (harness.controllers.get(started.runId) as ExecutionRunBackendController).provisioningPromise;
      expect(nativeOpen).toHaveBeenCalledOnce();
      expect(harness.manager.getPublic(started.runId)).toMatchObject({ lifecycle: { state: 'current' } });
      await harness.manager.reconcilePendingExecutionRunTarget(started.runId);
      expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
    } finally {
      releasePublication();
      releaseModule();
      await harness.manager.dispose();
    }
  });

  it.each(['indeterminate', 'permanent'] as const)('classifies a native %s resume failure through real ensure', async (failureKind) => {
    const error = new Error('Native provider cannot currently resume this exact session');
    if (failureKind === 'permanent') Object.assign(error, { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' });
    nativeOpen.mockRejectedValue(error);
    const harness = createHarness();
    harness.runs.set('run-1', runState());

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(nativeOpen.mock.calls.map(([request]) => request)).toMatchObject([{ kind: 'resume', providerSessionId: 'provider-session-1' }]);
    expect(harness.enqueueAgentMessageCommitted).not.toHaveBeenCalled();
    if (failureKind === 'permanent') {
      expect(harness.manager.getPublic('run-1')).toMatchObject({ lifecycle: { state: 'unavailable' }, error: { code: 'execution_run_provider_state_missing' } });
      expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledOnce();
      expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1');
    } else {
      expect(harness.manager.getPublic('run-1')).toMatchObject({ status: 'failed',
        lifecycle: { state: 'recoverable' }, error: { code: 'execution_run_failed' } });
      expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledOnce();
      expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1');
    }
  });

  it('does not block when a concurrent resume installs the target controller', async () => {
    const harness = createHarness();
    harness.runs.set('run-1', runState());
    vi.spyOn(harness.manager, 'ensure').mockImplementation(async () => {
      harness.controllers.set('run-1', {
        kind: 'backend',
        cancelled: false,
        backend: { interaction: {} },
      });
      return {
        ok: false,
        errorCode: 'execution_run_not_allowed',
        error: 'Resume already in progress',
        resumeFailureKind: 'indeterminate',
      };
    });

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
    harness.controllers.clear();
    harness.runs.clear();
  });

  it('keeps a superseded resume queued after its provisional controller has retired', async () => {
    const harness = createHarness();
    harness.runs.set('run-1', runState());
    vi.spyOn(harness.manager, 'ensure').mockResolvedValue({
      ok: false,
      errorCode: 'execution_run_not_allowed',
      error: 'Resume was superseded',
      resumeFailureKind: 'indeterminate',
    });

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(harness.controllers.has('run-1')).toBe(false);
    expect(harness.blockExecutionRunPendingDelivery).not.toHaveBeenCalled();
    harness.runs.clear();
  });

  it.each(['missing', 'ended', 'retained'] as const)('reconciles an autonomous check-in for a %s Run', async (lifecycle) => {
    const harness = createHarness();
    if (lifecycle === 'ended') {
      harness.runs.set('run-1', runState({ status: 'failed',
        error: { code: 'execution_run_provider_state_missing', message: 'Native provider state is missing' } }));
    }
    if (lifecycle === 'retained') harness.runs.set('run-1', runState({ status: 'succeeded' }));
    harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValue([
      { localId: 'held-1', status: 'blocked', deliveryStatus: { status: 'blocked', reason: 'autonomous_check_in' } },
      { localId: 'blocked-1', status: 'blocked', deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance' } },
    ]);
    const ensure = vi.spyOn(harness.manager, 'ensure');

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(ensure).not.toHaveBeenCalled();
    const expected = lifecycle === 'retained' ? [] : lifecycle === 'missing'
      ? [['run-1', 'held-1', expect.objectContaining({ code: 'execution_run_not_found' })]]
      : [['run-1', 'held-1']];
    expect(harness.blockExecutionRunPendingDelivery.mock.calls).toEqual(expected);
  });

  it.each([
    ['keeps a held message that wakes a finished one-shot Run', { v: 2, kind: 'recover_execution_run' }, 'succeeded', false, true],
    ['keeps it while the process of a failed one-shot Run is still exiting', { v: 2, kind: 'recover_execution_run' }, 'failed', true, true],
    ['keeps it while the exit of a stopped one-shot Run is unconfirmed', { v: 2, kind: 'recover_execution_run' }, 'cancelled', true, true],
    ['ends a held message that a finished one-shot Run can no longer take', { v: 1, kind: 'enqueue' }, 'succeeded', false, false],
  ] as const)('%s', async (_name, requestedAction, status, exiting, kept) => {
    const harness = createHarness();
    harness.runs.set('run-1', runState({ runClass: 'bounded', ioMode: 'request_response', status, finishedAtMs: 2, terminalOccurrenceId: 'run-1:1' }));
    if (exiting) harness.controllers.set('run-1', { kind: 'backend', cancelled: false, runtimeId: null, backend: {} });
    expect(harness.manager.getPublic('run-1')).toMatchObject({ lifecycle: { state: exiting ? 'recovering' : 'recoverable_with_input' } });
    harness.listExecutionRunPendingDeliveryStatuses.mockResolvedValue([
      { localId: 'held-1', status: 'blocked', deliveryStatus: { status: 'blocked', reason: 'autonomous_check_in' }, requestedAction },
    ]);

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(harness.blockExecutionRunPendingDelivery.mock.calls).toEqual(kept ? [] : [['run-1', 'held-1']]);
    harness.controllers.clear();
  });

  it('blocks a Voice target whose canonical lifecycle has no retained Voice configuration', async () => {
    const harness = createHarness();
    harness.runs.set('run-1', runState({ intent: 'voice_agent' }));

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1');
    harness.runs.clear();
  });

  it.each([
    ['permanently failed', { status: 'failed' as const, error: { code: 'execution_run_provider_state_missing', message: 'Native provider state is missing' } }],
    ['noninteractive', { runClass: 'bounded' as const, retentionPolicy: 'ephemeral' as const }],
    ['permanently unavailable', { resumeHandle: null }],
  ])('blocks only the queued exact row for a proven %s target', async (_label, overrides) => {
    const harness = createHarness();
    harness.runs.set('run-1', runState(overrides));
    if (_label === 'noninteractive') {
      // Bounded execution owns a separate queue and never binds target Pending.
      harness.controllers.set('run-1', { kind: 'backend', cancelled: false,
        runtimeId: 'bounded-runtime', backend: { interaction: {} } });
    }
    const ensure = vi.spyOn(harness.manager, 'ensure');

    await harness.manager.reconcilePendingExecutionRunTarget('run-1');

    expect(ensure).not.toHaveBeenCalled();
    expect(harness.enqueueAgentMessageCommitted).not.toHaveBeenCalled();
    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledTimes(1);
    expect(harness.blockExecutionRunPendingDelivery).toHaveBeenCalledWith('run-1', 'queued-1');
    harness.controllers.clear();
    harness.runs.clear();
  });
});


it.each([
  { kind: 'workingTree', spoofImmutableSource: false },
  { kind: 'revisionRange', spoofImmutableSource: false },
  { kind: 'workingTree', spoofImmutableSource: true },
] as const)('fingerprints only mutable captured review evidence ($kind, spoof immutable source: $spoofImmutableSource)', async ({ kind, spoofImmutableSource }) =>
  runWithScmAccountScope('fingerprint-review-start', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
    git('init'); git('config', 'user.name', 'Review fixture'); git('config', 'user.email', 'review@example.invalid');
    writeFileSync(join(directory, 'code.ts'), 'before();\n');
    git('add', 'code.ts'); git('-c', 'commit.gpgsign=false', 'commit', '-m', 'Before');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(join(directory, 'code.ts'), 'after();\n');
    git('add', 'code.ts'); git('-c', 'commit.gpgsign=false', 'commit', '-m', 'After');
    const captured = await captureScmComparison({ cwd: directory, sessionId: 'session-1', source: kind === 'workingTree'
      ? { kind } : { kind, baseOid: before, headOid: git('rev-parse', 'HEAD') } });
    writeFileSync(join(directory, 'code.ts'), 'unrelated pending();\n');
    const sendAcp = vi.fn<ExecutionRunTranscriptPublisher>(async () => {});
    const harness = createHarness(false, true, sendAcp);
    const started = await harness.manager.start({ sessionId: 'session-1', cwd: directory, intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelSelection: null,
      instructions: 'Review.', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'streaming', localInputId: 'fingerprint-initial',
      intentInput: { comparisonId: captured.comparison.id, ...(spoofImmutableSource
        ? { source: { kind: 'revisionRange', baseOid: before, headOid: git('rev-parse', 'HEAD') } } : {}) } });
    expect(harness.runs.get(started.runId)?.intentInput).toMatchObject({
      source: { kind }, reviewedFingerprint: kind === 'workingTree' ? expect.stringMatching(/^sha256:/) : null,
    });
    const call = sendAcp.mock.calls.find(([, body]) => body.type === 'tool-call')?.[1];
    expect(call).toMatchObject({ input: { intentInput: { comparisonId: captured.comparison.id, source: { kind } } } });
    expect(call).not.toHaveProperty('input.intentInput.comparison');
  }));
