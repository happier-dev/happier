import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import axios from 'axios';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { waitForSessionInputResult } from './sendSessionMessage';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionStoredContentCodec';
import { configuration } from '@/configuration';
import { openSessionEventSource } from '@/session/transport/socket/sessionSocketAgentState';
import { observeWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { SessionInputAuthorityV2Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WORKFLOW_ANSWER_META_KEY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { stampTurnFacts } from '@/agent/runtime/session/turn/stampTurnFacts';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { WORKFLOW_STEP_INPUT_EVENT_MESSAGE } from '@/session/shared/sessionTurnLifecycle';
import { CoordinationMessageRefV1Schema } from '@happier-dev/protocol/discussions/messageRefs';
import { classifyWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { applyWorkflowInvocationFactV1, WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { prepareWorkflowMessageDeliveryObservation, createWorkflowInvocationRecoveryObserver } from '@/daemon/workflows/invocationRecoveryObserver';
import { SessionMessageReplyOutcomeV1Schema, type SessionMessageReplyOutcomeV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createWorkflowSessionStepExecutor } from '@/daemon/workflows/sessionStepExecutor';
import { createWorkflowCoordinator, WorkflowRuntimeInterruption } from '@/daemon/workflows/coordinator';
import { DurableWorkflowCoordinatorStore } from '@/daemon/workflows/production';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { openWorkflowProgressStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import type { AgentState } from '@/api/types';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { buildOpenCodeProviderErrorIssue, projectOpenCodeRuntimeIssueDiagnostic } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeRuntimeEvents';

const socketBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/session/sockets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createSessionScopedSocket: socketBoundary.create,
  createSessionScopedSocketConnection: () => {
    const socket = socketBoundary.create();
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const failedOriginalReplyScenarios = ['weekly', 'unknown-reset', 'ordinary-failure', 'legacy-bare', 'provider-rate-limit', 'stored-provider-rate-limit'] as const;

async function runFailedOriginalWorkflowReply(
  scenario: typeof failedOriginalReplyScenarios[number],
  onAgentTurnStarted?: (sessionId: string, turnId: string) => void,
) {
  const sessionId = 'c' + 'b'.repeat(24), runId = 'quota-reply-run', accountId = 'account', machineId = 'machine';
  const providerRateLimit = scenario === 'provider-rate-limit' || scenario === 'stored-provider-rate-limit';
  const storedProviderReply = scenario === 'stored-provider-rate-limit';
  const agentId = providerRateLimit ? 'opencode' : 'claude';
  const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
  const definition = { version: 1 as const, inputs: [], defaults: {
    agentTarget: { kind: 'agent' as const, identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
  }, blocks: [{ kind: 'step' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] },
    input: [], result: { kind: 'text' as const } }] };
  const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition,
    context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
  if (!materialized.ok) throw new Error(materialized.error.code);
  const stored = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
  const rootRecordId = 'root';
  const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId, nextSequence: '1',
    frontier: { nextBlockOrdinal: 0, paused: false } };
  await stored.execute({ operation: 'initialize', runId, expectedRevision: 0,
    checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint })),
    rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', attempt: '0',
        invocationPath: { blockId: '$root', scope: [] }, logicalInvocationRecordId: rootRecordId } })) } });
  const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
    checkpoint, encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
    storage: stored, revision: stored.run().revision });
  const quota = scenario === 'weekly' || scenario === 'unknown-reset';
  const legacyPreview = scenario === 'legacy-bare' ? "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Amsterdam)"
    : quota ? 'Usage limit reached' : 'Provider rejected the requested model.';
  // Providers claude-ratelimit-issue-1107 owns the native weekly text/reset:
  // classifyPrimarySessionRuntimeIssue.claudeSdk.test.ts proves this emitted shape.
  const occurredAt = Date.parse('2026-11-07T09:52:00Z');
  const issue = providerRateLimit ? classifyPrimarySessionRuntimeIssue({
    cause: 'session_error', provider: agentId, occurredAt,
    error: projectOpenCodeRuntimeIssueDiagnostic(buildOpenCodeProviderErrorIssue({
      code: 'opencode_provider_session_error', error: { name: 'APIError', data: { statusCode: 429, isRetryable: true } },
      occurredAt,
    })),
  }) : SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
    code: quota ? 'usage_limit' : scenario === 'legacy-bare' ? 'claude_rate_limit' : 'model_not_found',
    source: quota ? 'usage_limit' : 'agent_session_error',
    agentId, occurredAt, sanitizedPreview: legacyPreview,
    ...(quota ? { usageLimit: { v: 1,
      resetAtMs: scenario === 'weekly' ? Date.parse('2026-11-09T15:00:00Z') : null,
      retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account',
      connectedService: { serviceId: 'happier.agent.claude/claude-subscription',
        profileId: 'issued-profile', groupId: 'issued-pool' },
    } } : {}),
  });
  const replyOutcome = storedProviderReply ? { kind: 'failed', runtimeIssueV1: issue } : { kind: 'failed' };
  let localId = '', invocationRecordId = '';
  socketBoundary.create.mockReturnValue(Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  // Only the authenticated Home transport is substituted; exact-input lookup,
  // reply custody, turn decoding, step execution and durable Run projection stay real.
  const readHome = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
      v: 1, mode: 'wait', disposition: 'observing', ...(!storedProviderReply ? { acceptedTurnId: 'failed-turn' } : {}),
      outcome: replyOutcome } } };
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
      id: 'input-row', localId, seq: 7, createdAt: 7, updatedAt: 7, content: { t: 'plain', v: {
        role: 'user', content: { type: 'text', text: 'Work' }, meta: { happierInputAuthorityV1: {
          v: 2, producer: 'workflow', caller: { kind: 'host' },
          permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' },
          workflow: { runId, invocationRecordId, purpose: 'invocation', stepOrdinal: '1', workDepth: 1 },
        } } } },
    } } };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: storedProviderReply ? [] : [
      { turnId: 'unrelated-turn', status: 'failed', startedAt: 1, updatedAt: 2, terminalAt: 2,
        lastRuntimeIssue: { ...issue, code: 'unrelated-private-issue' },
        transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], endSeqInclusive: 2 } },
      { turnId: 'failed-turn', status: 'failed', startedAt: 7, updatedAt: 12, terminalAt: 12,
        workflowInvocation: { runId, invocationRecordId }, lastRuntimeIssue: issue,
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7, endSeqInclusive: 12 } },
    ] } };
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [] } };
    throw new Error(`unexpected_quota_reply_read:${url}`);
  });
  const execute = createWorkflowSessionStepExecutor({ credentials: { token: 'token', encryption: null },
    prepareConversation: async () => { throw new Error('Retained input needs no preparation'); },
    materializeConversation: async () => { throw new Error('Retained input needs no materialization'); } });
  const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
    resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async params => {
      invocationRecordId = params.invocationRecordId!;
      localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId });
      const execution = { kind: 'session' as const, sessionId, localInputId: localId };
      await params.onInputAccepted(execution);
      return execute({ ...params, ...(onAgentTurnStarted ? { onAgentTurnStarted } : {}),
        invocation: { ...params.invocation, execution } });
    } });
  await expect(coordinator.run({ ...materialized.snapshot, runId, signal: new AbortController().signal }))
    .resolves.toMatchObject({ state: 'interrupted' });
  return { stored, invocationRecordId, accountId, runId, issue, quota, providerRateLimit, replyOutcome,
    sessionId, readHome, storedProviderReply };
}

it.each(failedOriginalReplyScenarios)(
  'retains a failed original reply diagnostic through the real Workflow Run attention (%s)', async scenario => {
  const { stored, invocationRecordId, accountId, runId, issue, quota, providerRateLimit, replyOutcome }
    = await runFailedOriginalWorkflowReply(scenario);
  const attentionRequired = quota;
  expect(stored.run()).toMatchObject({ attentionRequired, invocationAttentionRequired: attentionRequired });
  const leaf = stored.rowById(invocationRecordId)!;
  expect(leaf.index.lifecycle).toBe(attentionRequired ? 'needs_attention' : 'failed');
  const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: JSON.parse(leaf.contentEnvelope),
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationRecordId,
      sequence: leaf.index.sequence, parentRecordId: leaf.index.parentRecordId, memberOrdinal: leaf.index.memberOrdinal,
      attempt: leaf.index.attempt } });
  if (opened.kind !== 'available') throw new Error(opened.kind);
  const progress = opened.content;
  expect(progress.replyOutcome).toMatchObject(replyOutcome);
  expect(progress.reason).toMatchObject({
    code: issue.code,
    runtimeIssueV1: {
      code: issue.code, source: issue.source,
      ...(attentionRequired ? { usageLimit: issue.usageLimit } : {}),
      ...(providerRateLimit ? { failureCause: { phase: 'turn', failureReason: 'rate_limit', httpStatus: 429 } } : {}),
    },
  });
  if (scenario === 'ordinary-failure' || scenario === 'legacy-bare') {
    expect(JSON.stringify(progress.reason)).not.toContain(issue.sanitizedPreview);
  }
});

it.each(['weekly', 'stored-provider-rate-limit'] as const)(
  'observes exact Session agent turn witnesses from a failed original Workflow reply (%s)', async scenario => {
  const observedTurn = vi.fn();
  const { sessionId, readHome, storedProviderReply } = await runFailedOriginalWorkflowReply(scenario, observedTurn);
  if (storedProviderReply) expect(observedTurn).not.toHaveBeenCalled();
  else expect(observedTurn).toHaveBeenCalledExactlyOnceWith(sessionId, 'failed-turn');
  expect(readHome.mock.calls.filter(([url]) => url.endsWith('/turns'))).toHaveLength(1);
});

it.each(['unlimited', 'timed', 'answered_offline'] as const)('pushes native approval into Workflow attention across a restart (%s)', async (mode) => {
  const timed = mode !== 'unlimited';
  if (timed) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(1);
  }
  const sessionId = 'c' + 'a'.repeat(24), runId = 'native-approval-run', accountId = 'account', machineId = 'machine';
  const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
  const definition = { version: 1 as const, inputs: [], defaults: {
    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  }, blocks: [{ kind: 'step' as const,
    id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const },
    ...(timed ? { timeoutMs: 60_000 } : {}) }] };
  const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition,
    context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
  if (!materialized.ok) throw new Error(materialized.error.code);
  const stored = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
  const rootRecordId = 'root';
  const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId, nextSequence: '1',
    frontier: { nextBlockOrdinal: 0, paused: false } };
  await stored.execute({ operation: 'initialize', runId, expectedRevision: 0,
    checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint })),
    rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', attempt: '0',
        invocationPath: { blockId: '$root', scope: [] }, logicalInvocationRecordId: rootRecordId } })) } });
  const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
    checkpoint, encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
    storage: stored, revision: stored.run().revision });
  const socket = Object.assign(new EventEmitter(), { connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn() });
  socketBoundary.create.mockReturnValue(socket);
  let localId = '', invocationRecordId = '', finished = false;
  let agentState: AgentState = { requests: {} };
  const turnId = 'native-turn';
  const requests: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    requests.push(url);
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: '{}',
      pendingPermissionRequestCount: deriveActivitySummaryFromAgentState(agentState).pendingPermissionRequestCount,
      pendingUserActionRequestCount: deriveActivitySummaryFromAgentState(agentState).pendingUserActionRequestCount }) } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
      v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: turnId } } };
    const input = { id: 'input-row', localId, seq: 1, createdAt: 1, updatedAt: 1, content: { t: 'plain', v: {
      role: 'user', content: { type: 'text', text: 'Work' }, meta: { happierInputAuthorityV1: {
        v: 2, producer: 'workflow', caller: { kind: 'host' },
        permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' },
        workflow: { runId, invocationRecordId, purpose: 'invocation', stepOrdinal: '1', workDepth: 1 },
      } } } } };
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: input } };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 2, turns: [{ turnId,
      status: finished ? 'completed' : 'in_progress', startedAt: 1, updatedAt: 2, initiator: 'workflow', workDepth: 1,
      workflowInvocation: { runId, invocationRecordId }, transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1],
        ...(finished ? { finalAssistantMessageSeq: 2, endSeqInclusive: 2 } : {}) } }] } };
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [input, ...(finished ? [{
      id: 'answer', localId: null, seq: 2, createdAt: 2, updatedAt: 2, content: { t: 'plain', v:
        buildAcpAgentMessageEnvelope({ provider: 'external-agent', body: { type: 'message', message: 'Done' },
          meta: { runtimeTurnId: turnId, runtimeEventKind: 'transcript-message-committed' } }) },
    }] : [])] } };
    throw new Error(`unexpected_approval_read:${url}`);
  });
  const execute = createWorkflowSessionStepExecutor({ credentials: { token: 'token', encryption: null },
    prepareConversation: async () => { throw new Error('Retained input needs no preparation'); },
    materializeConversation: async () => { throw new Error('Retained input needs no materialization'); } });
  const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
    resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async params => {
      // Start at the already admitted native input, then retain the production
      // Session observer, leaf adapter, coordinator, envelope and Run projection.
      invocationRecordId = params.invocationRecordId!;
      localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId });
      const execution = { kind: 'session' as const, sessionId, localInputId: localId };
      await params.onInputAccepted(execution);
      return execute({ ...params, invocation: { ...params.invocation, execution } });
    } });
  let controller = new AbortController();
  let running = coordinator.run({ ...materialized.snapshot, runId, signal: controller.signal });
  try {
    await vi.waitFor(() => expect(socket.listenerCount('update')).toBeGreaterThan(0));
    await vi.waitFor(() => expect(requests.filter(url => new URL(url, 'http://home.test').pathname.endsWith('/reply')).length).toBeGreaterThanOrEqual(2));
    const push = () => socket.emit('update', { id: 'approval-update', seq: 1, createdAt: 2,
      body: { t: 'update-session', id: sessionId,
        pendingPermissionRequestCount: deriveActivitySummaryFromAgentState(agentState).pendingPermissionRequestCount,
        pendingUserActionRequestCount: deriveActivitySummaryFromAgentState(agentState).pendingUserActionRequestCount } });
    const approval = { tool: 'Bash', kind: 'permission' as const, arguments: { command: 'pwd' }, createdAt: 2, turnId };
    agentState = { requests: { 'exec-native': approval } }; push();
    await vi.waitFor(() => expect(stored.run()).toMatchObject({ state: 'running', attentionRequired: true, invocationAttentionRequired: true }));
    const readPermissionAttention = () => {
      const leaf = stored.rowById(invocationRecordId)!;
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope: JSON.parse(leaf.contentEnvelope),
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationRecordId,
          sequence: leaf.index.sequence, parentRecordId: leaf.index.parentRecordId, memberOrdinal: leaf.index.memberOrdinal,
          attempt: leaf.index.attempt } });
      if (opened.kind !== 'available') throw new Error(opened.kind);
      return opened.content;
    };
    expect(readPermissionAttention()).toMatchObject({ sessionPermissionPending: true, execution: { kind: 'session', sessionId } });
    const paused = readPermissionAttention().observationDeadline;
    if (timed) {
      expect(readPermissionAttention().observationDeadline).toEqual({ kind: 'waiting_for_person', remainingMs: expect.any(Number) });
      await vi.advanceTimersByTimeAsync(90_000);
      expect(stored.run()).toMatchObject({ state: 'running', invocationAttentionRequired: true });
    }
    const attentionRevision = stored.run().revision;
    controller.abort('workflow_runtime_interrupted');
    await running.catch(error => { if (!(error instanceof WorkflowRuntimeInterruption)) throw error; });
    const approve = () => {
      agentState = { requests: { 'exec-native': approval }, completedRequests: {
        'exec-native': { ...approval, status: 'approved', completedAt: 3 },
      } };
    };
    if (mode === 'answered_offline') {
      approve();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    const replyReads = requests.filter(url => new URL(url, 'http://home.test').pathname.endsWith('/reply')).length;
    controller = new AbortController();
    running = coordinator.run({ ...materialized.snapshot, runId, signal: controller.signal });
    await vi.waitFor(() => expect(requests.filter(url => new URL(url, 'http://home.test').pathname.endsWith('/reply')).length).toBeGreaterThanOrEqual(replyReads + 2));
    if (mode === 'answered_offline') {
      await vi.waitFor(() => expect(readPermissionAttention()).toMatchObject({
        observationDeadline: { kind: 'at' }, sessionPermissionPending: false,
      }));
      const deadline = readPermissionAttention().observationDeadline;
      if (deadline?.kind !== 'at' || paused?.kind !== 'waiting_for_person') throw new Error('Expected resumed deadline');
      expect(Date.parse(deadline.expiresAt)).toBeGreaterThanOrEqual(Date.now() + paused.remainingMs - 100);
      expect(stored.run()).toMatchObject({ state: 'running', invocationAttentionRequired: false });
      return;
    }
    expect(stored.run()).toMatchObject({ invocationAttentionRequired: true, revision: attentionRevision });
    const snapshotReads = () => requests.filter(url => url.endsWith(`/v2/sessions/${sessionId}`)).length;
    const beforePushReads = snapshotReads();
    for (let index = 0; index < 3; index += 1) push();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(stored.run().revision).toBe(attentionRevision);
    expect(snapshotReads()).toBe(beforePushReads);
    approve(); push();
    await vi.waitFor(() => expect(stored.run()).toMatchObject({ state: 'running', attentionRequired: false, invocationAttentionRequired: false }));
    expect(stored.run().revision).toBe(attentionRevision + 1);
    expect(readPermissionAttention().sessionPermissionPending).not.toBe(true);
    if (mode === 'timed') expect(readPermissionAttention().observationDeadline).toMatchObject({ kind: 'at' });
    expect(snapshotReads()).toBe(beforePushReads);
    // A question keeps the invocation in attention, while the settled permission stops being actionable.
    agentState = { requests: { 'exec-native': approval, question: { ...approval, kind: 'user_action' } } }; push();
    await vi.waitFor(() => expect(readPermissionAttention().sessionPermissionPending).toBe(true));
    agentState = { ...agentState, completedRequests: { 'exec-native': { ...approval, status: 'approved', completedAt: 3 } } }; push();
    await vi.waitFor(() => expect(readPermissionAttention().sessionPermissionPending).toBe(false));
    expect(stored.run().invocationAttentionRequired).toBe(true);
    agentState = { requests: {} }; push();
    await vi.waitFor(() => expect(stored.run().invocationAttentionRequired).toBe(false));
    expect(snapshotReads()).toBe(beforePushReads);
    // Recover both edges when the socket missed the native request/decision.
    agentState = { requests: { 'exec-native': approval } };
    socket.emit('connect');
    await vi.waitFor(() => expect(stored.run().invocationAttentionRequired).toBe(true));
    agentState = { requests: {} };
    socket.emit('connect');
    await vi.waitFor(() => expect(stored.run().invocationAttentionRequired).toBe(false));
  } finally {
    finished = true;
    controller.abort('workflow_runtime_interrupted');
    socket.emit('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
    await running.catch(error => { if (!(error instanceof WorkflowRuntimeInterruption)) throw error; });
  }
});

it('rejoins only the original completed Workflow turn when retained reply anchors are incomplete', async () => {
  const sessionId = 'c' + 'b'.repeat(24);
  const workflowInvocation = { runId: 'retained-run', invocationRecordId: '00000000-0000-4000-8000-000000000003' };
  const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...workflowInvocation });
  const turnId = 'native-turn-retained-2';
  let status: 'in_progress' | 'completed' = 'in_progress';
  let acceptedTurnId = turnId;
  let finalAssistantMessageSeq: number | null | undefined = null;
  let endSeqInclusive: number | undefined;
  let outcome: SessionMessageReplyOutcomeV1 | undefined;
  let hasReplyObligation = false;
  let discussionWorkflow = false;
  let invocation = workflowInvocation;
  let answerVisible = true;
  let onReplyRead: (() => void) | undefined;
  const socket = Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  });
  socketBoundary.create.mockReturnValue(socket);
  const row = (seq: number, value: unknown, inputLocalId: string | null = null) => ({
    id: `retained-row-${seq}`, localId: inputLocalId, seq, createdAt: seq, updatedAt: seq,
    content: { t: 'plain', v: value },
  });
  const inputBody = { role: 'user', content: { type: 'text', text: 'Work' }, meta: {
    happierInputAuthorityV1: SessionInputAuthorityV2Schema.parse({
      v: 2, producer: 'workflow', caller: { kind: 'host' },
      permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' },
      workflow: { ...workflowInvocation, purpose: 'invocation', stepOrdinal: '1', workDepth: 1 },
    }),
  } };
  const input = row(3, inputBody, localId);
  const assistant = (seq: number, text: string, runtimeTurnId: string, extra: Record<string, unknown> = {}, sidechainId?: string) => row(seq,
    buildAcpAgentMessageEnvelope({ provider: 'external-agent', body: { type: 'message', message: text,
      ...(sidechainId ? { sidechainId } : {}) },
    meta: { runtimeTurnId, runtimeEventKind: 'transcript-message-committed', ...extra } }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply') && !hasReplyObligation) return { status: 200, data: { v: 1, status: 'none' } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) {
      onReplyRead?.();
      return { status: 200, data: { v: 1, status: 'available', progress: {
      v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId, ...(outcome ? { outcome } : {}),
      ...(discussionWorkflow ? { workflow: { purpose: 'invocation', ...workflowInvocation }, discussion: {
        discussionId: 'discussion-1', messageId: 'question-1', throughSeq: 1, participantSessionId: sessionId,
      } } : {}),
    } } };
    }
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: input } };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 20, turns: [{
      turnId, status, startedAt: 3, updatedAt: 6, initiator: 'workflow', workDepth: 1, workflowInvocation: invocation,
      transcriptAnchors: { ...(finalAssistantMessageSeq === undefined ? {} : { finalAssistantMessageSeq }),
        ...(endSeqInclusive === undefined ? {} : { endSeqInclusive }) },
    }, { turnId: 'later-turn', status: 'completed', startedAt: 10, updatedAt: 12,
      initiator: 'workflow', workDepth: 1, workflowInvocation: { ...workflowInvocation,
        invocationRecordId: '00000000-0000-4000-8000-000000000004' },
      transcriptAnchors: { startUserMessageSeq: 10, userMessageSeqs: [10], finalAssistantMessageSeq: 12 },
    }] } };
    if (url.includes('/messages?')) {
      const messages = [input,
        ...(answerVisible ? [assistant(5, 'QA-FIN80 CHILD DONE', turnId)] : []),
        assistant(6, 'Other child', turnId, {}, 'sidechain'),
        assistant(7, 'Unfinished checkpoint', turnId, { runtimeEventKind: 'streaming',
          happierStreamSegmentV1: { segmentKind: 'assistant', segmentState: 'streaming' } }),
        assistant(12, 'Wrong later answer', 'later-turn'),
      ];
      const messageId = new URL(url).searchParams.get('messageId');
      return { status: 200, data: { hasMore: false, messages: messageId ? messages.filter(row => row.id === messageId) : messages } };
    }
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: false }) } };
    throw new Error(`unexpected_retained_read:${url}`);
  });
  const observe = () => observeWorkflowSessionInputResult({ credentials: { token: 'token', encryption: null },
    sessionId, localId, deadlineMs: 0 });
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  status = 'completed';
  const result = await observe();
  expect(result).toMatchObject({ ok: true, result: { kind: 'final_text', text: 'QA-FIN80 CHILD DONE',
    messageRef: { messageId: 'retained-row-5' } } });
  if (!result.ok) throw new Error('retained_input_unavailable');
  expect(classifyWorkflowSessionInputResult(result.result)).toMatchObject({ kind: 'completed', result: 'QA-FIN80 CHILD DONE' });
  hasReplyObligation = true;
  // A Discussion Workflow needs the original C2 fact in its immutable terminal
  // row. Native prose alone may still recover the ordinary retained turn above.
  discussionWorkflow = true;
  await expect(observe()).resolves.toMatchObject({ ok: false, code: 'session_reply_timeout' });
  const unsettledReplyRead = new Promise<void>(resolve => { onReplyRead = resolve; });
  const waitingForCustody = observeWorkflowSessionInputResult({ credentials: { token: 'token', encryption: null }, sessionId, localId });
  await unsettledReplyRead;
  onReplyRead = undefined;
  outcome = { kind: 'answer', result: { sessionId, messageId: 'retained-row-5' } };
  socket.emit('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
  await expect(waitingForCustody).resolves.toMatchObject({ ok: true, result: { kind: 'final_text', text: 'QA-FIN80 CHILD DONE' }, replyOutcome: outcome });
  // A reclaimed observer may first see C2 after C3 has replaced the native
  // result reference with its committed Discussion publication reference.
  outcome = { kind: 'answer', publicationRef: { kind: 'discussion',
    discussion: { serverId: 'home', discussionId: 'discussion-1' }, messageId: 'published-answer' } };
  await expect(observe()).resolves.toMatchObject({ ok: true,
    result: { kind: 'final_text', text: 'QA-FIN80 CHILD DONE', messageRef: { messageId: 'retained-row-5' } }, replyOutcome: outcome });
  acceptedTurnId = 'later-turn';
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  acceptedTurnId = turnId;
  discussionWorkflow = false;
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'fulfilled', outcome } });
  outcome = undefined;
  discussionWorkflow = false;
  hasReplyObligation = false;
  const recover = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
    machineId: 'machine-1', now: () => 0, actionExecutor: { execute: async () => { throw new Error('No detached Run'); } } });
  await expect(recover({ terminalParent: true, cancellationRequested: true,
    run: { id: workflowInvocation.runId, state: 'cancelled' }, index: { id: workflowInvocation.invocationRecordId, lifecycle: 'running' },
    progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
      invocationPath: { blockId: 'child', scope: [{ kind: 'workflow', blockId: 'nested' }] }, attempt: '0',
      logicalInvocationRecordId: workflowInvocation.invocationRecordId,
      execution: { kind: 'session', sessionId, localInputId: localId },
    }),
  })).resolves.toMatchObject({ kind: 'completed', result: 'QA-FIN80 CHILD DONE' });
  // The same retained turn may lack the anchor entirely, not just carry null.
  finalAssistantMessageSeq = undefined;
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'final_text', text: 'QA-FIN80 CHILD DONE' } });
  // Delayed transcript ACKs can also leave the retained terminal range short.
  endSeqInclusive = 3;
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'final_text', text: 'QA-FIN80 CHILD DONE' } });
  endSeqInclusive = undefined;
  answerVisible = false;
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  answerVisible = true;
  invocation = { ...workflowInvocation, invocationRecordId: '00000000-0000-4000-8000-000000000005' };
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  invocation = workflowInvocation;
  hasReplyObligation = true;
  discussionWorkflow = true;
  outcome = { kind: 'answer', publicationRef: { kind: 'discussion',
    discussion: { serverId: 'home', discussionId: 'discussion-1' }, messageId: 'published-answer' } };
  const authority = inputBody.meta.happierInputAuthorityV1;
  inputBody.meta.happierInputAuthorityV1 = SessionInputAuthorityV2Schema.parse({ ...authority, workflow: {
    ...workflowInvocation, purpose: 'invocation', stepOrdinal: '1', workDepth: 1,
    invocationRecordId: '00000000-0000-4000-8000-000000000005',
  } });
  await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  inputBody.meta.happierInputAuthorityV1 = authority;
  for (const kind of ['pass', 'declined', 'cancelled', 'failed', 'terminal_no_result'] as const) {
    outcome = SessionMessageReplyOutcomeV1Schema.parse({ kind });
    await expect(observe()).resolves.toMatchObject({ ok: true, result: { kind: 'fulfilled', outcome: { kind } } });
  }
});

it.each(['cancelled', 'failed'] as const)('observes original pre-provider %s without inventing a committed input', async kind => {
  const sessionId = 'c' + 'd'.repeat(24);
  let replyVisible = false;
  let replyReads = 0;
  socketBoundary.create.mockReturnValue(Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/by-local-id/original/reply')) {
      replyReads += 1;
      return { status: 200, data: replyVisible ? {
        v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing', outcome: { kind } },
      } : { v: 1, status: 'unavailable' } };
    }
    if (url.endsWith('/by-local-id/original')) throw Object.assign(new Error('Message not found'), {
      isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
    });
    if (url.includes('/pending')) return { status: 200, data: { pending: [] } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_pre_provider_read:${url}`);
  });
  const input = { credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, localId: 'original',
    observation: { kind: 'absolute_deadline', deadlineMs: 0 } } as const;
  expect(await waitForSessionInputResult(input)).toMatchObject({ ok: true, result: { kind: 'pending' } });
  expect(replyReads).toBe(0);
  expect(await waitForSessionInputResult({ ...input, observeReply: true }))
    .toMatchObject({ ok: true, result: { kind: 'pending' } });
  replyVisible = true;
  const result = await waitForSessionInputResult({ ...input, observeReply: true });
  expect(result).toMatchObject({ ok: true, result: { kind: 'fulfilled', outcome: { kind } }, replyOutcome: { kind } });
  expect(result).not.toHaveProperty('inputMessageRef');
});

it.each(['pass', 'answer'] as const)('settles an explicit pass or answer (%s) from original reply custody without an unrelated final', async kind => {
  const sessionId = 'c' + 'a'.repeat(24);
  socketBoundary.create.mockReturnValue(Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/by-local-id/question-1/reply')) return { status: 200, data: {
      v: 1, status: 'available', progress: { v: 1, mode: 'wait', acceptedTurnId: 'answer-turn',
        disposition: 'observing', outcome: kind === 'pass' ? { kind: 'pass' }
          : { kind: 'answer', result: { sessionId, messageId: 'committed-explicit-answer' } } } } };
    if (url.endsWith('/by-local-id/question-1')) return { status: 200, data: { message: {
      id: 'committed-question', localId: 'question-1', seq: 7, createdAt: 7, updatedAt: 7,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Anything to add?' } } },
    } } };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 7, turns: [] } };
    if (url.includes('/messages?')) {
      const messages = [
        { id: 'committed-explicit-answer', seq: 8, createdAt: 8, content: { t: 'plain', v: {
          role: 'agent', content: { type: 'text', text: 'Use revision abc123' } } } },
        { id: 'unrelated-final', seq: 9, createdAt: 9, content: { t: 'plain', v: {
          role: 'agent', content: { type: 'text', text: 'Wrong later answer' } } } },
      ];
      const messageId = new URL(url).searchParams.get('messageId');
      return { status: 200, data: { hasMore: false, messages: messageId ? messages.filter(row => row.id === messageId) : messages } };
    }
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_reply_read:${url}`);
  });
  await expect(waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, localId: 'question-1', observeReply: true, serverId: 'captured-qualified-home',
    observation: { kind: 'absolute_deadline', deadlineMs: 0 } })).resolves.toMatchObject({
      ok: true, inputMessageRef: { session: { serverId: 'captured-qualified-home', sessionId }, messageId: 'committed-question' },
      result: kind === 'pass' ? { kind: 'fulfilled', outcome: { kind: 'pass' } }
        : { kind: 'final_text', text: 'Use revision abc123', messageRef: {
            session: { serverId: 'captured-qualified-home', sessionId }, messageId: 'committed-explicit-answer' } },
    });
});

it.each(['plain', 'e2ee'] as const)('takes only the answer that names its own Workflow input, whatever Home says (%s)', async mode => {
  const sessionId = 'c' + 'b'.repeat(24);
  const invocation = (invocationRecordId: string) => ({ runId: 'enrolled-run', invocationRecordId });
  const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...invocation('second') });
  const ctx = mode === 'e2ee' ? { encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'dataKey' as const } : null;
  const plain = (v: unknown) => ({ t: 'plain' as const, v });
  const stored = (v: unknown) => ctx ? { t: 'encrypted' as const, c: encryptSessionPayload({ ctx, payload: v }) } : plain(v);
  const answerRow = (meta: Record<string, unknown>) => ({ role: 'agent', content: { type: 'text', text: 'An answer' }, meta });
  let answer: ReturnType<typeof stored> = plain(null);
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname } = new URL(url);
    reads.push(pathname);
    const reply = { v: 1, status: 'available', progress: { v: 1, mode: 'wait', acceptedTurnId: 'answer-turn',
      disposition: 'observing', outcome: { kind: 'answer', result: { sessionId, messageId: 'answer' } } } };
    if (pathname.endsWith(`/by-local-id/${encodeURIComponent(localId)}/reply`)) return { status: 200,
      data: url.includes('wait=settled') ? { v: 1, settled: 'reply', reply } : reply };
    if (pathname.endsWith(`/by-local-id/${encodeURIComponent(localId)}`)) return { status: 200, data: { message: {
      id: 'task', localId, seq: 7, createdAt: 7, updatedAt: 7, content: stored({ role: 'user', content: { type: 'text', text: 'Second task' } }) } } };
    if (pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 7, turns: [] } };
    if (pathname.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [{ id: 'answer', seq: 8, createdAt: 8,
      content: answer }] } };
    throw new Error(`unexpected_read:${url}`);
  });
  const observe = () => waitForSessionInputResult({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, localId,
    observeReply: true, throughSignedStart: true, onAttentionRequired: async () => {}, serverId: 'home', observation: { kind: 'absolute_deadline', deadlineMs: Date.now() + 5_000 },
    resolvedSessionTarget: { ok: true, ...(ctx ? { mode: 'e2ee' as const, ctx } : { mode: 'plain' as const, ctx }), sessionId, accountEncryptionCurrentness: null,
      rawSession: createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadata: '{}', active: true }) } });
  const right = answerRow({ runtimeTurnId: 'answer-turn', [WORKFLOW_ANSWER_META_KEY_V1]: invocation('second') });
  for (const [content, result] of [
    [stored(right), { kind: 'final_text', text: 'An answer' }],
    [stored(answerRow({ runtimeTurnId: 'answer-turn',
      [WORKFLOW_ANSWER_META_KEY_V1]: { ...invocation('second'), turnPurpose: 'improve_fix' } })),
    { kind: 'final_text', text: 'An answer' }],
    [stored(answerRow({ runtimeTurnId: 'answer-turn', [WORKFLOW_ANSWER_META_KEY_V1]: invocation('first') })), { kind: 'failed' }],
    [stored(answerRow({ runtimeTurnId: 'pre-limit-turn', [WORKFLOW_ANSWER_META_KEY_V1]: invocation('second') })), { kind: 'failed' }],
    [stored(answerRow({ [WORKFLOW_ANSWER_META_KEY_V1]: invocation('second') })), { kind: 'failed' }],
    [stored(answerRow({})), { kind: 'failed' }],
    // Home knows the Run and its records, so it could write this mark itself into a row nobody sealed.
    ...(ctx ? [[plain(right), { kind: 'failed' }]] as const : []),
  ] as const) {
    answer = content;
    expect(await observe()).toMatchObject({ ok: true, result });
  }
  // The signed start observes attention on the original reply's held read.
  expect(reads.filter(path => path === `/v2/sessions/${sessionId}`)).toEqual([]);
});

it('observes native attention through a signed held read without reading the Session', async () => {
  const sessionId = 'c' + 'b'.repeat(24);
  const localId = 'signed-attention';
  const reply = { v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing' } };
  const counts = (pendingPermissionRequestCount: number, pendingUserActionRequestCount: number) =>
    ({ v: 1, settled: 'pending_requests_changed', pendingRequests: { pendingPermissionRequestCount, pendingUserActionRequestCount } });
  const held = [counts(1, 0), counts(0, 1), counts(0, 0), { v: 1, settled: 'reply', reply: {
    ...reply, progress: { ...reply.progress, outcome: { kind: 'cancelled' } },
  } }];
  let settled = false;
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/reply')) {
      if (searchParams.has('wait')) {
        const data = held.shift();
        settled = data?.settled === 'reply';
        return { status: 200, data };
      }
      return { status: 200, data: settled ? { ...reply, progress: { ...reply.progress, outcome: { kind: 'cancelled' } } } : reply };
    }
    throw new Error(`unexpected_read:${url}`);
  });
  const onAttentionRequired = vi.fn(async () => {});
  const socketsBefore = socketBoundary.create.mock.calls.length;
  const result = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, localId, observeReply: true, throughSignedStart: true, onAttentionRequired,
    observation: { kind: 'no_deadline' },
    resolvedSessionTarget: { ok: true, mode: 'plain', ctx: null, sessionId, accountEncryptionCurrentness: null,
      rawSession: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } });
  expect(onAttentionRequired.mock.calls).toEqual([['permission'], ['user_action'], [null]]);
  expect(result).toMatchObject({ ok: true, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } });
  expect(get.mock.calls.map(([url]) => new URL(url)).filter(url => url.searchParams.has('wait'))
    .map(url => url.searchParams.get('pendingRequests'))).toEqual(['unknown', '1,0', '0,1', '0,0']);
  expect(get.mock.calls.some(([url]) => new URL(url).pathname === `/v2/sessions/${sessionId}`)).toBe(false);
  expect(socketBoundary.create.mock.calls.length).toBe(socketsBefore);
});

it.each(['signed-start', 'api-token'] as const)('uses the held failure while the original input is still queued (%s)', async arm => {
  const sessionId = 'c' + 'f'.repeat(24);
  const localId = 'held-failure';
  const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true });
  const failure = { kind: 'failed', runtimeIssueV1: SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', code: 'model_not_found',
    source: 'agent_session_error', occurredAt: 2,
  }) };
  const waiting = { v: 1, mode: 'wait', disposition: 'observing' };
  let held = false;
  const lateCustodyReads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (pathname.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
    if (pathname.includes('/pending')) return { status: 200, data: { pending: [{ localId, status: 'queued' }] } };
    if (pathname.endsWith(`/by-local-id/${localId}`)) throw Object.assign(new Error('Message not found'), {
      isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
    });
    if (pathname.endsWith(`/by-local-id/${localId}/reply`)) {
      if (searchParams.get('wait') === 'settled') {
        held = true;
        return { status: 200, data: { v: 1, settled: 'reply', reply: {
          v: 1, status: 'available', progress: { ...waiting, outcome: failure },
        } } };
      }
      if (held) {
        lateCustodyReads.push(url);
        throw Object.assign(new Error('Custody unavailable'), { isAxiosError: true, response: { status: 503 } });
      }
      return { status: 200, data: { v: 1, status: 'available', progress: waiting } };
    }
    throw new Error(`Unexpected held reply read: ${url}`);
  });
  const result = await waitForSessionInputResult({
    credentials: { token: 'execution-token', encryption: null }, idOrPrefix: sessionId, localId,
    observeReply: true, observation: { kind: 'no_deadline' },
    ...(arm === 'signed-start' ? { throughSignedStart: true as const, resolvedSessionTarget: {
      ok: true as const, mode: 'plain' as const, ctx: null, sessionId, accountEncryptionCurrentness: null, rawSession: session,
    } } : { observeThroughHomeReplyWait: true }),
  });
  expect(held).toBe(true);
  expect(result).toMatchObject({ ok: true, localId, result: { kind: 'fulfilled', outcome: failure }, replyOutcome: failure });
  expect(lateCustodyReads).toEqual([]);
});

it.each(['reply', 'expiry', 'cancel'] as const)('settles a 30-day Workflow Home wait by %s', async settlement => {
  vi.useFakeTimers();
  const nativeTimeoutLimit = 2 ** 31 - 1;
  // Model the Node timer boundary on the same clock as the Workflow deadline.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(delay => {
    const timeout = new AbortController();
    setTimeout(() => timeout.abort(), delay > nativeTimeoutLimit ? 1 : delay);
    return timeout.signal;
  });

  const sessionId = 'c' + 'f'.repeat(24);
  const localId = 'long-workflow-reply';
  const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true });
  const progress = { v: 1, mode: 'wait', disposition: 'observing' };
  const outcome = { kind: 'pass' };
  const deadlineMs = Date.now() + 30 * 24 * 60 * 60 * 1_000;
  const caller = new AbortController();
  const held = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/pending')) return { status: 200, data: { pending: [{ localId, status: 'queued' }] } };
    if (pathname.endsWith(`/by-local-id/${localId}`)) throw Object.assign(new Error('Message not found'), {
      isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
    });
    if (pathname.endsWith('/reply')) {
      if (searchParams.get('wait') !== 'settled') return { status: 200, data: { v: 1, status: 'available', progress } };
      held.resolve();
      await Promise.race([reply.promise, new Promise<never>((_, reject) => {
        config?.signal?.addEventListener?.('abort', () => reject(new Error('Held request cancelled')), { once: true });
      })]);
      return { status: 200, data: { v: 1, settled: 'reply', reply: {
        v: 1, status: 'available', progress: { ...progress, outcome },
      } } };
    }
    throw new Error(`Unexpected Workflow reply read: ${url}`);
  });
  const waiting = observeWorkflowSessionInputResult({
    credentials: { token: 'workflow-test-token', encryption: null }, sessionId, localId,
    deadlineMs, observeThroughHomeReplyWait: true, signal: caller.signal,
    resolvedSessionTarget: { ok: true, mode: 'plain', ctx: null, sessionId, accountEncryptionCurrentness: null, rawSession: session },
  });
  let settled = false;
  void waiting.then(() => { settled = true; });
  await held.promise;
  await vi.advanceTimersByTimeAsync(nativeTimeoutLimit + 10);
  expect(settled).toBe(false);
  if (settlement === 'reply') {
    reply.resolve();
    await expect(waiting).resolves.toMatchObject({ ok: true, localId, result: { kind: 'fulfilled', outcome } });
  } else if (settlement === 'expiry') {
    await vi.advanceTimersByTimeAsync(deadlineMs - Date.now());
    await expect(waiting).resolves.toMatchObject({ ok: true, localId, result: { kind: 'pending' } });
  } else {
    caller.abort();
    await expect(waiting).resolves.toMatchObject({ ok: false, code: 'cancelled' });
  }
});

it('keeps a signed wait for a person through a lost connection and a restarted Home', async () => {
  const sessionId = 'c' + 'b'.repeat(24);
  const localId = 'signed-long-wait';
  const waiting = { v: 1, mode: 'wait', disposition: 'observing' };
  const answered = { v: 1, status: 'available', progress: { ...waiting, outcome: { kind: 'cancelled' } } };
  const refused = (status: number) => Object.assign(new Error('refused'), { isAxiosError: true, response: { status, data: {} } });
  const held: Array<() => unknown> = [
    () => ({ v: 1, settled: 'pending_requests_changed', pendingRequests: { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0 } }),
    () => { throw Object.assign(new Error('socket hang up'), { isAxiosError: true, code: 'ECONNRESET' }); },
    () => { throw refused(504); },
    () => ({ v: 1, settled: 'server_shutdown', reply: { v: 1, status: 'available', progress: waiting } }),
    () => { throw Object.assign(new Error('connect ECONNREFUSED'), { isAxiosError: true, code: 'ECONNREFUSED' }); },
    () => ({ v: 1, settled: 'reply', reply: answered }),
  ];
  const heldCounts: Array<string | null> = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.endsWith('/reply')) throw new Error(`unexpected_read:${url}`);
    if (!searchParams.has('wait')) return { status: 200, data: held.length > 0 ? { v: 1, status: 'available', progress: waiting } : answered };
    heldCounts.push(searchParams.get('pendingRequests'));
    return { status: 200, data: held.shift()!() };
  });
  const observe = async () => await waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, localId, observeReply: true, throughSignedStart: true, onAttentionRequired: async () => {},
    observation: { kind: 'no_deadline' },
    resolvedSessionTarget: { ok: true, mode: 'plain', ctx: null, sessionId, accountEncryptionCurrentness: null,
      rawSession: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } });
  expect(await observe()).toMatchObject({ ok: true, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } });
  // The person isn't told a second time about the same question.
  expect(heldCounts).toEqual(['unknown', '1,0', '1,0', '1,0', '1,0', '1,0']);
  // A refusal is Home's answer and ends the wait at once.
  held.push(() => { throw refused(403); });
  expect(await observe()).toMatchObject({ ok: false, code: 'result_read_failed' });
  expect(heldCounts).toHaveLength(7);
});

it.each([1_900_000_000_000, null, undefined])('carries the exact failed turn usage-limit issue into strict workflow progress (reset %s)', async resetAtMs => {
  const sessionId = 'c' + 'e'.repeat(24);
  const issue = resetAtMs === undefined ? undefined : SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 10,
    usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
  });
  const earlierIssue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
    code: 'agent_session_error', source: 'agent_session_error', occurredAt: 2 });
  socketBoundary.create.mockReturnValue(Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  const input = { id: 'input', localId: 'exact-input', seq: 7, createdAt: 7, updatedAt: 7,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: input } };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: [{
      turnId: 'previous-turn', status: 'failed', startedAt: 1, updatedAt: 2, terminalAt: 2, lastRuntimeIssue: earlierIssue,
      transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1, endSeqInclusive: 2 },
    }, {
      turnId: 'failed-turn', status: 'failed', startedAt: 7, updatedAt: 12, terminalAt: 12,
      ...(issue ? { lastRuntimeIssue: issue } : {}),
      transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7, endSeqInclusive: 12, finalAssistantMessageSeq: null },
    }] } };
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_http_read:${url}`);
  });
  const observed = await observeWorkflowSessionInputResult({ credentials: { token: 'token', encryption: null },
    sessionId, localId: 'exact-input', deadlineMs: 0 });
  expect(observed).toMatchObject({ ok: true, result: { kind: 'failed' } });
  if (!observed.ok) throw new Error('missing_exact_input_result');
  const result = classifyWorkflowSessionInputResult(observed.result);
  expect(result).toMatchObject({ kind: issue ? 'needs_attention' : 'failed', ...(issue ? { runtimeIssueV1: issue } : {}) });
  if (result.kind !== 'failed' && result.kind !== 'needs_attention') throw new Error('missing_failed_input_result');
  const progress = applyWorkflowInvocationFactV1(WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
    attempt: '0', logicalInvocationRecordId: 'leaf',
  }), { reason: result.code, ...('runtimeIssueV1' in result ? { runtimeIssueV1: result.runtimeIssueV1 } : {}) });
  expect(progress.reason).toEqual({ code: issue?.code ?? 'session_input_failed', ...(issue ? { runtimeIssueV1: issue } : {}) });
});

it.each(['single', 'shared', 'quiet'] as const)('captures only the host-settled final reply with %s inputs and exact turn anchors', async (mode) => {
  const sessionId = 'c' + 'f'.repeat(24);
  const socket = Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  });
  socketBoundary.create.mockReturnValue(socket);
  let phase: 'opening' | 'alpha_done' | 'both_done' | 'ledger_unavailable' = 'opening';
  const row = (seq: number, localId: string | null, value: unknown) => ({
    id: `row-${seq}`, seq, localId, createdAt: seq, updatedAt: seq,
    content: { t: 'plain', v: value },
  });
  const invocation = (name: string) => ({ runId: 'workflow-run',
    invocationRecordId: name === 'alpha' ? '00000000-0000-4000-8000-000000000001' : '00000000-0000-4000-8000-000000000002' });
  const inputId = (name: string) => mode === 'quiet'
    ? deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...invocation(name) }) : `${name}-input`;
  const quietFacts = (name: string) => mode === 'quiet'
    ? stampTurnFacts({ sessionWorkDepth: 0, hostContextOnly: true,
      workflowInvocation: invocation(name), workflowWorkDepth: 1 }) : {};
  // Both inputs are durable before either native reply. Transcript adjacency
  // therefore cannot establish which input the provider actually consumed.
  const input = (seq: number, name: string, invocationRecordId: string) => row(seq, inputId(name), mode === 'quiet'
    ? buildAcpAgentMessageEnvelope({ provider: 'claude', body: { id: inputId(name), type: 'event',
      data: { type: 'message', message: WORKFLOW_STEP_INPUT_EVENT_MESSAGE } } }) : {
    role: 'user', content: { type: 'text', text: name }, meta: { happierInputAuthorityV1: SessionInputAuthorityV2Schema.parse({
      v: 2, producer: 'workflow', caller: { kind: 'host' },
      permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' },
      workflow: { runId: 'workflow-run', invocationRecordId, purpose: 'invocation', stepOrdinal: '1', workDepth: 1 },
    }) },
  });
  const inputs = [input(7, 'alpha', '00000000-0000-4000-8000-000000000001'),
    ...(mode !== 'single' ? [input(8, 'beta', '00000000-0000-4000-8000-000000000002')] : [])];
  const text = (seq: number, value: string) => row(seq, null, { role: 'agent', content: { type: 'text', text: value } });
  const usage = (seq: number, input: number) => row(seq, null, { role: 'agent',
    content: { type: 'acp', agentId: 'codex', data: {
      type: 'token_count', scope: 'turn_delta', source: 'provider_result', tokens: { input, output: 2 },
    } } });
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: {
      message: inputs[url.endsWith(encodeURIComponent(inputId('beta'))) ? 1 : 0] } };
    if (url.endsWith('/turns') && phase === 'ledger_unavailable') return { status: 404, data: {} };
    if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12,
      turns: [
        { turnId: 'alpha-turn', status: phase === 'opening' ? 'in_progress' : 'completed', startedAt: 7, updatedAt: 11,
          ...quietFacts('alpha'),
          transcriptAnchors: { ...(mode === 'quiet' ? {} : { startUserMessageSeq: 7, userMessageSeqs: [7] }), startSeqInclusive: 7,
            ...(phase === 'opening' ? {} : { endSeqInclusive: 11, finalAssistantMessageSeq: 11 }) } },
        ...(phase === 'both_done' && mode !== 'single' ? [{ turnId: 'beta-turn', status: 'completed', startedAt: 7, updatedAt: 13,
          ...quietFacts('beta'),
          transcriptAnchors: { ...(mode === 'quiet' ? {} : { startUserMessageSeq: 8, userMessageSeqs: [8] }), startSeqInclusive: 8,
            endSeqInclusive: 13, finalAssistantMessageSeq: 13 } }] : []),
      ] } };
    if (url.includes('/messages?')) {
      const rows = [...inputs, text(9, "I'll start by setting the session title"),
        ...(phase === 'opening' ? [] : [usage(10, 7), text(11, 'QA-FIN38b TOOL DONE alpha')]),
        ...(phase === 'both_done' && mode !== 'single' ? [usage(12, 9), text(13, 'QA-FIN38b TOOL DONE beta')] : [])];
      const query = new URL(url).searchParams;
      return { status: 200, data: { hasMore: false, messages: rows.filter(item => item.seq > Number(query.get('afterSeq') ?? 0)) } };
    }
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_http_read:${url}`);
  });
  const observe = (localId: string) => observeWorkflowSessionInputResult({
    credentials: { token: 'token', encryption: null }, sessionId, localId, deadlineMs: 0,
  });
  await expect(observe(inputId('alpha'))).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  if (mode !== 'single') await expect(observe(inputId('beta'))).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  phase = 'alpha_done';
  await expect(observe(inputId('alpha'))).resolves.toMatchObject({ ok: true,
    inputMessageRef: { kind: 'session', session: { serverId: configuration.activeServerId, sessionId }, messageId: 'row-7' },
    result: { kind: 'final_text', text: 'QA-FIN38b TOOL DONE alpha', usage: { inputTokens: 7, outputTokens: 2 },
      messageRef: { kind: 'session', session: { serverId: configuration.activeServerId, sessionId }, messageId: 'row-11' } } });
  if (mode !== 'single') await expect(observe(inputId('beta'))).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
  phase = 'both_done';
  for (const name of mode !== 'single' ? ['alpha', 'beta'] : ['alpha']) {
    const answer = await observe(inputId(name));
    expect(answer).toMatchObject({ ok: true,
      result: { kind: 'final_text', text: `QA-FIN38b TOOL DONE ${name}`,
        messageRef: { kind: 'session', session: { serverId: configuration.activeServerId, sessionId },
          messageId: name === 'alpha' ? 'row-11' : 'row-13' },
        usage: { inputTokens: name === 'alpha' ? 7 : 9, outputTokens: 2 } } });
    if (!answer.ok || answer.result.kind !== 'final_text') throw new Error('missing_committed_result');
    // Feed the real Session producer into C3's sole cross-resource union.
    expect(CoordinationMessageRefV1Schema.parse(answer.result.messageRef)).toEqual({
      kind: 'session', session: { serverId: configuration.activeServerId, sessionId },
      messageId: name === 'alpha' ? 'row-11' : 'row-13',
    });
    expect(CoordinationMessageRefV1Schema.parse(answer.inputMessageRef)).toMatchObject({
      kind: 'session', messageId: name === 'alpha' ? 'row-7' : 'row-8',
    });
  }
  phase = 'ledger_unavailable';
  await expect(observe(inputId('alpha'))).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
});

it('does not mint a committed reference when current access is refused', async () => {
  vi.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error('Forbidden'), {
    isAxiosError: true, response: { status: 403, data: { error: 'forbidden' } },
  }));
  const answer = await waitForSessionInputResult({ credentials: { token: 'revoked', encryption: null },
    idOrPrefix: 'c' + 'a'.repeat(24), localId: 'accepted-input',
    observation: { kind: 'absolute_deadline', deadlineMs: 0 } });
  expect(answer).toMatchObject({ ok: false });
  expect(answer).not.toHaveProperty('inputMessageRef');
  expect(answer).not.toHaveProperty('result.messageRef');
});

it('keeps the containing deadline authoritative when a change races a parked read', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100);
  const socket = Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  });
  socketBoundary.create.mockReturnValue(socket);
  const events = openSessionEventSource({ token: 'token', sessionId: 'session-1' });
  const revision = events.currentRevision();
  socket.emit('connect');
  try {
    await expect(events.waitForChange(revision, { deadlineMs: 100 })).resolves.toBe(false);
  } finally {
    await events.close();
  }
});

it.each(['materialization', 'completion'] as const)('parks exact input %s and catches completion missed while disconnected', async (phase) => {
  vi.useFakeTimers();
  const socket = Object.assign(new EventEmitter(), { connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn() });
  socket.connect.mockImplementation(() => { socket.connected = true; socket.emit('connect'); });
  socket.disconnect.mockImplementation(() => { socket.connected = false; });
  socketBoundary.create.mockReturnValue(socket);
  const sessionId = 'c' + 'b'.repeat(24);
  const localId = 'input-event-1';
  const input = { id: 'input', seq: 7, localId, createdAt: 1, updatedAt: 1,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } };
  let completed = false;
  let materialized = phase === 'completion';
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    reads.push(url);
    if (url.endsWith('/turns')) return { status: 404, data: {} };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.includes('/messages/by-local-id/')) {
      if (!materialized) throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
      });
      return { status: 200, data: { message: input } };
    }
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: completed ? [input,
      { id: 'text', seq: 8, localId: null, createdAt: 2, content: { t: 'plain', v: { role: 'agent', content: {
        type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Done after reconnect' } } } } },
      { id: 'done', seq: 9, localId: null, createdAt: 2, content: { t: 'plain', v: { role: 'agent', content: {
        type: 'acp', data: { type: 'task_complete', id: 'turn-1' } } } } },
    ] : [input] } };
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_http_read:${url}`);
  });
  const result = waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, localId, timeoutMs: 10_000 });
  // The first look ends with the input itself while it is missing, and with the transcript behind it once it exists.
  const lastInitialRead = phase === 'materialization' ? '/messages/by-local-id/' : '/messages?';
  await vi.waitFor(() => expect(reads.at(-1)).toContain(lastInitialRead));
  await vi.advanceTimersByTimeAsync(0);
  const baselineReads = reads.length;
  // Provisional stream deltas do not change retained exact-input/turn evidence.
  socket.emit('ephemeral', { type: 'transcript-stream-segment-delta', sessionId,
    message: { localId: 'live-segment', tick: 1, baseLength: 0, createdAt: 1, updatedAt: 1,
      content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Still working' } } } } });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(reads).toHaveLength(baselineReads);
  socket.emit('disconnect', 'transport close');
  completed = true;
  materialized = true;
  await vi.advanceTimersByTimeAsync(500);
  await expect(result).resolves.toMatchObject({ ok: true, localId,
    result: { kind: 'final_text', text: 'Done after reconnect' } });
  expect(socket.eventNames()).toEqual([]);
  expect(socket.connected).toBe(false);
});

it('reports a permission asked while the input was still being delivered', async () => {
  const socket = Object.assign(new EventEmitter(), { connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn() });
  socket.connect.mockImplementation(() => { socket.connected = true; socket.emit('connect'); });
  socketBoundary.create.mockReturnValue(socket);
  const sessionId = 'c' + 'b'.repeat(24);
  const localId = 'input-asking-early';
  let delivered = false;
  let pendingPermissionRequestCount = 0;
  let inputReads = 0;
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/turns')) return { status: 404, data: {} };
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.includes('/messages/by-local-id/')) {
      inputReads += 1;
      if (!delivered) throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } } });
      return { status: 200, data: { message: { id: 'input', seq: 7, localId, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } } } };
    }
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [] } };
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true,
      pendingPermissionRequestCount, pendingUserActionRequestCount: 0 }) } };
    throw new Error(`unexpected_early_permission_read:${url}`);
  });
  const controller = new AbortController();
  const attention: unknown[] = [];
  const result = waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, localId, observeReply: true, observation: { kind: 'no_deadline' }, signal: controller.signal,
    onAttentionRequired: async value => { attention.push(value); } });
  try {
    await vi.waitFor(() => expect(inputReads).toBeGreaterThan(0));
    // The Agent asks, and Home pushes the count, before Home confirms that the input was delivered.
    pendingPermissionRequestCount = 1;
    socket.emit('update', { id: 'early-approval', seq: 1, createdAt: 2, body: { t: 'update-session', id: sessionId,
      pendingPermissionRequestCount, pendingUserActionRequestCount: 0 } });
    delivered = true;
    socket.emit('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
    await vi.waitFor(() => expect(attention.at(-1)).toBe('permission'));
  } finally {
    controller.abort();
    await result;
  }
});

it('reclaims a materialized Session input with an open reply before its Workflow receipt was saved', async () => {
  const sessionId = 'c' + 'a'.repeat(24);
  const runId = 'reclaimed-run';
  const invocationRecordId = 'reclaimed-invocation';
  const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId });
  const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
  const existing = { ...workspace, sessionId,
    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
  const enqueue = vi.fn(async () => { throw new Error('Reclaim must not enqueue the original input'); });
  const accepted: unknown[] = [];
  let replyVisible = false;
  socketBoundary.create.mockImplementation(() => Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (pathname.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    if (pathname.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (pathname.endsWith(`/by-local-id/${encodeURIComponent(localId)}/reply`)) return { status: 200, data: {
      v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'turn',
        ...(replyVisible ? { outcome: { kind: 'answer', result: { sessionId, messageId: 'recovered-reply' } } } : {}) },
    } };
    if (pathname.endsWith(`/by-local-id/${encodeURIComponent(localId)}`)) return { status: 200, data: { message: {
      id: 'original-prompt', localId, seq: 1, createdAt: 1, updatedAt: 1,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
    } } };
    if (pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 2, turns: [] } };
    if (pathname.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [{
      id: 'recovered-reply', seq: 2, createdAt: 2, content: { t: 'plain', v: {
        role: 'agent', content: { type: 'text', text: 'Recovered answer' },
      } },
    }] } };
    throw new Error(`Unexpected reclaim read: ${url}`);
  });
  const execute = createWorkflowSessionStepExecutor({
    credentials: { token: 'token', encryption: null },
    prepareConversation: async () => ({ kind: 'workflow_session_conversation', existing }),
    materializeConversation: async () => ({ sessionId, machineAdmissionTransport: enqueue }),
    sessionInput: { enqueue, observe: observeWorkflowSessionInputResult },
  });
  const result = await execute({
    runId, invocationRecordId, workspace, observationOnly: true,
    step: { kind: 'step', id: 'draft', document: { text: 'Work', references: [], attachments: [] },
      input: [], result: { kind: 'text' } },
    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'draft', scope: [] },
      attempt: '0', logicalInvocationRecordId: invocationRecordId },
    input: { text: 'Work', references: [], attachments: [], values: [] }, execution: {}, executionTarget: { kind: 'session' },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    beforeInputAdmission: async () => { throw new Error('Reclaim must not admit another input'); },
    onInputAccepted: async (execution, acceptedAtMs) => {
      accepted.push({ execution, acceptedAtMs });
      // The reply arrives after the snapshot, as the same input is rejoined.
      if (accepted.length === 2) replyVisible = true;
    },
  });
  expect(result, JSON.stringify({ result, accepted })).toMatchObject({ kind: 'completed', result: 'Recovered answer' });
  expect(accepted).toContainEqual({ execution: { kind: 'session', sessionId, localInputId: localId }, acceptedAtMs: 1 });
  expect(enqueue).not.toHaveBeenCalled();
});

it('reads settled exact input evidence once even when resolving transport passes the observation deadline', async () => {
  const sessionId = 'c' + 'a'.repeat(24);
  const localId = 'input-1';
  let currentTime = 100;
  vi.spyOn(Date, 'now').mockImplementation(() => currentTime);
  const input = { id: 'input-row', seq: 7, localId, createdAt: 1, updatedAt: 1,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } };
  const lifecycle = (type: string) => ({ role: 'agent', content: { type: 'acp', data: { type, id: 'turn-1' } } });
  // HTTP and clock are system boundaries; resolution and transcript classification stay real.
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/turns')) return { status: 404, data: {} };
    if (url.endsWith('/v1/account/encryption/currentness')) {
      currentTime = 200;
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    }
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: input } };
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [input,
      ...[lifecycle('task_started'), { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Done' } } }, lifecycle('task_complete')]
        .map((value, ordinal) => ({ id: `result-${ordinal}`, localId: null, seq: 8 + ordinal, createdAt: 2,
          content: { t: 'plain', v: value } })),
    ] } };
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_http_read:${url}`);
  });
  const result = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, localId,
    observation: { kind: 'absolute_deadline', deadlineMs: 100 } });
  expect(get.mock.calls.map(([url]) => url)).toContainEqual(expect.stringContaining('/messages/by-local-id/'));
  const nativeRead = get.mock.calls.find(([url]) => url.includes('/messages/by-local-id/'));
  expect(nativeRead?.[1]?.timeout).toBe(configuration.transcriptLookupRequestTimeoutMs);
  expect(result)
    .toMatchObject({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Done' } });
});

it('returns the same blocked result when Pending blocks an API-token input after Home holds its reply read', async () => {
  const sessionId = 'c' + 'e'.repeat(24);
  const waiting = { v: 1, mode: 'wait', disposition: 'observing' };
  let blocked = false;
  const heldReads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith('/reply?wait=settled')) {
      heldReads.push(url);
      // Home answers the held read once Pending blocks the queued input; its custody stays open.
      blocked = true;
      return { status: 200, data: { v: 1, settled: 'delivery_blocked', reply: { v: 1, status: 'available', progress: waiting } } };
    }
    if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: waiting } };
    if (/\/by-local-id\/[^/]+$/.test(url)) throw Object.assign(new Error('Message not found'), {
      isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
    });
    if (url.includes('/pending')) return { status: 200, data: { pending: blocked ? ['token-early', 'token-late'].map(localId => ({
      localId, status: 'queued', requestedAction: { v: 1, kind: 'enqueue' },
      deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' })) : [] } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_token_reply_read:${url}`);
  });
  const observe = (localId: string) => waitForSessionInputResult({ credentials: { token: 'execution-token', encryption: null },
    idOrPrefix: sessionId, localId, observeReply: true, observeThroughHomeReplyWait: true, observation: { kind: 'no_deadline' } });
  const late = await observe('token-late');
  expect(heldReads).toHaveLength(1);
  const early = await observe('token-early');
  expect(heldReads).toHaveLength(1);
  expect(late).toMatchObject({ ok: true, localId: 'token-late', blockedReason: 'session_input_target_unavailable' });
  expect({ ...late, localId: 'token-early' }).toEqual(early);
});

it.each([
  { home: 'current', held: (progress: object) => ({ v: 1, settled: 'reply', reply: { v: 1, status: 'available', progress } }) },
  { home: 'older', held: (progress: object) => ({ v: 1, status: 'available', progress }) },
  { home: 'closing', held: (progress: object) => ({ v: 1, settled: 'server_shutdown',
    reply: { v: 1, status: 'available', progress } }) },
] as const)('observes an API-token reply through Home\'s held reply read ($home Home)', async ({ home, held }) => {
  const sessionId = 'c' + 'f'.repeat(24);
  const waiting = { v: 1, mode: 'wait', disposition: 'observing' };
  let settled = false;
  const heldReads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith('/by-local-id/token-ask/reply?wait=settled')) {
      heldReads.push(url);
      // A current Home answers when custody settles; an older Home ignores the opt-in.
      if (home === 'current') settled = true;
      if (home === 'closing' && heldReads.length > 1) throw new Error('Second observation after shutdown');
      return { status: 200, data: held(settled ? { ...waiting, outcome: { kind: 'cancelled' } } : waiting) };
    }
    if (new URL(url, 'http://home.test').pathname.endsWith('/by-local-id/token-ask/reply')) return { status: 200, data: {
      v: 1, status: 'available', progress: settled ? { ...waiting, outcome: { kind: 'cancelled' } } : waiting } };
    if (url.endsWith('/by-local-id/token-ask')) throw Object.assign(new Error('Message not found'), {
      isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
    });
    if (url.includes('/pending')) return { status: 200, data: { pending: [] } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
    throw new Error(`unexpected_token_reply_read:${url}`);
  });
  const socketsBefore = socketBoundary.create.mock.calls.length;
  const result = await waitForSessionInputResult({ credentials: { token: 'execution-token', encryption: null },
    idOrPrefix: sessionId, localId: 'token-ask', observeReply: true, observeThroughHomeReplyWait: true,
    observation: { kind: 'no_deadline' } });
  // Neither Home is observed through a Session socket.
  expect(socketBoundary.create.mock.calls.length).toBe(socketsBefore);
  expect(heldReads).toHaveLength(1);
  expect(result).toEqual(home === 'current'
    ? expect.objectContaining({ ok: true, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } })
    : { ok: false, code: 'result_read_failed', failureCause: { phase: 'session.message.send', errorClass: 'Error',
        errorCode: home === 'closing' ? 'server_shutdown' : 'reply_wait_unsupported', httpStatus: null } });
});

it('rejoins a Workflow send across recovery and keeps the refusal of that exact start', async () => {
  const sessionId = 'c' + 'a'.repeat(24);
  const localId = 'workflow-message';
  const machineId = 'machine';
  let start: 'waiting' | 'refused' | 'failed probe' | 'another input' | 'held' | 'busy' | 'started' | 'usage limit' = 'waiting';
  const quota = SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 7,
    usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
  });
  socketBoundary.create.mockReturnValue(Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: {
      ...createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}',
        active: start === 'busy' || start === 'usage limit',
        ...(start === 'busy' ? { latestTurnStatus: 'in_progress' } : {}),
        ...(start === 'usage limit' ? { latestTurnStatus: 'failed', lastRuntimeIssue: quota } : {}) }),
      ...(start === 'usage limit' ? {} : { pendingActivationAuthorization: {
        ...(['refused', 'failed probe', 'another input', 'held'].includes(start)
          ? { status: 'failed', failureCode: 'runtime_start_failed' } : { status: 'waiting' }),
        requestId: start === 'another input' ? 'different-requester-message' : localId, requestedAt: 8,
      } }),
      ...(start === 'refused' || start === 'another input' ? { pendingActivationFailureDetails: { reason: 'identity-unavailable' } } : {}),
      ...(start === 'held' ? { pendingActivationFailureDetails: { reason: 'ineligible', runtimeReason: 'held_by_person' } } : {}),
      ...(start === 'failed probe' ? { pendingActivationFailureDetails: { reason: 'spawn-rejected', runtimeReason: 'rpc_failed' } } : {}),
    } } };
    if (url.endsWith('/pending?includeDiscarded=true')) return { status: 200, data: { pending: [{
      localId, status: 'queued', deliveryStatus: { status: 'queued' },
      ...(start === 'usage limit' ? {} : { activationHoldReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 }),
    }] } };
    if (url.includes('/messages/by-local-id/')) {
      if (start === 'started') return { status: 200, data: { message: {
        id: 'provider-input', localId, seq: 1, createdAt: 1, updatedAt: 1, turnStartWitnessId: 'turn-started',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
      } } };
      throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
      });
    }
    throw new Error(`unexpected_delivery_read:${url}`);
  });
  const retained = {
    kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'message', scope: [] },
    attempt: '0', logicalInvocationRecordId: 'leaf', execution: {
      kind: 'action', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, actionRequestId: 'workflow-action',
      localInputId: localId, input: { sessionId, reply: 'none' }, output: { status: 'accepted', localId },
    },
  };
  const progress = WorkflowProgressEnvelopeV1Schema.parse(retained);
  if (progress.execution?.kind !== 'action') throw new Error('missing Action execution');
  const credentials = { token: 'token', encryption: null };
  const observe = prepareWorkflowMessageDeliveryObservation({ credentials, machineId, execution: progress.execution });
  if (!observe) throw new Error('missing delivery observation');
  await expect(observe({ snapshotAtMs: Date.now() })).resolves.toMatchObject({ kind: 'unresolved' });

  const recover = createWorkflowInvocationRecoveryObserver({
    credentials, machineId, actionExecutor: { execute: async () => { throw new Error('Already admitted'); } },
  });
  const reclaimed = await recover({ terminalParent: false, cancellationRequested: false,
    run: { id: 'run', state: 'running' }, index: { id: 'leaf', lifecycle: 'running' }, progress,
  });
  expect(reclaimed).toMatchObject({ kind: 'unresolved', waitForCompletion: expect.any(Function) });
  if (reclaimed.kind !== 'unresolved' || !reclaimed.waitForCompletion) throw new Error('Missing recovered wait');
  start = 'refused';
  await expect(reclaimed.waitForCompletion()).resolves.toMatchObject({
    kind: 'failed', code: 'identity-unavailable', result: { status: 'failed', code: 'resume_failed', localId },
  });
  const recovered = prepareWorkflowMessageDeliveryObservation({ credentials, machineId, execution: progress.execution });
  if (!recovered) throw new Error('missing recovered delivery observation');
  for (const legitimateWait of ['failed probe', 'another input', 'busy'] as const) {
    start = legitimateWait;
    await expect(recovered({ snapshotAtMs: Date.now() }), legitimateWait).resolves.toMatchObject({
      kind: 'completed', result: { status: 'accepted', localId },
    });
  }
  start = 'held';
  await expect(recovered({ snapshotAtMs: Date.now() }), 'the person stopped this Session').resolves.toMatchObject({
    kind: 'completed', result: { status: 'held', code: 'session_input_target_unavailable', localId,
      failureCause: { errorCode: 'held_by_person' } },
  });
  start = 'usage limit';
  await expect(recovered({ snapshotAtMs: Date.now() }), 'queued during the active Session’s usage limit').resolves.toMatchObject({
    kind: 'completed', result: { status: 'accepted', localId },
  });
  start = 'started';
  await expect(recovered({ snapshotAtMs: Date.now() })).resolves.toMatchObject({
    kind: 'completed', result: { status: 'accepted', localId },
  });
});
