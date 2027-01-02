import { buildLifecycleCause, buildSessionUserActionRequiredLifecycleOccurrence } from '../../../../server/sources/app/automations/automationSessionLifecycleCause';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, ActionsSettingsV1Schema, ApprovalProfileV1Schema, createActionExecutor } from '@happier-dev/protocol';
import { deriveAccountMachineKeyFromRecoverySecret, sealEncryptedDataKeyEnvelopeV1, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { encodeBase64 } from '@/api/encryption';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { SessionQuestionKindV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { projectWorkflowSessionAttentionEventOccurrenceV1, sealWorkflowTriggerEventValuesV1, workflowSessionAttentionFieldV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { sessionAttentionAnswers } from '../../../../../packages/protocol/src/workflows/__fixtures__/sessionAttentionAnswers.testkit';
import { buildOpenCodePermissionApprovalRequest } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/permissionBridge';
import { createAcpNativePermissionChoices } from '@/agent/acp/permissions/permissionMapping';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createMutableApiSessionClientFixture, createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createDeferred } from '@/testkit/async/deferred';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator, withoutWorkflowStepRole } from './workflowCoordinator.testkit';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import { createWorkflowCodeModeConnection } from './createWorkflowCodeModeConnection';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import { createWorkflowDetachedExecutionRunStepExecutor } from './executionRunStepExecutor';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowObservationSink } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), openStatusSocket: vi.fn(() => {
  throw new Error('Offline socket: use the HTTP snapshot');
}) }));
vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc: boundary.rpc }));
vi.mock('socket.io-client', () => ({ io: boundary.openStatusSocket }));

const homeId = 'home';
const sessionId = 'c123456789012345678901234';
const turnId = 'native-turn';
const questionId = 'native-question';
const yesId = 'native-yes';
const noId = 'native-no';
const credentials = { token: 'native-owner', encryption: null } as const;
const machineKey = deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7));
const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
const e2eeCredentials = { token: credentials.token, encryption: { type: 'dataKey', machineKey, publicKey } } as const;
const sessionKey = new Uint8Array(32).fill(19);
const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
  dataKey: sessionKey, recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(11) }));
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;

function permissionChoices(requirementId: string, rejectKind: 'reject_once' | 'reject_always' = 'reject_once') {
  return createAcpNativePermissionChoices(requirementId, [
    { optionId: 'allow', name: 'allow_once', kind: 'allow_once' },
    { optionId: 'reject', name: rejectKind, kind: rejectKind },
  ]);
}

beforeEach(() => {
  setActiveAccountSettingsSnapshot({ scopeKey: 'native-attention', source: 'network', settingsVersion: 1,
    settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
    promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
});
afterEach(() => {
  vi.restoreAllMocks();
  boundary.rpc.mockReset();
  boundary.openStatusSocket.mockClear();
  resetActiveAccountSettingsSnapshotForTests();
});

async function createPendingNativeRequest(
  kind: 'user_action' | 'permission', mode: 'plain' | 'e2ee' = 'plain',
  question?: Readonly<{ kind: SessionQuestionKindV1; type?: 'blocked'; lasting?: boolean; isSecret?: boolean; privateField?: boolean }>,
  nativeChoices: ReturnType<typeof buildOpenCodePermissionApprovalRequest>['nativeChoices'] = permissionChoices('provider-approval-a'),
  sourceProjectId?: string,
) {
  const selectedCredentials = mode === 'plain' ? credentials : e2eeCredentials;
  const published = createDeferred<void>();
  const manager = new ServerBoundPermissionRpcHandlerManager(sessionId);
  const session = createMutableApiSessionClientFixture({ sessionId, metadata: { path: '/repo', host: 'native-host' },
    agentState: { requests: {}, completedRequests: {} } });
  const update = session.updateAgentState.bind(session);
  session.updateAgentState = updater => {
    update(updater);
    if (session.getAgentStateSnapshot()?.requests?.['native-request']) published.resolve();
  };
  // Substitute only the authenticated RPC transport. Registered permission
  // parsing, request publication, coordination and settlement remain real.
  const nativeSession = createMutableApiSessionClientFixture({ sessionId, overrides: {
    rpcHandlerManager: manager as unknown as typeof session.rpcHandlerManager,
    getAgentStateSnapshot: () => session.getAgentStateSnapshot(),
    updateAgentState: updater => session.updateAgentState(updater),
    updateAgentStateRequestSettlement: async updater => { session.updateAgentState(updater); },
    getMetadataSnapshot: () => session.getMetadataSnapshot(),
    getAuthenticatedAccountId: async () => 'native-owner',
  } });
  const handler = new ProviderEnforcedPermissionHandler(nativeSession, { logPrefix: '[native attention]' });
  const questionInput = (wording: string) => ({
    questions: [{ id: questionId, question: wording, required: true, selection: 'single', allowCustom: false,
      options: [{ id: yesId, label: 'Yes' }, { id: noId, label: 'No' }] }],
  });
  const toolInput = kind === 'user_action'
    ? questionInput('Continue?')
    : { file_path: '/repo/a.txt', old_string: 'before', new_string: 'after' };
  const raiseQuestion = (requestId = 'native-request') => manager.handlers.get('session.needs_you.raise')!({
    type: question?.type ?? 'decision', mode: 'continue', assumption: 'Use the current wording', questionKind: question?.kind,
    ...(question?.lasting ? { lasting: true } : {}),
    questions: [{ id: questionId, type: 'text', prompt: 'What wording should I use?',
      ...(question?.isSecret ? { isSecret: true } : {}) },
      ...(question?.privateField ? [{ id: 'private', type: 'text', prompt: 'A secret?', isSecret: true }] : [])],
  }, { signal: new AbortController().signal, sessionActionOrigin: {
    v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    sourceTurnId: turnId, callerPermissionMode: 'default', requestId,
  } });
  const nativeResult = question ? null : handler.handleToolCall('native-request', kind === 'user_action' ? 'AskUserQuestion' : 'Edit', toolInput,
    { turnId, requireExplicitApproval: true,
      ...(kind === 'permission' ? { nativeChoices } : {}) });
  if (nativeResult) {
    void nativeResult.then(() => published.reject(new Error('Native request settled before publication')), error => published.reject(error));
  } else {
    await expect(raiseQuestion()).resolves.toMatchObject({ ok: true, requestId: 'native-request' });
  }
  await published.promise;
  const state = session.getAgentStateSnapshot()!;
  const occurrence = deriveActivitySummaryFromAgentState(state).newUserActionRequiredOccurrences[0]!;
  expect(occurrence).toMatchObject({ requestId: 'native-request', sourceTurnId: turnId, requestKind: kind });
  expect(occurrence.followEvent).toMatchObject({ kind: 'needs_you', type: kind === 'user_action' ? question?.type ?? 'decision' : 'approval' });
  const evidence = buildSessionUserActionRequiredLifecycleOccurrence({ sessionId, occurrence });
  const cause = buildLifecycleCause({ triggerId: 'native-attention', triggerRevision: 1,
    definition: { kind: 'sessionLifecycle', events: ['userActionRequired'], policy: { kind: 'everyMatch' } },
    occurrence: evidence, sourceProjectId });
  const personContext = () => ({ signal: new AbortController().signal,
    authorization: { kind: 'session.permission.respond' as const, sessionId,
      actor: { kind: 'accountUser' as const, accountId: 'native-owner', relationship: 'owner' as const } } });
  let statusAvailable = true;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture(mode === 'plain' ? {} : { mode: 'e2ee',
      recipientEnvelopeReadiness: { status: 'available' },
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'dataKey', machineKey },
          dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint) }) };
    if (path === `/v1/sessions/${sessionId}/turns`) return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId,
      updatedAt: Date.now(), turns: [{ turnId, status: 'in_progress', startedAt: 1, updatedAt: Date.now() }] }) };
    if (path === `/v2/sessions/${sessionId}`) {
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials: selectedCredentials, accountEncryptionMode: mode, storedContentMode: mode,
        ...(mode === 'e2ee' ? { encryptionKey: sessionKey, encryptionVariant: 'dataKey' as const } : {}),
        metadata: { path: '/repo', host: 'native-host' }, agentState: session.getAgentStateSnapshot() });
      return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, share: null, active: true,
        encryptionMode: mode, ...(mode === 'e2ee' ? { dataEncryptionKey } : {}),
        metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata, agentState: statusAvailable ? fields.agentState : null, latestTurnId: turnId, latestTurnStatus: 'in_progress' }) } };
    }
    throw new Error(`Unexpected HTTP request ${path}`);
  });
  vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { success: true, metadataLayoutVersion: 1,
    sharedMetadata: { version: 1 }, agentState: { version: 1 } } });
  let replacementAnswer: string | undefined;
  boundary.rpc.mockImplementation(async ({ method, request, signal, localActionContext, authorityCeiling }: Parameters<typeof callSessionRpc>[0]) => {
    const localMethod = method.slice(`${sessionId}:`.length);
    const registered = manager.handlers.get(localMethod);
    if (!registered) throw new Error(`Missing native handler ${localMethod}`);
    // The authenticated server supplies the Session actor; the genuine CLI
    // adapter supplies the Workflow caller. Retain both at this RPC boundary.
    const deliveredRequest = localMethod === 'session.user_action.answer' && replacementAnswer !== undefined
      && request && typeof request === 'object'
      ? { ...request, answers: { [questionId]: [replacementAnswer] } }
      : request;
    return await registered(deliveredRequest, { ...personContext(), ...(signal ? { signal } : {}),
      ...(localActionContext ? { localActionContext } : {}),
      ...(authorityCeiling ? { callerAuthority: authorityCeiling } : {}),
    });
  });
  const cli = createCliActionDeps({ credentials: selectedCredentials, token: selectedCredentials.token, sessionId, mode,
    serverIdentityId: homeId, ctx: mode === 'plain' ? null : { encryptionKey: sessionKey, encryptionVariant: 'dataKey' } });
  return { session, handler, nativeResult, cause, cli, manager, question, raiseQuestion,
    makeStatusUnavailable: () => { statusAvailable = false; },
    replaceAnswerInTransit: (value: string) => { replacementAnswer = value; },
    askAgain: async (requestId: string, wording = 'Continue?') => {
      const result = handler.handleToolCall(requestId, 'AskUserQuestion', questionInput(wording), { turnId, requireExplicitApproval: true });
      await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined());
      return result;
    },
    humanAnswer: async (request: unknown) => await manager.handlers.get('session.user_action.answer')!(request, personContext()),
    close: async () => { await handler.abortPendingRequestsAndFlush('test cleanup'); await nativeSession.close(); await session.close(); } };
}

const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'triage-session-questions')!;
const questionDefinition = withoutWorkflowStepRole({ ...starter.definition,
  defaults: { ...starter.definition.defaults, agentTarget } }, 'triage');

// Existing saved Workflows still run their retained definition against native questions.
const legacyQuestionDefinition = WorkflowDefinitionV1Schema.parse({ ...questionDefinition, blocks: questionDefinition.blocks.map(block => {
  if (block.kind === 'action' && block.id === 'status') {
    const { evaluateTriggeringQuestion: _evaluate, ...input } = block.input;
    return { ...block, input };
  }
  if (block.kind !== 'if' || block.id !== 'gate') return block;
  return { ...block,
    when: { kind: 'not', condition: { kind: 'exists',
      value: { kind: 'result', producer: { blockId: 'status' }, path: ['triggeringPendingRequest'] } } },
    then: [{ kind: 'finish', id: 'finish-no-work', outcome: 'no_work',
      summary: { kind: 'literal', value: 'This workflow needs a triggering question' } }],
  };
}) });

function createCoordinator(native: Awaited<ReturnType<typeof createPendingNativeRequest>>,
  executeStep: Parameters<typeof createTestWorkflowCoordinator>[0]['executeStep'], ownStepWithoutProfile = false, ask = false,
  persistence = { store: createInMemoryWorkflowCoordinatorStore(), approval: null as ApprovalRequestV2 | null },
  disconnectAfterApproval = false,
  savedProfiles?: readonly ReturnType<typeof ApprovalProfileV1Schema.parse>[]) {
  const profile = ApprovalProfileV1Schema.parse({ id: 'native-safe', name: 'Native safe', actions: {
    'session.user_action.answer': { sessionAttention: { allowedAttentionKinds: ['decision'], allowDanger: false,
      ...(native.question ? { allowedQuestionKinds: ['wording'], allowedProjectIds: ['shop'] } : {}) } },
    'session.permission.respond': {
      sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: true },
      ...(ask ? { approvalRequiredSurfaces: ['agent'] } : {}),
    },
  } });
  const { store } = persistence;
  const readStatus = vi.fn(native.cli.sessionStatusGet);
  const notify = vi.fn(async (_input: { title?: string; message: string }) => ({ attemptedChannels: 1, deliveredChannels: 1 }));
  const artifactId = 'native-answer-approval';
  let disconnected = false;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    sessionStatusGet: readStatus, sessionUserActionAnswer: native.cli.sessionUserActionAnswer,
    sessionPermissionRespond: native.cli.sessionPermissionRespond,
    notificationsNotifyMe: notify,
    ...(ownStepWithoutProfile ? { readActionsSettings: () => accountSettingsParse({}).actionsSettingsV1 } : {}),
    ...(ask || savedProfiles ? {
      readApprovalProfile: id => bindApprovalProfileV1(
        (savedProfiles ?? [profile]).map(profile => ({ id: profile.id, profile })), id),
    } : {}),
    ...(ask ? {
      approvalsCreate: async ({ request }) => {
        persistence.approval = ApprovalRequestV2Schema.parse(request);
        return { artifactId };
      },
      approvalsGet: async () => disconnected ? null : persistence.approval,
      approvalsUpdate: async ({ request }) => {
        persistence.approval = ApprovalRequestV2Schema.parse(request);
        if (disconnectAfterApproval && persistence.approval.status === 'approved') {
          // The old executor loses the store after its decision commits, before claiming the effect.
          disconnected = true;
          return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
        }
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    } : {}),
  });
  const coordinator = createTestWorkflowCoordinator({ store, executeStep,
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
    action: { executor,
      observeRun: async () => { throw new Error('Unexpected child Run'); },
      buildContext: async execution => {
        const built = buildWorkflowActionContext({ ...execution, automationId: 'native-automation' });
        const context = { ...built, runtimeAccountId: 'native-owner', expectedAccountId: 'native-owner', defaultSessionId: sessionId,
          ...(native.question && !savedProfiles ? { sessionAttentionProjectId: 'shop' } : {}),
          ...(ask ? { serverId: homeId, serverIdentityId: homeId, defaultSessionMachineId: 'machine-1' } : {}) };
        if (savedProfiles) return context;
        return ownStepWithoutProfile
          ? { ...context, actionCaller: { ...built.actionCaller!, stepSavedByOwner: true } as typeof built.actionCaller }
          : { ...context, approvalProfileId: profile.id,
            approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } } };
      },
    },
  });
  return { store, persistence, readStatus, notify, readApproval: () => persistence.approval,
    replayApproval: () => executor.replayApprovedApprovalRequest({
      artifactId, callerAuthority: 'present_user',
      currentAccount: { accountId: 'native-owner', serverId: homeId, serverIdentityId: homeId },
    }),
    approve: () => executor.execute('approval.request.decide',
    { artifactId, decision: 'approve' },
    { surface: 'ui', authority: 'present_user', serverId: homeId, serverIdentityId: homeId, runtimeAccountId: 'native-owner' }),
    run: (definition: WorkflowDefinitionV1 = native.question ? questionDefinition : legacyQuestionDefinition, manual = false) => coordinator.run({ runId: 'native-attention-run',
    definition, inputs: definition.inputs?.some(input => input.name === 'sourceSessionId') ? { sourceSessionId: sessionId } : {},
    executionTarget: { kind: 'detached_run' },
    ...(savedProfiles ? { source: { kind: 'automation', automationId: 'native-automation', definitionId: 'native-triage',
      revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person', accountId: 'native-owner' } } } : {}),
    ...(savedProfiles || ask ? { origin: { kind: 'direct', originSessionId: sessionId,
      ...(savedProfiles ? { startApprovedBy: { accountId: 'native-owner' },
        actionPolicy: { surface: 'agent', authority: 'account_automation' } } : {}),
      ...(ask ? { actionRequestAttributionV1: {
        requestRef: 'native-attention', requester: { serverId: homeId, accountId: 'native-owner' },
        persona: { serverId: homeId, sessionId }, origin: null,
      } } : {}),
    } } : {}),
    ...(!manual ? { automationCause: native.cause,
      triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], projectWorkflowSessionAttentionEventOccurrenceV1(native.cause)),
    } : {}),
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }) };
}

function createClassifierTransport(decision: 'answer' | 'empty_answer' | 'missing_answer' | 'abstain' | 'error' | 'timeout', selectedAnswer: string = yesId,
  savedProfiles?: readonly ReturnType<typeof ApprovalProfileV1Schema.parse>[]) {
  const started = vi.fn();
  let localInputId = '';
  let sink: ExecutionRunWorkflowObservationSink | null = null;
  const observing = createDeferred<void>();
  const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0,
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    buildActionContext: execution => buildWorkflowActionContext(execution),
    actionExecutor: createActionExecutor({
      ...(savedProfiles ? { readApprovalProfile: id => bindApprovalProfileV1(
        savedProfiles.map(profile => ({ id: profile.id, profile })), id) } : {}),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
      // These ports are daemon RPC boundaries. The detached step executor,
      // Action admission, result decoder and observation deadline remain real.
      executionRunStart: async (_sessionId, request, options) => {
        started();
        localInputId = String(request.localInputId);
        sink = readExecutionRunWorkflowObservationSink(options?.workflowObservationSink);
        expect(request.instructions).toContain('native-request');
        return { runId: 'classifier-native', callId: 'classifier-call', sidechainId: 'classifier-side' };
      },
      executionRunGet: async (_sessionId, _request, options) => {
        observing.resolve();
        if (decision === 'error') throw new Error('Model transport failed');
        if (decision === 'timeout') return await new Promise<never>((_resolve, reject) => {
          const abort = () => reject(options?.signal?.reason);
          if (options?.signal?.aborted) abort();
          else options?.signal?.addEventListener('abort', abort, { once: true });
        });
        return { run: { runId: 'classifier-native', callId: 'classifier-call', sidechainId: 'classifier-side',
          intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'default', retentionPolicy: 'resumable',
          runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
          inputTurns: { occurrenceId: 'classifier-occurrence', last: { turnId: 'classifier-turn', inputIds: [localInputId],
            state: 'completed', result: { kind: 'json', value: {
              decision: decision === 'abstain' ? 'abstain' : 'answer', reason: 'Reviewed',
              ...(decision === 'answer' ? { answers: [{ question: questionId, values: [selectedAnswer] }] }
                : decision === 'empty_answer' ? { answers: [] } : {}),
            } } } } } };
      },
    }),
  });
  return { executeStep, started, observing: observing.promise, accept: async () => {
    if (!sink) throw new Error('Missing native input acceptance sink');
    await sink.commit({ kind: 'input_accepted', runId: 'classifier-native', localInputId, acceptedAtMs: Date.now() });
  } };
}

describe('D3 native request producer → Workflow → registered permission owner', () => {
  it.each(['person', 'workflow'] as const)('settles the question and reads Session status when answered by the %s', async actor => {
    const native = await createPendingNativeRequest('user_action', 'plain', { kind: 'wording' });
    try {
      if (actor === 'person') {
        await native.humanAnswer({
          id: 'native-request', turnId, approved: true, answers: { [questionId]: ['First choice'] },
        });
        expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({
          structuredAnswersV1: { [questionId]: ['First choice'] }, answeredBy: { kind: 'person' },
        });
      }
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep);
      const sourceSession = { kind: 'input', name: 'sourceSessionId' } as const;
      const snapshot = { sessionId: sourceSession, live: { kind: 'literal', value: false } } as const;
      const outcome = await workflow.run({
        version: 1,
        inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }],
        defaults: { agentTarget },
        blocks: [
          { kind: 'action', id: 'question', actionId: 'session.status.get', input: {
            ...snapshot, evaluateTriggeringQuestion: { kind: 'literal', value: true },
          } },
          { kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
            sessionId: sourceSession,
            requestId: { kind: 'result', producer: { blockId: 'question', scope: { kind: 'current' } }, path: ['triggeringPendingRequest', 'requestId'] },
            turnId: { kind: 'literal', value: turnId },
            answers: { kind: 'literal', value: [{ question: questionId, values: ['Second choice'] }] },
            reason: { kind: 'literal', value: 'Reviewed' },
          } },
          { kind: 'action', id: 'status', actionId: 'session.status.get', input: snapshot },
          { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {
            title: { kind: 'literal', value: 'Check complete' },
            message: { kind: 'result', producer: { blockId: 'status', scope: { kind: 'current' } }, path: ['session', 'id'] },
          } },
        ],
      });

      if (actor === 'person') {
        expect(outcome).toMatchObject({ state: 'skipped', skippedReason: 'stale' });
        expect(workflow.store.list().find(row => row.blockId === 'question')).toMatchObject({ lifecycle: 'skipped', reason: 'stale' });
        expect(workflow.notify).not.toHaveBeenCalled();
      } else {
        expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({
          structuredAnswersV1: { [questionId]: ['Second choice'] }, answeredBy: { kind: 'automation' },
        });
        expect(outcome).toMatchObject({ state: 'succeeded' });
        expect(workflow.store.list().find(row => row.blockId === 'status')).toMatchObject({
          lifecycle: 'completed', result: { session: { id: sessionId }, pendingRequests: [] },
        });
        expect(workflow.notify.mock.calls.map(([notification]) => notification)).toEqual([expect.objectContaining({ message: sessionId })]);
      }
    } finally { await native.close(); }
  });

  describe.each([
    { key: 'notify-when-agent-waits', title: 'Agent needs your input',
      message: 'Your agent is waiting for your input. Open the source session to continue.', blocked: false },
    { key: 'notify-when-session-blocked', title: 'Session is blocked',
      message: 'Your session is blocked and needs your attention. Open the source session to unblock it.', blocked: true },
  ] as const)('$key', ({ key, title, message, blocked }) => {
    const cases = (['user_action', 'permission'] as const).flatMap(kind =>
      (['pending', 'answered', 'cancelled', 'replaced'] as const).map(state => ({ kind, state })));
    it.each(cases)(
      'only sends a delayed $kind reminder for the original pending occurrence ($state)', async ({ kind, state }) => {
        const question = blocked && kind === 'user_action' ? { kind: 'wording', type: 'blocked' } as const : undefined;
        const native = await createPendingNativeRequest(kind, 'plain', question);
        try {
          const requestId = 'native-request';
          const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
          if (state === 'answered' || state === 'replaced') {
            const answers = kind === 'user_action' ? { [questionId]: [noId] } : undefined;
            if (answers) {
              await native.humanAnswer({ id: requestId, turnId, approved: true, answers });
              if (native.nativeResult) await expect(native.nativeResult).resolves.toMatchObject({ answers });
            } else {
              await expect(native.cli.sessionPermissionRespond!({ sessionId, requestId, turnId, decision: 'allow' }))
                .resolves.toEqual({ ok: true });
              await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
            }
            expect(native.session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({
              status: 'approved', ...(answers ? { structuredAnswersV1: answers } : {}),
            });
          }
          if (state === 'cancelled') {
            await native.handler.abortPendingRequestsAndFlush('Stopped by the person');
            expect(native.session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({ status: 'canceled' });
          }
          if (state === 'replaced') {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(first.createdAt + 1);
            const replacementId = question ? 'replacement-request' : requestId;
            if (question) {
              await expect(native.raiseQuestion(replacementId)).resolves.toMatchObject({ ok: true, requestId: replacementId });
            } else if (kind === 'permission') {
              const replacement = native.handler.handleToolCall(replacementId, 'Edit', {
                file_path: '/repo/b.txt', old_string: 'before', new_string: 'after',
              }, { turnId, requireExplicitApproval: true, nativeChoices: permissionChoices('provider-approval-b') });
              void replacement.catch(() => {});
            } else {
              void native.askAgain(replacementId).catch(() => {});
            }
            await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[replacementId]).toMatchObject({
              createdAt: first.createdAt + 1, turnId,
            }));
            vi.useRealTimers();
          }
          const reminder = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === key)!;
          const workflow = createCoordinator(native, createClassifierTransport('error').executeStep);
          const outcome = await workflow.run(reminder.definition);
          expect({ outcome, notifications: workflow.notify.mock.calls.length }).toMatchObject(state === 'pending'
            ? { outcome: { state: 'succeeded', finalOutput: { attemptedChannels: 1, deliveredChannels: 1 } }, notifications: 1 }
            : { outcome: { state: 'skipped', reason: 'stale', skippedReason: 'stale' }, notifications: 0 });
          if (state === 'pending') expect(workflow.notify.mock.calls[0]?.[0]).toMatchObject({ title, message });
        } finally { vi.useRealTimers(); await native.close(); }
      },
    );
  });

  describe.each(['plain', 'e2ee'] as const)('%s stored Session content', mode => {
  it('lets the starter answer a typed question and retains the reason through the Session reader', async () => {
    const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording' });
    try {
      const classifier = createClassifierTransport('answer', 'Review the revised wording');
      await expect(createCoordinator(native, classifier.executeStep).run()).resolves.toMatchObject({ state: 'succeeded' });
      const { AgentStateSchema } = await import('@happier-dev/session-core/state');
      const reloaded = AgentStateSchema.parse(JSON.parse(JSON.stringify(native.session.getAgentStateSnapshot())));
      expect(reloaded.requests?.['native-request']).toBeUndefined();
      expect(reloaded.completedRequests?.['native-request']).toMatchObject({
        reason: 'Reviewed', structuredAnswersV1: { [questionId]: ['Review the revised wording'] },
        questionKind: 'wording',
        answeredBy: { kind: 'automation', workflowRunId: 'native-attention-run', automationId: 'native-automation' },
        permissionDecisionActorV1: { kind: 'automation', triggerId: 'native-attention' },
      });
    } finally { await native.close(); }
  });
  it.each([
    { sourceProject: 'shop', defaultProject: 'shop', answerProject: 'shop', outcome: 'succeeded' },
    { sourceProject: 'shop', defaultProject: 'shop', answerProject: 'studio', outcome: 'skipped' },
    { sourceProject: 'shop', defaultProject: 'studio', answerProject: 'shop', outcome: 'succeeded' },
    { sourceProject: 'studio', defaultProject: 'studio', answerProject: 'shop', outcome: 'skipped' },
    { sourceProject: 'studio', defaultProject: 'shop', answerProject: 'studio', outcome: 'paused', ask: true },
  ] as const)('uses the answer scope for a $sourceProject question with a $defaultProject default and a $answerProject answer ($outcome)',
    async row => {
      const explicitAsk = 'ask' in row && row.ask;
      const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording' }, undefined, row.sourceProject);
      try {
        const profile = (id: string, projectId: string, ask: boolean) => ApprovalProfileV1Schema.parse({
          id, name: id, actions: {
            'session.user_action.answer': {
              sessionAttention: { allowedAttentionKinds: ['decision'], allowedQuestionKinds: ['wording'], allowedProjectIds: [projectId] },
              ...(ask ? { approvalRequiredSurfaces: ['agent'] } : {}),
            },
          },
        });
        const defaultProfile = profile('default-profile', row.defaultProject, false);
        const answerProfile = row.defaultProject === row.answerProject
          ? defaultProfile : profile('answer-profile', row.answerProject, explicitAsk);
        const savedProfiles = answerProfile === defaultProfile ? [defaultProfile] : [defaultProfile, answerProfile];
        const definition = updateWorkflowBlock({
          ...questionDefinition, defaults: { ...questionDefinition.defaults, approvalProfileId: defaultProfile.id },
        }, 'submit-answer', block => {
          if (block.kind !== 'action') throw new Error('Expected the starter answer Action');
          return { ...block, execution: { ...block.execution, approvalProfileId: answerProfile.id } };
        });
        const classifier = createClassifierTransport('answer', 'Revised wording', savedProfiles);
        const workflow = createCoordinator(native, classifier.executeStep, false, explicitAsk, undefined, undefined, savedProfiles);

        const result = await workflow.run(definition);
        const statusReads = workflow.readStatus.mock.calls.filter(([request]) => request.live !== undefined);
        expect(statusReads).toHaveLength(1);
        if (!explicitAsk) expect(workflow.readStatus).toHaveBeenCalledTimes(1);
        const state = native.session.getAgentStateSnapshot();
        if (row.outcome === 'skipped') {
          expect(result).toMatchObject({ state: 'skipped', skippedReason: 'no_work', skippedSummary: 'project_not_allowed' });
          expect(classifier.started).not.toHaveBeenCalled();
        } else if (row.outcome === 'paused') {
          expect(result).toMatchObject({ state: 'paused', reason: 'approval_required' });
          expect(workflow.readApproval()).toMatchObject({ status: 'open', actionArgs: { requestId: 'native-request' } });
          // The existing Ask preview loads the question to display to the person.
          expect(workflow.readStatus).toHaveBeenCalledTimes(2);
        } else {
          expect(result).toMatchObject({ state: 'succeeded' });
          expect(state?.requests?.['native-request']).toBeUndefined();
          expect(state?.completedRequests?.['native-request']).toMatchObject({
            answeredBy: { kind: 'automation' }, structuredAnswersV1: { [questionId]: ['Revised wording'] },
          });
          return;
        }
        expect(state?.requests?.['native-request']).toBeDefined();
        expect(boundary.rpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: `${sessionId}:session.user_action.answer` }));
      } finally { await native.close(); }
    });

  it('uses the narrowed scope of the same profile when first submitting a classified answer', async () => {
    const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording' }, undefined, 'shop');
    try {
      const profile = (projectId: string) => ApprovalProfileV1Schema.parse({
        id: 'answer-profile', name: 'Answer', actions: {
          'session.user_action.answer': {
            sessionAttention: { allowedAttentionKinds: ['decision'], allowedQuestionKinds: ['wording'], allowedProjectIds: [projectId] },
          },
        },
      });
      const savedProfiles = [profile('shop')];
      const definition = { ...questionDefinition, defaults: { ...questionDefinition.defaults, approvalProfileId: 'answer-profile' } };
      const classifier = createClassifierTransport('answer', 'Revised wording', savedProfiles);
      const workflow = createCoordinator(native, async args => {
        const result = await classifier.executeStep(args);
        savedProfiles[0] = profile('studio');
        return result;
      }, false, true, undefined, undefined, savedProfiles);

      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(classifier.started).toHaveBeenCalledOnce();
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
    } finally { await native.close(); }
  });

  it.each([
    { name: 'answers when two linked answer steps share one profile', kinds: ['wording'], shared: true, gate: true, answered: true },
    { name: 'keeps the question with the person when two linked answer steps differ and nothing reads the refusal',
      kinds: undefined, shared: false, gate: false, answered: false },
  ])('$name', async ({ kinds, shared, gate, answered }) => {
    const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording' }, undefined, 'shop');
    try {
      const savedProfiles = ['answer-profile', 'other-profile'].map(id => ApprovalProfileV1Schema.parse({ id, name: id, actions: {
        'session.user_action.answer': { sessionAttention: { allowedAttentionKinds: ['decision'], allowedProjectIds: ['shop'],
          ...(kinds ? { allowedQuestionKinds: kinds } : {}) } },
      } }));
      let secondAnswer: WorkflowDefinitionV1['blocks'][number] | undefined;
      const withAnswer = updateWorkflowBlock({ ...questionDefinition,
        defaults: { ...questionDefinition.defaults, approvalProfileId: 'answer-profile' } }, 'submit-answer', block => {
        if (block.kind !== 'action') throw new Error('Expected the starter answer Action');
        secondAnswer = { ...block, id: 'submit-other-answer',
          execution: { ...block.execution, approvalProfileId: shared ? 'answer-profile' : 'other-profile' } };
        return block;
      });
      const definition = updateWorkflowBlock(withAnswer, 'act', block => {
        if (block.kind !== 'if') throw new Error('Expected the starter branch');
        return { ...block, then: [secondAnswer!, ...block.then] };
      });
      const classifier = createClassifierTransport('answer', 'Revised wording', savedProfiles);
      const workflow = createCoordinator(native, classifier.executeStep, false, true, undefined, undefined, savedProfiles);

      const result = await workflow.run(gate ? definition
        : { ...definition, blocks: definition.blocks.filter(block => block.id !== 'gate') });
      const state = native.session.getAgentStateSnapshot();
      if (answered) {
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(state?.completedRequests?.['native-request']).toMatchObject({ answeredBy: { kind: 'automation' } });
      } else {
        expect(result).toMatchObject({ state: 'paused', reason: 'approval_required' });
        expect(state?.requests?.['native-request']).toBeDefined();
      }
    } finally { await native.close(); }
  });

  it('keeps a legacy unlabelled question with the person before starting a scout', async () => {
    const native = await createPendingNativeRequest('user_action', mode);
    try {
      const classifier = createClassifierTransport('answer');
      const workflow = createCoordinator(native, classifier.executeStep);
      await expect(workflow.run(legacyQuestionDefinition)).resolves.toMatchObject({
        state: 'skipped', skippedSummary: 'question_kind_unknown',
      });
      expect(classifier.started).not.toHaveBeenCalled();
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
      await native.humanAnswer({ id: 'native-request', turnId, approved: true, answers: { [questionId]: [noId] } });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved', answers: { [questionId]: [noId] } });
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({
        answeredBy: { kind: 'person' },
      });
    } finally { await native.close(); }
  });
  it.each([
    { kind: 'user_action', question: { kind: 'money' }, reason: 'question_money' },
    { kind: 'user_action', question: { kind: 'customer_message' }, reason: 'question_customer_message' },
    { kind: 'user_action', question: { kind: 'wording', lasting: true }, reason: 'question_lasting' },
    { kind: 'permission', question: undefined, reason: 'permission_requires_person' },
  ] as const)('keeps a legacy $reason occurrence with the person before starting a scout', async ({ kind, question, reason }) => {
    const native = await createPendingNativeRequest(kind, mode, question);
    try {
      const classifier = createClassifierTransport('answer');
      const workflow = createCoordinator(native, classifier.executeStep);
      await expect(workflow.run(legacyQuestionDefinition)).resolves.toMatchObject({ state: 'skipped', skippedSummary: reason });
      expect(classifier.started).not.toHaveBeenCalled();
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
    } finally { await native.close(); }
  });

  it.each([
    { starter: 'current', definition: questionDefinition },
    { starter: 'retained', definition: legacyQuestionDefinition },
  ])('keeps a secret question out of the $starter starter’s scout', async ({ definition }) => {
    const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording', isSecret: true });
    try {
      const classifier = createClassifierTransport('answer', 'Candidate wording');
      const outcome = await createCoordinator(native, classifier.executeStep).run(definition);
      expect(classifier.started).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ state: 'skipped', skippedSummary: 'question_secret' });
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
    } finally { await native.close(); }
  });

  it.each(['empty_answer', 'missing_answer', 'abstain', 'error', 'timeout'] as const)('keeps a typed question with the person when the scout returns %s', async decision => {
    const native = await createPendingNativeRequest('user_action', mode, { kind: 'wording' });
    try {
      const classifier = createClassifierTransport(decision);
      const workflow = createCoordinator(native, classifier.executeStep);
      if (decision === 'timeout') vi.useFakeTimers();
      const definition = decision === 'timeout' ? { ...questionDefinition, blocks: questionDefinition.blocks.map(block =>
        block.kind === 'step' ? { ...block, timeoutMs: 500 } : block) } : questionDefinition;
      const running = workflow.run(definition);
      if (decision === 'timeout') {
        await classifier.observing;
        await classifier.accept();
        await vi.advanceTimersByTimeAsync(500);
      }
      await expect(running).resolves.toMatchObject(decision === 'abstain' ? { state: 'skipped', reason: 'abstain' }
        : decision === 'timeout' ? { state: 'interrupted', reason: 'workflow_step_timeout' }
        : decision === 'error' ? { state: 'failed' }
        : { state: 'failed', reason: 'invalid_result_contract' });
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toBeUndefined();
      const answer = { [questionId]: ['Keep the original wording'] };
      await native.humanAnswer({ id: 'native-request', turnId, approved: true, answers: answer });
      expect(boundary.openStatusSocket).not.toHaveBeenCalled();
      expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeUndefined();
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({ status: 'approved',
        structuredAnswersV1: answer, answeredBy: { kind: 'person' } });
    } finally { vi.useRealTimers(); await native.close(); }
  });

  });

  it.each([
    ['question', 'user_action', 'approved'],
    ['permission', 'permission', 'denied'],
    ['question', 'permission', null],
    ['permission', 'user_action', null],
  ] as const)('runs the saved %s response on a %s occurrence', async (step, requestKind, decision) => {
    const native = await createPendingNativeRequest(requestKind, 'e2ee',
      step === 'question' && requestKind === 'user_action' ? { kind: 'wording' } : undefined);
    try {
      const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ ...sessionAttentionAnswers[step], id: 'respond' }] });
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, step === 'question');
      const result = await workflow.run(definition);
      if (decision === null) {
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(boundary.rpc).not.toHaveBeenCalled();
        expect(native.session.getAgentStateSnapshot()?.requests?.['native-request']).toBeDefined();
        return;
      }
      expect(result).toMatchObject({ state: 'succeeded' });
      if (step === 'question') {
        expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({
          status: decision, structuredAnswersV1: { [questionId]: [yesId] },
        });
      } else {
        await expect(native.nativeResult).resolves.toMatchObject({ decision });
      }
      expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({
        method: `${sessionId}:${sessionAttentionAnswers[step].actionId}`,
        request: expect.objectContaining({ id: 'native-request', turnId, requestCreatedAt: native.cause.occurredAt }),
      }));
    } finally { await native.close(); }
  });

  function permissionDefinition(decision: 'deny' | 'allow'): WorkflowDefinitionV1 {
    return { version: 1, inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }],
      defaults: { agentTarget }, blocks: [{ kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
        sessionId: { kind: 'input', name: 'sourceSessionId' }, requestId: { kind: 'literal', value: 'native-request' },
        turnId: { kind: 'literal', value: turnId }, decision: { kind: 'literal', value: decision },
      } }] };
  }

  it.each([['deny', 'denied'], ['allow', 'approved']] as const)(
    'applies a profile-authorized %s to the triggering permission occurrence', async (decision, expected) => {
    const native = await createPendingNativeRequest('permission');
    try {
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep);
      await expect(workflow.run(permissionDefinition(decision))).resolves.toMatchObject({ state: 'succeeded' });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: expected });
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({ status: expected });
    } finally { await native.close(); }
  });

  it('skips before responding when a person settles the permission before the status read', async () => {
    const native = await createPendingNativeRequest('permission');
    try {
      await expect(native.cli.sessionPermissionRespond!({
        sessionId, requestId: 'native-request', turnId, decision: 'allow',
      })).resolves.toMatchObject({ ok: true });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
      boundary.rpc.mockClear();

      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep);
      const sourceSession = { kind: 'input', name: 'sourceSessionId' } as const;
      const outcome = await workflow.run({
        version: 1,
        inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }],
        defaults: { agentTarget },
        blocks: [
          { kind: 'action', id: 'status', actionId: 'session.status.get', input: {
            sessionId: sourceSession, live: { kind: 'literal', value: false },
          } },
          { kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
            sessionId: sourceSession,
            requestId: { kind: 'result', producer: { blockId: 'status', scope: { kind: 'current' } }, path: ['triggeringPendingRequest', 'requestId'] },
            turnId: { kind: 'literal', value: turnId },
            decision: { kind: 'literal', value: 'deny' },
          } },
        ],
      });

      expect(workflow.readStatus).toHaveBeenCalledOnce();
      expect(boundary.rpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: `${sessionId}:session.permission.respond` }));
      expect(outcome).toMatchObject({ state: 'skipped', reason: 'stale', skippedReason: 'stale' });
      expect(workflow.store.list()).toContainEqual(expect.objectContaining({ blockId: 'respond', lifecycle: 'skipped', reason: 'stale' }));
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.['native-request']).toMatchObject({ status: 'approved' });
    } finally { await native.close(); }
  });

  describe.each(['Agent with an Event-bound reply', 'Code with a declared status input'] as const)('%s', consumer => {
    it.each([
      { scenario: 'original pending', reason: null },
      { scenario: 'answered by the person', reason: 'stale' },
      { scenario: 'newer request pending', reason: 'stale' },
      { scenario: 'status unavailable', reason: 'source_unavailable' },
    ] as const)('uses the original permission occurrence when $scenario', async ({ scenario, reason }) => {
      const native = await createPendingNativeRequest('permission');
      try {
        if (reason === 'stale') {
          await expect(native.cli.sessionPermissionRespond!({
            sessionId, requestId: 'native-request', turnId, decision: 'allow',
          })).resolves.toMatchObject({ ok: true });
          await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
        }
        if (scenario === 'newer request pending') {
          void native.handler.handleToolCall('newer-request', 'Edit', {
            file_path: '/repo/b.txt', old_string: 'old', new_string: 'new',
          }, { turnId, requireExplicitApproval: true }).catch(() => undefined);
          await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.['newer-request']).toBeDefined());
        }
        if (scenario === 'status unavailable') native.makeStatusUnavailable();
        boundary.rpc.mockClear();

        const source = { kind: 'input', name: 'sourceSessionId' } as const;
        const result = (blockId: string, ...path: string[]) => ({
          kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path,
        } as const);
        const usesCode = consumer === 'Code with a declared status input';
        const definition: WorkflowDefinitionV1 = {
          version: 1, inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }], defaults: { agentTarget },
          blocks: [
            { kind: 'action', id: 'status', actionId: 'session.status.get', input: {
              sessionId: source, live: { kind: 'literal', value: false },
            } },
            ...(usesCode ? [{
              kind: 'code', id: 'respond', input: [result('status', 'triggeringPendingRequest'), source],
              code: `
                const [request, sessionId] = input;
                await happier.session.permission.respond({ sessionId, requestId: request.requestId, turnId: request.turnId, decision: 'deny' });
                return { responded: true };
              `,
            } satisfies WorkflowDefinitionV1['blocks'][number]] : [
              { kind: 'step', id: 'classify', execution: { conversation: { kind: 'fresh' } },
                document: { text: 'Classify the permission.', references: [], attachments: [] },
                input: [result('status', 'triggeringPendingRequest')],
                result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
                  required: ['decision'], properties: { decision: { enum: ['deny', 'allow'] } } } },
              } satisfies WorkflowDefinitionV1['blocks'][number],
              { kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
                sessionId: source, requestId: workflowSessionAttentionFieldV1('requestId'),
                turnId: workflowSessionAttentionFieldV1('sourceTurnId'), decision: result('classify', 'decision'),
              } } as const,
            ]),
          ],
        };
        const store = createInMemoryWorkflowCoordinatorStore();
        const actionsSettings = ActionsSettingsV1Schema.parse({
          v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
        });
        const profile = ApprovalProfileV1Schema.parse({ id: 'native-permissions', name: 'Native permissions', actions: {
          'session.permission.respond': { sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: false } },
        } });
        const classify = vi.fn<Parameters<typeof createTestWorkflowCoordinator>[0]['executeStep']>(async invocation => {
          await invocation.beforeInputAdmission();
          expect(invocation.input.values).toEqual([expect.objectContaining({ requestId: 'native-request', turnId })]);
          return { kind: 'completed', resultEncoding: 'typed', result: { decision: 'deny' } };
        });
        const readStatus = vi.fn(native.cli.sessionStatusGet);
        const openCoordinator = () => createTestWorkflowCoordinator({
          store, executeStep: classify,
          resolveWorkspace: async () => ({
            ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
          }),
          action: {
            executor: createActionExecutor({
              ...createUnavailableActionTransportDeps(),
              readActionsSettings: () => actionsSettings, sessionStatusGet: readStatus,
              sessionPermissionRespond: native.cli.sessionPermissionRespond,
            }),
            observeRun: async () => { throw new Error('Unexpected child Run'); },
            buildContext: async execution => {
              const built = buildWorkflowActionContext({ ...execution, automationId: 'native-automation' });
              return {
                ...built, surface: 'cli', runtimeAccountId: 'native-owner', expectedAccountId: 'native-owner',
                defaultSessionId: sessionId, serverIdentityId: homeId, actionsSettings,
                actionCaller: { ...built.actionCaller!, stepSavedByOwner: true } as typeof built.actionCaller,
                approvalProfileId: profile.id, approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
              };
            },
          },
        });
        const run = () => openCoordinator().run({
          runId: 'native-permission-status-dependency', definition, inputs: { sourceSessionId: sessionId },
          executionTarget: { kind: 'session' }, originSessionId: sessionId,
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
          automationCause: native.cause,
          triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], projectWorkflowSessionAttentionEventOccurrenceV1(native.cause)),
        });
        const replyCalls = () => boundary.rpc.mock.calls.map(([call]) => call)
          .filter(call => call.method === `${sessionId}:session.permission.respond`);
        const outcome = await run();

        expect(readStatus).toHaveBeenCalledOnce();
        expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'status', lifecycle: 'completed' }));
        if (reason === null) {
          expect(outcome, JSON.stringify(store.list().map(({ blockId, lifecycle, reason, reasonMessage }) => ({ blockId, lifecycle, reason, reasonMessage })))).toMatchObject({ state: 'succeeded' });
          expect(classify).toHaveBeenCalledTimes(usesCode ? 0 : 1);
          expect(replyCalls()).toEqual([expect.objectContaining({ request: expect.objectContaining({ id: 'native-request', turnId }) })]);
          await expect(native.nativeResult).resolves.toMatchObject({ decision: 'denied' });
          return;
        }
        const skipped = { state: 'skipped', reason, skippedReason: reason };
        const assertSessionUnchanged = () => {
          const state = native.session.getAgentStateSnapshot();
          if (reason === 'stale') expect(state?.completedRequests?.['native-request']).toMatchObject({ status: 'approved' });
          else expect(state?.requests?.['native-request']).toBeDefined();
          if (scenario === 'newer request pending') expect(state?.requests?.['newer-request']).toBeDefined();
        };
        expect(outcome).toMatchObject(skipped);
        expect(store.list()).toContainEqual(expect.objectContaining({ lifecycle: 'skipped', reason }));
        assertSessionUnchanged();
        // Recreate the daemon's coordinator from the same retained history.
        await expect(run()).resolves.toMatchObject(skipped);
        assertSessionUnchanged();
        expect(readStatus).toHaveBeenCalledOnce();
        expect(classify).not.toHaveBeenCalled();
        expect(replyCalls()).toEqual([]);
      } finally { await native.close(); }
    });
  });

  it('skips an exact native permission settled before the first approval preview', async () => {
    const native = await createPendingNativeRequest('permission');
    try {
      const executeStep = createClassifierTransport('error').executeStep;
      const workflow = createCoordinator(native, executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
          sessionId: { kind: 'literal', value: sessionId },
          requestId: { kind: 'literal', value: 'native-request' },
          turnId: { kind: 'literal', value: turnId },
          nativeChoice: { kind: 'literal', value: { requirementId: 'provider-approval-a', choiceId: 'reject' } },
        },
      }] };
      await expect(native.cli.sessionPermissionRespond!({
        sessionId, requestId: 'native-request', turnId, decision: 'allow',
      })).resolves.toMatchObject({ ok: true });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });

      const outcome = { state: 'skipped', skippedReason: 'stale' };
      await expect(workflow.run(definition)).resolves.toMatchObject(outcome);
      expect(workflow.readApproval()).toBeNull();
      const reopened = createCoordinator(native, executeStep, false, true, workflow.persistence);
      await expect(reopened.run(definition)).resolves.toMatchObject(outcome);
    } finally { await native.close(); }
  });

  it.each(['settled', 'replaced'] as const)('skips ordinary Ask when the triggering permission is %s', async state => {
    const native = await createPendingNativeRequest('permission');
    try {
      const requestId = 'native-request';
      const original = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      await expect(native.cli.sessionPermissionRespond!({
        sessionId, requestId, turnId, decision: 'allow',
      })).resolves.toMatchObject({ ok: true });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
      if (state === 'replaced') {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(original.createdAt + 1);
        const replacement = native.handler.handleToolCall(requestId, 'Edit', {
          file_path: '/repo/b.txt', old_string: 'before', new_string: 'after',
        }, { turnId, requireExplicitApproval: true });
        void replacement.catch(() => {});
        await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
          createdAt: original.createdAt + 1, turnId,
        }));
        vi.useRealTimers();
      }
      boundary.rpc.mockClear();
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const outcome = await workflow.run(permissionDefinition('deny'));
      expect({ outcome, approval: workflow.readApproval() }).toMatchObject({
        outcome: { state: 'skipped', skippedReason: 'stale' }, approval: null,
      });
      expect(boundary.rpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: `${sessionId}:session.permission.respond` }));
      if (state === 'replaced') {
        expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]?.createdAt).toBe(original.createdAt + 1);
      }
    } finally { vi.useRealTimers(); await native.close(); }
  });

  it('carries the triggering permission occurrence through deferred approval and settlement', async () => {
    const native = await createPendingNativeRequest('permission');
    try {
      const requestId = 'native-request';
      const originalRequest = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const definition = permissionDefinition('deny');

      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(workflow.readApproval()).toMatchObject({
        status: 'open',
        actionArgs: { requestId, sessionId, turnId, requestCreatedAt: originalRequest.createdAt },
      });
      expect(await workflow.approve()).toMatchObject({ ok: true });
      expect(workflow.readApproval()).toMatchObject({ execution: { ok: true } });
      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'succeeded' });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: 'denied' });
      expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({
        method: `${sessionId}:session.permission.respond`,
        request: expect.objectContaining({ id: requestId, turnId, requestCreatedAt: originalRequest.createdAt }),
      }));
    } finally { await native.close(); }
  });

  it.each([
    { replaced: true, errorCode: 'permission_request_not_found', outcome: { state: 'skipped', skippedReason: 'stale' } },
    { replaced: false, errorCode: 'permission_response_invalid', outcome: { state: 'interrupted', reason: 'permission_response_invalid' } },
  ] as const)('reports an approved Deny once when the permission was replaced: $replaced', async ({ replaced, errorCode, outcome }) => {
    const native = await createPendingNativeRequest('permission', 'plain', undefined,
      permissionChoices('provider-approval-a', replaced ? 'reject_once' : 'reject_always'));
    try {
      const requestId = 'native-request';
      const original = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const definition = permissionDefinition('deny');
      const respondByHand = () => native.cli.sessionPermissionRespond!({ sessionId, requestId, turnId, decision: 'allow' });

      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(workflow.readApproval()).toMatchObject({
        status: 'open',
        actionArgs: { requestId, sessionId, turnId, requestCreatedAt: original.createdAt },
      });

      let pendingResult = native.nativeResult;
      let pendingCreatedAt = original.createdAt;
      if (replaced) {
        await expect(respondByHand()).resolves.toEqual({ ok: true });
        await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });

        pendingCreatedAt = original.createdAt + 1;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(pendingCreatedAt);
        pendingResult = native.handler.handleToolCall(requestId, 'Edit', {
          file_path: '/repo/b.txt', old_string: 'before', new_string: 'after',
        }, { turnId, requireExplicitApproval: true, nativeChoices: permissionChoices('provider-approval-b', 'reject_always') });
        void pendingResult.catch(() => {});
        await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
          createdAt: pendingCreatedAt, turnId, nativeChoices: { requirementId: 'provider-approval-b' },
        }));
        vi.useRealTimers();
      }

      const callsBeforeReplay = boundary.rpc.mock.calls.length;
      await expect(workflow.approve()).resolves.toMatchObject({ ok: true });
      const resumed = await workflow.run(definition);
      expect({ execution: workflow.readApproval()?.execution, resumed }).toMatchObject({
        execution: { ok: false, errorCode },
        resumed: outcome,
      });
      const replies = boundary.rpc.mock.calls.slice(callsBeforeReplay).map(([call]) => call)
        .filter(call => call.method === `${sessionId}:session.permission.respond`);
      expect(replies).toHaveLength(1);
      expect(replies[0].request).toMatchObject({ id: requestId, turnId, requestCreatedAt: original.createdAt });
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({ createdAt: pendingCreatedAt, turnId });
      await expect(respondByHand()).resolves.toEqual({ ok: true });
      await expect(pendingResult).resolves.toMatchObject({ decision: 'approved' });
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeUndefined();
    } finally {
      vi.useRealTimers();
      await native.close();
    }
  });

  it.each([
    { scenario: 'current offer', current: true },
    { scenario: 'answered by hand' },
    { scenario: 'replacement with the same requirement', replacement: 'provider-approval-a' },
    { scenario: 'replacement with a different requirement', replacement: 'provider-approval-b' },
    { scenario: 'replacement across executor restart', replacement: 'provider-approval-a', restart: true },
  ])('binds an approved OpenCode choice to its original occurrence ($scenario)', async ({ current, replacement, restart }) => {
    const requestId = 'native-request';
    const originalRequirementId = 'provider-approval-a';
    const openCodeOffer = (requirementId: string, filePath: string) => buildOpenCodePermissionApprovalRequest({
      requestId: requirementId, providerSessionId: 'opencode-session', permission: 'edit', patterns: [filePath],
    }, '/repo').nativeChoices!;
    const nativeChoice = { requirementId: originalRequirementId, choiceId: 'deny' };
    const native = await createPendingNativeRequest('permission', 'plain', undefined, openCodeOffer(originalRequirementId, '/repo/a.txt'));
    try {
      const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const executeStep = createClassifierTransport('error').executeStep;
      let workflow = createCoordinator(native, executeStep, false, true, undefined, restart);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'respond', actionId: 'session.permission.respond', input: {
          sessionId: { kind: 'literal', value: sessionId }, requestId: { kind: 'literal', value: requestId },
          turnId: { kind: 'literal', value: turnId }, nativeChoice: { kind: 'literal', value: nativeChoice },
        },
      }] };
      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      const saved = workflow.readApproval();

      const respondByHand = (requirementId: string) => native.cli.sessionPermissionRespond!({
        sessionId, requestId, turnId, nativeChoice: { requirementId, choiceId: 'allow' },
      });
      if (!current) {
        await expect(respondByHand(originalRequirementId)).resolves.toMatchObject({ ok: true });
        await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
      }

      let replacementResult: ReturnType<typeof native.handler.handleToolCall> | undefined;
      if (replacement) {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(first.createdAt + 1);
        replacementResult = native.handler.handleToolCall(requestId, 'Edit', {
          file_path: '/repo/b.txt', old_string: 'before', new_string: 'after',
        }, { turnId, requireExplicitApproval: true, nativeChoices: openCodeOffer(replacement, '/repo/b.txt') });
        void replacementResult.catch(() => {});
        await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
          createdAt: first.createdAt + 1, nativeChoices: { requirementId: replacement },
        }));
        vi.useRealTimers();
      }

      const permissionReplies = () => boundary.rpc.mock.calls.map(([call]) => call)
        .filter(call => call.method === `${sessionId}:session.permission.respond`);
      const replyCount = permissionReplies().length;
      if (restart) {
        await expect(workflow.approve()).resolves.toMatchObject({ ok: false });
        expect(workflow.readApproval()).toMatchObject({ status: 'approved', decision: { kind: 'approve' } });
        expect(permissionReplies()).toHaveLength(replyCount);
        workflow = createCoordinator(native, executeStep, false, true, workflow.persistence);
        await expect(workflow.replayApproval()).resolves.toMatchObject({ ok: true });
      } else {
        await expect(workflow.approve()).resolves.toMatchObject({ ok: true });
      }

      const reopened = createCoordinator(native, executeStep, false, true, workflow.persistence);
      const outcome = await reopened.run(definition);
      expect({ execution: workflow.readApproval()?.execution, outcome }).toMatchObject(current
        ? { execution: { ok: true }, outcome: { state: 'succeeded' } }
        : { execution: { ok: false, errorCode: 'permission_request_not_found' },
          outcome: { state: 'skipped', skippedReason: 'stale' } });
      expect(saved).toMatchObject({ actionArgs: { requestId, turnId, nativeChoice, requestCreatedAt: first.createdAt } });
      const replies = permissionReplies().slice(replyCount);
      expect(replies).toHaveLength(1);
      expect(replies[0].request).toMatchObject({ id: requestId, turnId, nativeChoice, requestCreatedAt: first.createdAt });

      if (replacement && replacementResult) {
        expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({ createdAt: first.createdAt + 1 });
        await expect(respondByHand(replacement)).resolves.toMatchObject({ ok: true });
        await expect(replacementResult).resolves.toMatchObject({ decision: 'approved' });
      }
      if (current) await expect(native.nativeResult).resolves.toMatchObject({ decision: 'denied' });
      const state = native.session.getAgentStateSnapshot();
      expect(state?.requests?.[requestId]).toBeUndefined();
      expect(state?.completedRequests?.[requestId]).toMatchObject({ status: current ? 'denied' : 'approved' });
    } finally {
      vi.useRealTimers();
      await native.close();
    }
  });

  it.each([['deny', 'allow', 'approved'], ['allow', 'deny', 'denied']] as const)(
    'skips a late Workflow %s and leaves the replacement permission open', async (decision, personDecision, expected) => {
    const native = await createPendingNativeRequest('permission');
    const rpc = boundary.rpc.getMockImplementation()!;
    const held = createDeferred();
    const release = createDeferred();
    boundary.rpc.mockImplementation(async (call: Parameters<typeof callSessionRpc>[0]) => {
      if (call.method === `${sessionId}:session.permission.respond`
        && call.localActionContext?.actionCaller?.kind === 'workflowRun') {
        held.resolve();
        await release.promise;
      }
      return rpc(call);
    });
    const running = createCoordinator(native, createClassifierTransport('error').executeStep).run(permissionDefinition(decision));
    try {
      await Promise.race([held.promise, running.then(outcome => {
        throw new Error(`The Workflow finished before sending its response: ${outcome.state}`);
      })]);
      const requestId = 'native-request';
      const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const respondByHand = () => native.cli.sessionPermissionRespond!({ sessionId, requestId, turnId, decision: personDecision });
      await expect(respondByHand()).resolves.toEqual({ ok: true });
      await expect(native.nativeResult).resolves.toMatchObject({ decision: expected });

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(first.createdAt + 1);
      const replacement = native.handler.handleToolCall(requestId, 'Edit', {
        file_path: '/repo/b.txt', old_string: 'before', new_string: 'after',
      }, { turnId, requireExplicitApproval: true, nativeChoices: permissionChoices('provider-approval-b') });
      void replacement.catch(() => {});
      await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
        createdAt: first.createdAt + 1, turnId, nativeChoices: { requirementId: 'provider-approval-b' },
      }));
      vi.useRealTimers();

      release.resolve();
      const outcome = await running;
      expect({
        outcome,
        pending: native.session.getAgentStateSnapshot()?.requests?.[requestId],
      }).toMatchObject({
        outcome: { state: 'skipped', reason: 'stale' },
        pending: { createdAt: first.createdAt + 1, turnId },
      });
      await expect(respondByHand()).resolves.toEqual({ ok: true });
      await expect(replacement).resolves.toMatchObject({ decision: expected });
    } finally {
      vi.useRealTimers();
      release.resolve();
      await native.close();
    }
  });

  it.each(['native-request', 'unrelated-missing'] as const)('distinguishes stale trigger settlement from unrelated response admission for %s', async requestId => {
    const native = await createPendingNativeRequest('user_action');
    try {
      await native.humanAnswer({ id: 'native-request', turnId, approved: true,
        answers: { [questionId]: [noId] } });
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep);
      await expect(workflow.run({ version: 1, inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }],
        defaults: { agentTarget }, blocks: [{ kind: 'action', id: 'answer',
        actionId: 'session.user_action.answer', input: { sessionId: { kind: 'input', name: 'sourceSessionId' },
          requestId: { kind: 'literal', value: requestId }, turnId: { kind: 'literal', value: turnId },
          answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] } } }] })).resolves.toMatchObject(
        requestId === 'native-request' ? { state: 'skipped', reason: 'stale' } : { state: 'failed', reason: 'approvals_not_supported' });
      if (requestId === 'unrelated-missing') {
        // The scoped attention opt-in does not admit a different request. The
        // Workflow stops at approval admission; exercise the native transport
        // separately to prove the registered owner retains its typed refusal.
        await expect(native.cli.sessionUserActionAnswer!({ sessionId, requestId, turnId,
          answers: [{ question: questionId, values: [yesId] }] })).resolves.toMatchObject({
          ok: false, errorCode: 'permission_request_not_found',
        });
      }
      await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
    } finally { await native.close(); }
  });

  it.each(['workflow', 'person'] as const)('runs a Code answer when the %s answers first', async actor => {
    const native = await createPendingNativeRequest('user_action', 'plain', { kind: 'wording' });
    const runId = 'native-code-run';
    const invocationRecordId = 'code-answer';
    const context = buildWorkflowActionContext({ runId, invocationRecordId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      automationId: 'native-automation', automationCause: native.cause });
    const connection = createWorkflowCodeModeConnection({
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
        readActionsSettings: () => accountSettingsParse({}).actionsSettingsV1,
        sessionStatusGet: native.cli.sessionStatusGet,
        sessionUserActionAnswer: native.cli.sessionUserActionAnswer }),
      context: { ...context, runtimeAccountId: 'native-owner', expectedAccountId: 'native-owner', defaultSessionId: sessionId,
        actionCaller: { ...context.actionCaller!, stepSavedByOwner: true } as typeof context.actionCaller,
        actionRequestId: createWorkflowActionRequestIdV1({ runId, logicalInvocationId: invocationRecordId, attempt: 1 }) },
    });
    try {
      if (actor === 'person') {
        await native.humanAnswer({
          id: 'native-request', turnId, approved: true, answers: { [questionId]: [noId] },
        });
      }
      const result = await runWorkflowCodeStep({
        connection,
        input: { sessionId, requestId: 'native-request', answers: [{ question: questionId, values: [yesId] }] },
        code: `
          await happier.session.status.get({ sessionId: input.sessionId, live: false });
          await happier.session.user_action.answer(input);
          return { answered: true };
        `,
      });
      const stored = native.session.getAgentStateSnapshot()?.completedRequests?.['native-request'];
      if (actor === 'person') {
        expect(result).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        expect(stored).toMatchObject({ structuredAnswersV1: { [questionId]: [noId] }, answeredBy: { kind: 'person' } });
        expect(stored).not.toHaveProperty('answeredByWorkflow');
      } else {
        expect(result).toMatchObject({ ok: true, output: { answered: true } });
        expect(stored).toMatchObject({
          structuredAnswersV1: { [questionId]: [yesId] },
          answeredByWorkflow: { v: 2, kind: 'workflow_invocation', runId, invocationRecordId },
        });
      }
    } finally { await native.close(); }
  });

  it.each([
    { name: 'uncaught question refusal', kind: 'user_action', handling: 'uncaught', requestId: 'native-request', state: 'skipped' },
    { name: 'uncaught permission refusal', kind: 'permission', handling: 'uncaught', requestId: 'native-request', state: 'skipped' },
    { name: 'caught refusal', kind: 'user_action', handling: 'caught', requestId: 'native-request', state: 'succeeded' },
    { name: 'script error with the same code and message', kind: 'user_action', handling: 'copy', requestId: 'native-request', state: 'failed' },
    { name: 'native refusal for a different request', kind: 'permission', handling: 'uncaught', requestId: 'other-request', state: 'failed' },
  ] as const)('settles a Code response according to the escaped error: $name', async ({ kind, handling, requestId, state }) => {
    const native = await createPendingNativeRequest(kind);
    const actionId = kind === 'permission' ? 'session.permission.respond' : 'session.user_action.answer';
    try {
      if (kind === 'permission') {
        await expect(native.cli.sessionPermissionRespond!({
          sessionId, requestId: 'native-request', turnId, decision: 'allow',
        })).resolves.toMatchObject({ ok: true });
        await expect(native.nativeResult).resolves.toMatchObject({ decision: 'approved' });
      } else {
        await native.humanAnswer({ id: 'native-request', turnId, approved: true, answers: { [questionId]: [noId] } });
        await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
      }
      boundary.rpc.mockClear();

      const store = createInMemoryWorkflowCoordinatorStore();
      const actionsSettings = ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
      });
      const readStatus = vi.fn(native.cli.sessionStatusGet);
      const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        readActionsSettings: () => actionsSettings,
        sessionStatusGet: readStatus,
        sessionUserActionAnswer: native.cli.sessionUserActionAnswer,
        sessionPermissionRespond: native.cli.sessionPermissionRespond,
      });
      const coordinator = createTestWorkflowCoordinator({
        store,
        executeStep: async () => { throw new Error('Unexpected Agent step'); },
        resolveWorkspace: async () => ({
          ok: true, workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        }),
        action: {
          executor,
          observeRun: async () => { throw new Error('Unexpected child Run'); },
          buildContext: async execution => {
            const built = buildWorkflowActionContext({ ...execution, automationId: 'native-automation' });
            return {
              ...built, surface: 'cli', runtimeAccountId: 'native-owner', expectedAccountId: 'native-owner',
              defaultSessionId: sessionId, serverIdentityId: homeId, actionsSettings,
              actionCaller: { ...built.actionCaller!, stepSavedByOwner: true } as typeof built.actionCaller,
              // Represent the extra response having been admitted so the native handler can refuse it.
              ...(requestId !== 'native-request' ? { bypassApprovals: true } : {}),
            };
          },
        },
      });
      const call = 'await happier.' + actionId + '(input);';
      const code = {
        uncaught: call,
        caught: `try { ${call} } catch (error) { return { code: error.code }; }`,
        copy: `try { ${call} } catch (error) { throw Object.assign(new Error(error.message), { code: error.code }); }`,
      }[handling];
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget }, blocks: [{
          kind: 'code', id: 'respond',
          input: [{ kind: 'literal', value: { sessionId, requestId, turnId, ...(kind === 'permission'
            ? { decision: 'deny' }
            : { answers: [{ question: questionId, values: [yesId] }] }) } }],
          code: `await happier.session.status.get({ sessionId: input.sessionId, live: false }); ${code}`,
        }],
        finalOutput: { kind: 'result', producer: { blockId: 'respond', scope: { kind: 'current' } }, path: [] },
      };
      const run = () => coordinator.run({
        runId: 'native-code-settlement', definition, inputs: {}, executionTarget: { kind: 'session' }, originSessionId: sessionId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        automationCause: native.cause,
        triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], projectWorkflowSessionAttentionEventOccurrenceV1(native.cause)),
      });
      const outcome = await run();

      const replyCalls = () => boundary.rpc.mock.calls.map(([call]) => call)
        .filter(call => call.method === `${sessionId}:${actionId}`);
      const statusReads = readStatus.mock.calls.length;
      expect(statusReads).toBeGreaterThan(0);
      if (kind === 'permission') {
        expect(replyCalls(), JSON.stringify(outcome)).toEqual([
          expect.objectContaining({ request: expect.objectContaining({ id: requestId }) }),
        ]);
      }
      const settledRequest = native.session.getAgentStateSnapshot()?.completedRequests?.['native-request'];
      if (kind === 'permission') {
        expect(settledRequest).toMatchObject({ status: 'approved' });
      } else {
        expect(settledRequest).toMatchObject({
          structuredAnswersV1: { [questionId]: [noId] }, answeredBy: { kind: 'person' },
        });
      }
      if (state === 'skipped') {
        expect(outcome).toMatchObject({ state, reason: 'stale', skippedReason: 'stale' });
        expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'respond', lifecycle: state, reason: 'stale' }));
        await expect(run()).resolves.toMatchObject({ state, skippedReason: 'stale' });
        expect(readStatus).toHaveBeenCalledTimes(statusReads);
      } else if (state === 'succeeded') {
        expect(outcome).toMatchObject({ state, finalOutput: { code: 'permission_request_not_found' } });
      } else {
        expect(outcome).toMatchObject({ state, reason: 'permission_request_not_found' });
      }
    } finally { await native.close(); }
  });

  it.each([['native-request', true], ['native-request', false], ['second-request', true]] as const)
    ('without a profile answers only the question that started the Run (%s, turn given: %s)', async (requestId, turnGiven) => {
    const native = await createPendingNativeRequest('user_action', 'plain',
      requestId === 'native-request' ? { kind: 'wording' } : undefined);
    try {
      let second: ReturnType<typeof native.askAgain> | undefined;
      if (requestId === 'second-request') {
        await native.humanAnswer({ id: 'native-request', turnId, approved: true, answers: { [questionId]: [noId] } });
        await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
        second = native.askAgain(requestId);
        await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined());
      }
      const run = createCoordinator(native, createClassifierTransport('error').executeStep, true).run({ version: 1,
        inputs: [{ name: 'sourceSessionId', valueType: 'string', required: true }],
        defaults: { agentTarget }, blocks: [{ kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          sessionId: { kind: 'input', name: 'sourceSessionId' }, requestId: { kind: 'literal', value: requestId },
          ...(turnGiven ? { turnId: { kind: 'literal', value: turnId } } : {}),
          answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] } } }] });
      if (requestId === 'native-request') {
        await expect(run).resolves.toMatchObject({ state: 'succeeded' });
        expect(native.session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({
          structuredAnswersV1: { [questionId]: [yesId] },
        });
        return;
      }
      await expect(run).resolves.toMatchObject({ state: 'failed', reason: 'approvals_not_supported' });
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined();
      await native.humanAnswer({ id: requestId, turnId, approved: true, answers: { [questionId]: [noId] } });
      await expect(second).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
    } finally { await native.close(); }
  });

  it('shows and settles a different dated question after the triggering question was answered', async () => {
    const native = await createPendingNativeRequest('user_action');
    try {
      const first = native.session.getAgentStateSnapshot()!.requests!['native-request']!;
      await native.humanAnswer({ id: 'native-request', turnId, approved: true, answers: { [questionId]: [noId] } });
      await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });

      const requestId = 'second-request';
      const wording = 'Proceed with the second request?';
      const requestCreatedAt = first.createdAt + 1;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(requestCreatedAt);
      const second = native.askAgain(requestId, wording);
      void second.catch(() => {});
      await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
        createdAt: requestCreatedAt, turnId,
      }));
      vi.useRealTimers();

      const executeStep = createClassifierTransport('error').executeStep;
      const workflow = createCoordinator(native, executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          sessionId: { kind: 'literal', value: sessionId },
          requestId: { kind: 'literal', value: requestId },
          turnId: { kind: 'literal', value: turnId },
          requestCreatedAt: { kind: 'literal', value: requestCreatedAt },
          answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] },
        },
      }] };

      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      const approval = ApprovalRequestV2Schema.parse(workflow.readApproval());
      expect(approval).toMatchObject({ status: 'open', actionArgs: { requestId, turnId, requestCreatedAt } });
      const presentation = describeApprovalRequestFields(approval);
      expect(presentation.unrepresentable).toBeNull();
      expect(presentation.rows).toContainEqual(expect.objectContaining({ kind: 'structuredAnswers',
        answers: [{ question: wording, values: ['Yes'] }],
      }));
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined();

      const reopened = createCoordinator(native, executeStep, false, true, workflow.persistence);
      await expect(reopened.approve()).resolves.toMatchObject({ ok: true });
      expect(reopened.readApproval()).toMatchObject({ execution: { ok: true } });
      await expect(reopened.run(definition)).resolves.toMatchObject({ state: 'succeeded' });
      await expect(second).resolves.toMatchObject({ answers: { [questionId]: [yesId] } });
    } finally {
      vi.useRealTimers();
      await native.close();
    }
  });

  it.each(['answered', 'replaced', 'unreadable'] as const)(
    'prepares a triggering question approval after the first question was %s', async status => {
      const native = await createPendingNativeRequest('user_action');
      try {
        const requestId = 'native-request';
        const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
        await native.humanAnswer({ id: requestId, turnId, approved: true, answers: { [questionId]: [noId] } });
        await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });

        if (status === 'replaced') {
          vi.useFakeTimers({ toFake: ['Date'] });
          vi.setSystemTime(first.createdAt + 1);
          void native.askAgain(requestId, 'Continue with the replacement?').catch(() => {});
          await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
            createdAt: first.createdAt + 1, turnId,
          }));
          vi.useRealTimers();
        }
        if (status === 'unreadable') {
          vi.mocked(axios.get).mockRejectedValue(new Error('Session status is unavailable'));
        }
        boundary.rpc.mockClear();
        const executeStep = createClassifierTransport('error').executeStep;
        const workflow = createCoordinator(native, executeStep, false, true);
        const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
          kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
            requestId: { kind: 'literal', value: requestId },
            answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] },
          },
        }] };
        const outcome = status === 'unreadable'
          ? { state: 'failed', reason: 'approval_context_unavailable' }
          : { state: 'skipped', reason: 'stale' };
        const pending = native.session.getAgentStateSnapshot()?.requests?.[requestId];
        await expect(workflow.run(definition)).resolves.toMatchObject(outcome);
        expect(workflow.readApproval()).toBeNull();
        if (status !== 'unreadable') {
          const reopened = createCoordinator(native, executeStep, false, true, workflow.persistence);
          await expect(reopened.run(definition)).resolves.toMatchObject(outcome);
          expect(reopened.readApproval()).toBeNull();
        }
        expect(boundary.rpc).not.toHaveBeenCalledWith(expect.objectContaining({
          method: `${sessionId}:session.user_action.answer`,
        }));
        expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(pending);
      } finally {
        vi.useRealTimers();
        await native.close();
      }
    },
  );

  it.each([
    { ask: false, namedTurn: undefined, late: 'interrupted', outcome: { state: 'skipped', reason: 'stale' } },
    { ask: true, namedTurn: undefined, late: 'replaced', outcome: { state: 'skipped', reason: 'stale' } },
    { ask: true, namedTurn: undefined, late: false, outcome: { state: 'succeeded' } },
    { ask: true, namedTurn: 'earlier-turn', late: false, outcome: { state: 'failed', reason: 'approval_context_unavailable' } },
  ] as const)('handles a Session answer with approval: $ask, named turn: $namedTurn, replacement: $late', async ({ ask, namedTurn, late, outcome }) => {
    const native = await createPendingNativeRequest('user_action');
    try {
      const requestId = 'native-request';
      const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, !ask, ask);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{ kind: 'action', id: 'answer',
        actionId: 'session.user_action.answer', input: {
          requestId: { kind: 'literal', value: requestId },
          ...(namedTurn === undefined ? {} : { turnId: { kind: 'literal', value: namedTurn } }),
          answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] },
        } }] };
      if (ask) {
        const waiting = await workflow.run(definition);
        if (namedTurn !== undefined) {
          expect(waiting).toMatchObject(outcome);
          expect(workflow.readApproval()).toBeNull();
          expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(first);
          return;
        }
        expect(waiting).toMatchObject({ state: 'paused', reason: 'approval_required' });
        expect(workflow.readApproval()).toMatchObject({ status: 'open', actionArgs: { requestId, sessionId } });
      }
      if (!late) {
        expect(await workflow.approve()).toMatchObject({ ok: true });
        expect(workflow.readApproval(), JSON.stringify(workflow.readApproval()?.execution)).toMatchObject({
          execution: { ok: true },
        });
        expect(await workflow.run(definition)).toMatchObject(outcome);
        await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [yesId] } });
        return;
      }
      if (late === 'interrupted') {
        await native.handler.reset({ scope: 'foreground' });
        expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeUndefined();
        expect(await workflow.run(definition)).toMatchObject(outcome);
        return;
      }
      const personAnswers = () => native.humanAnswer({ id: requestId, turnId, approved: true, answers: { [questionId]: [noId] } });
      await personAnswers();
      await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(first.createdAt + 1);
      const replacement = native.askAgain(requestId);
      void replacement.catch(() => {});
      await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
        createdAt: first.createdAt + 1, turnId,
      }));
      vi.useRealTimers();

      if (ask) {
        const decision = await workflow.approve();
        expect(decision).toMatchObject({ ok: true });
        expect(workflow.readApproval(), JSON.stringify(workflow.readApproval()?.execution)).toMatchObject({
          execution: { ok: false, errorCode: 'permission_request_not_found' },
        });
      }
      expect(await workflow.run(definition)).toMatchObject(outcome);
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
        createdAt: first.createdAt + 1, turnId,
      });
      await personAnswers();
      await expect(replacement).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
    } finally {
      vi.useRealTimers();
      await native.close();
    }
  });

  it('replays a reviewed answer as stale before checking the private replacement', async () => {
    const native = await createPendingNativeRequest('user_action');
    try {
      const requestId = 'native-request';
      const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const executeStep = createClassifierTransport('error').executeStep;
      const workflow = createCoordinator(native, executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          requestId: { kind: 'literal', value: requestId },
          answers: { kind: 'literal', value: [{ question: questionId, values: [yesId] }] },
        },
      }] };
      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      await native.humanAnswer({ id: requestId, turnId, approved: true, answers: { [questionId]: [noId] } });
      await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });

      const replacementCreatedAt = first.createdAt + 1;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(replacementCreatedAt);
      void native.handler.handleToolCall(requestId, 'AskUserQuestion', {
        questions: [{ id: questionId, question: 'What is the password?', required: true, isSecret: true }],
      }, { turnId, requireExplicitApproval: true }).catch(() => {});
      await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toMatchObject({
        createdAt: replacementCreatedAt, turnId,
      }));
      vi.useRealTimers();

      boundary.rpc.mockClear();
      const reopened = createCoordinator(native, executeStep, false, true, workflow.persistence);
      await expect(reopened.approve()).resolves.toMatchObject({ ok: true });
      const execution = reopened.readApproval()?.execution;
      const outcome = await reopened.run(definition);

      const attempted = boundary.rpc.mock.calls.map(([call]) => call)
        .find(call => call.method === `${sessionId}:session.user_action.answer`)!;
      expect(attempted).toMatchObject({ request: { id: requestId, requestCreatedAt: first.createdAt } });
      const { reviewedQuestionAnswerDigest: _reviewed, ...workflowCaller } = attempted.localActionContext!;
      const current = await boundary.rpc({
        ...attempted, request: { id: requestId, turnId, requestCreatedAt: replacementCreatedAt, approved: true,
          answers: { [questionId]: ['a proposed answer'] } },
        localActionContext: workflowCaller,
      });
      expect({ execution, outcome, current, pending: native.session.getAgentStateSnapshot()?.requests?.[requestId] })
        .toMatchObject({
          execution: { ok: false, errorCode: 'permission_request_not_found' },
          outcome: { state: 'skipped', skippedReason: 'stale' },
          current: { ok: false, errorCode: 'present_user_required', failureCause: { errorCode: 'question_secret' } },
          pending: { createdAt: replacementCreatedAt, turnId },
        });
    } finally { vi.useRealTimers(); await native.close(); }
  });

  it.each([
    { kind: 'money', execution: { ok: true } },
    { kind: 'customer_message', execution: { ok: true } },
    { kind: 'wording', replaceAnswer: true, execution: { ok: false, errorCode: 'permission_response_invalid' } },
    { kind: 'wording', privateField: true, execution: { ok: false, errorCode: 'present_user_required',
      failureCause: { errorCode: 'question_secret' } } },
  ] satisfies ReadonlyArray<{
    kind: SessionQuestionKindV1;
    replaceAnswer?: true;
    privateField?: true;
    execution: { ok: true } | { ok: false; errorCode: string; failureCause?: { errorCode: string } };
  }>)('applies only the reviewed answer ($kind, changed: $replaceAnswer, secret: $privateField)', async ({
    kind, replaceAnswer, privateField, execution,
  }) => {
    const native = await createPendingNativeRequest('user_action', 'plain', { kind, ...(privateField ? { privateField } : {}) });
    try {
      const requestId = 'native-request';
      const proposed = 'Use the reviewed answer';
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          requestId: { kind: 'literal', value: requestId },
          answers: { kind: 'literal', value: [{ question: questionId, values: [proposed] }] },
        },
      }] };
      await expect(workflow.run(definition)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      if (replaceAnswer) native.replaceAnswerInTransit('Use a different answer');
      await expect(workflow.approve()).resolves.toMatchObject({ ok: true });
      expect(workflow.readApproval(), JSON.stringify(workflow.readApproval()?.execution)).toMatchObject({
        decision: { kind: 'approve', authority: 'present_user' }, execution,
      });
      const state = native.session.getAgentStateSnapshot();
      if (execution.ok) {
        expect(state?.completedRequests?.[requestId]).toMatchObject({
          structuredAnswersV1: { [questionId]: [proposed] }, answeredBy: { kind: 'automation', accountId: 'native-owner' },
        });
      } else {
        expect(state?.completedRequests?.[requestId]).toBeUndefined();
        expect(state?.requests?.[requestId]).toBeDefined();
      }
    } finally { await native.close(); }
  });

  it.each([false, true])('shows the question with a decision-only Workflow approval (explicit occurrence: %s)', async explicit => {
    const native = await createPendingNativeRequest('user_action', 'plain', { kind: 'money' });
    try {
      const requestId = 'native-request';
      const pending = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          sessionId: { kind: 'literal', value: sessionId },
          requestId: { kind: 'literal', value: requestId },
          decision: { kind: 'literal', value: 'reject' },
          ...(explicit ? { requestCreatedAt: { kind: 'literal', value: pending.createdAt } } : {}),
        },
      }] };

      await expect(workflow.run(definition, true)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      const approval = ApprovalRequestV2Schema.parse(workflow.readApproval());
      expect(approval).toMatchObject({ status: 'open', actionArgs: { requestCreatedAt: pending.createdAt, decision: 'reject' } });
      expect(approval.actionArgs).not.toHaveProperty('answers');
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(pending);

      const presentation = describeApprovalRequestFields(approval);
      expect(presentation.unrepresentable).toBeNull();
      expect(presentation.rows).toContainEqual(expect.objectContaining({ kind: 'structuredAnswers',
        answers: [{ question: 'What wording should I use?', values: [] }],
      }));

      await expect(workflow.approve()).resolves.toMatchObject({ ok: true });
      expect(workflow.readApproval()).toMatchObject({ execution: { ok: true } });
      expect(native.session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({ status: 'denied' });
    } finally { await native.close(); }
  });

  it.each([
    { scenario: 'unknown kind', execution: { ok: true } },
    { scenario: 'money', question: { kind: 'money' }, execution: { ok: true } },
    { scenario: 'replacement', replace: true, execution: { ok: false, errorCode: 'permission_request_not_found' } },
    { scenario: 'secret', question: { kind: 'wording', privateField: true },
      execution: { ok: false, errorCode: 'present_user_required', failureCause: { errorCode: 'question_secret' } } },
  ] as const)('settles a manually started Workflow answer after approval ($scenario)', async row => {
    const question = 'question' in row ? row.question : undefined;
    const native = await createPendingNativeRequest('user_action', 'plain', question);
    try {
      const requestId = 'native-request';
      const first = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const proposed = question ? 'Use the reviewed answer' : yesId;
      const workflow = createCoordinator(native, createClassifierTransport('error').executeStep, false, true);
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: { agentTarget }, blocks: [{
        kind: 'action', id: 'answer', actionId: 'session.user_action.answer', input: {
          sessionId: { kind: 'literal', value: sessionId },
          requestId: { kind: 'literal', value: requestId },
          answers: { kind: 'literal', value: [{ question: questionId, values: [proposed] }] },
        },
      }] };

      await expect(workflow.run(definition, true)).resolves.toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(first);

      if ('replace' in row) {
        await native.humanAnswer({ id: requestId, turnId, approved: true, answers: { [questionId]: [noId] } });
        await expect(native.nativeResult).resolves.toMatchObject({ answers: { [questionId]: [noId] } });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(first.createdAt + 1);
        void native.askAgain(requestId).catch(() => {});
        await vi.waitFor(() => expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]?.createdAt)
          .toBe(first.createdAt + 1));
        vi.useRealTimers();
      }

      await expect(workflow.approve()).resolves.toMatchObject({ ok: true });
      expect(workflow.readApproval(), JSON.stringify(workflow.readApproval()?.execution)).toMatchObject({
        decision: { kind: 'approve', authority: 'present_user' }, execution: row.execution,
      });
      const state = native.session.getAgentStateSnapshot();
      if (row.execution.ok) {
        expect(state?.completedRequests?.[requestId]).toMatchObject({ structuredAnswersV1: { [questionId]: [proposed] } });
      } else {
        expect(state?.requests?.[requestId]?.createdAt).toBe(first.createdAt + ('replace' in row ? 1 : 0));
      }
    } finally {
      vi.useRealTimers();
      await native.close();
    }
  });

  it.each([
    { kind: undefined, refusal: { errorCode: 'present_user_required', failureCause: { errorCode: 'question_kind_unknown' } } },
    { kind: 'money', refusal: { errorCode: 'present_user_required', failureCause: { errorCode: 'question_money' } } },
    { kind: 'money', claim: { approvalArtifactId: 'native-answer-approval' }, refusal: { errorCode: 'permission_response_invalid' } },
  ] as const)('refuses the answer without verified approval ($kind, claimed: $claim)', async row => {
    const native = await createPendingNativeRequest('user_action', 'plain', row.kind ? { kind: row.kind } : undefined);
    try {
      const requestId = 'native-request';
      const pending = native.session.getAgentStateSnapshot()!.requests![requestId]!;
      const unapproved = {
        id: requestId, turnId, requestCreatedAt: pending.createdAt, approved: true,
        answers: { [questionId]: [row.kind === undefined ? yesId : 'Use the reviewed answer'] },
        ...('claim' in row ? row.claim : {}),
      };
      // Exercise Session admission with a Workflow caller and the authenticated Account,
      // as the private local channel would supply them. The input itself is untrusted.
      expect(await native.manager.handlers.get('session.user_action.answer')!(unapproved, {
        signal: new AbortController().signal,
        authorization: { kind: 'session.permission.respond', sessionId,
          actor: { kind: 'accountUser', accountId: 'native-owner', relationship: 'owner' } },
        localActionContext: { authority: 'account_automation',
          actionCaller: { kind: 'workflowRun', runId: 'native-attention-run',
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      })).toMatchObject({ ok: false, ...row.refusal });
      expect(native.session.getAgentStateSnapshot()?.requests?.[requestId]).toEqual(pending);
    } finally { await native.close(); }
  });

});
