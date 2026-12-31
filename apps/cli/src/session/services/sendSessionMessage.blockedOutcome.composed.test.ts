import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { deriveWorkflowSessionInputLocalIdV2, SessionInputAuthorityV2Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { classifyWorkflowSessionInputResult, observeWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { projectWorkflowSessionReviewResult } from '@/daemon/workflows/reviewSessionStep';
import { createWorkflowSessionStepExecutor } from '@/daemon/workflows/sessionStepExecutor';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { SessionTurnPublicationRejectedError } from '@/api/session/client/transport/mutations/deliverSessionTurnMutation';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createLocalMachineActionTransportFixture } from '@/testkit/apiMachineTransport';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { sendSessionMessage, waitForSessionInputResult } from './sendSessionMessage';

// Only the Home HTTP and Machine/Session transport boundaries are substituted. Session lookup,
// authoring, Pending admission/status parsing and waiting remain production code.
const sockets = vi.hoisted(() => ({
  createUserScopedSocket: vi.fn(),
  createSessionScopedSocketConnection: vi.fn(),
}));
vi.mock('@/api/session/sockets', () => sockets);

describe('Send preserves the effect uncertainty of blocked accepted input', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('waits for the accepted reviewer turn and projects its host startup failure', async () => {
    const app = fastify();
    const origin = 'http://review-host-outcome.test';
    const sessionId = 'c123456789012345678901234';
    let workflowInvocation = { runId: 'review-workflow', invocationRecordId: 'review-invocation' };
    let workflow = { purpose: 'invocation' as const, ...workflowInvocation };
    let localId = deriveWorkflowSessionInputLocalIdV2(workflow);
    const turnId = 'reviewer-turn';
    const sessionPath = `/v2/sessions/${sessionId}`;
    const credentials = { token: 'requester', encryption: null };
    const issue: SessionRuntimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
      code: 'agent_startup_transport_failed', occurredAt: 3, sanitizedPreview: 'The provider refused this request (HTTP 400).',
      failureCause: { code: 'agent_startup_transport_failed', phase: 'client_start',
        failureReason: 'unclassified_provider_error', httpStatus: 400 },
    };
    let hostFailed = false;
    let failureOnReply = false;
    let activeTurnObserved: (() => void) | undefined;
    const socket = createApiSessionSocketStub();
    sockets.createSessionScopedSocketConnection.mockImplementation(() => ({ socket, transport: createSocketTransportAdapter(socket) }));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get(sessionPath, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ machineId: 'machine-a' }),
    }) }));
    app.get(`${sessionPath}/pending`, async () => ({ pending: [] }));
    app.get(`${sessionPath}/messages/by-local-id/:localId`, async () => ({ message: {
      id: 'admitted-reviewer-input', localId, seq: 1, createdAt: 1, updatedAt: 1, sidechainId: null,
      messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Review the changes' },
        meta: { happierInputAuthorityV1: SessionInputAuthorityV2Schema.parse({ v: 2, producer: 'workflow',
          caller: { kind: 'host' }, permission: { admittedPermissionCeiling: 'default', requestedPermissionCeiling: 'default' },
          workflow: { ...workflow, stepOrdinal: '1', workDepth: 1 },
        }) },
      } },
    } }));
    app.get(`${sessionPath}/messages/by-local-id/:localId/reply`, async () => ({
      v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: turnId, workflow,
        outcome: { kind: 'failed', ...(failureOnReply ? { runtimeIssueV1: issue } : {}) },
      },
    }));
    app.get(`/v1/sessions/${sessionId}/turns`, async () => {
      if (!hostFailed) activeTurnObserved?.();
      return { v: 1, sessionId, updatedAt: 3, turns: [{
        turnId, status: hostFailed ? 'failed' : 'in_progress', startedAt: 1, updatedAt: hostFailed ? 3 : 1,
        workflowInvocation, transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1] },
        ...(hostFailed ? { terminalAt: 3, ...(!failureOnReply ? { lastRuntimeIssue: issue } : {}) } : {}),
      }] };
    });
    app.get(`${sessionPath}/messages`, async () => ({ messages: [], hasMore: false }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const observe = (timing: { snapshotAtMs: number } | { signal: AbortSignal }) => runWithServerHttpBaseUrl(origin, () =>
        observeWorkflowSessionInputResult({ credentials, sessionId, localId, ...timing }));
      await expect.soft(observe({ snapshotAtMs: Date.now() })).resolves.toMatchObject({ ok: true, result: { kind: 'pending' } });
      const activeRead = Promise.withResolvers<void>();
      activeTurnObserved = activeRead.resolve;
      const controller = new AbortController();
      const waiting = observe({ signal: controller.signal });
      try {
        await Promise.race([activeRead.promise, waiting]);
        hostFailed = true;
        socket.trigger('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
        await expect.soft(waiting).resolves.toMatchObject({ ok: true, result: { kind: 'failed', runtimeIssueV1: issue } });
      } finally {
        controller.abort();
      }
      hostFailed = true;
      for (failureOnReply of [false, true]) {
        const observed = await observe({ snapshotAtMs: Date.now() });
        if (!observed.ok) throw new Error(`The reviewer input observation returned ${observed.code}`);
        const classified = classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome);
        if (classified.kind !== 'failed') throw new Error(`Expected failed reviewer input, got ${classified.kind}`);
        const review = projectWorkflowSessionReviewResult({ input: { values: [
          { reviewRound: { reviewId: 'review', roundOrdinal: 1 } },
          { kind: 'review_session.v1', reviewerId: 'reviewer' },
        ] } }, classified);
        expect.soft(review).toMatchObject({ kind: 'completed', result: { perEngineOutcome: [{
          outcome: 'failed', errorCode: issue.code, runtimeIssueV1: issue,
        }] } });
      }

      failureOnReply = false;
      const records = createInMemoryReviewRecordPortV1();
      const { reviewRound } = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'repository',
        sourceKind: 'workflow', reviewerIds: ['reviewer'], startedAt: 1 });
      const store = createInMemoryWorkflowCoordinatorStore();
      const executeStep = createWorkflowSessionStepExecutor({
        credentials,
        prepareConversation: async () => ({ kind: 'workflow_session_conversation', existing: null }),
        materializeConversation: async () => ({ sessionId,
          machineAdmissionTransport: async () => { throw new Error('Pending transport belongs to this test fixture'); } }),
        sessionInput: {
          // The remote Session accepts the invocation and its turn publishes the HTTP 400 above.
          enqueue: async ({ workflow: accepted }) => {
            workflowInvocation = { runId: accepted.runId, invocationRecordId: accepted.invocationRecordId };
            workflow = { purpose: 'invocation', ...workflowInvocation };
            localId = deriveWorkflowSessionInputLocalIdV2(workflow);
            return { status: 'accepted', localId };
          },
          observe: observeWorkflowSessionInputResult,
        },
      });
      const coordinator = createTestWorkflowCoordinator({ store, executeStep,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } }),
        action: {
          executor: createActionExecutor({ reviewRecords: () => records }),
          buildContext: async execution => buildWorkflowActionContext(execution),
          observeRun: async () => { throw new Error('Review settlement must not launch a child Run'); },
        },
      });
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        blocks: [{ kind: 'parallel', id: 'review-stage', failurePolicy: 'collect_outcomes',
          branches: [{ id: 'reviewer-branch', blocks: [{ kind: 'step', id: 'reviewer',
            document: { text: 'Review the changes', references: [], attachments: [] },
            input: [{ kind: 'literal', value: { reviewRound } }, { kind: 'literal', value: { kind: 'review_session.v1', reviewerId: 'reviewer' } }],
            result: { kind: 'json', schema: {} },
          }] }],
        }, { kind: 'action', id: 'settle', actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1, input: {
          reviewRound: { kind: 'literal', value: reviewRound },
          reviewerResults: { kind: 'list', items: [{ kind: 'result',
            producer: { scope: { kind: 'current' }, blockId: 'review-stage' }, path: [] }] },
        } }],
      };
      await expect(runWithServerHttpBaseUrl(origin, () => coordinator.run({ runId: 'review-workflow', definition,
        inputs: {}, executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      }))).resolves.toMatchObject({ state: 'failed', reason: issue.code });
      expect(store.list().find(row => row.blockId === 'settle')).toMatchObject({
        lifecycle: 'failed', reason: issue.code, runtimeIssueV1: issue,
      });
      expect(store.list().find(row => row.blockId === 'reviewer')).toMatchObject({
        lifecycle: 'failed', reason: issue.code, runtimeIssueV1: issue,
      });
    } finally {
      restore();
      await app.close();
    }
  });

  it.each([
    { target: 'session', reason: 'delivery_outcome_uncertain', uncertain: true },
    { target: 'execution_run', reason: 'delivery_outcome_uncertain', uncertain: true },
    { target: 'session', reason: 'team_access_removed', uncertain: true },
    { target: 'session', reason: 'team_access_removed', uncertain: true, committedRefusal: true },
    { target: 'session', reason: 'team_access_removed', uncertain: true, committedRefusal: true, refusalDuringRead: true },
    { target: 'session', reason: 'team_access_removed', uncertain: true, committedRefusal: true, exactWithdrawal: true },
    { target: 'execution_run', reason: 'team_access_removed', uncertain: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, providerRefusal: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, providerRefusal: true, refusalDuringRead: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, providerRefusal: true, refusalDuringRead: true, materializedBeforeRefusal: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, providerRefusal: true, refusalDuringRead: true, materializedBeforeRefusal: true, materializedImageRefusal: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, providerRefusal: true, startupRefusal: true },
    { target: 'session', reason: 'provider_unavailable_before_acceptance', uncertain: false, providerRefusal: true, startupRefusal: true, startupBlocked: true },
    { target: 'session', reason: 'local command settled', uncertain: false, providerRefusal: true, startupRefusal: true,
      materializedBeforeRefusal: true, localCommand: true },
    { target: 'session', reason: 'provider_rejected_before_acceptance', uncertain: false, earlierBlocked: true },
    { target: 'session', reason: 'Voice waits behind a provider-rejected input', uncertain: false, earlierBlocked: true, voice: true },
    { target: 'session', reason: 'delivery_outcome_uncertain', uncertain: true, earlierBlocked: true, canSendAsNew: true },
    { target: 'session', reason: 'delivery_outcome_uncertain', uncertain: true, earlierBlocked: true, canSendAsNew: false },
    { target: 'session', reason: 'provider_unavailable_before_acceptance', uncertain: false, earlierBlocked: true,
      providerRefusal: true, startupRefusal: true },
    { target: 'session', reason: 'received without a reply', uncertain: false, deliveredNoReply: true },
    { target: 'session', reason: 'runtime_config_blocked', uncertain: false, runtimeConfigBlock: true },
    { target: 'session', reason: 'runtime_config_blocked', uncertain: false, runtimeConfigBlock: true, runtimeConfigCause: true },
    { target: 'session', reason: 'session_input_target_unavailable', uncertain: false },
    { target: 'execution_run', reason: 'session_input_target_unavailable', uncertain: false },
    { target: 'execution_run', reason: 'session_input_target_unavailable', uncertain: false, missingRun: true },
    { target: 'execution_run', reason: 'session_input_target_unavailable', uncertain: false, finishedRun: true },
  ] as const)('$target: projects $reason (committed refusal: $committedRefusal, during read: $refusalDuringRead)', async row => {
    const { target, uncertain } = row;
    const reason = 'voice' in row ? 'provider_rejected_before_acceptance' : row.reason;
    const inputDeliveryIssue: SessionRuntimeIssueV1 | undefined = 'committedRefusal' in row ? {
      v: 1, scope: 'primary_session', status: 'failed',
      code: 'exactWithdrawal' in row ? 'session_team_credential_binding_rejected' : 'team_access_removed',
      source: 'team_credential', occurredAt: 2,
      failureCause: 'exactWithdrawal' in row ? new SessionTurnPublicationRejectedError({
        code: 'session_team_credential_binding_rejected', reason: 'access_removed',
      }).failureCause : { phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: 'team_access_removed' },
    } : undefined;
    const startupReason = "Claude couldn't start: Claude Agent SDK process exited during initialization (exitCode=47)";
    const providerIssue: SessionRuntimeIssueV1 | undefined = 'providerRefusal' in row ? {
      v: 1, scope: 'primary_session', status: 'failed',
      code: 'startupRefusal' in row ? 'agent_startup_transport_failed'
        : 'materializedImageRefusal' in row ? 'browser_media_unavailable' : 'model_not_found',
      source: 'agent_session_error', occurredAt: 2,
      ...('startupRefusal' in row ? { failureCause: { code: 'agent_startup_transport_failed',
        phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode: 47 } } : {}),
    } : undefined;
    const configIssue: SessionRuntimeIssueV1 | undefined = 'runtimeConfigCause' in row ? {
      v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
      code: 'kilo_launch_permission_intent_unverified', occurredAt: 2,
    } : undefined;
    const app = fastify();
    const missingRunIssue: SessionRuntimeIssueV1 | undefined = 'missingRun' in row ? {
      v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
      code: 'execution_run_not_found', occurredAt: 2,
    } : undefined;
    const origin = 'http://send-blocked.test';
    const sessionId = 'c123456789012345678901234';
    const localId = 'ed5e8f72-d963-47f3-90b8-19f6324df8e8';
    const recipient = target === 'execution_run' ? { kind: 'execution_run' as const, runId: 'run-a' } : undefined;
    const pendingPath = `/v2/sessions/${sessionId}${recipient ? `/execution-runs/${recipient.runId}` : ''}/pending`;
    const accepted = new Set<string>();
    let refusalCommitted = !('refusalDuringRead' in row);
    sockets.createSessionScopedSocketConnection.mockImplementation(() => {
      const socket = createApiSessionSocketStub();
      return { socket, transport: createSocketTransportAdapter(socket) };
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {}, capabilities: { session: { pendingInput: { protocolVersion: 3 } } },
    }), { status: 200 })));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ machineId: 'machine-a' }),
    }) }));
    app.post<{ Body: { localId: string; requestedAction: unknown } }>(pendingPath, async request => {
      accepted.add(request.body.localId);
      return { didWrite: true, pending: { localId: request.body.localId }, requestedAction: request.body.requestedAction };
    });
    const earlierId = 'c0d8cfa4-3950-4409-8aa2-d1963c6068e2';
    app.get<{ Params: { localId: string } }>(`/v2/sessions/${sessionId}/messages/by-local-id/:localId`, async request => {
      if ('startupRefusal' in row && request.params.localId === `${'earlierBlocked' in row ? earlierId : localId}:runtime_issue`) {
        return { message: { id: 'startup-diagnostic', localId: request.params.localId,
          seq: 4, sidechainId: null, messageRole: 'event', createdAt: 2, updatedAt: 2,
          content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', provider: 'claude',
            data: { type: 'message', message: startupReason } }, meta: { source: 'runtime', runtimeIssueV1: providerIssue } } } } };
      }
      if ('earlierBlocked' in row) return { message: null };
      expect(accepted.has(localId)).toBe(true);
      if ((providerIssue && !('materializedBeforeRefusal' in row)) || 'runtimeConfigBlock' in row || missingRunIssue) return { message: null };
      const issue = 'materializedImageRefusal' in row ? providerIssue : inputDeliveryIssue;
      // The incident's user row was already committed when Turn publication
      // failed after native acceptance; a committed row cannot decide effects.
      return { message: { id: 'committed-input', seq: 3, localId, createdAt: 1, updatedAt: 1,
        sidechainId: recipient ? 'sidechain-a' : null,
        ...(issue && refusalCommitted ? { inputDeliveryIssue: issue } : {}),
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Run pwd' } } } } };
    });
    const providerReply = { v: 1 as const, mode: 'wait', disposition: 'observing',
      outcome: { kind: 'failed', runtimeIssueV1: providerIssue } };
    const replyPath = `/v2/sessions/${sessionId}/messages/by-local-id/:localId/reply`;
    app.get(replyPath, async () => providerIssue && !('startupBlocked' in row) && !('earlierBlocked' in row)
      ? { v: 1, status: 'available', progress: refusalCommitted ? providerReply : { v: 1, mode: 'wait', disposition: 'observing' } }
      : { v: 1, status: 'unavailable' });
    app.post(replyPath, async () => ({ v: 1, ok: true, progress: { ...providerReply, disposition: 'inline' } }));
    app.get(`/v2/sessions/${sessionId}/messages/reply-capability`, async () => ({ v: 1, protocolVersions: [1] }));
    app.get(pendingPath, async () => {
      if ('localCommand' in row || 'deliveredNoReply' in row) return { pending: [] };
      if ('earlierBlocked' in row) return { pending: [
        { localId: earlierId, status: 'queued', position: 0, messageRole: 'user', personMessageAt: 1,
          requestedAction: { v: 1, kind: 'steer_if_active' }, deliveryState: 'blocked', deliveryBlockedReason: reason,
          ...('canSendAsNew' in row ? { recovery: { canSendAsNew: row.canSendAsNew } } : {}),
          ...(providerIssue ? { deliveryStatus: { status: 'blocked', reason, runtimeIssueV1: providerIssue } } : {}) },
        { localId, status: 'queued', position: 1, messageRole: 'user', personMessageAt: 2,
          requestedAction: { v: 1, kind: 'steer_if_active' } },
      ] };
      refusalCommitted = true;
      return { ...(recipient ? { recipient } : {}), pending: [{
        localId, status: 'queued', requestedAction: { v: 1, kind: 'send_now' },
        deliveryState: 'blocked', deliveryBlockedReason: reason,
        ...(missingRunIssue || configIssue || 'startupBlocked' in row
          ? { deliveryStatus: { status: 'blocked', reason, runtimeIssueV1: missingRunIssue ?? configIssue ?? providerIssue } } : {}),
      }] };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const send = (wait: boolean, inputId: string) => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
        credentials: { token: 'requester', encryption: null }, idOrPrefix: sessionId,
        message: 'Run pwd', localId: inputId, ...(recipient ? { recipient } : {}),
        requestedAction: { v: 1, kind: 'send_now' }, wait, timeoutMs: 1000,
        ...('finishedRun' in row && wait ? { readExecutionRun: async () => ({ run: {
          runId: 'run-a', callId: 'call-a', sidechainId: 'sidechain-a', intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read-only',
          retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1,
        } }) } : {}),
      }));
      // The same real admission path must work before its blocked observation
      // can count as evidence about the projection.
      expect(await send(false, 'admission-control')).toMatchObject({ ok: true,
        admissionResult: { status: 'accepted', localId: 'admission-control' } });
      const admissionResult = uncertain
        ? { status: 'outcomeUnknown', localId, code: 'session_input_turn_outcome_unknown' }
        : { status: 'rejected', code: reason };
      const settlementResult = {
        status: 'failed', localId, code: 'session_input_turn_failed', runtimeIssueV1: inputDeliveryIssue,
      };
      const sent = 'earlierBlocked' in row || 'deliveredNoReply' in row ? null : await send(true, localId);
      if (!providerIssue && !('runtimeConfigBlock' in row) && !('earlierBlocked' in row) && !('deliveredNoReply' in row)) expect(sent).toMatchObject({ ok: false, code: 'wait_failed', admissionResult });
      if ('finishedRun' in row) {
        expect(sent).toMatchObject({ admissionResult: { failureCause: { errorCode: 'execution_run_not_running' } } });
      }
      if (missingRunIssue) {
        expect.soft(sent).toMatchObject({ ok: false, message: expect.stringContaining('This Run'),
          settlementResult: { status: 'failed', runtimeIssueV1: missingRunIssue } });
      }
      if (missingRunIssue || inputDeliveryIssue || providerIssue || 'runtimeConfigBlock' in row || 'earlierBlocked' in row || 'deliveredNoReply' in row) {
        const credentials = { token: 'requester', encryption: null };
        const deps = createCliActionDeps({
          credentials, token: credentials.token, mode: 'plain', ctx: null, sessionId, serverHttpBaseUrl: origin,
          machineActionDirectTargetTransport: createLocalMachineActionTransportFixture('machine-a'),
          machineAdmissionTransport: async request => {
            const admitted = SessionPendingEnqueueByMachineRequestV1Schema.parse(request);
            expect(admitted.targetMachineId).toBe('machine-a');
            accepted.add(admitted.localId);
            return { status: 'accepted', localId: admitted.localId };
          },
        });
        const surface = 'voice' in row ? 'voice' : 'cli';
        const executor = createActionExecutor({
          ...deps,
          readActionsSettings: () => ActionsSettingsV1Schema.parse({
            v: 1, approvalWaivedSurfaces: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: [surface] },
          }),
        });
        const execute = (reply: 'none' | 'wait', inputId: string) => runWithServerHttpBaseUrl(origin, () => executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1,
          { sessionId, localId: inputId, message: 'Run pwd', reply, timeoutSeconds: 1, ...(recipient ? { recipient } : {}), ...('earlierBlocked' in row ? {} : { requestedAction: { v: 1, kind: 'send_now' } }) },
          { surface, authority: 'present_user', defaultSessionId: sessionId }));
        const control = await execute('none', 'action-admission-control');
        expect(control, JSON.stringify(control)).toMatchObject({ ok: true, result: {
          status: 'accepted', localId: 'action-admission-control',
        } });
        if (inputDeliveryIssue) expect.soft(sent).toMatchObject({ settlementResult });
        if ('refusalDuringRead' in row) refusalCommitted = false;
        const action = await execute('wait', localId);
        if (missingRunIssue) {
          expect(action).toMatchObject({ ok: false, errorCode: missingRunIssue.code,
            error: expect.stringContaining('This Run'), details: { runtimeIssueV1: missingRunIssue } });
        } else if ('startupRefusal' in row && !('earlierBlocked' in row)) {
          expect(action).toMatchObject({ ok: false,
            errorCode: 'startupBlocked' in row ? reason : 'session_input_turn_failed', error: startupReason,
            details: { runtimeIssueV1: providerIssue } });
        } else if ('deliveredNoReply' in row) {
          expect(action).toMatchObject({ ok: false, errorCode: 'session_reply_timeout', details: {
            admission: { status: 'accepted', localId },
            inputMessageRef: { kind: 'session', session: { sessionId }, messageId: 'committed-input' },
          } });
        } else if ('earlierBlocked' in row) {
          expect(action).toMatchObject({ ok: false, errorCode: 'session_reply_timeout',
            error: expect.stringContaining(earlierId), details: {
              admission: { status: 'accepted', localId }, waitingBehindBlockedMessage: true,
            } });
          expect(action).not.toHaveProperty('details.inputMessageRef');
          if ('canSendAsNew' in row) {
            const command = (name: string) => `happier session pending ${name} --session-id ${sessionId} --local-id ${earlierId}`;
            expect(action).toMatchObject({ error: expect.stringContaining(command('mark-handled')) });
            expect(action).toMatchObject({ error: expect.stringContaining(command('dismiss')) });
            if (row.canSendAsNew) expect(action).toMatchObject({ error: expect.stringContaining(command('send-as-new')) });
            else expect(action).not.toMatchObject({ error: expect.stringContaining(command('send-as-new')) });
          } else {
            expect(action).toMatchObject({ error: expect.stringContaining('Remove') });
          }
          if ('startupRefusal' in row) expect(action).toMatchObject({ error: expect.stringContaining(startupReason) });
        } else if ('runtimeConfigBlock' in row) {
          expect(action, JSON.stringify(action)).toMatchObject({ ok: false, errorCode: reason,
            details: { admission: { status: 'accepted', localId }, ...(configIssue ? { runtimeIssueV1: configIssue } : {}) } });
        } else {
          expect(action, JSON.stringify(action)).toMatchObject({ ok: true,
            result: providerIssue ? { status: 'failed', localId, code: 'session_input_turn_failed', runtimeIssueV1: providerIssue }
              : 'exactWithdrawal' in row ? settlementResult : { ...admissionResult, settlementResult },
          });
        }
      }
      if (!recipient && !providerIssue && !('runtimeConfigBlock' in row) && !('earlierBlocked' in row) && !('deliveredNoReply' in row)) {
        for (const observeReply of [false, true]) {
          expect(await runWithServerHttpBaseUrl(origin, () => waitForSessionInputResult({
            credentials: { token: 'requester', encryption: null }, idOrPrefix: sessionId,
            localId, observeReply, observation: { kind: 'absolute_deadline', deadlineMs: Date.now() },
          }))).toMatchObject({ ok: true, sessionId, localId,
            result: inputDeliveryIssue ? { kind: 'failed', runtimeIssueV1: inputDeliveryIssue }
              : { kind: uncertain ? 'pending' : 'failed' } });
        }
      }
    } finally {
      restore();
      await app.close();
    }
  });
});
