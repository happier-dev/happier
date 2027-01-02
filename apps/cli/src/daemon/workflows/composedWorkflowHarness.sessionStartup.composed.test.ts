import { SessionLookupByTagsRequestV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { AdmitWorkflowSessionCopySource } from './workflowSessionProjectCopy';
import { nativeLaunchBoundary, deliverMuseToSshGuest, installPoolPublisherFixture, startWorkflowWithSelectedFreshSession } from './composedWorkflowHarnessCases.composed.testkit';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { MachinePoolCapacityWaitV1 } from '@happier-dev/protocol/machines/pools/v1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { createDaemonAdmissionDrain, projectSessionSpawnAdmissionRefusal, waitForSessionSpawnAdmission } from '@/daemon/lifecycle/admissionDrain';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createStopSession } from '@/daemon/sessions/stopSession';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { projectDaemonSpawnUnavailable } from '@/session/shared/spawnSessionContract';
import { projectSessionSpawnNewRefusalFailureV1, type SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SESSION_PREPARATION_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { WORKFLOW_STEP_STOPPED_WITH_DAEMON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createStartingMachinePoolWorkers } from '@/daemon/lifecycle/startingMachinePoolWorkers';
import { readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, agentTarget, authorization, authorizedConversations, createDirectRunKeyFixture, currentness, freshSessionCreationTags, freshSessionRecords, leafLabel, machineId, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionChanges, sessionId, sessionInputBoundary, sessionReadiness, step, unexpectedWorkflowDefinitions, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { MachinePoolWorkflowPlacementInputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { spawn } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AutomationV3WorkerClaimResponseSchema, DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, getActionSpec, AcpConfigOptionOverridesV1Schema, ConnectedServiceBindingsV2IngressSchema, WorkflowActionOutputSchemasV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowAcceptedAuthorizationV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { readWorkflowSessionStartAdmission } from './workflowSessionStartAdmission';
import { WorkflowSessionCompositionError } from './workflowConversation';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';
import { projectRequesterHomeReadFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import { deliverExternalActionRequest } from '@/api/deliverExternalActionRequest';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createPrepareSessionSpawnTarget } from '@/session/creation/prepareSessionSpawnTarget';
import { createRpcCallError } from '@happier-dev/protocol/rpc/errors';
import { findCommittedWorkflowStartupSession } from './invocationRecoveryObserver';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionCreationCorrespondence, readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { type StoredCredentials } from '@/persistence';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { decodeBase64, decryptLegacy, encodeBase64, encryptLegacy } from '@/api/encryption';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema, SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { buildSessionTurnsProjectionV1, SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { TranscriptRow } from '@/api/session/fetchEncryptedTranscriptWindow';
import type { TranscriptMessageLookupResult } from '@/api/session/transcriptMessageLookup';
import type { SessionTurnV1 } from '@happier-dev/protocol';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { startAutomationWorker } from '@/daemon/automation/automationWorker';
import { startConnectedAutomationWorker } from '@/daemon/automation/automationWorker.testkit';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowDefinitionActions as createCliWorkflowDefinitionActions } from '@/session/actions/workflowDefinitions';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { createProductionDaemonWorkflowRuntime, createWorkflowInvocationRecoveryObserver } from './daemonRuntime';
import { createWorkflowRunRecoveryReader } from './recovery';
import { isWorkflowJsonObject } from './input';
import { buildWorkflowStepReportInstruction, type WorkflowSessionStartup } from './sessionStepExecutor';
import { runAdmittedObservedWorkflowSessionStartup as runObservedWorkflowSessionStartup } from './workflowSessionStartup.testkit';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createMachineSessionSpawnRpcHandler } from '@/session/actions/sessionLifecycleActions';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import * as cliSpawn from '@/utils/spawnHappyCLI';
import { spawnRegularProcessAndWaitForWebhook } from '../spawn/spawnRegularProcessAndWaitForWebhook';
import { projectSessionTargetLaunchFailure } from '../spawn/prepareSessionTargetPlacement';
import { waitForTerminalHostedSessionWebhook } from '../spawn/waitForTerminalHostedSessionWebhook';
import { TmuxUtilities } from '@/integrations/tmux/TmuxUtilities';
import { spawnWindowsHostedSessionAndWaitForWebhook } from '../spawn/spawnWindowsHostedSessionAndWaitForWebhook';
import { createExactWindowsProcessCancellation } from '../platform/windows/windowsProcessCustody';
import { hashProcessCommand } from '../sessionRegistry';
import { createSpawnLifecycleCallbacks } from '../spawn/createSpawnLifecycleCallbacks';
import { createOnChildExited } from '../sessions/onChildExited';
import type { TrackedSession } from '../types';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { projectSpawnSessionControlErrorResponse, SpawnSessionControlErrorResponseSchema } from '@/session/shared/spawnSessionContract';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { SessionLaunchRetiredV1Schema } from '@happier-dev/protocol/spawnSession';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { reloadConfiguration } from '@/configuration';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { resolveSpawnChildEnvironment } from '../spawn/resolveSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from '../spawn/buildSpawnChildProcessEnv';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import { legacyPidSessionTrackingKey, trackedSessionsForProcess } from '@/daemon/sessions/sessionTrackingKey';


it.each([
  ['ordinary', 'plain', 'owner', 'known'],
  ['ordinary', 'plain', 'owner', 'extended'],
  ['ordinary', 'plain', 'owner', 'invalid'],
  ['ordinary', 'plain', 'guest', 'absent'],
  ['claim-lost-during-startup', 'plain', 'owner', 'absent'],
  ['restart-before-birth', 'plain', 'owner', 'absent'],
  ['restart-before-input', 'plain', 'owner', 'absent'],
  ['restart-after-input', 'plain', 'owner', 'absent'],
  ['restart-before-birth', 'e2ee', 'owner', 'absent'],
  ['restart-before-input', 'e2ee', 'owner', 'absent'],
  ['restart-after-input', 'e2ee', 'owner', 'extended'],
  ['restart-before-birth', 'plain', 'guest', 'absent'],
  ['restart-before-input', 'plain', 'guest', 'absent'],
  ['restart-after-input', 'plain', 'guest', 'absent'],
] as const)('delivers a three-step Test through Session spawn, Machine admission and exact-turn observation (%s, %s, %s, %s attribution)', async (mode, accountMode, requester, replyAttribution) => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const runId = '44444444-4444-4444-8444-444444444444';
  const childId = 'c444444444444444444444444';
  const directory = await projectDirectory();
  const { encryption, accountSecret, prepare } = await createDirectRunKeyFixture(accountMode);
  const guest = requester === 'guest';
  const authoredQuiet = guest && mode === 'ordinary';
  const requesterId = guest ? 'guest-account' : accountId;
  if (authoredQuiet) {
    freshSessionRecords.set(sessionId, createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', machineId, workDepth: 0,
      metadata: JSON.stringify({ machineId, path: directory, permissionMode: 'safe-yolo',
        claudeSessionId: 'native-lead', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
    }));
  }
  const machineAdmission = guest ? { actorAccountId: requesterId, custodianAccountId: accountId, machineId,
    installationId: 'fixture-installation', role: 'use' as const, encryptionMode: 'plain' as const } : undefined;
  const credentials: StoredCredentials = { token: guest ? 'guest-token' : 'token',
    encryption: accountMode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget,
    ...(authoredQuiet ? { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } } : {}),
    connectedServices: {
    v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': { source: 'native' },
      'happier.agent.claude/anthropic': { source: 'native' } },
  } }, blocks: [
    step('first', { document: { text: 'FX44_FIRST', references: [], attachments: [] },
      ...(authoredQuiet ? { execution: { settings: { coordinationHelperQuietReport: { afterMinutes: null } } } } : {}) }),
    step('producer', { document: { text: 'FX44_PRODUCE', references: [], attachments: [] },
      result: { kind: 'json', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } } }),
    step('consumer', { document: { text: 'FX44_CONSUME', references: [], attachments: [] },
      input: [{ kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: ['name'] }] }),
  ] };
  const definitionId = '44444444-5555-4444-8444-444444444444';
  let artifact: Record<string, unknown> = {};
  const transcripts: TranscriptMessageLookupResult[] = [];
  const turns: SessionTurnV1[] = [];
  const prompts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const parsed = new URL(String(url));
    if (guest && (parsed.pathname.includes(`/sessions/${childId}`) || authoredQuiet && parsed.pathname.includes(`/sessions/${sessionId}`))) {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
    }
    if (parsed.pathname.endsWith(`/v1/artifacts/${definitionId}/access/recipients`)) return { status: 200, data: {
      artifactId: definitionId, ownerAccountId: requesterId, access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } };
    if (parsed.pathname.endsWith(`/v1/artifacts/${definitionId}`)) return { status: 200, data: artifact };
    if (authoredQuiet && parsed.pathname === '/v1/account/entity-rows/prompt-library') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { status: 'listed', rows: [] } };
    }
    if (authoredQuiet && parsed.pathname === '/v1/account/profile') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { id: requesterId } };
    }
    if (authoredQuiet && parsed.pathname === '/v1/account/encryption') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (authoredQuiet && parsed.pathname.endsWith('/v1/artifacts') && parsed.searchParams.get('kinds') === '["role.v1"]') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } };
    }
    if (parsed.pathname.endsWith(`/v1/sessions/${childId}/turns`)) return { status: 200,
      data: SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({ sessionId: childId, updatedAt: Date.now(), turns })) };
    if (parsed.pathname.endsWith('/reply')) {
      const localId = decodeURIComponent(parsed.pathname.split('/').at(-2)!);
      const input = transcripts.find(row => row.localId === localId);
      const turn = turns.find(row => row.transcriptAnchors?.startUserMessageSeq === input?.seq);
      const answer = transcripts.find(row => row.seq === turn?.transcriptAnchors?.finalAssistantMessageSeq);
      if (replyAttribution === 'absent' || !answer || !turn) return await readSessionReadiness(String(url));
      const extension = replyAttribution === 'extended' ? { futureField: true } : {};
      const reply = { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: turn.turnId,
        outcome: { kind: 'answer', result: { sessionId: childId, messageId: answer.id } },
        actionRequestAttributionV1: {
          requestRef: localId, origin: null, ...extension,
          requester: { serverId: 'server-1', accountId: replyAttribution === 'invalid' ? null : requesterId, ...extension },
          persona: { serverId: 'server-1', sessionId: childId, ...extension },
        },
      } };
      return { status: 200, data: parsed.searchParams.has('wait') ? { v: 1, settled: 'reply', reply } : reply };
    }
    if (parsed.pathname.includes('/messages/by-local-id/')) return { status: 200, data: { message:
      transcripts.find(row => row.localId === decodeURIComponent(parsed.pathname.split('/').at(-1)!)) } };
    if (parsed.pathname.endsWith(`/v1/sessions/${childId}/messages`)) {
      const messageId = parsed.searchParams.get('messageId');
      const messages = messageId === null
        ? transcripts.filter(row => row.seq > Number(parsed.searchParams.get('afterSeq') ?? 0))
        : transcripts.filter(row => row.id === messageId);
      return { status: 200, data: { hasMore: false, messages: messages satisfies TranscriptRow[] } };
    }
    return await readSessionReadiness(String(url));
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    if (guest && String(url).endsWith('/v2/sessions/lookup-by-tags')) {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
    }
    if (!String(url).endsWith('/v1/artifacts')) return await writeSessionReadiness(String(url), body);
    if (!body || typeof body !== 'object') throw new Error('Invalid Artifact HTTP write');
    artifact = { ...body, id: definitionId, ownerAccountId: requesterId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: requesterId };
    return { status: 200, data: artifact };
  });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId,
    origin: { kind: 'direct', ...(authoredQuiet ? { originSessionId: sessionId } : {}) },
    ...(accountMode === 'e2ee' ? { acceptedEnvelope: await sealDirectAccepted({ runId, directory, definition, runCrypto }), keyCensus } : {}) });
  if (accountMode === 'plain') {
    const artifactStore = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    await artifactStore.create({ artifactId: definitionId, header: { kind: 'workflow-definition.v1', definitionId,
      revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'QA44 Session Test' } },
      savedBy: { kind: 'person', accountId: requesterId }, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) });

    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => requesterId, storage: kit,
      definitions: createCliWorkflowDefinitionActions({ artifactStore }),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: createCliWorkflowDefinitionActions({ artifactStore }), runs: owner });
    const admitted = await actions({ actionId: 'workflow.run.start', input: { runId,
      source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } } },
      context: { surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
        ...(authoredQuiet ? { defaultSessionId: sessionId } : {}),
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' },
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } });
    expect(admitted).toMatchObject({ admission: 'created' });
  }
  let launches = 0;
  const workerLifetime = new AbortController();
  const scope = { accountId: requesterId, machineId };
  const createOperations = () => createHostActionOperationRuntime({ machineId, resolveAccountId: async () => requesterId,
    generateOperationId: () => 'retained-startup' });
  let operations = createOperations();
  let interrupted = false;
  const spawnHandler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Successful startup must not retire its runner'); },
    spawnSession: async options => {
    launches++;
    if (mode === 'restart-before-birth') throw new Error('Simulated daemon exit before Session commit');
    const metadata = buildCommittedLaunchMetadata({ options, directory, accountSettings: {} });
    if (authoredQuiet) expect(metadata).toMatchObject({
      lastNotifiedManagerSessionId: sessionId, tellLeadWhenQuietAfterMs: null,
      work: { sessionStartSettingsV1: {
        coordinationHelperQuietReport: { value: { afterMinutes: null }, source: 'step' },
      } },
    });
    const sessionMetadata = { ...metadata, machineId, permissionMode: 'default',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(childId, createSessionRecordFixture({ id: childId, active: true, encryptionMode: accountMode, machineId,
      metadata: accountMode === 'e2ee' ? encodeBase64(encryptLegacy(sessionMetadata, accountSecret)) : JSON.stringify(sessionMetadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    const tag = readSessionCreationCorrespondence(metadata)?.sessionCreationTag;
    if (tag) freshSessionCreationTags.set(tag, childId);
    return { type: 'success', sessionId: childId, sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), ...input, getTrackedSessions: () => [{
    trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: childId,
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json',
    agentRuntimeDaemonServiceSessionOpenAttestation: {
      request: { kind: 'create', sessionId: childId, cwd: directory }, providerSessionId: 'native',
    },
  }] }) });
  sessionReadiness.start = async raw => await spawnHandler(raw);
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup({ ...input,
    onObservation: async operation => {
      await input.onObservation?.(operation);
      if (mode !== 'ordinary' && mode !== 'restart-after-input' && !interrupted) {
        interrupted = true;
        // The real executor forwards worker/lease loss with this same bare abort.
        // Losing observation after the durable startup fact cannot abort its owner.
        workerLifetime.abort();
      }
    },
  }, { serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => spawnHandler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('No replacement startup'); } }),
    observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const machine = new ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) throw new Error(`Unexpected Machine event: ${event}`);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(payload);
    expect(request.targetMachineId).toBe(machineId);
    expect(request.sessionId).toBe(childId);
    expect(request.content.t).toBe(accountMode === 'e2ee' ? 'encrypted' : 'plain');
    const record: unknown = request.content.t === 'plain' ? request.content.v
      : decryptLegacy(decodeBase64(request.content.c), accountSecret);
    expect(record).toMatchObject({ meta: { happierInputRequestV1: { v: 2, producer: 'workflow',
      caller: { kind: 'host' }, workflow: { purpose: 'invocation', runId } },
      happierProvenanceV1: { v: 2, kind: 'workflow_invocation', runId } } });
    if (!record || typeof record !== 'object' || Array.isArray(record) || !('content' in record)
      || !record.content || typeof record.content !== 'object' || Array.isArray(record.content)
      || !('text' in record.content) || typeof record.content.text !== 'string') throw new Error('Missing provider input');
    const text = record.content.text;
    prompts.push(text);
    const reply = text.startsWith('FX44_PRODUCE') ? '{"name":"FX44_NAMED_VALUE"}'
      : text.startsWith('FX44_CONSUME') ? text.includes('FX44_NAMED_VALUE') ? 'FX44_CONSUMED' : 'FX44_MISSING_VALUE' : 'FX44_STARTED';
    const now = Date.now();
    const seq = transcripts.length + 1;
    transcripts.push({ id: `message-${seq}`, seq, localId: request.localId, sidechainId: null, createdAt: now, updatedAt: now, content: request.content });
    const replyContent = { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: {
      role: 'assistant', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' } } } };
    transcripts.push({ id: `message-${seq + 1}`, seq: seq + 1, localId: null, sidechainId: null, createdAt: now + 1, updatedAt: now + 1,
      content: accountMode === 'e2ee' ? { t: 'encrypted', c: encodeBase64(encryptLegacy(replyContent, accountSecret)) }
        : { t: 'plain', v: replyContent } });
    if (mode === 'restart-after-input' && prompts.length === 1) workerLifetime.abort();
    turns.push({ turnId: `turn-${seq}`, status: 'completed', startedAt: now, updatedAt: now + 1, terminalAt: now + 1,
      transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], finalAssistantMessageSeq: seq + 1, endSeqInclusive: seq + 1 } });
    return SessionPendingEnqueueByMachineResponseV1Schema.parse({ v: 1, result: { status: 'accepted', localId: request.localId } });
  } });
  // Install only the Socket.IO network boundary. ApiMachine admission, the
  // Session sender, exact-input observer and all Workflow owners remain real.
  Reflect.set(machine, 'socket', socket);
  try {
    const createProcess = () => workflowDaemonProcess({ storage: kit, directory, accountId: requesterId, credentials, encryption, readActualConversation: true, sessionStartup,
      machineAdmissionTransport: (request, options) => machine.enqueueSessionPendingByMachine(request, options) });
    if (mode !== 'ordinary') {
      await executeClaimedRun({ machineId, heartbeatMs: 5_000, leaseDurationMs: 30_000, signal: workerLifetime.signal,
        claimClient: createAutomationClaimClient({ token: credentials.token, createPublisherHeader: async () => null }),
        coordinateWorkflowRun: createProcess(),
        claimed: { protocol: 'v3', automation: null, accountCurrentness: encryption.witness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
            origin: { kind: 'direct' }, triggerId: null, machineAdmission, workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()! } } });
      expect(await operations.handlers.getV2({ operationId: 'retained-startup', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: mode === 'restart-before-birth'
          ? { state: 'failed' } : { state: 'succeeded', result: { sessionId: childId } } });
      expect(prompts).toEqual(mode === 'restart-after-input'
        ? [`FX44_FIRST\n\n${buildWorkflowStepReportInstruction(childId)}`] : []);
      const retained = openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto);
      if (mode === 'restart-after-input') {
        expect(retained.execution).toMatchObject({ kind: 'session', sessionId: childId, localInputId: transcripts[0]?.localId });
      } else {
        expect(retained.execution).toMatchObject({ kind: 'action',
          awaitedOperations: [{ serverId: 'server-1', machineId, operationId: 'retained-startup' }],
          output: { operation: { scope, state: expect.stringMatching(/^(accepted|running)$/) } } });
      }
      if (mode !== 'claim-lost-during-startup') {
        operations = createOperations();
        expect(await operations.handlers.getV2({ operationId: 'retained-startup' })).toMatchObject({ kind: 'not_found' });
      }
    }
    const result = await createProcess()({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: encryption.witness, machineAdmission, acceptedEnvelope: kit.acceptedEnvelope()! });
    if (mode === 'restart-before-birth') {
      expect(result).toMatchObject({ state: 'failed' });
      expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto)).toMatchObject({ reason: { code: 'workflow_startup_owner_absent' } });
      expect(launches).toBe(1);
      expect(prompts).toEqual([]);
      return;
    }
    if (replyAttribution === 'invalid') {
      expect(result).toMatchObject({ state: 'interrupted', reason: 'result_read_failed' });
      expect(kit.run()).toMatchObject({ state: 'interrupted' });
      expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto))
        .toMatchObject({ reason: { code: 'result_read_failed' } });
      expect(prompts).toHaveLength(1);
      return;
    }
    expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index, runCrypto)))).toMatchObject({ state: 'succeeded' });
    expect(launches).toBe(1);
    expect(prompts.map(text => text.split('\n')[0])).toEqual(['FX44_FIRST', 'FX44_PRODUCE', 'FX44_CONSUME']);
    expect(prompts[2]).toContain('FX44_NAMED_VALUE');
    if (authoredQuiet) {
      const reopened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...runCrypto,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: requesterId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(kit.acceptedEnvelope()!) });
      if (reopened.kind !== 'available') throw new Error(reopened.kind);
      expect(reopened.content.materializedLeaves).toEqual(expect.arrayContaining([
        expect.objectContaining({ blockId: 'first', selection: expect.objectContaining({
          helperQuietReport: { value: { afterMinutes: null }, source: 'step', lock: null, groupConflict: false },
        }) }),
        expect.objectContaining({ blockId: 'producer', selection: expect.objectContaining({
          helperQuietReport: { value: { afterMinutes: 5 }, source: 'workflow', lock: null, groupConflict: false },
        }) }),
      ]));
    }
    expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto).result).toBe('FX44_STARTED');
    expect(openRowProgress(kit, rowFor(kit, 'producer', runCrypto)!, runCrypto).result).toEqual({ name: 'FX44_NAMED_VALUE' });
    expect(openRowProgress(kit, rowFor(kit, 'consumer', runCrypto)!, runCrypto).result).toBe('FX44_CONSUMED');
  } finally { await machine.shutdown(); }
}, 30_000);

it.each(['never-sent', 'materialized'] as const)('goes on with a reclaimed admission and sends its input at most once (%s)', async evidence => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595959';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('first')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  let lost = false;
  const sentInputIds: string[] = [];
  const coordinate = workflowDaemonProcess({ directory, readActualConversation: true, storage: {
    execute: async (operation, options) => {
      const response = await kit.execute(operation, options);
      if (!lost && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting') {
        lost = true;
        // The persisted admission is not proof that the following send ran.
        throw new WorkflowRuntimeInterruption();
      }
      return response;
    },
  }, machineAdmissionTransport: async request => {
    sentInputIds.push(request.localId);
    return { status: 'accepted', localId: request.localId };
  } });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(rowFor(kit, 'first')?.lifecycle).toBe('admitting');
  expect(openRowProgress(kit, rowFor(kit, 'first')!)).not.toHaveProperty('execution');
  const controller = new AbortController();
  let interruptWait: ReturnType<typeof setImmediate> | undefined;
  // A newly sent input is answered at its first read, a reclaimed one while its turn still runs.
  let inputReads = evidence === 'never-sent' ? 1 : 0;
  let observedInputId = '';
  const inputMessage = () => ({ id: 'observed-workflow-input', seq: 1, localId: observedInputId,
    createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first' } } } });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(String(url)).pathname.endsWith('/reply')) return await readSessionReadiness(String(url));
    if (String(url).includes('/messages/by-local-id/')) {
      if (evidence === 'materialized' || sentInputIds.length > 0) {
        inputReads++;
        observedInputId = decodeURIComponent(String(url).split('/').at(-1)!);
        return { status: 200, data: { message: inputMessage() } };
      }
      throw Object.assign(new Error('Message not found'), { isAxiosError: true,
        response: { status: 404, data: { error: 'Message not found' } } });
    }
    if (String(url).endsWith('/turns')) return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId, updatedAt: 2,
      turns: [{ turnId: 'observed-workflow-turn', status: inputReads === 1 ? 'in_progress' : 'completed', startedAt: 1, updatedAt: 2,
        ...(inputReads === 1 ? {} : { terminalAt: 2 }),
        transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
          ...(inputReads === 1 ? {} : { finalAssistantMessageSeq: 2, endSeqInclusive: 2 }) } }] }) };
    if (String(url).includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [inputMessage(),
      ...(inputReads === 1 ? [] : [{ id: 'observed-workflow-result', seq: 2, localId: null, createdAt: 2, updatedAt: 2,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'original input completed' } } } }])]
      .filter(row => row.seq > Number(new URL(String(url)).searchParams.get('afterSeq') ?? 0)) } };
    if (String(url).includes('/pending')) {
      // End an incorrect unbounded observer at its first event wait, allowing
      // RED to assert the missing visible result without a test timeout. Each
      // observation reads this list once before it looks for its input.
      if (inputReads > 1) interruptWait = setImmediate(() => controller.abort());
      return { status: 200, data: { pending: [] } };
    }
    return await readSessionReadiness(String(url));
  });
  try {
    const result = coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope, signal: controller.signal });
    await expect(result).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'first')).toMatchObject({ lifecycle: 'completed', attempt: '0' });
    expect(openRowProgress(kit, rowFor(kit, 'first')!)).toMatchObject({ result: 'original input completed' });
    const inputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: rowFor(kit, 'first')!.id });
    expect(observedInputId).toBe(inputId);
    expect(sentInputIds).toEqual(evidence === 'never-sent' ? [inputId] : []);
  } finally { if (interruptWait) clearImmediate(interruptWait); controller.abort(); }
});

it('waits for an input Home still holds while its Session comes back after the computer stopped', async () => {
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595961';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('first')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  // Home took the input and the computer stopped before it could note that.
  const held: string[] = [];
  const input = sessionInputBoundary();
  const observe = input.observe.getMockImplementation()!;
  input.enqueue.mockImplementationOnce(async request => {
    held.push(deriveWorkflowSessionInputLocalIdV2(request.workflow!));
    throw new WorkflowRuntimeInterruption();
  });
  const waits: boolean[] = [];
  input.observe.mockImplementation(async request => {
    waits.push(request.snapshotAtMs === undefined);
    // The Session takes the input only once it is back, after a snapshot would have answered.
    if (request.snapshotAtMs !== undefined) return { ok: true, sessionId, localId: request.localId, result: { kind: 'pending' } } as never;
    held.length = 0;
    return await observe(request);
  });
  const queueReads = vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/pending')
    ? { status: 200, data: { pending: held.map(localId => ({ localId, status: 'queued', deliveryStatus: { status: 'queued' } })) } }
    : await readSessionReadiness(String(url)));
  onTestFinished(() => queueReads.mockRestore());
  const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput: input });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(rowFor(kit, 'first')?.lifecycle).toBe('admitting');
  await expect(coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope }))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(kit, 'first')).toMatchObject({ lifecycle: 'completed', attempt: '0' });
  expect(input.enqueue).toHaveBeenCalledOnce();
  expect(waits).toEqual([true]);
});

it.each(['success', 'failure', 'already-stopped', 'foreign-session', 'success-during-recovery'] as const)('keeps cancelled cold startup custody until its original operation answers (%s)', async outcome => {
  const directory = await projectDirectory();
  const runId = '61616161-6161-4161-8161-616161616161';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  // The installed spawn owner can refuse cancellation while its native launch is pending.
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'late-start' });
  let release!: () => void;
  const nativeOpen = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const launching = new Promise<void>(resolve => { started = resolve; });
  let launches = 0;
  const handler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Cancelled startup retains its existing cleanup owner'); },
    spawnSession: async options => {
    launches++;
    started();
    await nativeOpen;
    if (outcome === 'failure') return { type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE', errorMessage: 'native launch refused' };
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'late-child');
    freshSessionRecords.set('late-child', createSessionRecordFixture({ id: 'late-child', encryptionMode: 'plain',
      active: outcome !== 'already-stopped',
      metadata: JSON.stringify({ ...buildCommittedLaunchMetadata({ options, directory, accountSettings: {} }),
        machineId: outcome === 'foreign-session' ? 'foreign-machine' : machineId }) }));
    authorizedConversations.set('late-child', directory);
    return { type: 'success', sessionId: 'late-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [{
    trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: 'late-child',
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json',
    agentRuntimeDaemonServiceSessionOpenAttestation: {
      request: { kind: 'create', sessionId: 'late-child', cwd: directory }, providerSessionId: 'native',
    },
  }], ...input }) });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup(input, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: async (request, options) => {
      operation.operationAcceptance?.accept({});
      return await handler(request, { ...options, localActionContext: operation });
    }, resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
    observeOperation: async (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const sessionInput = sessionInputBoundary();
  const stops: string[] = [];
  let startupWaitAttached = false;
  const invoke = async (method: string, request: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
    if (method.endsWith('actionOperation.list.v2')) return await operations.handlers.listV2(request, options);
    if (method.endsWith('actionOperation.get.v2')) {
      if (request && typeof request === 'object' && 'waitForTerminal' in request && request.waitForTerminal === true) startupWaitAttached = true;
      return await operations.handlers.getV2(request, options);
    }
    if (method.endsWith('actionOperation.cancel.v1')) return await operations.handlers.cancel(request, options);
    throw new Error(`Unexpected retained-operation RPC: ${method}`);
  };
  const callExactMachineRpc = machineRpc.callExactMachineRpc;
  const callMachineRpc = machineRpc.callMachineRpc;
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
    request.method.includes('actionOperation.')
      ? await invoke(request.method, request.request, request.signal ? { signal: request.signal } : undefined)
      : await callExactMachineRpc(request));
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request => {
    if (request.method !== RPC_METHODS.STOP_SESSION) return await callMachineRpc(request);
    if (request.machineId !== machineId
      || !request.request || typeof request.request !== 'object' || !('sessionId' in request.request)
      || request.request.sessionId !== 'late-child') throw new Error('Wrong Session Stop wiring');
    const session = freshSessionRecords.get('late-child')!;
    stops.push(session.id);
    if (!session.active) return { status: 'not_found' };
    freshSessionRecords.set(session.id, { ...session, active: false });
    return { status: 'stopped' };
  });
  let claimed = false;
  let staleRecoveryRead = outcome === 'success-during-recovery';
  let releaseRecoveryRead = () => {};
  let recoveryReadStarted = () => {};
  const recoveryReadPending = new Promise<void>(resolve => { releaseRecoveryRead = resolve; });
  const recoveryReading = new Promise<void>(resolve => { recoveryReadStarted = resolve; });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
    return await readSessionReadiness(url);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    if (url.endsWith('/discard') && url.includes('/v2/sessions/late-child/pending/')) {
      // This startup has not admitted an input. The real Pending owner returns
      // exact absence; physical Stop still has to confirm the child is stopped.
      throw Object.assign(new Error('not-found'), { isAxiosError: true, response: { status: 404, data: { error: 'not-found' } } });
    }
    if (url.endsWith('/v3/automations/runs/workflow-storage') && body && typeof body === 'object' && 'operation' in body) {
      if (body.operation === 'recovery.list' && staleRecoveryRead) {
        staleRecoveryRead = false;
        recoveryReadStarted();
        await recoveryReadPending;
        return { status: 200, data: { candidates: [] } };
      }
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: [{ run: kit.run(), parentAttempt: 1 }] }
        : await kit.execute(body as WorkflowRunStorageTestkitOperation) };
    }
    if (!url.endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(url, body);
    if (claimed) return { data: { run: null, automation: null, accountCurrentness: null } };
    claimed = true;
    return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0,
      recipeKind: 'workflow-v2', triggerRetired: false,
      origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope }, automation: null, accountCurrentness: currentness }) };
  });
  const recoveryController = new AbortController();
  const recover = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null },
    accountId, serverId: 'server-1' }).createRecoveryForMachine({ machineId,
      machineAdmissionTransport: async () => { throw new Error('No new input'); },
      machineActionDirectTargetTransport: { machineId, invoke } });
  const worker = startConnectedAutomationWorker(startAutomationWorker, { token: 'token', credentials: { token: 'token', encryption: null }, machineId,
    coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory, sessionStartup }),
    recoverWorkflowRuns: async () => await recover('control', recoveryController.signal) });
  try {
    const stalePass = outcome === 'success-during-recovery' ? recover('startup', recoveryController.signal) : undefined;
    if (stalePass) await recoveryReading;
    await worker.refreshAssignments();
    worker.handleServerUpdate({ id: 'queued', seq: 1, createdAt: 1, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
      startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
    } });
    await launching;
    kit.requestControl('cancel_requested');
    worker.handleServerUpdate({ id: 'cancel', seq: 2, createdAt: 2, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'running', scheduledAt: 1,
      startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
      attempt: 1, workflowControl: 'cancel_requested',
    } });
    await expect.poll(async () => (await worker.liveWorkProducer.read()).items.length).toBe(0);
    releaseRecoveryRead();
    await stalePass;
    expect(operations.store.list(scope).items[0]).toMatchObject({ state: 'running', cancellation: 'unsupported' });
    expect(rowFor(kit, 'launch')).toMatchObject({ lifecycle: 'cancel_requested' });
    expect(kit.run().workflowCustodyState).toBe('pending');
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(launches).toBe(1);
    await expect.poll(() => startupWaitAttached).toBe(true);
    // Recovery's retained-operation wait is armed only after the worker deletes
    // this execution from its claim map. Empty material work alone could also
    // describe the trailing assignment refresh, so check after that handoff.
    expect(await worker.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
    release();
    await operations.handlers.getV2({ operationId: 'late-start', waitForTerminal: true });
    if (outcome === 'foreign-session') {
      await recover('control', recoveryController.signal);
      expect(kit.run().workflowCustodyState).toBe('pending');
      expect(rowFor(kit, 'launch')?.lifecycle).toBe('cancel_requested');
      expect(stops).toEqual([]);
      expect(freshSessionRecords.get('late-child')?.active).toBe(true);
    } else {
      // No second control hint or explicit recovery call after the active claim releases.
      await expect.poll(() => kit.run().workflowCustodyState).toBe('settled');
      expect(kit.run().state).toBe('cancelled');
      expect(rowFor(kit, 'launch')?.lifecycle).toBe(outcome === 'failure' ? 'failed' : 'cancelled');
      expect([...new Set(stops)]).toEqual(outcome === 'failure' ? [] : ['late-child']);
      if (outcome !== 'failure') expect(openRowProgress(kit, rowFor(kit, 'launch')!)).toMatchObject({
        execution: { kind: 'session_ready', sessionId: 'late-child' }, reason: { code: 'workflow_startup_session_stopped' },
      });
    }
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(launches).toBe(1);
    // Late native success/refusal belongs to recovery, not a revived claim.
    expect(await worker.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
  } finally {
    worker.stop();
    recoveryController.abort();
    releaseRecoveryRead();
    release();
    await operations.handlers.getV2({ operationId: 'late-start', waitForTerminal: true });
  }
});

it.each(['ui', 'rpc', 'mcp', 'api'] as const)('uses the admitted %s starter for both fresh Sessions from a direct pooled Workflow', async surface => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const poolId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: ['first', 'later'].map(id => step(id, { inputMode: 'none', execution: { conversation: { kind: 'fresh' } },
      document: { text: '', references: [], attachments: [] } })),
  };
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
  const readDefinition = async () => ({ definitionId, revision, definition, metadata: { title: 'Pooled Workflow' } });
  const definitions = { ...unexpectedWorkflowDefinitions(), get: readDefinition, read: readDefinition };
  const stores = new Map<string, typeof storage>([[runId, storage]]);
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, definitions,
    storage: { execute: (operation, options) => {
      const target = typeof operation.runId === 'string' ? stores.get(operation.runId) : undefined;
      if (!target) throw new Error(`Unexpected Run ${operation.runId}`);
      return target.execute(operation, options);
    } },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
  await expect(actions({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: { runId, source: { kind: 'saved', definitionId, revision },
      newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId } },
    context: { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      callerPermissionMode: 'safe-yolo', serverId: 'stable-home',
      actionCaller: surface === 'rpc' ? { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } : { kind: 'host' },
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
    } })).resolves.toMatchObject({ admission: 'created' });

  const events: string[] = [];
  let room = false;
  const placement = { kind: 'resolved', poolId, machineId, priorityTier: 0 };
  await installPoolPublisherFixture();
  vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
    if (String(url).endsWith('/v1/machines/pools/resolve')) {
      events.push('press');
      return { status: 200, data: placement };
    }
    if (!String(url).endsWith('/v1/machines/pools/workflow-placement')) return await writeSessionReadiness(String(url), body);
    const input = MachinePoolWorkflowPlacementInputV1Schema.parse(body);
    expect(input).toMatchObject({ runId, publisherMachineId: machineId, poolId });
    expect(config?.headers).toHaveProperty('x-happier-plugin-installation-manifest-publisher', 'fixture-proof');
    if (input.operation === 'select') {
      expect(input.requestKeys).toEqual([expect.stringMatching(`^workflow:${runId}:`)]);
      events.push('select');
      const result = room ? placement : { kind: 'waiting_for_capacity', poolId, blockers: [{ machineId, reason: 'machine_busy' }] };
      return { status: 200, data: { kind: 'selected', results: [result] } };
    }
    expect(body).toMatchObject({ operation: 'wait', poolId, blockers: [{ machineId, reason: 'machine_busy' }] });
    events.push('room');
    room = true;
    return { status: 200, data: { kind: 'changed' } };
  });
  const run = async (targetRunId: string, targetStorage: typeof storage) => {
    const sessionStartup: WorkflowSessionStartup = async () => {
      events.push('start');
      room = false;
      const id = randomUUID();
      freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId, path: directory, claudeSessionId: id }),
        origin: { kind: 'run_step', runId: targetRunId }, workDepth: 1 }));
      return { sessionId: id };
    };
    const coordinate = workflowDaemonProcess({ directory, storage: targetStorage, sessionInput: sessionInputBoundary(), sessionStartup });
    await expect(coordinate({ runId: targetRunId, attempt: 0, expectedRevision: targetStorage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: targetStorage.acceptedEnvelope()! })).resolves.toMatchObject({ state: 'succeeded' });
  };
  const personPlacement = ['press', 'start', 'press', 'start'];
  await run(runId, storage);
  expect(events).toEqual(surface === 'ui' ? personPlacement
    : ['select', 'room', 'select', 'start', 'select', 'room', 'select', 'start']);

  if (surface === 'mcp') {
    const replayId = randomUUID();
    const replayStorage = createWorkflowRunStorageTestkit({ runId: replayId, accountId, machineId, origin: { kind: 'direct' } });
    stores.set(replayId, replayStorage);
    const prepared = prepareWorkflowRunStartV1({ definition, replay: { runId } });
    const target = { kind: 'machine' as const, machineId, project: { machineId, directory } };
    // Supply the authenticated Home boundary used when the person presses Run again.
    const replayAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-replay', binding: {
      serverIdentityId: 'stable-home', accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
      machineId, installationId: 'workflow-installation', actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      requestId: 'person-run-again', requestEnvelopeDigest: 'a'.repeat(43), target,
    } });
    await expect(actions({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: { runId: replayId, source: prepared.source },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo', serverId: 'stable-home',
        actionCaller: { kind: 'host' }, externalActionTarget: target,
        externalActionExecutionAuthorization: { ...replayAuthorization, requesterAccountProjection: {
          accountId, serverId: 'stable-home', accountEncryptionMode: 'plain',
          projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
          isCurrent: async () => true, readArtifact: async () => null,
        } },
      } })).resolves.toMatchObject({ admission: 'created' });
    events.length = 0;
    await run(replayId, replayStorage);
    expect(events).toEqual(personPlacement);
  }
});

it.each(['Try again', 'automatic retry', 'Try again after the Agent exits'] as const)(
'starts exactly one replacement Session on the receiver after %s', async retryMode => {
  await installPoolPublisherFixture();
  const directory = await projectDirectory();
  const runId = randomUUID();
  const receiver = 'retry-receiver';
  const poolId = randomUUID();
  const receiverDirectory = '/receiver-project';
  const remoteSessionId = 'retry-receiver-session';
  const crashedSessionId = 'retry-crashed-session';
  const crashed = retryMode === 'Try again after the Agent exits';
  const manual = retryMode !== 'automatic retry';
  const firstRefusal = crashed ? 'acp_process_exited' : manual ? 'target_unavailable' : 'ETIMEDOUT';
  const poolWorkerStart = { startOrigin: 'automatic', poolId, minimumFreeMemoryPercent: 40 };
  const launch = step('launch', manual && !crashed ? {} : { retry: { maxAttempts: 2, allowSideEffects: true } });
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
    definition: { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
      blocks: manual ? [launch] : [{
        kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
          items: { kind: 'literal', value: [0] } }, body: [launch],
      }] },
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId },
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' }, acceptedEnvelope });
  const placement = { kind: 'resolved', poolId, machineId: receiver, priorityTier: 0 };
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/v1/machines/pools/resolve')) return { status: 200, data: placement };
    if (String(url).endsWith('/v1/machines/pools/workflow-placement')) {
      expect(body).toMatchObject({ operation: 'select', poolId, requestKeys: [expect.any(String)] });
      return { status: 200, data: { kind: 'selected', results: [{ ...placement, poolWorkerStart }] } };
    }
    return await writeSessionReadiness(String(url), body);
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => String(url).endsWith(`/v1/machines/${receiver}`)
    ? { status: 200, data: { machine: { id: receiver, kind: 'persistent', active: true, managedMachineRef: null,
      revokedAt: null, replacedByMachineId: null, access: { role: 'manage', accessState: 'ready', resourceMode: 'plain',
        custodian: { accountId, displayName: 'Owner' } } } } }
    : await readSessionReadiness(String(url)));
  const prepareFreshSessionTarget = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const,
    directory: receiverDirectory, directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const resolveEncryption = async () => ({ kind: 'available' as const, witness: currentness });
  const readAdmission = createWorkflowActionAdmissionReader({ storage, nativeAccountId: accountId, resolveEncryption });
  const credentials = { token: 'token', encryption: null };
  const admittedKeys: string[] = [];
  const created: string[] = [];
  const firstOperation = (creationKey: string, state: 'running' | 'failed') => ActionOperationSnapshotV1Schema.parse({
    version: 1, title: 'Start a Session', actionId: 'session.spawn_new', operationId: 'retry-first-start', revision: state === 'running' ? 1 : 2,
    scope: { accountId, machineId: receiver }, requestId: creationKey, createdAt: 1, startedAt: 1, cancellation: 'supported',
    ...(state === 'running' ? { state } : { state, settledAt: 2, error: { errorCode: firstRefusal, error: firstRefusal } }),
  });
  const remoteSessionStartup: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    // At the transport boundary Home supplies the signed leaf reference. The
    // real receiver opens the stored invocation and decides whether it fits.
    const requestId = request.input.creationKey;
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-leaf',
      binding: { serverIdentityId: 'stable-home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: receiver, installationId: 'receiver-installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
        target: { kind: 'machine', machineId: receiver }, actionId: 'session.spawn_new',
        workflowActionOrigin: { runId, requestId, sessionStartLeaf: { invocationId: request.invocationId } },
        workflowSessionStartAdmission: { publisherMachineId: machineId, requesterOwnsPublisher: true },
      } });
    const context = { ...request.context, externalActionExecutionAuthorization };
    const admission = await readAdmission({ runId, context });
    const start = admission && await readWorkflowSessionStartAdmission({ admission, context, openedInput: request.input,
      machineId: receiver, teamRead: { credentials, serverId: 'stable-home', serverHttpBaseUrl: 'https://home.test' } });
    if (!start) throw new WorkflowSessionCompositionError('target_unavailable');
    admittedKeys.push(requestId);
    if (admittedKeys.length === 1 && !crashed) {
      expect(start.input.poolWorkerStart).toEqual(manual ? { poolId, startOrigin: 'press' } : poolWorkerStart);
      await request.onObservation?.(firstOperation(requestId, manual ? 'running' : 'failed'));
      throw new WorkflowSessionCompositionError(firstRefusal);
    }
    if (crashed && admittedKeys.length === 1) expect(start.input.poolWorkerStart).toEqual({ poolId, startOrigin: 'press' });
    else expect(start.input.poolWorkerStart).toBeUndefined();
    const sessionId = crashed && admittedKeys.length === 1 ? crashedSessionId : remoteSessionId;
    created.push(sessionId);
    freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, active: true,
      encryptionMode: 'plain', machineId: receiver, metadata: JSON.stringify({ machineId: receiver, path: receiverDirectory,
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) }));
    return sessionId;
  };
  const sessionInput = sessionInputBoundary({}, { sessionId: remoteSessionId });
  if (crashed) {
    sessionInput.observe.mockImplementationOnce(async ({ localId }) => ({
      ok: true, sessionId: crashedSessionId, localId,
      result: { kind: 'failed', message: 'The agent process exited with code 23. The input’s effect is unknown.',
        runtimeIssueV1: {
          v: 1, scope: 'primary_session', status: 'failed', source: 'agent_process_exit', code: 'acp_process_exited',
          occurredAt: 100, failureCause: { code: 'acp_process_exited', phase: 'turn', failureReason: 'unknown', providerErrorCode: 23 },
        } },
    }));
  }
  const coordinate = workflowDaemonProcess({ storage, directory, sessionInput, remoteSessionStartup, prepareFreshSessionTarget });
  const claim = { runId, accountCurrentness: currentness, acceptedEnvelope };
  let retriedId: string | undefined;
  if (manual) {
    await expect(coordinate({ ...claim, attempt: 0, expectedRevision: 0 })).resolves.toMatchObject({ state: 'interrupted', reason: firstRefusal });
    expect(admittedKeys).toHaveLength(1);
    expect(created).toEqual(crashed ? [crashedSessionId] : []);
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(crashed ? 1 : 0);
    const prior = rowFor(storage, 'launch')!;
    expect(prior.lifecycle).toBe('failed');
    if (crashed) {
      freshSessionRecords.delete(crashedSessionId);
      expect(openRowProgress(storage, prior)).toMatchObject({
        reason: { code: 'acp_process_exited', runtimeIssueV1: { failureCause: { providerErrorCode: 23 } } },
        uncertainPriorEffects: { activity: 'stopped' },
      });
    }
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(), resolveEncryption,
      observeRecovery: ({ index, progress }) => observeWorkflowInvocationRecoveryEvidence({
        runId, invocationRecordId: index.id, machineId, credentials, progress,
        getRun: async () => { throw new Error('No execution Run was created'); },
        getOperation: async () => ({ kind: 'found', operation: firstOperation(admittedKeys[0]!, 'failed') }),
      }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    if (crashed) {
      const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: prior.id },
      }));
      expect(detail.invocation.recoveryAvailability).toMatchObject({
        reattach: { kind: 'unavailable' }, retry: { kind: 'available', causalInvocationIds: [prior.id] },
        continueFreshAgent: { kind: 'available' },
      });
    }
    const retryWithAcknowledgement = (acknowledgeUncertainPriorEffects?: true) => owner.execute({
      actionId: 'workflow.run.invocations.retry',
      context,
      input: { runId, expectedRevision: storage.run().revision, invocation: { recordId: prior.id },
        causalInvocationIds: [prior.id], conversation: 'fresh_agent', input: { kind: 'original' },
        ...(acknowledgeUncertainPriorEffects ? { acknowledgeUncertainPriorEffects } : {}) },
    });
    if (crashed) {
      await expect(retryWithAcknowledgement()).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
    }
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry']
      .parse(await retryWithAcknowledgement(crashed ? true : undefined));
    expect(retry.disposition).toBe('accepted');
    retriedId = retry.invocation.id;
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
  }
  const outcome = await coordinate({ ...claim, attempt: manual ? 1 : 0, expectedRevision: storage.run().revision });
  const leaves = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'launch');
  const attemptsSummary = leaves.map(({ index }) => ({
    attempt: index.attempt, lifecycle: index.lifecycle, reason: openRowProgress(storage, index).reason?.code,
  }));
  expect(outcome, JSON.stringify({ outcome, admittedKeys, attempts: attemptsSummary })).toMatchObject({ state: 'succeeded' });
  const attempts = storage.rows().map(({ index }) => index).filter(index => openRowProgress(storage, index).invocationPath.blockId === 'launch');
  const first = attempts.find(index => index.attempt === '0')!;
  const retried = attempts.find(index => index.attempt === '1')!;
  if (retriedId) expect(retried.id).toBe(retriedId);
  expect(admittedKeys).toEqual([first, retried].map(index => readWorkflowStepSessionCreationKey(runId, index.id)));
  expect(openRowProgress(storage, first).workspace?.sessionCreationKey).toBe(admittedKeys[0]);
  expect(openRowProgress(storage, retried).workspace).toMatchObject({
    descriptor: { machineId: receiver, directory: receiverDirectory }, sessionCreationKey: admittedKeys[1],
  });
  if (!crashed) expect(prepareFreshSessionTarget).toHaveBeenCalledOnce();
  expect(created).toEqual(crashed ? [crashedSessionId, remoteSessionId] : [remoteSessionId]);
  expect(sessionInput.enqueue).toHaveBeenCalledTimes(crashed ? 2 : 1);
  expect(sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: remoteSessionId, targetMachineId: receiver }));
});

it.each([
  { count: 2, mode: 'plain', restart: false, stop: false },
  { count: 20, mode: 'e2ee', restart: true, stop: false },
  { count: 1, mode: 'plain', restart: true, stop: false, selectLeadAfterWait: true },
  { count: 1, mode: 'plain', restart: true, stop: false, starter: 'schedule' },
  { count: 1, mode: 'plain', restart: false, stop: true, starter: 'schedule' },
  { count: 1, mode: 'plain', restart: true, stop: false, starter: 'token' },
  { count: 2, mode: 'plain', restart: false, stop: true },
  { count: 2, mode: 'plain', restart: true, stop: false, receiverRefuses: true },
  { count: 2, mode: 'plain', restart: false, stop: false, receiverRefuses: true, copyProjectFiles: true },
  { count: 2, mode: 'plain', restart: false, stop: false, receiverRefuses: true, lostReply: true },
  { count: 2, mode: 'plain', restart: false, stop: true, receiverRefuses: true },
  { count: 2, mode: 'plain', restart: false, stop: false, editWaiting: true },
  { count: 1, mode: 'plain', restart: false, stop: false, cutWait: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, chosenWaitCut: true },
  { count: 1, mode: 'plain', restart: false, stop: false, poolEmptied: true },
  { count: 1, mode: 'plain', restart: false, stop: false, homeShutdown: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, homeShutdown: true },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 401, data: { error: 'invalid_token' }, code: 'invalid_token' } },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 403, data: { error: 'forbidden' }, code: 'forbidden' } },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 404, data: { error: 'not_found' }, code: 'not_found' } },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true,
    refusal: { status: 400, data: { code: 'member_machine_not_eligible', machineIds: ['pool-worker'] }, code: 'member_machine_not_eligible' } },
  { count: 1, mode: 'plain', restart: false, stop: false, localRefusal: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, homeAlreadyHasRoom: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker offline' },
  { count: 1, mode: 'plain', restart: false, stop: true, startupFault: 'worker offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down' },
  { count: 1, mode: 'plain', restart: false, stop: true, startupFault: 'worker shutting down' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', loseReceiverWaitReply: true, lostReply: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', receiverAlreadyBack: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true, recoverShutdown: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true, committedStop: 'daemon' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true, committedStop: 'person' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true, committedStop: 'restart with surviving runner' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', freePeer: true, copyProjectFiles: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', shutdownOutcomeUnproven: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'Home offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'target preparation offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'reply lost before discovery' },
  { count: 1, mode: 'plain', restart: false, stop: true, startupFault: 'reply lost before discovery' },
] as const)('waits once for a batch of $count fresh $mode Sessions (restart=$restart, starter=$starter, stop=$stop, receiver refuses=$receiverRefuses, copy=$copyProjectFiles, lost reply=$lostReply, edit=$editWaiting, cut wait=$cutWait, chosen wait cut=$chosenWaitCut, pool emptied=$poolEmptied, local refusal=$localRefusal, Home room=$homeAlreadyHasRoom, lead chosen after wait=$selectLeadAfterWait, Home shutdown=$homeShutdown, refusal=$refusal, startup fault=$startupFault, wait reply lost=$loseReceiverWaitReply, receiver already back=$receiverAlreadyBack, shutdown outcome unproven=$shutdownOutcomeUnproven, recover shutdown=$recoverShutdown, committed stop=$committedStop)', async ({ count, mode, restart, stop, ...scenario }) => {
  await installPoolPublisherFixture();
  const directory = await projectDirectory();
  const runId = randomUUID();
  const poolId = randomUUID();
  const copyProjectFiles = 'copyProjectFiles' in scenario;
  let admitCopy: AdmitWorkflowSessionCopySource | undefined;
  const localRefusal = 'localRefusal' in scenario;
  const selectLeadAfterWait = 'selectLeadAfterWait' in scenario;
  const starter = 'starter' in scenario ? scenario.starter : undefined;
  const localReceiver = localRefusal || selectLeadAfterWait || starter !== undefined;
  const recoverShutdown = 'recoverShutdown' in scenario;
  const committedStop = 'committedStop' in scenario ? scenario.committedStop : undefined;
  const exerciseReceiver = 'startupFault' in scenario && scenario.startupFault === 'worker shutting down'
    && 'freePeer' in scenario && !copyProjectFiles;
  const receiver = localReceiver ? machineId : exerciseReceiver ? 'machine' : 'pool-worker';
  const requester = 'workflow-requester';
  const { encryption, prepare, accountSecret } = await createDirectRunKeyFixture(mode, 1, requester);
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const credentials: StoredCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: requester })).toString('base64url')}.signature`,
    encryption: mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null,
  };
  const editWaiting = 'editWaiting' in scenario;
  const launch = step('launch', { ...(editWaiting || committedStop ? {} : { inputMode: 'none' }), execution: { conversation: { kind: 'fresh' } },
    document: { text: committedStop ? 'Write a short report' : editWaiting ? 'old-settings' : '', references: [], attachments: [] } });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: starter ? [launch] : [{ kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: editWaiting ? 'sequential' : 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: Array.from({ length: count }, (_, index) => index) } },
      body: [launch] }],
  };
  const origin = starter === 'schedule' ? { kind: 'automation' as const, automationId: randomUUID(),
    cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
      occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } }) } : { kind: 'direct' as const };
  const acceptedAuthorization: WorkflowAcceptedAuthorizationV1 | undefined = starter === 'token' ? {
    ...authorization, principal: { kind: 'api', accountId: requester, principalId: requester, credentialId: 'api-token' },
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-api-root', binding: {
      serverIdentityId: 'stable-home', accountId: requester, principalId: requester, credentialId: 'api-token',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: requester, machineId, installationId: 'workflow-installation',
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'accepted-api-start', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
    } }),
  } : undefined;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, accountId: requester, runCrypto,
    authorization: acceptedAuthorization,
    ...(origin.kind === 'automation' ? { scheduledBy: { automationId: origin.automationId, cause: origin.cause } } : {}),
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId },
    ...(copyProjectFiles ? { projectFiles: { kind: 'copy_once' } } : {}) });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requester, origin, acceptedEnvelope, keyCensus });
  const capacityWait: MachinePoolCapacityWaitV1 = { kind: 'waiting_for_capacity', poolId, blockers: [
    { machineId: receiver, reason: 'machine_busy' },
    ...(selectLeadAfterWait ? [{ machineId: 'pool-worker', reason: 'machine_busy' as const }] : []),
  ] };
  const poolWorkerStart = { startOrigin: 'automatic', poolId, minimumFreeMemoryPercent: 40 } as const;
  const batches: string[][] = [];
  const observers: AbortSignal[] = [];
  const receiverRefuses = 'receiverRefuses' in scenario;
  const startupFault = 'startupFault' in scenario ? scenario.startupFault : undefined;
  const workerShuttingDown = startupFault === 'worker shutting down';
  const freePeer = 'freePeer' in scenario ? 'available-pool-peer' : undefined;
  const loseReceiverWaitReply = 'loseReceiverWaitReply' in scenario;
  const receiverAlreadyBack = 'receiverAlreadyBack' in scenario;
  const shutdownOutcomeUnproven = 'shutdownOutcomeUnproven' in scenario;
  const lostReply = 'lostReply' in scenario;
  const cutWait = 'cutWait' in scenario;
  const chosenWaitCut = 'chosenWaitCut' in scenario;
  const homeShutdown = 'homeShutdown' in scenario;
  const refusal = 'refusal' in scenario ? scenario.refusal : undefined;
  const poolEmptied = 'poolEmptied' in scenario;
  const homeAlreadyHasRoom = 'homeAlreadyHasRoom' in scenario;
  let room = receiverRefuses || localRefusal;
  let deliveryAttempts = 0;
  let workerFull = localRefusal || starter !== undefined;
  const workers = createStartingMachinePoolWorkers({ machineId: () => receiver, readPressure: () => workerFull ? 'full' : 'room' });
  const receiverDrain = createDaemonAdmissionDrain();
  const opening = Promise.withResolvers<void>();
  const receiverDisconnected = Promise.withResolvers<{ kind: 'not_found' }>();
  const committedSessionId = 'opening-pool-step';
  const trackedOpening: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon',
    happySessionId: committedSessionId, agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json' };
  const openingSessions = new Map([[trackedOpening.trackingKey, trackedOpening]]);
  const receivingDaemon = exerciseReceiver && !committedStop ? await (async () => {
    const controlServer = await import('@/daemon/controlServer');
    let control: Parameters<typeof controlServer.startDaemonControlServer>[0] | null = null;
    const listen = vi.spyOn(controlServer, 'startDaemonControlServer').mockImplementation(async options => {
      control = options;
      return { port: 43129, stop: async () => {} };
    });
    const restoreRequest = vi.mocked(axios.request).getMockImplementation()!;
    const receiverCredentials: StoredCredentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: requester,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      })).toString('base64url')}.signature`,
      encryption: null,
    };
    const fixture = await createInstalledProjectAgentDaemonFixture(() => control, 'claude', true, undefined, undefined, {
      ordinaryAccountSession: true,
      accountActionCredentials: receiverCredentials,
      credentials: receiverCredentials,
      serverId: 'stable-home',
      serverUrl: 'https://fixture-home.test',
      admissionDrain: receiverDrain,
      externalActionAccountId: requester,
      homeServerIdentityId: 'srv_workflow_shutdown_fixture',
    });
    listen.mockRestore();
    vi.mocked(axios.request).mockImplementation(restoreRequest);
    return fixture.daemon;
  })() : undefined;
  const roomAvailable = Promise.withResolvers<void>();
  const receiverRecovered = Promise.withResolvers<void>();
  const releaseLostStartupReply = Promise.withResolvers<void>();
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    if (String(url).endsWith(`/${SESSION_SPAWN_NEW_ACTION_ID_V1}`)) {
      deliveryAttempts++;
      if (startupFault === 'reply lost before discovery') {
        if (stop) await releaseLostStartupReply.promise;
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }
      return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable',
        diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } };
    }
    if (String(url).endsWith('/v1/machines/pools/resolve')) {
      throw new Error('automatic batch unexpectedly used the single placement endpoint');
    }
    if (!String(url).endsWith('/v1/machines/pools/workflow-placement')) return await writeSessionReadiness(String(url), body);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    expect(options?.headers).toHaveProperty('x-happier-plugin-installation-manifest-publisher', 'fixture-proof');
    const input = MachinePoolWorkflowPlacementInputV1Schema.parse(body);
    expect(input).toMatchObject({ runId, publisherMachineId: machineId, poolId });
    if (input.operation === 'select') {
      batches.push(input.requestKeys);
      if (cutWait && observers.length < 3 && batches.length > 1) {
        throw new Error('Workflow selected before its interrupted hold completed');
      }
      if (poolEmptied && batches.length > 1) {
        return { status: 200, data: { kind: 'selected', results: [
          { kind: 'unavailable', poolId, reason: 'no_available_machine' },
        ] } };
      }
      if (input.unavailableMachineIds?.includes(receiver)) {
        return { status: 200, data: { kind: 'selected', results: [freePeer
          ? { kind: 'resolved', poolId, machineId: freePeer, priorityTier: 1, poolWorkerStart }
          : capacityWait] } };
      }
      const results = room ? input.requestKeys.map(() => ({ kind: 'resolved', poolId, machineId: receiver,
        priorityTier: 0, poolWorkerStart })) : [capacityWait];
      return { status: 200, data: { kind: 'selected', results } };
    }
    const waitingForReceiver = startupFault !== undefined && observers.length > 0;
    const committed = receiverRefuses || localRefusal || (starter !== undefined && room);
    expect(body).toEqual({ operation: 'wait', runId, publisherMachineId: machineId, poolId, blockers: capacityWait.blockers,
      ...(waitingForReceiver ? { unavailableMachineIds: [receiver] } : {}),
      ...(committed || starter === 'token' ? { allowedMachineIds: [receiver] } : {}),
      ...(committed ? { committed: true } : {}) });
    if (starter && room) return { status: 200, data: { kind: 'changed' } };
    const signal = options?.signal as AbortSignal;
    observers.push(signal);
    if (waitingForReceiver && receiverAlreadyBack) return { status: 200, data: { kind: 'changed' } };
    if (loseReceiverWaitReply && observers.length === 2) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (refusal) {
      if (observers.length !== 1) throw new Error('Workflow retried a permanent Home refusal');
      return { status: refusal.status, data: refusal.data };
    }
    if (homeShutdown && observers.length === 1) {
      return { status: 200, data: { kind: 'server_shutdown' } };
    }
    if ((cutWait || chosenWaitCut) && observers.length === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (cutWait && observers.length === 2) return { status: 524, data: '<html>Origin timed out</html>' };
    if (homeAlreadyHasRoom) return { status: 200, data: { kind: 'changed' } };
    const aborted = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    await Promise.race([waitingForReceiver ? receiverRecovered.promise : roomAvailable.promise, aborted.promise]);
    signal.throwIfAborted();
    return { status: 200, data: { kind: 'changed' } };
  });
  vi.mocked(axios.get).mockImplementation(async url => {
    const target = [receiver, freePeer].find(id => id && String(url).endsWith(`/v1/machines/${id}`));
    if (!target) return await readSessionReadiness(String(url));
    return { status: 200, data: { machine: { id: target, kind: 'persistent', active: true,
      managedMachineRef: null, revokedAt: null, replacedByMachineId: null, access: {
        role: 'manage', accessState: 'ready', resourceMode: mode,
        custodian: { accountId: requester, displayName: 'Requester' },
      } } } };
  });
  const dispatches = new Map<string, string>();
  const remote: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    const target = request.input.executionTarget.machineId;
    const row = kit.rows().find(({ index }) => index.id === request.invocationId)?.index;
    expect(row).toBeDefined();
    const progress = openRowProgress(kit, row!, runCrypto);
    expect(progress.workspace).toMatchObject({ descriptor: { machineId: target, directory },
      sessionCreationKey: request.input.creationKey, poolWorkerStart });
    expect(dispatches.has(request.invocationId)).toBe(false);
    const id = randomUUID();
    dispatches.set(request.invocationId, id);
    const sessionCreationTag = deriveWorkflowSessionCreationTag('stable-home', runId, request.input.creationKey);
    const sessionCreationCorrespondenceV1 = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag },
      recipe: {
        execution: { machineId: target, directory: { kind: 'path', path: directory } },
        organization: { folderId: null, tagIds: [] },
        agentTarget,
      },
    });
    freshSessionCreationTags.set(sessionCreationTag, id);
    const metadata = { machineId: target, path: directory, claudeSessionId: id, sessionCreationCorrespondenceV1,
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId: target, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return id;
  };
  const startKeys: string[] = [];
  const attemptTimes: number[] = [];
  const local: WorkflowSessionStartup = async input => {
    startKeys.push(input.creationKey);
    expect(input.request).toMatchObject({ machineId: receiver, directory, spawnNonce: input.creationKey, poolWorkerStart });
    const admission = workers.begin(Symbol(), input.request.poolWorkerStart);
    if (!admission.admitted) throw Object.assign(new Error(admission.wait.kind), {
      code: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, details: { errorDetail: admission.wait },
    });
    const row = leaves()[0]?.index;
    if (!row || dispatches.size > 0) throw new Error('unexpected_local_start');
    const id = randomUUID();
    dispatches.set(row.id, id);
    freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId: receiver, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: receiver, path: directory, claudeSessionId: id }),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return { sessionId: id };
  };
  const refusals = new Map<string, ReturnType<typeof ActionOperationSnapshotV1Schema.parse>>();

  const shutdownOperations = createHostActionOperationRuntime({ machineId: receiver, resolveAccountId: async () => requester,
    supportsCoreCancellation: () => Boolean(committedStop) });
  const stopOpening = vi.fn(async () => ({ status: 'stopped' as const }));
  let retainBeforeRecovery = recoverShutdown;
  let receiverAvailable = true;
  let shutdownOperationId: string | undefined;
  let refusalReply: Awaited<ReturnType<ReturnType<typeof createMachineSessionSpawnRpcHandler>>> | undefined;
  const stages: Record<string, unknown> = {};
  let receivingError: unknown;
  const readAdmission = createWorkflowActionAdmissionReader({ storage: kit, nativeAccountId: requester,
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
  let shutdownSnapshot: ReturnType<typeof ActionOperationSnapshotV1Schema.parse> | undefined;
  const observeNativeStartup = async (request: Parameters<NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']>>[0]) => {
    const receive = createMachineSessionSpawnRpcHandler({ handlers: {
      spawnSession: async options => {
        if (committedStop) {
          if (!options.sessionCreationTag) throw new Error('Missing creation tag');
          freshSessionCreationTags.set(options.sessionCreationTag, committedSessionId);
          freshSessionRecords.set(committedSessionId, createSessionRecordFixture({ id: committedSessionId, encryptionMode: 'plain',
            metadata: JSON.stringify(buildCommittedLaunchMetadata({ options, directory, accountSettings: {} })) }));
          return { type: 'success', sessionId: committedSessionId, sessionCreationOutcome: {
            disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
          } };
        }
        if (!receivingDaemon) throw new Error('Missing receiving daemon');
        if (!recoverShutdown) receiverDrain.beginShutdown();
        // When the stop is reversible, this request is already in admission
        // when the daemon makes its final decision.
        const release = recoverShutdown ? receiverDrain.beginTemporaryDrain() : undefined;
        const result = receivingDaemon.spawnSession(options);
        if (release) {
          receiverDrain.beginShutdown();
          release();
        }
        return result;
      },
      ...(committedStop ? { stopSession: stopOpening } : {}),
    }, ...(committedStop ? { awaitAgentSessionOpen: input => {
      const observed = awaitTrackedRunnerAgentSessionOpen({ ...input,
        subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [...openingSessions.values()],
      });
      opening.resolve();
      return observed;
    } } : {}) });
    const direct = createMachineSessionDirectTargetTransport({
      machineId: receiver,
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
      spawnLifecycleHandler: async (input, context) => {
        try {
          refusalReply = await receive(input, context);
          return refusalReply;
        } catch (error) {
          receivingError = String(error);
          throw error;
        }
      },
    });
    const deps = createCliActionDeps({
      credentials, token: credentials.token, sessionId: 'pool-receiver', mode: 'plain', ctx: null,
      serverId: 'stable-home', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://fixture-home.test',
      sessionSpawnDirectTargetTransport: direct,
    });
    const creationKey = request.input.creationKey;
    // Home supplies the authenticated leaf at delivery. The receiver opens
    // the same stored Step to recover its launch recipe and target directory.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-leaf',
      binding: { serverIdentityId: 'stable-home', accountId: requester, custodianAccountId: requester,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: receiver, installationId: 'receiver-installation',
        requestId: creationKey, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
        target: { kind: 'machine', machineId: receiver }, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        workflowActionOrigin: { runId, requestId: creationKey, sessionStartLeaf: { invocationId: request.invocationId } },
        workflowSessionStartAdmission: { publisherMachineId: machineId, requesterOwnsPublisher: true },
      } });
    const context = { ...request.context, actionRequestId: creationKey, externalActionExecutionAuthorization: authorization };
    const admission = await readAdmission({ runId, context });
    const start = admission && await readWorkflowSessionStartAdmission({ admission, context, openedInput: request.input,
      machineId: receiver, teamRead: { credentials, serverId: 'stable-home', serverHttpBaseUrl: 'https://fixture-home.test' } });
    if (!start) throw new Error('The receiver could not open the stored Workflow start');
    const executor = createActionExecutor({ ...deps,
      sessionSpawnNewDirectoryApprovalPreflight: async args =>
        stages.prepare = await deps.sessionSpawnNewDirectoryApprovalPreflight!(args),
      sessionSpawnNew: async (...args) => stages.spawn = await deps.sessionSpawnNew!(...args),
    });
    const { input } = start;
    return await shutdownOperations.observeExecution({
      actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input, rpcContext: {}, actionContext: { ...request.context, ...start.context },
      response: 'admission',
      onOperation: operation => { shutdownOperationId = operation.operationId; },
      execute: async operation => stages.execution = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, input, {
        ...request.context, ...start.context, actionRequestId: creationKey,
        signal: operation.signal, operationAcceptance: operation.operationAcceptance,
        ...(committedStop ? { operationProgress: operation.operationProgress, operationReview: operation.operationReview,
          operationOwnerUpdate: operation.operationOwnerUpdate, operationCancellation: operation.operationCancellation } : {}),
      }),
    });
  };
  const makeRemoteStartup = () => createWorkflowRemoteSessionStartup({
    cancel: async () => { throw new Error('startup cancellation was unexpected'); },
    accountId: requester,
    dispatch: async request => {
      const row = kit.rows().find(({ index }) => index.id === request.invocationId)?.index;
      expect(row).toBeDefined();
      const requestId = request.input.creationKey;
      startKeys.push(requestId);
      const target = startKeys.length > 1 ? freePeer ?? receiver : receiver;
      expect(request.input).toMatchObject({
        directory: copyProjectFiles ? { kind: 'managed' } : { kind: 'path', path: directory },
        executionTarget: { serverId: 'stable-home', machineId: target },
      });
      expect(openRowProgress(kit, row!, runCrypto).workspace).toMatchObject({
        descriptor: { machineId: target, directory }, sessionCreationKey: requestId, poolWorkerStart,
      });
      if (startupFault && startKeys.length === 1) {
        if (startupFault === 'Home offline') throw projectRequesterHomeReadFailure(
          Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        );
        if (startupFault === 'worker offline' || startupFault === 'reply lost before discovery') {
          const envelope = { v: 1 as const, requestId, input: projectNativeJsonValueForTransport(request.input) };
          return await deliverExternalActionRequest({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            serverHttpBaseUrl: 'http://fixture-home.test', body: envelope, envelope, headers: {},
            isCurrent: async () => true, signal: request.context.signal });
        }
      }
      const operationId = randomUUID();
      const refusedForShutdown = workerShuttingDown && startKeys.length === 1;
      const first = !startupFault && !refusals.has(requestId);
      if (homeAlreadyHasRoom) {
        attemptTimes.push(performance.now());
        if (attemptTimes.length > 3) throw new Error('receiver retried without room');
      }
      const refused = first || refusedForShutdown || homeAlreadyHasRoom && attemptTimes.length < 3;
      if (copyProjectFiles && (!refused || refusedForShutdown)) {
        if (!refused) expect(row?.lifecycle).toBe('waiting_for_capacity');
        const scope = readSessionStartCopySourceV1(request.input, requestId);
        if (!scope) throw new Error('Expected the retried start to request the Project copy');
        expect(admitCopy?.({ accountId: requester, runId, invocationId: request.invocationId, requestId, scope })).toBeDefined();
      }
      if (refusedForShutdown && exerciseReceiver) return await observeNativeStartup(request);
      const id = refused ? undefined : await remote(request);
      if (id && lostReply) return { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' };
      const shutdownRefusal = async () => {
        const drain = createDaemonAdmissionDrain();
        drain.beginShutdown();
        const code = await waitForSessionSpawnAdmission(drain, request.context.signal);
        if (!code) throw new Error('Expected the receiver admission owner to refuse startup');
        return projectSessionSpawnFailure(shutdownOutcomeUnproven
          ? projectDaemonSpawnUnavailable(code, SESSION_PREPARATION_FAILURE_PREVIEWS[code])
          : projectSessionSpawnAdmissionRefusal(code));
      };
      const result: SessionSpawnNewActionResultV1 = id
        ? { type: 'success', disposition: 'created', sessionId: id, executionTarget: request.input.executionTarget,
          organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } }
        : refusedForShutdown ? await shutdownRefusal()
          : { type: 'error', code: 'waiting_for_capacity', retryable: true, effectAttempted: false, details: capacityWait };
      refusals.set(requestId, ActionOperationSnapshotV1Schema.parse({
        version: 1, title: 'Start Session', operationId, revision: 2, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        state: id ? 'succeeded' : 'failed', scope: { accountId: requester, machineId: target }, requestId,
        createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported', result,
        ...(result.type === 'error' ? { error: projectSessionSpawnNewRefusalFailureV1(result) } : {}),
      }));
      return { ok: true, result: { status: 'accepted', machineId: target, operationId } };
    },
    observe: async ({ operationId }, mode, signal) => {
      if (operationId === shutdownOperationId) {
        if (!receiverAvailable) return { kind: 'not_found' };
        const observation = shutdownOperations.handlers.getV2({ operationId,
          ...(mode !== 'get' ? { waitForTerminal: true } : {}),
        }, { signal });
        return await Promise.race([observation, receiverDisconnected.promise]);
      }
      const operation = [...refusals.values()].find(record => record.operationId === operationId);
      if (!operation) throw new Error('unknown_fixture_operation');
      return { kind: 'found', operation: mode === 'get'
        ? ActionOperationSnapshotV1Schema.parse({ ...operation, state: 'running', settledAt: undefined, result: undefined, error: undefined })
        : operation };
    },
    discover: async request => await findCommittedWorkflowStartupSession({
      ...request, credentials, serverId: 'server-1', serverIdentityId: 'stable-home',
    }),
  });
  const remoteWithNativeReceipt = (): ReturnType<typeof makeRemoteStartup> => {
    const startup = makeRemoteStartup();
    return request => startup({ ...request, onObservation: async operation => {
      await request.onObservation?.(operation);
      if (operation.operationId === shutdownOperationId && operation.state === 'failed') {
        shutdownSnapshot = operation;
        if (retainBeforeRecovery) {
          retainBeforeRecovery = false;
          throw new WorkflowRuntimeInterruption();
        }
      }
    } });
  };
  let failedPreparation = false;
  const prepareTarget = createPrepareSessionSpawnTarget({ credentials }, async () => {
    if (startupFault === 'target preparation offline' && !failedPreparation) {
      failedPreparation = true;
      throw createRpcCallError({ error: 'target_unavailable', errorCode: 'target_unavailable', effectAttempted: false,
        machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
    }
    return { ok: true, directory, directoryKind: 'path', directoryCreationRequired: false, checkout: null };
  });
  const sessionInput = sessionInputBoundary();
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const start = () => {
    const controller = new AbortController();
    const coordinate = workflowDaemonProcess({ storage: kit, directory, accountId: requester, credentials, encryption,
      sessionInput, remoteSessionStartup: receiverRefuses || startupFault ? remoteWithNativeReceipt() : remote,
      ...(localReceiver ? { sessionStartup: local } : {}), prepareFreshSessionTarget: prepareTarget });
    const settled = coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: encryption.witness, acceptedEnvelope, signal: controller.signal,
      registerRunRevisionSubmission: submit => { submitRevision = submit; },
      registerSessionCopySource: admit => { admitCopy = admit; },
    }).then(value => ({ value }), error => ({ error }));
    return { controller, settled };
  };
  const leaves = () => kit.rows().map(({ index }) => ({ index, progress: openRowProgress(kit, index, runCrypto) }))
    .filter(({ progress }) => progress.invocationPath.blockId === 'launch');
  let active = start();
  const recover = async () => {
    const observe = createWorkflowInvocationRecoveryObserver({ credentials, machineId,
      actionExecutor: { execute: async () => { throw new Error('unexpected_native_action'); } },
      nativeActionOperations: {
        findStartup: async () => ({ kind: 'absent' }),
        findSession: async () => null,
        get: async () => { throw new Error('unexpected_native_operation'); },
        wait: async () => { throw new Error('unexpected_native_wait'); },
        cancel: async () => { throw new Error('unexpected_native_cancel'); },
      } });
    await createWorkflowRunRecoveryReader({ accountId: requester, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] } : kit.execute(operation, options) },
      resolveAccountEncryption: async () => encryption,
      reconcileInvocation: observe })('reconnect');
  };
  const cancel = async () => {
    await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    active.controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    releaseLostStartupReply.resolve();
    await expect(active.settled).resolves.toMatchObject({ value: { state: 'cancelled' } });
    expect(kit.run()).toMatchObject({ state: 'cancelled' });
    if (startupFault !== 'reply lost before discovery') expect(observers.at(-1)?.aborted).toBe(true);
    expect(dispatches.size).toBe(0);
  };
  try {
    if (homeAlreadyHasRoom) {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'succeeded' } });
      expect(attemptTimes).toHaveLength(3);
      // A warm Home has returned immediately twice. The second rejection must
      // still yield a Home retry interval before another receiver start.
      expect(attemptTimes[2]! - attemptTimes[1]!).toBeGreaterThan(250);
      expect(dispatches.size).toBe(1);
      expect(new Set(startKeys).size).toBe(1);
      return;
    }
    if (refusal) {
      const terminal = await active.settled;
      expect(leaves()[0]?.progress.reason).toMatchObject({ code: refusal.code });
      expect(terminal).toMatchObject({ value: { state: receiverRefuses ? 'failed' : 'interrupted' } });
      expect(observers).toHaveLength(1);
      expect(batches).toHaveLength(1);
      expect(startKeys).toHaveLength(receiverRefuses ? 1 : 0);
      expect(dispatches.size).toBe(0);
      return;
    }
    await Promise.race([
      vi.waitFor(() => {
        expect(observers).toHaveLength(cutWait ? 3 : chosenWaitCut || homeShutdown ? 2 : 1);
        expect(leaves().filter(({ index }) => index.lifecycle === 'waiting_for_capacity')).toHaveLength(editWaiting ? 1 : count);
      }, { timeout: 6000 }),
      active.settled.then(outcome => {
        throw new Error(`Workflow settled before the capacity wait: ${JSON.stringify({
          outcome, reasons: leaves().map(({ progress }) => progress.reason),
        })}`);
      }),
    ]);
    expect(leaves().every(({ progress }) => progress.poolCapacityWait?.poolId === poolId)).toBe(true);
    expect(batches.map(keys => keys.length)).toEqual([editWaiting ? 1 : count]);
    if (chosenWaitCut || homeShutdown) expect(startKeys).toHaveLength(receiverRefuses ? 1 : 0);
    if (poolEmptied) {
      roomAvailable.resolve();
      await vi.waitFor(() => {
        expect(leaves()[0]?.progress.reason).toMatchObject({ code: 'no_available_machine' });
      });
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'interrupted' } });
      expect(batches).toHaveLength(2);
      expect(dispatches.size).toBe(0);
      return;
    }
    expect(dispatches.size).toBe(0);
    if (stop && !startupFault) {
      await cancel();
      if (!receiverRefuses) {
        expect(startKeys).toEqual([]);
        await recover();
        expect(leaves().map(({ index }) => index.lifecycle)).toEqual(Array(count).fill('cancelled'));
      }
      roomAvailable.resolve();
      expect(batches).toHaveLength(1);
      return;
    }
    if (editWaiting) {
      expect(submitRevision).toBeDefined();
      const requestId = 'edit-awaiting-room';
      const id = workflowRunRevisionRecordIdV1(runId, requester, requestId);
      const edited = { ...launch, document: { ...launch.document, text: 'edited-settings' } };
      const loop = definition.blocks[0]!;
      if (loop.kind !== 'loop') throw new Error('missing_fixture_loop');
      const revised = { ...definition, blocks: [{ ...loop, body: [edited] }] };
      const settings = readWorkflowRunStepSettingsV1(edited, launch);
      if (!settings) throw new Error('missing_fixture_edit');
      await expect(submitRevision!({ runId, editedAtMs: 42, editorAccountId: requester, requestId, revisionRecord: {
        id, revision: 1, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'run_revision', accountId: requester, runId, recordId: id, revision: 1 },
          revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
            settings: [settings], materializedLeaves: [] },
        })),
      } })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    }
    if (restart) {
      const firstWaits = leaves().map(({ index, progress }) => ({ id: index.id, wait: progress.poolCapacityWait }));
      active.controller.abort(new WorkflowRuntimeInterruption());
      await active.settled;
      expect(observers[0]?.aborted).toBe(true);
      active = start();
      await Promise.race([
        vi.waitFor(() => expect(observers).toHaveLength(2)),
        active.settled.then(outcome => { throw new Error(`Reclaimed Workflow settled before room: ${JSON.stringify(outcome)}`); }),
      ]);
      expect(batches).toHaveLength(1);
      if (starter) {
        expect(leaves().map(({ index, progress }) => ({ id: index.id, wait: progress.poolCapacityWait }))).toEqual(firstWaits);
        expect(dispatches.size).toBe(0);
        expect(startKeys).toEqual([]);
      }
    }
    room = true;
    workerFull = false;
    roomAvailable.resolve();
    if (committedStop) {
      await Promise.race([opening.promise, active.settled.then(outcome => {
        throw new Error(`Run settled before the receiver awaited native open: ${JSON.stringify({ outcome, stages, receivingError })}`);
      })]);
      expect(freshSessionRecords.get(committedSessionId)?.id).toBe(committedSessionId);
      expect(shutdownOperationId).toBeDefined();
      const requestHostStop = async (stopSessions: boolean) => {
        const stop = createStopSession({ trackedSessionsByKey: openingSessions,
          waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must observe its Session end'); },
          readHostAttachmentInfo: async () => null, readTerminalAttachmentInfo: async () => null });
        const app = createDaemonControlApp({
          getChildren: () => [...openingSessions.values()], machineId: receiver,
          admissionDrain: receiverDrain, controlToken: 'receiver-control',
          onHappySessionWebhook: async () => { throw new Error('Unexpected webhook during Stop'); },
          spawnSession: async () => { throw new Error('Unexpected spawn during Stop'); },
          stopSession: (id, stopIntent, _signal, options) => stop(id, { ...options, stopIntent }),
          requestShutdown: () => {},
        });
        try {
          const response = await app.inject({ method: 'POST', url: '/stop',
            headers: { 'x-happier-daemon-token': 'receiver-control' }, payload: { stopSessions } });
          expect(response.statusCode).toBe(200);
          expect(response.json()).toMatchObject({ status: 'stopping' });
        } finally { await app.close(); }
      };
      if (committedStop === 'restart with surviving runner') {
        await requestHostStop(false);
        expect(openingSessions.get(trackedOpening.trackingKey)).toBe(trackedOpening);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(shutdownOperations.store.get({ accountId: requester, machineId: receiver }, shutdownOperationId!))
          .toMatchObject({ state: 'running' });
        trackedOpening.agentRuntimeDaemonServiceSessionOpenAttestation = {
          request: { kind: 'create', sessionId: committedSessionId, cwd: directory }, providerSessionId: 'resumed-native-session',
        };
        const beforeOpen = freshSessionRecords.get(committedSessionId)!;
        freshSessionRecords.set(committedSessionId, { ...beforeOpen, active: true,
          metadata: JSON.stringify({ ...JSON.parse(beforeOpen.metadata), machineId: receiver, claudeSessionId: 'resumed-native-session',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
        receiverAvailable = false;
        receiverDisconnected.resolve({ kind: 'not_found' });
        sessionChanges.notifyChanged();
        await expect(active.settled).resolves.toMatchObject({ value: { state: 'succeeded' } });
        expect(sessionInput.enqueue).toHaveBeenCalledOnce();
        expect(sessionInput.enqueue.mock.calls[0]?.[0]).toMatchObject({ sessionId: committedSessionId });
        expect(startKeys).toHaveLength(1);
        expect(dispatches.size).toBe(0);
        expect(stopOpening).not.toHaveBeenCalled();
        return;
      }
      if (committedStop === 'daemon') {
        const ending = Promise.withResolvers<void>();
        const exited = Promise.withResolvers<void>();
        trackedOpening.hostedSession = hostedSessionFixture({
          hasReportedCommandEnd: () => !openingSessions.has(trackedOpening.trackingKey),
          observed: exited.promise,
          end: async options => {
            expect(options).toMatchObject({ hostStopping: true });
            ending.resolve();
            await exited.promise;
            return { status: 'termination_requested' };
          },
        });
        const shutdown = requestHostStop(true);
        await Promise.race([ending.promise, shutdown]);
        expect(shutdownOperations.store.get({ accountId: requester, machineId: receiver }, shutdownOperationId!))
          .toMatchObject({ state: 'running' });
        openingSessions.delete(trackedOpening.trackingKey);
        sessionChanges.notifyChanged();
        exited.resolve();
        await shutdown;
      } else {
        shutdownOperations.runner.cancel({ accountId: requester, machineId: receiver }, shutdownOperationId!);
      }
      const terminal = await active.settled;
      expect(leaves()[0]?.progress.reason).toMatchObject({
        code: committedStop === 'daemon' ? WORKFLOW_STEP_STOPPED_WITH_DAEMON : 'cancelled',
      });
      if (committedStop === 'daemon') {
        expect(terminal).toMatchObject({ value: { state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON } });
        expect(stopOpening).not.toHaveBeenCalled();
        const leaf = leaves()[0]!;
        expect(leaf.progress.execution).toMatchObject({ output: { operation: { state: 'failed',
          result: { type: 'error', sessionId: committedSessionId, launchError: { code: 'daemon_shutting_down' } },
        } } });
        const owner = createWorkflowRunActionOwner({
          resolveAccountId: async () => requester, storage: kit, definitions: unexpectedWorkflowDefinitions(),
          resolveEncryption: async () => encryption,
          observeRecovery: ({ index, progress }) => observeWorkflowInvocationRecoveryEvidence({
            runId, invocationRecordId: index.id, machineId, credentials, progress,
            getRun: async () => { throw new Error('No execution Run was created'); },
            getOperation: async () => ({ kind: 'not_found' }),
          }),
        });
        const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: leaf.index.id },
          context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' },
        }));
        expect(detail.invocation.recoveryAvailability).toMatchObject({
          reattach: { kind: 'unavailable' }, retry: { kind: 'available' },
          continueSameConversation: { kind: 'unavailable' }, continueFreshAgent: { kind: 'available' },
        });
      } else {
        expect(stopOpening).toHaveBeenCalledOnce();
      }
      expect(leaves()[0]?.progress.workspace?.descriptor?.machineId).toBe(receiver);
      expect(startKeys).toHaveLength(1);
      expect(dispatches.size).toBe(0);
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
      return;
    }
    if (startupFault === 'reply lost before discovery') {
      if (stop) {
        await vi.waitFor(() => expect(deliveryAttempts).toBe(1));
        expect(leaves()[0]?.progress.workspace?.sessionCreationKey).toBe(startKeys[0]);
        await cancel();
        await recover();
      } else {
        await expect(active.settled).resolves.toMatchObject({ value: { state: 'outcome_uncertain' } });
      }
      expect(leaves()[0]?.index.lifecycle).toBe('outcome_uncertain');
      expect(observers).toHaveLength(1);
      expect(startKeys).toHaveLength(1);
      expect(deliveryAttempts).toBe(1);
      expect(dispatches.size).toBe(0);
      return;
    }
    if (copyProjectFiles && workerShuttingDown) {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'failed' } });
      expect(leaves()[0]?.progress).toMatchObject({
        reason: { code: 'daemon_shutting_down' },
        workspace: { descriptor: { machineId: receiver } },
      });
      expect(startKeys).toHaveLength(1);
      expect(dispatches.size).toBe(0);
      return;
    }
    if (recoverShutdown) {
      await expect(active.settled).resolves.toMatchObject({ error: expect.any(WorkflowRuntimeInterruption) });
      expect(dispatches.size).toBe(0);
      expect(startKeys).toHaveLength(1);
      expect(leaves()[0]?.progress.execution).toMatchObject({
        kind: 'action', output: { operation: { operationId: shutdownOperationId, state: 'failed' } },
      });
      receiverAvailable = false;
      active = start();
    }
    if (shutdownOutcomeUnproven) {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'failed' } });
      expect(leaves()[0]?.progress.reason).toMatchObject({ code: 'daemon_shutting_down' });
      expect(observers).toHaveLength(1);
      expect(startKeys).toHaveLength(1);
      expect(dispatches.size).toBe(0);
      return;
    }
    if (startupFault && startupFault !== 'Home offline' && !receiverAlreadyBack && !freePeer) {
      await Promise.race([
        vi.waitFor(() => {
          expect(observers).toHaveLength(loseReceiverWaitReply ? 3 : 2);
          expect(leaves()[0]?.index.lifecycle).toBe('waiting_for_capacity');
        }, { timeout: 6000 }),
        active.settled.then(outcome => {
          throw new Error(`Workflow settled before the receiver recovered: ${JSON.stringify({
            outcome, reason: leaves()[0]?.progress.reason,
          })}`);
        }),
      ]);
      expect(dispatches.size).toBe(0);
      expect(startKeys).toHaveLength(startupFault === 'target preparation offline' ? 0 : 1);
      if (workerShuttingDown) {
        expect(leaves()[0]?.progress).toMatchObject({
          poolCapacityWait: capacityWait,
        });
        expect(leaves()[0]?.progress.workspace?.descriptor).toBeUndefined();
      }
      if (stop) {
        await cancel();
        receiverRecovered.resolve();
        expect(startKeys).toHaveLength(1);
        expect(deliveryAttempts).toBe(workerShuttingDown ? 0 : 1);
        return;
      }
      receiverRecovered.resolve();
    }
    const terminal = await active.settled;
    if (exerciseReceiver) {
      expect(refusalReply, JSON.stringify({ shutdownSnapshot, receivingError, stages, terminal })).toMatchObject({
        type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
        errorDetail: { kind: 'launch_error', code: 'daemon_shutting_down' }, effectAttempted: false,
      });
      expect(shutdownSnapshot).toMatchObject({
        state: 'failed', scope: { accountId: requester, machineId: receiver }, requestId: startKeys[0],
        result: { type: 'error', code: 'spawn_failed', launchError: { code: 'daemon_shutting_down' }, effectAttempted: false },
      });
    }
    expect(terminal).toMatchObject({ value: { state: 'succeeded' } });
    if (receiverAlreadyBack) expect(observers).toHaveLength(2);
    if (freePeer) {
      expect(observers).toHaveLength(1);
      expect(leaves()[0]?.progress.workspace?.descriptor?.machineId).toBe(freePeer);
    }
    if (startupFault) {
      const key = readWorkflowStepSessionCreationKey(runId, leaves()[0]!.index.id);
      expect(startKeys).toEqual(startupFault === 'target preparation offline' ? [key] : [key, key]);
      expect(deliveryAttempts).toBe(startupFault === 'worker offline' ? 1 : 0);
    }
    const replaced = startupFault !== undefined && startupFault !== 'Home offline';
    expect(batches.map(keys => keys.length)).toEqual(freePeer || startupFault === 'target preparation offline' ? [count, count, count] : replaced ? [count, count, count, count]
      : editWaiting ? [1, 1, 1] : receiverRefuses || localRefusal ? [count] : [count, count]);
    expect(dispatches.size).toBe(count);
    if (starter) expect(startKeys).toHaveLength(1);
    if (receiverRefuses || localRefusal) expect(startKeys.toSorted()).toEqual(leaves().flatMap(({ index }) => {
      const key = `workflow:${runId}:${index.id}`;
      return [key, key];
    }).sort());
    if (editWaiting) expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['old-settings', 'edited-settings']);
    expect(leaves()).toHaveLength(count);
    for (const { index, progress } of leaves()) {
      expect(index.lifecycle).toBe('completed');
      expect(progress.poolCapacityWait).toBeUndefined();
      expect(progress.execution).toMatchObject({ sessionId: dispatches.get(index.id) });
    }
  } finally {
    active.controller.abort(new WorkflowRuntimeInterruption());
    releaseLostStartupReply.resolve();
    await active.settled;
  }
});

it.each(['agent', 'api'] as const)('constrains fresh Session placement to Machines admitted for the %s requester', async principal => {
  const lead = 'shared-lead';
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'pool', lead, leadOwner: accountId, principal });
  const allowedMachineIds = principal === 'agent' ? [lead, 'agent-approved-alternate'] : [lead];
  expect(started.poolRequests).toEqual([expect.objectContaining({
    poolId: started.poolId, ...(principal === 'api' ? { operation: 'select' } : { purpose: 'workflow' }),
  })]);
  expect(started.poolRequests[0]).toHaveProperty('allowedMachineIds', expect.arrayContaining(allowedMachineIds));
  expect(started.poolRequests[0]).toHaveProperty('allowedMachineIds.length', allowedMachineIds.length);
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.destinationReads).not.toContain(started.receiver);
  expect(started.prepareTarget).not.toHaveBeenCalled();
  expect(started.remote).not.toHaveBeenCalled();
  expect(started.local).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: lead }));
});

it.each(['fresh', 'retained', 'rejoined', 'lost-claim', 'lost-correspondence-reply', 'terminal-write-lost', 'terminal-expired', 'parent-write-lost', 'miswired', 'requester-home', 'requester-home-reconstructed', 'permanent-refusal', 'missing-requester-profile',
  ...(process.platform === 'win32' ? [] : ['ssh-missing-curl', 'ssh-missing-curl-recovered', 'ssh-wrong-location'] as const),
] as const)('settles a proven cold startup failure through its original operation (%s)', async mode => {
  const ssh = mode === 'ssh-missing-curl' || mode === 'ssh-missing-curl-recovered' || mode === 'ssh-wrong-location';
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414143';
  const transientHome = mode === 'requester-home' || mode === 'requester-home-reconstructed';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    agentTarget: ssh ? { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } : agentTarget,
    connectedServices: null },
    blocks: transientHome ? [step('launch')] : [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  let nextOperation = 0;
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => ++nextOperation === 1 ? 'failed-start' : 'replacement-start' });
  const refusalMessage = ssh
    ? `This Agent CLI cannot run in a linux-x64 target: ${mode === 'ssh-wrong-location'
      ? 'its install recipe did not install the CLI where the Agent declares it'
      : 'its install recipe needs a command the target does not have'}`
    : mode === 'missing-requester-profile'
    ? 'Select a Connected Account profile in your own Account, then edit the Workflow to use it and start a new Run.'
    : mode === 'permanent-refusal'
    ? 'Connected services resolution failed: ConnectedServiceSpawnNoEligibleMemberError(no_eligible_member): Connected-service account group has no eligible member'
    : 'Request failed with status code 409';
  const refuse = () => { throw Object.assign(new Error(refusalMessage), {
    code: 'ERR_BAD_REQUEST', response: { status: 409, data: { error: 'currentness_conflict' } },
  }); };
  const creationKey = `workflow:${runId}:`;
  let rejoined = false;
  let expired = false;
  let launches = 0;
  let recoveryRequested = false;
  let successfulStarts = 0;
  const typedRefusal = transientHome || mode === 'permanent-refusal' || mode === 'missing-requester-profile' || ssh;
  const expectedCode = ssh ? 'agent_cli_target_unavailable' : transientHome ? 'project_requester_home_unavailable'
    : mode === 'missing-requester-profile' ? 'connected_service_auth_group_authority_active_profile_missing'
    : mode === 'permanent-refusal' ? 'SPAWN_VALIDATION_FAILED' : 'ERR_BAD_REQUEST';
  const expectedState = transientHome ? 'interrupted' : 'failed';
  // Native launch is the substituted boundary; the operation producer, strict
  // operation reader, Session adapter and parent coordinator remain real.
  const handler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Failed pre-launch startup has no runner to retire'); },
    spawnSession: async options => {
    launches++;
    if (recoveryRequested) {
      successfulStarts++;
      if (!options.sessionCreationTag) throw new Error('missing_replacement_birth_identity');
      freshSessionCreationTags.set(options.sessionCreationTag, sessionId);
      freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', machineId,
        metadata: JSON.stringify(buildCommittedLaunchMetadata({ options, directory, accountSettings: {} })) }));
      return { type: 'success', sessionId, sessionCreationOutcome: { disposition: 'created',
        organizationPlacement: { folderId: null, tagIds: [] } } };
    }
    if (ssh) {
      try {
        await deliverMuseToSshGuest(mode === 'ssh-wrong-location' ? 'wrong-location' : 'missing');
      } catch (error) {
        const refusal = projectSessionTargetLaunchFailure(error);
        expect(refusal).toMatchObject({ errorDetail: { kind: 'launch_error', code: expectedCode, message: refusalMessage,
          failureCause: { actionCause: { phase: 'session.target.prepare', errorCode: expectedCode } } } });
        return refusal;
      }
      throw new Error('The guest recipe unexpectedly installed Muse');
    }
    // Both the observed loaded producer and the current producer carry the
    // same typed Home refusal, despite their different generic outer codes.
    if (typedRefusal) return { type: 'error', errorCode: mode === 'requester-home' || !transientHome
      ? 'SPAWN_VALIDATION_FAILED' : 'DAEMON_RPC_UNAVAILABLE',
      errorMessage: refusalMessage, ...(transientHome ? { errorDetail: { kind: 'requester_home_unavailable' } }
        : mode === 'missing-requester-profile' ? { errorDetail: { kind: 'launch_error', code: expectedCode, message: refusalMessage } } : {}) };
    return refuse();
  } }, awaitAgentSessionOpen: async () => {
    if (!recoveryRequested) throw new Error('No child was created');
    return { status: 'opened', request: { kind: 'create', sessionId, cwd: directory } };
  } });
  const sessionStartup: WorkflowSessionStartup = async input => {
    const host = {
      serverId: 'server-1', machineId, observeExecution: async request => {
        expect(request.actionRequestId?.startsWith(creationKey)).toBe(true);
        if (mode === 'rejoined' && !rejoined) {
          rejoined = true;
          await operations.observeExecution({ ...request, execute: async () => refuse() }).catch(() => undefined);
        }
        return operations.observeExecution(request);
      }, rpcContext: {},
      transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
        resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
      observeOperation: async (target, options) => expired ? { kind: 'not_found' } : operations.handlers.getV2({
        operationId: mode === 'miswired' ? 'foreign-operation' : target.operationId,
        ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      }, options.signal ? { signal: options.signal } : undefined),
      cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
    } satisfies Parameters<typeof runObservedWorkflowSessionStartup>[1];
    if (mode === 'retained') {
      await expect(runObservedWorkflowSessionStartup({ ...input, onObservation: undefined }, host))
        .rejects.toMatchObject({ code: expectedCode });
      return runObservedWorkflowSessionStartup({ ...input,
        retainedOperation: { key: 'startup', serverId: 'server-1', machineId, operationId: 'failed-start' },
      }, host);
    }
    return runObservedWorkflowSessionStartup(input, host);
  };
  const sessionInput = sessionInputBoundary();
  const interrupted = new AbortController();
  let rejectCorrespondence = mode === 'lost-claim' || mode === 'lost-correspondence-reply';
  let rejectTerminalWrite = mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'ssh-missing-curl-recovered';
  let rejectParentSettlement = mode === 'parent-write-lost' || mode === 'requester-home-reconstructed';
  const coordinate = workflowDaemonProcess({ storage: { ...kit, execute: async (operation, options) => {
    if (rejectParentSettlement && operation.operation === 'transition' && operation.state === expectedState) {
      rejectParentSettlement = false;
      throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    }
    if (rejectTerminalWrite && operation.operation === 'invocations.fact' && operation.lifecycle === 'failed'
      && operation.invocationId === rowFor(kit, 'launch')?.id) {
      rejectTerminalWrite = false;
      throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    }
    if (rejectCorrespondence && operation.operation === 'invocations.fact' && operation.lifecycle === 'running'
      && operation.invocationId === rowFor(kit, 'launch')?.id) {
      rejectCorrespondence = false;
      if (mode === 'lost-correspondence-reply') await kit.execute(operation, options);
      interrupted.abort(new WorkflowRuntimeInterruption());
      return refuse();
    }
    return kit.execute(operation, options);
  } }, sessionInput, directory, sessionStartup });
  if (mode === 'parent-write-lost' || mode === 'requester-home-reconstructed') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope })).rejects.toThrow('storage_unavailable');
    expect(rowFor(kit, 'launch')?.lifecycle).toBe('failed');
    expect(kit.run().workflowCustodyState).toBe('pending');
  }
  if (mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'ssh-missing-curl-recovered') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope })).rejects.toThrow('storage_unavailable');
    expect(rowFor(kit, 'launch')?.lifecycle).toBe('running');
    expired = mode === 'terminal-expired';
  }
  if (mode === 'lost-claim' || mode === 'lost-correspondence-reply') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope, signal: interrupted.signal })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(rowFor(kit, 'launch')?.lifecycle).toBe(mode === 'lost-claim' ? 'admitting' : 'running');
    const execution = openRowProgress(kit, rowFor(kit, 'launch')!).execution;
    if (mode === 'lost-claim') expect(execution).toBeUndefined();
    else expect(execution).toMatchObject({ kind: 'action', actionId: 'session.spawn_new', output: { operation: { state: 'running' } } });
    expect(await operations.handlers.getV2({ operationId: 'failed-start', waitForTerminal: true })).toMatchObject({ kind: 'found', operation: {
      state: 'failed', error: { errorCode: 'ERR_BAD_REQUEST', error: refusalMessage },
    } });
  }
  const coordinating = coordinate({
    runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope });
  if (mode === 'miswired') await expect(coordinating).rejects.toThrow('workflow_invocation_fact_conflict');
  else {
    await expect(coordinating).resolves.toMatchObject({ state: expectedState, reason: expectedCode });
    expect(kit.run()).toMatchObject({ state: expectedState, workflowCustodyState: transientHome ? 'pending' : 'settled' });
    const leaf = rowFor(kit, 'launch')!;
    expect(leaf.lifecycle).toBe('failed');
    const progress = openRowProgress(kit, leaf);
    expect(progress).toMatchObject({ reason: { code: expectedCode }, execution: {
      kind: 'action', actionId: 'session.spawn_new', awaitedOperations: [{ operationId: 'failed-start', machineId }],
      output: { operation: { state: 'failed', ...(mode === 'missing-requester-profile' || transientHome || ssh
        ? { error: { errorCode: 'spawn_failed' }, result: { type: 'error', code: 'spawn_failed',
          launchError: { code: expectedCode } } }
        : { error: { errorCode: expectedCode } }) } },
    } });
    if (ssh) {
      expect(operations.store.get(scope, 'failed-start')).toMatchObject({
        result: { launchError: { code: expectedCode, message: refusalMessage } },
      });
      expect(progress.reason).toMatchObject({ code: expectedCode, message: refusalMessage,
        failureCause: { phase: 'session.target.prepare', errorCode: expectedCode } });
    }
    if (typedRefusal) {
      // A new process-local owner has no record of the retired operation. The
      // sealed original correspondence, not another native attempt, survives.
      const recoveryOperations = mode === 'requester-home-reconstructed'
        ? createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId }) : operations;
      const readEvidence = (currentProgress: typeof progress,
        getOperation: NonNullable<Parameters<typeof observeWorkflowInvocationRecoveryEvidence>[0]['getOperation']>
          = target => recoveryOperations.handlers.getV2({ operationId: target.operationId }),
      ) => observeWorkflowInvocationRecoveryEvidence({
        runId, credentials: { token: 'token', encryption: null }, machineId, progress: currentProgress,
        getOperation,
        getRun: async () => { throw new Error('startup_has_no_execution_run'); },
      });
      if (mode === 'requester-home-reconstructed') {
        await expect(recoveryOperations.handlers.getV2({ operationId: 'failed-start' })).resolves.toMatchObject({ kind: 'not_found' });
        const execution = progress.execution;
        if (execution?.kind !== 'action' || !isWorkflowJsonObject(execution.output)
          || !isWorkflowJsonObject(execution.output.operation)) throw new Error('missing_retained_startup');
        const unknown = { activity: 'unknown', canReattach: false, canContinueConversation: false };
        await expect(readEvidence({ ...progress, execution: { ...execution, output: { ...execution.output,
          operation: { ...execution.output.operation, requestId: 'foreign-startup' },
        } } })).resolves.toEqual(unknown);
        await expect(readEvidence(progress, async () => ({ kind: 'unavailable' }))).resolves.toEqual(unknown);
        await expect(readEvidence(progress, async () => { throw new Error('operation_transport_unavailable'); }))
          .resolves.toEqual(unknown);
        // A fresh live native observation always takes precedence over the
        // retained terminal projection, even when its revision has advanced.
        const { error: _terminalError, result: _terminalResult, settledAt: _settledAt, ...liveOperation } = execution.output.operation;
        await expect(readEvidence(progress, async () => ({ kind: 'found', operation: {
          ...liveOperation, state: 'running', revision: 99,
        } }))).resolves.toEqual({ activity: 'active', canReattach: true, canContinueConversation: false });
      }
      await expect(readEvidence(progress)).resolves.toEqual({ activity: 'not_active', canReattach: true,
        canContinueConversation: false });
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress: currentProgress }) => readEvidence(currentProgress) });
      const recoveryContext = { surface: 'cli' as const, authority: 'account_automation' as const,
        callerPermissionMode: 'safe-yolo' as const };
      const available = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: leaf.id }, context: recoveryContext }));
      expect(available).toMatchObject({ invocation: { recoveryAvailability: {
          retry: transientHome ? { kind: 'available' } : { kind: 'unavailable', reason: 'run_not_interrupted' },
          continueFreshAgent: transientHome ? { kind: 'available' } : { kind: 'unavailable', reason: 'run_not_interrupted' },
        } } });
      // The exact native observation remains usable after its process-local
      // operation is gone; reading recovery must never launch another child.
      const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        actionExecutor: { execute: async () => { throw new Error('must_not_replace_failed_startup'); } },
        nativeActionOperations: { get: async () => ({ kind: 'not_found' }),
          wait: async () => { throw new Error('terminal_startup_must_not_wait'); },
          cancel: async () => { throw new Error('terminal_startup_has_no_runner'); } } });
      await expect(observe({ progress, index: leaf, run: kit.run(), observationOnly: true,
        terminalParent: !transientHome, cancellationRequested: false }))
        .resolves.toMatchObject({ kind: 'failed', code: expectedCode, ...(ssh ? { message: refusalMessage,
          failureCause: { phase: 'session.target.prepare', errorCode: expectedCode } } : {}) });
      expect(launches).toBe(1);
      expect(successfulStarts).toBe(0);
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
      const revision = kit.run().revision;
      const retry = available.invocation.recoveryAvailability?.retry;
      if (!retry) throw new Error('missing_canonical_recovery_availability');
      const request = { runId, expectedRevision: revision, invocation: { recordId: leaf.id },
        causalInvocationIds: retry.kind === 'available' ? retry.causalInvocationIds : [leaf.id],
        conversation: 'fresh_agent' as const, input: { kind: 'original' as const } };
      if (transientHome) {
        const requested = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.retry', input: request, context: recoveryContext }));
        expect(requested).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1', lifecycle: 'pending' } });
        expect(launches).toBe(1);
        expect(kit.run().state).toBe('queued');
        recoveryRequested = true;
        // Retry releases the old claim. Re-enter through the worker's real
        // claim decoder/executor, with only Home persistence represented here.
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
          if (!url.endsWith('/v3/automations/runs/claim')) return writeSessionReadiness(url, body);
          expect(body).toMatchObject({ machineId, scope: 'workflow' });
          expect(kit.run().state).toBe('queued');
          await kit.execute({ operation: 'transition', runId, parentAttempt: 1,
            expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
          return { status: 200, data: AutomationV3WorkerClaimResponseSchema.parse({
            run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
              revision: kit.run().revision, recipeKind: 'workflow-v2', triggerRetired: false,
              origin: { kind: 'direct' }, triggerId: null,
              workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()! },
            automation: null, accountCurrentness: currentness,
          }) };
        });
        const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
        const claimed = await claimClient.claimRun({ machineId, scope: 'workflow', leaseDurationMs: 120_000 });
        if (!claimed.run || claimed.automation !== null || !claimed.accountCurrentness) throw new Error('Missing recovery claim');
        await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 60_000, leaseDurationMs: 120_000,
          coordinateWorkflowRun: coordinate });
        expect(kit.run().state).toBe('succeeded');
        expect(kit.rowById(leaf.id)?.index.lifecycle).toBe('superseded');
        const replacement = kit.rowById(requested.invocation.id)!;
        expect(replacement.index).toMatchObject({ attempt: '1', lifecycle: 'completed' });
        expect(openRowProgress(kit, replacement.index)).toMatchObject({ previousAttemptRecordId: leaf.id });
        expect(openRowProgress(kit, kit.rowById(leaf.id)!.index)).toMatchObject({ execution: {
          output: { operation: { operationId: 'failed-start', state: 'failed', error: { errorCode: 'spawn_failed' },
            result: { type: 'error', code: 'spawn_failed', launchError: { code: expectedCode } } } },
        } });
        expect(successfulStarts).toBe(1);
      } else {
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', input: request, context: recoveryContext }))
          .rejects.toMatchObject({ code: 'ineligible_state' });
        expect(kit.run().revision).toBe(revision);
        expect(kit.rowById(leaf.id)?.index.lifecycle).toBe('failed');
      }
    }
  }
  if (transientHome) expect(sessionInput.enqueue).toHaveBeenCalledOnce();
  else expect(sessionInput.enqueue).not.toHaveBeenCalled();
  expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
  expect(launches).toBe(transientHome ? 2
    : typedRefusal || mode === 'fresh' || mode === 'retained' || mode === 'lost-correspondence-reply' || mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'parent-write-lost' ? 1 : 0);
});

it('retains the original cold Session setup operation in durable Workflow progress until native open', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414142';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: [step('launch')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'original-start', supportsCoreCancellation: () => true });
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: 'setup-child',
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json' };
  let launches = 0;
  // The native process is the sole substituted boundary. Startup ownership,
  // Project review, native-open observation and durable Workflow storage are real.
  const handler = createMachineSessionSpawnRpcHandler({ handlers: { spawnSession: async options => {
    launches++;
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'setup-child');
    freshSessionRecords.set('setup-child', createSessionRecordFixture({ id: 'setup-child', encryptionMode: 'plain',
      metadata: JSON.stringify(buildCommittedLaunchMetadata({ options, directory, accountSettings: {} })) }));
    const operation = options.projectSetupOperation;
    if (!operation?.operationReview) throw new Error('missing_original_startup_operation');
    operation.operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'setup',
      serverId: 'server-1', machineId, workspaceRefId: 'workspace', cwd: directory } });
    const review = { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
      reviewedEffectDigest: 'setup', reviewedEffect: { commands: [] } };
    await operation.operationReview.waitForResume(review, {
      review: async decision => decision?.reviewedEffectDigest === 'setup' ? null : review,
    });
    tracked.agentRuntimeDaemonServiceSessionOpenAttestation = {
      request: { kind: 'create', sessionId: 'setup-child', cwd: directory }, providerSessionId: 'native',
    };
    authorizedConversations.set('setup-child', directory);
    return { type: 'success', sessionId: 'setup-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } };
  }, stopSession: async () => { throw new Error('Setup success must not retire its runner'); }
  }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [tracked], ...input }) });
  let notifyHeld!: () => void;
  const heldReady = new Promise<void>(resolve => { notifyHeld = resolve; });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup({ ...input,
    onObservation: async operation => {
      await input.onObservation?.(operation);
      if (operation.setupReview) notifyHeld();
    },
  }, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
    observeOperation: async (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const sessionInput = sessionInputBoundary({}, { sessionId: 'setup-child' });
  const controller = new AbortController();
  const coordination = workflowDaemonProcess({ storage: kit, sessionInput, directory, sessionStartup })({
    runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: controller.signal });
  const settled = coordination.catch(error => error);
  try {
    await Promise.race([heldReady, coordination.then(result => {
      throw new Error(`Workflow settled before setup hold: ${JSON.stringify(result)}`);
    })]);
    const held = rowFor(kit, 'launch')!;
    expect(held.lifecycle).toBe('needs_attention');
    const progress = openRowProgress(kit, held);
    expect(progress).toMatchObject({ reason: { code: 'project_setup_consent_required' }, execution: {
      kind: 'action', actionId: 'session.spawn_new', awaitedOperations: [{ operationId: 'original-start', machineId }],
    } });
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(operations.store.list(scope).items).toHaveLength(1);
    await operations.runner.decideSetupReview(scope, 'original-start', { serverId: 'server-1', machineId,
      workspaceId: 'workspace', rootPath: directory }, 'setup', { reviewedEffectDigest: 'setup', skipForInvocation: false });
    await expect(coordination).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'launch')).toMatchObject({ id: held.id, lifecycle: 'completed' });
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(1);
    expect(launches).toBe(1);
  } finally { controller.abort(new WorkflowRuntimeInterruption()); operations.runner.cancel(scope, 'original-start'); await settled; }
});

it.each(['unavailable', 'missing-inventory', 'valid'] as const)(
  'settles cold Workflow startup from native mode admission (%s)', async mode => {
  const [{ createNativeAgentRuntimeSessionPlanFixture, createExternalContributionFixtures, createLease,
    createSessionHostServiceOwners, createNativeSessionClientTestPort }, { buildPluginSessionBindingInput },
    { PluginError }, { createAgentSessionRunnerFactoryBinding }, { AgentRuntimeDaemonServiceRequestV1Schema },
    { recordTrackedRunnerAgentSessionOpenAttestation }] = await Promise.all([
    import('@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit'),
    import('@/plugins/runtime/runtimeCore/plugin/sessionLaunch'), import('@happier-dev/plugin-sdk'),
    import('@/plugins/runtime/runner/agentSessionRunnerFactoryBinding'),
    import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol'),
    import('@/daemon/agentRuntime/runnerAgentSessionOpenAttestation'),
  ]);
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414143';
  const credentials = { token: 'token', encryption: null };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: mode === 'valid' ? [step('launch')] : [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'native-mode-start', supportsCoreCancellation: () => true });
  const runner = { pid: 101, processStartTimeMs: 1000, processCommandHash: 'a'.repeat(64) };
  const binding = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.agent-plugin', pluginVersion: '1.0.0',
    agentId: 'acme-mode', localAgentId: 'acme-mode', sourceCustody: {
      kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
    locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js' });
  const tracked: TrackedSession = { ...runner, trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', happySessionId: 'native-mode-child',
    runnerAgentSourceCustodyV1: binding.sourceCustody,
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json' };
  const attestationPhases: string[] = [];
  const retiredSessions: string[] = [];
  const send = vi.fn(async () => ({ status: 'admitted' as const }));
  let finishOpen!: () => void;
  const nativeFinished = new Promise<void>(resolve => { finishOpen = resolve; });
  let openError: unknown;
  let startNative: (() => Promise<void>) | undefined;
  const transcripts: TranscriptMessageLookupResult[] = [];
  const admissions: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0][] = [];
  let openedRuntime: Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof createNativeAgentRuntimeSessionPlanFixture>>['config']['createSessionRuntime']>>> | undefined;
  const native = await createNativeAgentRuntimeSessionPlanFixture({ ...createExternalContributionFixtures('acme-mode'),
    lease: { ...createLease('acme-mode'), sourceCustody: binding.sourceCustody }, createSessionHostServiceOwners,
    sessionInput: buildPluginSessionBindingInput({ credentials, directory,
      backendTarget: { kind: 'backend', backendId: 'acme-mode' }, sessionModeId: mode === 'valid' ? 'build' : 'default' }),
    attestSessionOpen: async input => {
      // Exact private transport parser and daemon recorder; only the marker-file write is an OS boundary.
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: tracked.happySessionId },
        operation: { kind: 'session.open.attest', requestId: 'native-mode-open', phase: input.phase,
          request: input.request, providerSessionId: input.providerSessionId } });
      if (request.operation.kind !== 'session.open.attest') throw new Error('wrong_attestation_operation');
      attestationPhases.push(request.operation.phase);
      const recorded = await recordTrackedRunnerAgentSessionOpenAttestation({ tracked, retainedAgent: binding,
        runner: { ...runner, snapshotIdentity: 'fixture-runner' },
        ...request.operation, updateMarker: async () => true, onRecorded: () => sessionChanges.notifyChanged() });
      if (!recorded) throw new Error('native_mode_attestation_refused');
    },
    runtime: { sessions: { open: async (_request, context) => {
      if (mode !== 'missing-inventory') context.session.services.modes.bind({
        read: () => ({ modes: [{ id: 'build', name: 'Build' }], currentModeId: 'build' }),
        subscribe: () => ({ dispose() {} }) });
      if (mode !== 'valid') throw new PluginError({ code: 'native_agent_session_mode_unavailable', retryable: false });
      return { send, watch: () => ({ dispose() {} }), dispose() {} };
    } } },
  });
  let launches = 0;
  const handler = createMachineSessionSpawnRpcHandler({ handlers: { spawnSession: async options => {
    launches++;
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'native-mode-child');
    freshSessionRecords.set('native-mode-child', createSessionRecordFixture({ id: 'native-mode-child', encryptionMode: 'plain', active: true,
      machineId, metadata: JSON.stringify({ ...buildCommittedLaunchMetadata({ options, directory, accountSettings: {} }), machineId }) }));
    authorizedConversations.set('native-mode-child', directory);
    // Physical launch/webhook and Stop are OS boundaries. Native admission,
    // attestation and the original startup operation remain composed.
    // This port substitutes the runner's process/Session transport, as in the native owner fixture.
    startNative = async () => {
      await native.config.createSessionRuntime({ directory, metadata: {}, machineId,
        session: createNativeSessionClientTestPort('native-mode-child'), transcriptSession: {}, messageBuffer: {}, mcpServers: {},
        permissionHandler: {}, getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
      } as never).then(value => { openedRuntime = value; }, error => {
        openError = error;
      });
      finishOpen();
    };
    // The real runner constructs and attests its native runtime during startup,
    // before the original spawn operation admits the first Workflow input.
    void startNative();
    return { type: 'success', sessionId: 'native-mode-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  }, stopSession: async sessionId => {
    retiredSessions.push(sessionId);
    tracked.childProcess = Object.assign(new (await import('node:child_process')).ChildProcess(), { exitCode: 0 });
    return { status: 'stopped' };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [tracked], ...input }) });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup(input, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_refused_startup'); } }),
    observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const enqueue = vi.fn(async (raw: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0]) => {
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
    expect(request.sessionId).toBe('native-mode-child');
    if (!startNative) throw new Error('Native runner has not launched');
    admissions.push(raw);
    transcripts.push({ id: 'native-mode-input', seq: 1, localId: request.localId, sidechainId: null,
      createdAt: 1, updatedAt: 1, content: request.content });
    if (openError || !openedRuntime) throw new Error('Native startup has not admitted input');
    transcripts.push({ id: 'native-mode-reply', seq: 2, localId: null, sidechainId: null,
      createdAt: 2, updatedAt: 2, content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'launch completed' } } } });
    return { status: 'accepted' as const, localId: request.localId };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(url).pathname.endsWith('/reply')) return await readSessionReadiness(url);
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: transcripts[0] } };
    if (url.endsWith('/turns')) {
      await nativeFinished;
      return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId: 'native-mode-child', updatedAt: 2,
        turns: [{ turnId: 'native-mode-turn', status: openError ? 'failed' : 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
            endSeqInclusive: openError ? 1 : 2, finalAssistantMessageSeq: openError ? null : 2 } }] }) };
    }
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false,
      messages: transcripts.filter(row => row.seq > Number(new URL(url).searchParams.get('afterSeq') ?? 0)) satisfies TranscriptRow[] } };
    return await readSessionReadiness(url);
  });
  const controller = new AbortController();
  const coordinate = workflowDaemonProcess({ storage: kit, machineAdmissionTransport: enqueue, directory, sessionStartup });
  const coordinating = coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
    acceptedEnvelope, signal: controller.signal });
  const settled = coordinating.catch(error => error);
  try {
    await Promise.race([nativeFinished, coordinating.then(value => {
      throw new Error(`Workflow settled before native open finished: ${JSON.stringify(value)}`);
    })]);
    await vi.waitFor(() => expect(operations.store.get(scope, 'native-mode-start')?.state)
      .toBe(mode === 'valid' ? 'succeeded' : 'failed'));
    if (mode === 'valid') await expect(coordinating).resolves.toMatchObject({ state: 'succeeded' });
    else {
      expect(openError).toMatchObject({ code: 'native_agent_session_mode_unavailable' });
      expect(operations.store.get(scope, 'native-mode-start')).toMatchObject({ state: 'failed',
        error: { errorCode: 'native_agent_session_mode_unavailable' } });
      await expect(coordinating).resolves.toMatchObject({ state: 'failed', reason: 'native_agent_session_mode_unavailable' });
      expect(kit.run()).toMatchObject({ state: 'failed' });
      expect(rowFor(kit, 'launch')).toMatchObject({ lifecycle: 'failed' });
      expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
      expect(attestationPhases).toEqual(['prepare', 'refused']);
      expect(retiredSessions).toEqual(['native-mode-child']);
      expect(openRowProgress(kit, rowFor(kit, 'launch')!)).toMatchObject({
        execution: { kind: 'action', actionId: 'session.spawn_new',
          awaitedOperations: [{ operationId: 'native-mode-start', machineId }],
          output: { operation: { state: 'failed', error: { errorCode: 'native_agent_session_mode_unavailable' } } } },
        reason: { code: 'native_agent_session_mode_unavailable' },
      });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
        accountCurrentness: currentness, acceptedEnvelope })).resolves.toMatchObject({ state: 'failed' });
    }
    expect(launches).toBe(1);
    expect(admissions).toHaveLength(mode === 'valid' ? 1 : 0);
    expect(retiredSessions).toEqual(mode === 'valid' ? [] : ['native-mode-child']);
    expect(tracked.childProcess?.exitCode).toBe(mode === 'valid' ? undefined : 0);
    expect(send).not.toHaveBeenCalled();
  } finally {
    controller.abort(new WorkflowRuntimeInterruption());
    operations.runner.cancel(scope, 'native-mode-start');
    await settled;
    await openedRuntime?.operations.resetOrDisposeRuntime();
  }
});

describe('composed Workflow front door and claimed execution', () => {

  it.skipIf(process.platform === 'win32').each(['direct', 'nonce', 'foreign_nonce', 'hosted', 'hosted_incomplete', 'hosted_window_only', 'hosted_runner_alive', 'hosted_foreign_nonce', 'hosted_miswired', 'windows', 'windows_incomplete', 'windows_foreign_nonce', 'windows_miswired'] as const)('requires exact retired launch custody before failing an Agent leaf (%s)', async transport => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const runId = '71717171-7171-4171-8171-717171717171';
    const directory = await projectDirectory();
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const wrappers = new Map<SessionTrackingKey, TrackedSession>();
    const awaiters = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
    const resolvers = new Map<SessionTrackingKey, (result: SpawnSessionResult) => void>();
    const timeouts = new Map<SessionTrackingKey, NodeJS.Timeout>();
    const resources = new Map<SessionTrackingKey, () => void | Promise<void>>();
    const attaches = new Map<SessionTrackingKey, () => Promise<void>>();
    const onChildExited = createOnChildExited({ trackedSessionsByKey: wrappers,
      spawnResourceCleanupByKey: resources, sessionAttachCleanupByKey: attaches,
      getApiMachineForSessions: () => null, removeSessionMarkerFn: async () => {} });
    // Replace only OS launch. The real spawn, retirement, Session creator,
    // coordinator/fact writer, Stop Action and recovery reader stay composed.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: directory,
    });
    const wrapperPid = child.pid!;
    const runner = transport === 'hosted_runner_alive' ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: 'ignore', cwd: directory,
    }) : null;
    nativeLaunchBoundary.child = child;
    nativeLaunchBoundary.cancel = createExactWindowsProcessCancellation({ pid: wrapperPid,
      processStartTimeMs: 1, processCommandHash: hashProcessCommand('scratch-windows-runner'),
      readProcessIdentityByPidFn: async pid => isPidPresent(pid)
        ? { pid, processStartTimeMs: 1, command: 'scratch-windows-runner' } : null,
      isPidAliveFn: isPidPresent,
      terminateProcessTreeFn: async ({ pid }) => {
        if (transport === 'windows_incomplete') return;
        const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
        process.kill(-pid, 'SIGTERM');
        await exited;
      } });
    const entrypoint = join(directory, 'index.mjs');
    await writeFile(entrypoint, 'export {};\n');
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', entrypoint);
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_RUNTIME', 'node');
    vi.spyOn(cliSpawn, 'spawnHappyCLI').mockReturnValue(child);
    const realReadFile = fsPromises.readFile;
    vi.spyOn(fsPromises, 'readFile').mockImplementation((path, options) => path === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n') : realReadFile(path, options));
    const lifecycle = createSpawnLifecycleCallbacks({ connectedServicesBindingsRaw: null, catalogAgentId: null,
      materializationKey: 'failed-launch', hasConnectedServiceAuth: () => false,
      getSpawnResourceCleanupOnExit: () => null, onSpawnResourceCleanupArmed: () => {}, spawnResourceCleanupByKey: resources,
      getSessionAttachCleanup: () => null, setSessionAttachCleanup: () => {}, sessionAttachCleanupByKey: attaches,
      persistAcceptedSpawnMarker: async tracked => {
        // The external marker/readiness callback settles after registration.
        await Promise.resolve();
        tracked.spawnStartupReadinessFailure = { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'startup rejected' };
        resolvers.get(tracked.trackingKey)!(tracked.spawnStartupReadinessFailure);
      } });
    let launchResponse: SpawnSessionResult | undefined;
    sessionReadiness.start = async raw => {
      if (!raw || typeof raw !== 'object' || !('spawnNonce' in raw) || typeof raw.spawnNonce !== 'string') throw new Error('missing_launch_identity');
      const result = transport.startsWith('hosted') ? await waitForTerminalHostedSessionWebhook({
        pid: wrapperPid, label: 'tmux', normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false,
        trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce }, trackedSessionFields: { tmuxSessionId: 'fixture-owned-host' },
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, onChildExited, spawnLifecycleCallbacks: lifecycle,
        cleanupSpawnResources: async () => {}, bindCanonicalSession: async () => {}, logDebug: () => {}, warn: () => {},
        // The OS/terminal adapter proves physical retirement of this exact
        // scratch host. A refused disposition deliberately leaves it running.
        cancelOwnedHost: async () => {
          if (transport === 'hosted_incomplete') return false;
          if (transport === 'hosted_window_only') {
            const tmux = new TmuxUtilities('scratch-owned-window');
            // Successful terminal disposition is an OS boundary, not process-exit proof.
            vi.spyOn(tmux, 'executeTmuxCommand').mockImplementation(async argv => {
              if (argv[0] === 'kill-window' || argv[0] === 'list-windows') return { command: argv, returncode: 0, stdout: '', stderr: '' };
              throw new Error('unexpected_os_command');
            });
            return await tmux.killWindow('@777');
          }
          if (runner?.pid) trackedSessionsForProcess(wrappers, wrapperPid)[0]!.sessionRunnerPid = runner.pid;
          const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
          process.kill(-wrapperPid, 'SIGTERM');
          await exited;
          return !isPidPresent(wrapperPid);
        },
      }) : transport.startsWith('windows') ? await spawnWindowsHostedSessionAndWaitForWebhook({
        windowsLaunchMode: 'console', args: [], agentCommand: 'fixture', directory,
        options: { directory, spawnNonce: raw.spawnNonce }, trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce },
        normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: {},
        processEnv: { NODE_ENV: 'test', PATH: process.env.PATH }, happyHomeDir: directory,
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, resolveCanonicalTrackedSessionId: () => '', onChildExited,
        spawnLifecycleCallbacks: lifecycle, cleanupSpawnResources: async () => {}, logDebug: () => {}, warn: () => {},
      }) : await spawnRegularProcessAndWaitForWebhook({ args: [], directory,
        options: { directory, spawnNonce: raw.spawnNonce }, trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce },
        normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: {},
        processEnv: { NODE_ENV: 'test', PATH: directory, XDG_RUNTIME_DIR: directory, HAPPIER_DAEMON_STARTUP_SOURCE: 'test' },
        runnerLaunchOptions: { runtimeDecision: { runtime: 'node', argvPrefix: [entrypoint] } },
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, resolveCanonicalTrackedSessionId: () => '', onChildExited,
        spawnLifecycleCallbacks: lifecycle, cleanupSpawnResources: async () => {}, logDebug: () => {}, warn: () => {} });
      launchResponse = result;
      if (result.type !== 'error') throw new Error('expected_startup_failure');
      if (transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'windows_incomplete') {
        expect(result.errorDetail).toBeUndefined();
        if (transport !== 'hosted_incomplete') expect(result.errorMessage).toBe('startup_retirement_incomplete:process_still_running');
        return SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(result));
      }
      expect(SessionLaunchRetiredV1Schema.parse(result.errorDetail)).toEqual({ kind: 'launch_retired',
        spawnNonce: raw.spawnNonce, wrapperPid });
      if (transport === 'nonce') {
        sessionReadiness.resolveNonce = () => normalizeSpawnSessionNonceResolution({ status: 'error', ...result });
        return { type: 'success', spawnNonce: raw.spawnNonce, sessionIdStatus: 'pending' };
      }
      return SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(
        transport === 'foreign_nonce' || transport === 'hosted_foreign_nonce' || transport === 'windows_foreign_nonce'
          ? { ...result, errorDetail: { ...SessionLaunchRetiredV1Schema.parse(result.errorDetail), spawnNonce: 'another-launch' } }
          : transport === 'hosted_miswired' || transport === 'windows_miswired' ? { ...result, errorDetail: undefined } : result));
    };
    try {
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const sessionInput = sessionInputBoundary();
      const coordination = workflowDaemonProcess({ storage: kit, sessionInput, directory })({ runId, attempt: 0,
        expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
      if (transport === 'foreign_nonce' || transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'hosted_foreign_nonce' || transport === 'hosted_miswired' || transport === 'windows_incomplete' || transport === 'windows_foreign_nonce' || transport === 'windows_miswired') {
        const settlement = await coordination.then(value => ({ value }), (error: unknown) => ({ error }));
        expect(settlement, JSON.stringify(launchResponse)).toMatchObject({ error: { code: 'SPAWN_FAILED' } });
        const unknown = openRowProgress(kit, rowFor(kit, 'launch')!);
        expect(rowFor(kit, 'launch')!.lifecycle).not.toBe('failed');
        const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
          actionExecutor: { execute: async () => { throw new Error('must_not_launch_or_observe_an_input'); } } });
        expect(await observe({ progress: unknown, terminalParent: true, cancellationRequested: true }))
          .toEqual({ kind: 'unresolved', code: 'action_operation_observation_unavailable' });
        const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
          definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
          resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
        await owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
          context: { surface: 'ui', authority: 'present_user' } });
        await createWorkflowRunRecoveryReader({ accountId, machineId,
          storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
            ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] } : kit.execute(operation, options) },
          resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe })('reconnect');
        expect(kit.run().workflowCustodyState).not.toBe('settled');
        expect(wrappers.size).toBe(transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'windows_incomplete' ? 1 : 0);
        expect(isPidPresent(wrapperPid)).toBe(transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'windows_incomplete');
        if (runner?.pid) expect(isPidPresent(runner.pid)).toBe(true);
        expect(sessionInput.enqueue).not.toHaveBeenCalled();
        return;
      }
      const outcome = await coordination;
      expect(outcome, JSON.stringify({ outcome, launchResponse }))
        .toMatchObject({ state: 'interrupted' });
      const launch = rowFor(kit, 'launch')!;
      expect(launch.lifecycle).toBe('failed');
      expect(openRowProgress(kit, launch)).toMatchObject({ reason: { code: 'SPAWN_FAILED' } });
      expect(wrappers.size).toBe(0);
      expect(isPidPresent(wrapperPid)).toBe(false);
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
      await owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
        context: { surface: 'ui', authority: 'present_user' } });
      const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        actionExecutor: { execute: async () => { throw new Error('must_not_launch_or_observe_an_input'); } } });
      await createWorkflowRunRecoveryReader({ accountId, machineId,
        storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
          ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] } : kit.execute(operation, options) },
        resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe })('reconnect');
      expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      expect(wrappers.size).toBe(0);
      const { execution: _execution, ...unknown } = openRowProgress(kit, launch);
      expect(await observe({ progress: unknown, terminalParent: true, cancellationRequested: true }))
        .toEqual({ kind: 'unresolved', code: 'workflow_execution_correspondence_missing' });
    } finally {
      nativeLaunchBoundary.child = null;
      nativeLaunchBoundary.cancel = null;
      if (isPidPresent(wrapperPid)) {
        process.kill(-wrapperPid, 'SIGKILL');
        await new Promise<void>(resolve => child.once('exit', () => resolve()));
      }
      if (runner?.pid && isPidPresent(runner.pid)) {
        process.kill(-runner.pid, 'SIGKILL');
        await new Promise<void>(resolve => runner.once('exit', () => resolve()));
      }
      for (const timeout of timeouts.values()) clearTimeout(timeout);
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
  it.each([
    { label: 'R31 authored controls with current owner metadata', freshThird: false, catalog: false, appliedMode: null, succeeds: true, nativeMetadata: true },
    { label: 'R36b explicit effort on all three steps', freshThird: false, catalog: false, appliedMode: null, succeeds: true, nativeMetadata: true, effort: 'low' as const },
    { label: 'R36b incompatible retained effort', freshThird: false, catalog: false, appliedMode: null, succeeds: false, nativeMetadata: true, effort: 'low' as const, retainedEffort: 'high' },
    { label: 'R36b mis-wired retained reader', freshThird: false, catalog: false, appliedMode: null, succeeds: false, nativeMetadata: true, effort: 'low' as const, miswireReader: true },
    { label: 'native fresh third', freshThird: true, catalog: false, appliedMode: null, succeeds: true },
    { label: 'fresh Session at the end', freshThird: true, thirdAtEnd: true, catalog: false, appliedMode: null, succeeds: true },
    { label: 'concrete default applied', freshThird: false, catalog: true, appliedMode: 'default', succeeds: true },
    { label: 'concrete default not applied', freshThird: false, catalog: true, appliedMode: null, succeeds: false },
    { label: 'different concrete mode applied', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: false },
    { label: 'no mode chosen, Agent reports its own', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: true, chosenMode: null },
    { label: 'second step chooses another mode', freshThird: false, catalog: true, appliedMode: 'default', succeeds: false, chosenMode: null, secondMode: 'plan' },
    { label: 'only the first step chose a mode', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: false, chosenMode: null, firstMode: 'plan' },
  ])('continues three Agent steps only with a compatible default mode ($label)', async ({ freshThird, thirdAtEnd, catalog, appliedMode, succeeds, nativeMetadata, effort, retainedEffort, miswireReader, chosenMode = 'default', firstMode, secondMode }) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const runId = '15151515-1515-4515-8515-151515151515';
    const directory = await projectDirectory();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected' as const, selection: 'profile' as const,
        profileId: nativeMetadata ? 'beee2181-b6ad-463c-8c96-5922f24555cd' : 'profile-1' },
      'happier.agent.claude/anthropic': { source: 'native' as const },
    } };
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: nativeMetadata ? { acpSessionModeId: 'default', agentTarget, modelSelection: { v: 1, ref: {
          agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5',
        }, updatedAt: 1791761380474 } } : { agentTarget, acpSessionModeId: chosenMode, connectedServices },
      blocks: [step('one', { name: 'One', ...(firstMode ? { execution: { acpSessionModeId: firstMode } } : nativeMetadata ? { execution: { connectedServices,
          ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) }),
        step('two', { name: 'Two', ...(secondMode ? { execution: { acpSessionModeId: secondMode } } : nativeMetadata ? { execution: { connectedServices,
          ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) }),
        step('three', { name: 'Name', ...(freshThird ? { execution: { conversation: { kind: 'fresh' } } }
          : nativeMetadata ? { execution: { connectedServices,
            ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) })],
    };
    const runDefinition = thirdAtEnd
      ? { ...definition, blocks: definition.blocks.slice(0, -1), alwaysAtEnd: definition.blocks.slice(-1) }
      : definition;
    // R31's saved-source.json pins the authored Haiku/profile choices above.
    // R37b's private child was deleted before diagnosis. Exercise the actual
    // native metadata producer below rather than reconstructing its controls.
    // Native process launch and Home HTTP are the only substituted boundaries.
    // Native Claude publishes no applied ACP mode. A concrete default in an
    // authenticated Agent mode catalog must instead match applied mode evidence.
    const titles = new Map<string, string>();
    sessionReadiness.start = async raw => {
      const request = raw as { initialTitle?: string; agentModeId?: string; connectedServices?: unknown; sessionConfigOptionOverrides?: unknown };
      const id = `fresh-${freshSessionRecords.size + 1}`;
      titles.set(id, request.initialTitle ?? '');
      const launchConfig = request.sessionConfigOptionOverrides === undefined ? undefined
        : AcpConfigOptionOverridesV1Schema.parse(request.sessionConfigOptionOverrides);
      if (effort) expect(launchConfig?.overrides.reasoning_effort?.value).toBe(effort);
      const retainedConfig = retainedEffort && launchConfig ? { ...launchConfig,
        overrides: { ...launchConfig.overrides, reasoning_effort: { value: retainedEffort, updatedAt: 2 } } } : launchConfig;
      const runtimeDescriptorV1 = { v: 1 as const, agentId: 'claude', agent: {} };
      const launch = nativeMetadata ? await resolveSpawnChildEnvironment({
        options: { directory, runtimeDescriptorV1,
          connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(request.connectedServices),
          ...(retainedConfig ? { sessionConfigOptionOverrides: retainedConfig } : {}) },
        processEnv: { NODE_ENV: 'test' }, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        logDebug() {}, logInfo() {}, logWarn() {},
      }) : null;
      if (launch && !launch.ok) throw new Error(launch.errorMessage);
      const captured = launch?.ok ? captureSessionLaunchControlMetadata({ processEnvironment: {
        ...buildSpawnChildProcessEnv({ processEnv: { NODE_ENV: 'test' }, extraEnv: launch.extraEnvForChild }),
        NODE_ENV: 'test',
      } }) : null;
      if (nativeMetadata) expect(captured?.sessionConfigOptionOverrides).toEqual(retainedConfig ?? null);
      // Exercise the actual fresh native Session producer, rather than placing
      // the expected retained intent directly into a hand-written HTTP record.
      const produced = captured ? createSessionMetadata({
        flavor: 'claude', machineId, directory, startedBy: 'daemon',
        permissionMode: 'default', runtimeDescriptorV1,
        launchControlMetadata: captured,
      }).metadata : null;
      const published = { ...buildCommittedLaunchMetadata({ options: SpawnDaemonSessionRequestSchema.parse(raw), directory, accountSettings: {},
        agentModeId: request.agentModeId }),
        ...(produced ?? { path: directory, machineId, permissionMode: 'default',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, connectedServices: request.connectedServices,
        ...(retainedConfig ? { sessionConfigOptionOverridesV1: retainedConfig } : {}) }),
        ...(catalog ? { sessionModesV2: { v: 2, agentId: 'claude', updatedAt: 1, currentModeId: appliedMode,
          availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
        } } : {}),
      };
      const owner = nativeMetadata ? createSessionOwnerMetadataV1({ metadata: published }) : null;
      if (owner && !owner.ok) throw new Error(`native_metadata_fixture_invalid:${owner.unsupportedFields.join(',')}`);
      freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, encryptionMode: 'plain', machineId,
        origin: { kind: 'run_step', runId }, workDepth: 1,
        ...(owner?.ok ? { metadataLayoutVersion: 1, share: null,
          ownerMetadata: { t: 'plain' as const, v: owner.ownerMetadata } } : {}),
        metadata: JSON.stringify(nativeMetadata ? projectSessionSharedMetadataV1({ metadata: published }) : published),
      }));
      return { type: 'success', sessionId: id, sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } };
    };
    const destinations: string[] = [];
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      destinations.push(request.sessionId);
      return { ok: true, sessionId: request.sessionId, localId: request.localId,
        result: { kind: 'final_text', text: `QA_FIN28_${request.localId.toUpperCase()}` } };
    });
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition: runDefinition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, readActualConversation: !miswireReader })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    });
    if (!succeeds) {
      expect(result).toMatchObject({ state: 'interrupted' });
      expect(destinations).toEqual(['fresh-1']);
      expect(rowFor(kit, 'two')?.lifecycle).toBe('failed');
      if (miswireReader) {
        expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({ reason: { code: 'workflow_conversation_unavailable' } });
        expect(rowFor(kit, 'three')).toBeUndefined();
        return;
      }
      expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({
        reason: { code: 'workflow_conversation_unavailable', details: { reason: retainedEffort ? 'sessionConfigOptionOverrides' : 'acpSessionModeId',
          expected: retainedEffort ? { kind: 'object', ids: ['reasoning_effort'] } : firstMode ? { kind: 'null' } : { kind: 'string', ids: [secondMode ?? 'default'] },
          ...(firstMode || secondMode ? { observed: { kind: 'string', ids: [appliedMode] } } : {}) } },
      });
      expect(rowFor(kit, 'three')).toBeUndefined();
      return;
    }
    expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index)))).toMatchObject({ state: 'succeeded' });
    expect(destinations).toEqual(freshThird ? ['fresh-1', 'fresh-1', 'fresh-2'] : ['fresh-1', 'fresh-1', 'fresh-1']);
    expect(openRowProgress(kit, rowFor(kit, 'one')!).result).toBe('QA_FIN28_ONE');
    expect(openRowProgress(kit, rowFor(kit, 'two')!).result).toBe('QA_FIN28_TWO');
    expect(openRowProgress(kit, rowFor(kit, 'three')!).result).toBe('QA_FIN28_THREE');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled', attentionRequired: false });
    expect(titles.get(freshThird ? 'fresh-2' : 'fresh-1')).toBe(freshThird ? '3 · Name' : '1 · One');
  });

  it.each(['connection refused', 'restart page', 'Stop', 'named refusal'] as const)(
    'handles %s during the creation-key lookup of one of three parallel Session steps', async fault => {
      const runId = randomUUID();
      const directory = await projectDirectory();
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
        blocks: [{ kind: 'parallel', id: 'batch', failurePolicy: 'collect_outcomes',
          branches: ['one', 'two', 'three'].map(id => ({ id, blocks: [
            step('launch-' + id, { execution: { conversation: { kind: 'fresh' } } }),
          ] })) }],
      };
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {} })));
      const listening = Promise.withResolvers<void>();
      type HomeState = ReturnType<HomeReadConnection['read']>;
      let state: HomeState = { phase: 'online', lastConnectedAt: 1 };
      const listeners = new Set<(value: HomeState) => void>();
      const homeReadConnection: HomeReadConnection = {
        read: () => state,
        subscribe(listener) {
          listeners.add(listener);
          listener(state);
          listening.resolve();
          return () => { listeners.delete(listener); };
        },
      };
      const spawns: string[] = [];
      sessionReadiness.start = async () => {
        const id = 'fresh-' + (spawns.length + 1);
        spawns.push(id);
        return { type: 'success', sessionId: id, sessionCreationOutcome: {
          disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
        } };
      };
      const sessionInput = sessionInputBoundary();
      sessionInput.observe.mockImplementation(async request => {
        await request.onInputMaterialized?.(Date.now());
        return { ok: true, sessionId: request.sessionId, localId: request.localId, result: { kind: 'final_text', text: 'done' } };
      });
      const lookups = new Map<string, number>();
      let cut: string | undefined;
      vi.mocked(axios.post).mockImplementation(async (url, body) => {
        const tag = String(url).endsWith('/v2/sessions/lookup-by-tags')
          ? SessionLookupByTagsRequestV2Schema.parse(body).tags[0]
          : undefined;
        if (tag?.startsWith('create:v1:')) {
          lookups.set(tag, (lookups.get(tag) ?? 0) + 1);
          if (!cut && lookups.size === 3) {
            cut = tag;
            if (fault === 'named refusal') return { status: 503, data: { error: 'session_capacity_exhausted' } };
            state = { phase: 'offline', lastConnectedAt: 1 };
            if (fault === 'restart page') return { status: 503, data: 'Restarting',
              headers: new AxiosHeaders({ 'X-Happier-Retry-Reason': 'server_restarting', 'Retry-After': '1' }) };
            throw new SavedHttpHomeUnavailableError({
              status: 'server_unreachable', errorMessage: 'Home identity probe failed: network',
            });
          }
        }
        return await writeSessionReadiness(String(url), body);
      });
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const controller = new AbortController();
      const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory, homeReadConnection });
      const running = coordinate({
        runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: controller.signal,
      });
      const stopped = running.catch((error: unknown) => error);
      const progress = () => JSON.stringify(kit.rows().map(({ index }) => openRowProgress(kit, index)));
      try {
        if (fault !== 'named refusal') {
          expect(await Promise.race([listening.promise.then(() => 'waiting'), running.then(() => 'settled')]), progress()).toBe('waiting');
          await vi.waitFor(() => expect(sessionInput.observe, progress()).toHaveBeenCalledTimes(2));
          if (fault === 'Stop') {
            await kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision });
            controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          } else {
            state = { phase: 'online', lastConnectedAt: 2 };
            for (const listener of listeners) listener(state);
          }
        }
        const result = fault === 'Stop' ? await stopped : await running;
        await vi.waitFor(() => expect(listeners.size).toBe(0));
        expect(cut, progress()).toBeDefined();
        const recovered = fault === 'connection refused' || fault === 'restart page';
        expect(lookups.get(cut!)).toBe(recovered ? 2 : 1);
        expect(new Set(spawns).size, progress()).toBe(recovered ? 3 : 2);
        expect(sessionInput.observe).toHaveBeenCalledTimes(recovered ? 3 : 2);
        if (recovered) expect(result, progress()).toMatchObject({ state: 'succeeded' });
        if (fault === 'Stop') expect(result, progress()).toBeInstanceOf(WorkflowRuntimeInterruption);
      } finally {
        controller.abort();
        await running.catch(() => undefined);
      }
    });

  it('launches a Session step with the workflow\'s connected account, saved secret and New Session choices', async () => {
    const runId = '15151515-1515-4515-8515-151515151517';
    const directory = await projectDirectory();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work-account' },
    } };
    const secretReferenceOverlay = { v: 1 as const, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } };
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: { agentTarget, connectedServices, secretReferenceOverlay, memoryEnabled: false },
      blocks: [step('one', { execution: { conversation: { kind: 'fresh' }, title: 'Nightly review' } })],
    };
    const spawns: unknown[] = [];
    sessionReadiness.start = async raw => {
      spawns.push(raw);
      return { type: 'success', sessionId: 'fresh-choices', sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
    };
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      return { ok: true, sessionId: request.sessionId, localId: request.localId, result: { kind: 'final_text', text: 'done' } };
    });
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    });
    expect(spawns.map(raw => SpawnDaemonSessionRequestSchema.parse(raw))).toEqual([expect.objectContaining({
      connectedServices, secretReferenceOverlay, memoryEnabled: false, initialTitle: 'Nightly review',
    })]);
  });

  it.each(['native', 'legacy', 'selected_profile'] as const)(
    'continues two explicit no-profile Session leaves against %s persisted metadata', async shape => {
      const runId = '15151515-1515-4515-8515-151515151516';
      const directory = await projectDirectory();
      const connectedServices = { v: 2 as const, bindingsByServiceId: {
        'happier.agent.claude/anthropic': { source: 'native' as const },
      } };
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget, connectedServices },
        blocks: [step('one', { execution: { profileId: null } }), step('two', { execution: { profileId: null } })],
      };
      sessionReadiness.start = async raw => {
        const spawn = SpawnDaemonSessionRequestSchema.parse(raw);
        const runtimeDescriptorV1 = { v: 1 as const, agentId: 'claude', agent: {} };
        const launch = await resolveSpawnChildEnvironment({
          options: { directory, runtimeDescriptorV1,
            connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(spawn.connectedServices) },
          processEnv: { NODE_ENV: 'test' }, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
          logDebug() {}, logInfo() {}, logWarn() {},
        });
        if (!launch.ok) throw new Error(launch.errorMessage);
        // Native startup actually omits the profile field for no-profile launches.
        const produced = createSessionMetadata({ flavor: 'claude', machineId, directory, startedBy: 'daemon',
          permissionMode: 'default', runtimeDescriptorV1,
          launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment:
            { NODE_ENV: 'test', ...buildSpawnChildProcessEnv({ processEnv: { NODE_ENV: 'test' }, extraEnv: launch.extraEnvForChild }) } }),
        }).metadata;
        expect(produced.profileId).toBeUndefined();
        // Historical Sessions predate launch-control/profile fields. Keep the
        // raw stored vector, rather than upgrading it with today's producer.
        const legacy = { path: directory, machineId, flavor: 'claude', permissionMode: 'default', runtimeDescriptorV1, connectedServices };
        const published = { ...buildCommittedLaunchMetadata({ options: spawn, directory, accountSettings: {} }),
          ...(shape === 'legacy' ? legacy : produced),
          ...(shape === 'selected_profile' ? { profileId: 'another-profile' } : {}) };
        const owner = createSessionOwnerMetadataV1({ metadata: published });
        if (!owner.ok) throw new Error(`profile_fixture_invalid:${owner.unsupportedFields.join(',')}`);
        freshSessionRecords.set('fresh-no-profile', createSessionRecordFixture({ id: 'fresh-no-profile', active: true,
          encryptionMode: 'plain', machineId, origin: { kind: 'run_step', runId }, workDepth: 1,
          ...(shape === 'legacy' ? {} : { metadataLayoutVersion: 1, share: null,
            ownerMetadata: { t: 'plain' as const, v: owner.ownerMetadata } }),
          metadata: JSON.stringify(shape === 'legacy' ? published : projectSessionSharedMetadataV1({ metadata: published })),
        }));
        return { type: 'success', sessionId: 'fresh-no-profile', sessionCreationOutcome: {
          disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
        } };
      };
      const destinations: string[] = [];
      const sessionInput = sessionInputBoundary();
      sessionInput.observe.mockImplementation(async request => {
        await request.onInputMaterialized?.(Date.now());
        destinations.push(request.sessionId);
        return { ok: true, sessionId: request.sessionId, localId: request.localId,
          result: { kind: 'final_text', text: request.localId } };
      });
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, readActualConversation: true })({
        runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
      });
      if (shape === 'selected_profile') {
        expect(result).toMatchObject({ state: 'interrupted' });
        expect(destinations).toEqual(['fresh-no-profile']);
        expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({ reason: {
          code: 'workflow_conversation_unavailable', details: { reason: 'profileId',
            expected: { kind: 'null' }, observed: { kind: 'string', ids: ['another-profile'] } },
        } });
      } else {
        expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index)))).toMatchObject({ state: 'succeeded' });
        expect(destinations).toEqual(['fresh-no-profile', 'fresh-no-profile']);
        expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      }
    });

  it.each(['succeeded', 'failed', 'cancelled', 'native_unknown', 'uncertain_sibling'] as const)(
    'recovers the accepted Setup retry after unavailable observation to its native %s outcome', async scenario => {
    const outcome = scenario === 'uncertain_sibling' ? 'succeeded' : scenario === 'native_unknown' ? 'failed' : scenario;
    const runId = '17171717-1717-4717-8717-171717171719';
    const directory = await projectDirectory();
    const input = { homeId: 'server-1', machineId, targets: [{ homeId: 'server-1', machineId,
      sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [] }] };
    getActionSpec('machines.setup.apply').inputSchema.parse(input);
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{ kind: 'action',
        id: 'setup', actionId: 'machines.setup.apply', input: Object.fromEntries(Object.entries(input)
          .map(([key, value]) => [key, { kind: 'literal', value }])) },
        ...(scenario === 'uncertain_sibling' ? [{ kind: 'action' as const, id: 'next-setup', actionId: 'machines.setup.apply',
          input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal' as const, value }])) }] : []),
      ] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    let launches = 0;
    let unavailable = false;
    const operation = (state: 'succeeded' | 'failed' | 'cancelled') => ActionOperationSnapshotV1Schema.parse({
      version: 1, title: 'Apply Setup',
      operationId: launches === 1 ? 'setup-original' : 'setup-retry', revision: 2, actionId: 'machines.setup.apply',
      state, scope: { accountId, machineId }, requestId: 'setup-request', createdAt: 1, startedAt: 1, settledAt: 2,
      cancellation: 'supported', ...(state === 'failed'
        ? { error: { errorCode: launches !== 1 && scenario === 'native_unknown' ? 'outcome_unknown' : 'machine_setup_child_failed',
          error: 'Setup exited with status 23' } }
        : state === 'succeeded' ? { result: { exitCode: 0 } } : {}),
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // The native Setup transport and operation observation are process boundaries.
      machineSetupApply: async () => { launches++; return { status: 'accepted', operationId:
        launches === 1 ? 'setup-original' : launches === 2 ? 'setup-retry' : 'setup-sibling', machineId }; },
    });
    const action = { executor, buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', runtimeAccountId: accountId,
      bypassApprovals: true }),
      observeRun: async () => { throw new Error('Setup must observe its native operation'); },
      observeOperation: async () => {
        if (unavailable || launches === 3) throw new Error('transport_disconnected');
        return operation(launches === 1 ? 'failed' : outcome);
      },
    };
    const coordinate = async (attempt: number) => {
      const coordinator = workflowDaemonProcess({ storage: kit, directory, action });
      if (attempt === 0 || kit.run().state !== 'queued') return coordinator({ runId, attempt,
        expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope });
      // Retry releases the previous claim. Model Home's claim transaction at
      // the HTTP boundary and keep the worker claim decoder/executor real.
      vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (!url.endsWith('/v3/automations/runs/claim')) return writeSessionReadiness(url, body);
        await kit.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
        return { status: 200, data: AutomationV3WorkerClaimResponseSchema.parse({ run: {
          id: runId, automationId: null, attempt, leaseExpiresAt: Date.now() + 120_000,
          revision: kit.run().revision, recipeKind: 'workflow-v2', triggerRetired: false,
          origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        }, automation: null, accountCurrentness: currentness }) };
      });
      const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
      const claimed = await claimClient.claimRun({ machineId, scope: 'workflow', leaseDurationMs: 120_000 });
      if (!claimed.run || claimed.automation !== null || !claimed.accountCurrentness) throw new Error('retry_claim_missing');
      let result: Awaited<ReturnType<typeof coordinator>> | undefined;
      await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 60_000, leaseDurationMs: 120_000,
        coordinateWorkflowRun: async claim => { result = await coordinator(claim); return result; } });
      if (!result) throw new Error('retry_was_not_claimed');
      return result;
    };
    expect(await coordinate(0)).toMatchObject({ state: 'interrupted' });
    const original = rowFor(kit, 'setup')!;
    expect(original.lifecycle).toBe('failed');
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId,
        credentials: { token: 'token', encryption: null }, machineId, progress,
        getRun: async () => { throw new Error('Setup must not observe an execution Run'); },
        getOperation: async () => ({ kind: 'found', operation: operation('failed') }),
      }),
    });
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.retry', context: { surface: 'cli', authority: 'account_automation',
        callerPermissionMode: 'safe-yolo' },
      input: { runId, expectedRevision: kit.run().revision, invocation: { recordId: original.id },
        causalInvocationIds: [original.id], conversation: 'fresh_agent', input: { kind: 'original' } },
    }));
    expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
    unavailable = true;
    const interrupted = await coordinate(1);
    expect(launches).toBe(2);
    expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({ execution: {
      kind: 'action', actionRequestId: `${runId}/${original.id}/1`,
      awaitedOperations: [{ operationId: 'setup-retry', machineId }],
    } });
    expect(interrupted).toMatchObject({ state: 'interrupted' });
    expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    expect(kit.rowById(retry.invocation.id)?.index).toMatchObject({ lifecycle: 'outcome_uncertain', attempt: '1' });
    // Reconstruct the coordinator before native completion is available: it must
    // retain custody and must not dispatch the already submitted attempt again.
    expect(await coordinate(1)).toMatchObject({ state: 'interrupted' });
    unavailable = false;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
      actionExecutor: { execute: async () => { throw new Error('must_not_replace_setup'); } },
      nativeActionOperations: { get: async () => ({ kind: 'found', operation: operation(outcome) }),
        wait: async () => ({ kind: 'found', operation: operation(outcome) }),
        cancel: async () => { throw new Error('must_not_cancel_setup'); } },
    });
    await createWorkflowRunRecoveryReader({ accountId, machineId,
      storage: { execute: async (request, options) => request.operation === 'recovery.list'
        ? { candidates: [{ run: kit.run(), parentAttempt: 1 }] } : kit.execute(request, options) },
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe,
    })('reconnect');
    if (outcome !== 'succeeded') {
      // The existing recovery owner requires acknowledgement of uncertain prior
      // effects after a failed/stopped native attempt; success alone resolves it.
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('needs_attention');
      expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({
        uncertainPriorEffects: { activity: 'stopped' }, reason: { code: 'outcome_uncertain' },
      });
      if (outcome === 'failed') expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index))
        .toMatchObject({ result: { operation: { state: 'failed', error: { errorCode: scenario === 'native_unknown'
          ? 'outcome_unknown' : 'machine_setup_child_failed' } } } });
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    } else {
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('completed');
      const expectedState = scenario === 'uncertain_sibling' ? 'interrupted' : 'succeeded';
      expect(await coordinate(1)).toMatchObject({ state: expectedState });
      expect(kit.run()).toMatchObject({ state: expectedState,
        workflowCustodyState: expectedState === 'interrupted' ? 'pending' : 'settled' });
    }
    if (scenario === 'succeeded') {
      const root = kit.rows().find(row => openRowProgress(kit, row.index).blockKind === 'root')!;
      expect(openRowProgress(kit, root.index)).toMatchObject({ stepProgress: { completed: 1, total: 1,
        destinations: [{ observation: { recordId: retry.invocation.id, attempt: '1', lifecycle: 'completed' } }] } });
    }
    if (scenario === 'uncertain_sibling') {
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('completed');
      expect(rowFor(kit, 'next-setup')?.lifecycle).toBe('outcome_uncertain');
    }
    expect(openRowProgress(kit, kit.rowById(original.id)!.index)).toMatchObject({ reason: { code: 'machine_setup_child_failed' },
      result: { operation: { state: 'failed' } } });
    expect(kit.rowById(original.id)?.index.lifecycle).toBe('superseded');
    expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({ previousAttemptRecordId: original.id });
    expect(launches).toBe(scenario === 'uncertain_sibling' ? 3 : 2);
  });
});
