import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildClaudePermissionChoices } from '../../../../../packages/plugins/claude/src/agent/permissions/permissionChoices';
import { accountSettingsParse, buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema, createActionExecutor,  type ActionExecutorDeps } from '@happier-dev/protocol/actions';

import { AgentStateRequestStore, AgentStateResponseTargetDispatcher, type PermissionResponseClaim } from './agentStateRequestStore';
import { createSessionActionConfirmationAdapter } from '@/session/actions/approvals/sessionActionConfirmation';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { ServerBoundPermissionRpcHandlerManager, serverStampedPermissionContext } from './testkit/serverBoundPermissionRpcHandlerManager';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { PermissionResult } from './BasePermissionHandler';
import { abortPendingAcpPermissionRequests } from '@/agent/acp/permissions/permissionFinalization';
import { SessionActionConfirmationsV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { listPendingPermissionRequests, listPendingRequests, readSharedMetadataActionConfirmationState } from '@happier-dev/session-core/pending';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import type { AgentState } from '@/api/types';
import { createDeferred } from '@/testkit/async/deferred';
import { formatCliActionFailureText, normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { registerSessionPermissionRpcHandlers } from '@/rpc/handlers/sessionPermissions';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { resolveNativePermissionChoice } from './nativePermissionChoice';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { readExecutionRunPermissionResponseFromDispatch } from '@/agent/runtime/bridges/executionRun/executionRunPermissionResponseTarget';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { PendingNativeAnswerV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { SessionTurnsProjectionV1, SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

beforeEach(() => {
  resetActiveAccountSettingsSnapshotForTests();
  setActiveAccountSettingsSnapshot({ scopeKey: 'permission-test', source: 'network', settingsVersion: 1,
    settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
    promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
});
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

class FakeSession {
  sessionId = 'session-test';
  rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(this.sessionId);
  agentState: any = { requests: {}, completedRequests: {} };
  metadata: any = null;
  permissionResponseClaimWriteCount = 0;
  agentStateWriteCount = 0;
  private readonly responseTargetDispatcher = new AgentStateResponseTargetDispatcher();

  getAgentStateResponseTargetDispatcher() {
    return this.responseTargetDispatcher;
  }

  private requestStore: AgentStateRequestStore | null = null;
  pendingNativeAnswerReceiver?: Parameters<ApiSessionClient['bindPendingNativeAnswerHandler']>[0];

  /** What the Home records about this Session's turns; the last one is its latest. */
  turns: readonly (readonly [turnId: string, status: SessionTurnV1['status']])[] | null | 'fails' = null;

  async readSessionTurnsProjection(): Promise<SessionTurnsProjectionV1 | null> {
    if (this.turns === 'fails') throw new Error('503');
    return this.turns && { v: 1, sessionId: this.sessionId, updatedAt: 1, latestTurnId: this.turns.at(-1)?.[0],
      turns: this.turns.map(([turnId, status]) => ({ turnId, status, startedAt: 1, updatedAt: 1 })) };
  }

  bindPendingNativeAnswerHandler(handler: NonNullable<FakeSession['pendingNativeAnswerReceiver']>) {
    this.pendingNativeAnswerReceiver = handler;
  }

  bindAgentStateRequestStore(store: AgentStateRequestStore) {
    this.requestStore = store;
  }

  getAgentStateRequestStore() {
    return this.requestStore;
  }

  getAgentStateSnapshot() {
    return this.agentState;
  }

  updateAgentState(updater: any) {
    const nextState = updater(this.agentState);
    if (nextState !== this.agentState) this.agentStateWriteCount += 1;
    if (Object.values(nextState.requests ?? {}).some((request: any) => (
      request
      && typeof request === 'object'
      && Object.hasOwn(request, 'permissionResponseClaimV1')
    ))) {
      this.permissionResponseClaimWriteCount += 1;
    }
    this.agentState = nextState;
    return this.agentState;
  }

  async updateAgentStateRequestSettlement(updater: (state: AgentState) => AgentState) {
    this.updateAgentState(updater);
  }

  getMetadataSnapshot() {
    return this.metadata;
  }
}

describe('BasePermissionHandler permission-response routing (gap 28/29)', () => {
  it('carries a legacy change answer to the next offer without storing the reply text as a refusal', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Plan revisions]' });
    const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const offer = (id: string, plan: string) => handler.handleToolCall(id, 'ExitPlanMode', { plan });
    const original = offer('original-plan', 'Original');
    try {
      await vi.waitFor(() => expect(session.agentState.requests['original-plan']).toBeDefined());
      await expect(answer({ id: 'original-plan', approved: false, reason: 'Put the tests first.' })).resolves.toBeUndefined();
      await expect(original).resolves.toMatchObject({ decision: 'abort' });
      expect(session.agentState.completedRequests['original-plan'].reason).toBeUndefined();

      const revised = offer('revised-plan', 'Revised');
      void revised.catch(() => {});
      await vi.waitFor(() => expect(session.agentState.requests['revised-plan']).toBeDefined());
      expect(session.agentState.requests['revised-plan']).toMatchObject({ revisesPlanRequestId: 'original-plan' });
      await answer({ id: 'revised-plan', approved: false });
      await expect(revised).resolves.toMatchObject({ decision: 'abort' });
    } finally { await handler.reset(); }
  });

  it('applies only the first retained answer to a live or lasting question', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Retained question]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    store.registerResponseTargetHandler('session_question_answer', reply, { application: 'beforeCompletion' });
    const input = { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }, { id: 'Red', label: 'Red' }] }] };
    const turnId = 'waiting-turn';
    const pending = handler.handleToolCall('live-question', 'AskUserQuestion', input, { turnId });
    void pending.catch(() => undefined);
    try {
      await store.publishRequestAndWait({
        requestId: 'lasting-question', turnId: 'lasting-turn', createdAt: 2, toolName: 'AskUserQuestion',
        toolInput: input, kind: 'user_action', questionV1: { mode: 'continue', assumption: 'Blue', lasting: true, type: 'decision' },
        responseTarget: { kind: 'session_question_answer', sessionId: session.sessionId, sourceTurnId: 'lasting-turn' },
      });
      await vi.waitFor(() => expect(session.agentState.requests['live-question']).toBeDefined());
      const requestCreatedAt = session.agentState.requests['live-question'].createdAt;
      const response = { id: 'live-question', turnId, requestCreatedAt, approved: true, answers: { color: ['Blue'] } };
      const frame: PendingNativeAnswerV1 = {
        localId: 'aa'.repeat(16), method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, content: { t: 'plain', v: response },
        authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
          actor: { kind: 'accountUser', accountId: 'shared-user', relationship: 'sharedApprover' } },
      };
      const receive = session.pendingNativeAnswerReceiver!;
      await expect(receive(frame, { ...response, turnId: 'old-turn' })).resolves.toBe('permission_request_not_found');
      // Refused while the question still waits: the cause goes on, and the question can be answered again.
      await expect(receive(frame, { ...response, answers: { color: ['Green'] } })).resolves.toBe('question_answer_mismatch');
      expect(session.agentState.requests['live-question']).toBeDefined();
      const delivered = await Promise.all([receive(frame, response), receive({
        ...frame, localId: 'bb'.repeat(16), authorization: {
          ...frame.authorization, actor: { kind: 'accountUser', accountId: 'session-owner', relationship: 'owner' },
        },
      }, { ...response, answers: { color: ['Red'] } })]);
      expect(delivered).toEqual(['applied', 'permission_request_not_found']);
      await expect(pending).resolves.toMatchObject({ answers: { color: ['Blue'] } });
      expect(session.agentState.completedRequests['live-question']).toMatchObject({
        answeredBy: { kind: 'person', accountId: 'shared-user' },
      });
      expect(reply).not.toHaveBeenCalled();
      const lasting = { ...response, id: 'lasting-question', turnId: 'lasting-turn', requestCreatedAt: 2 };
      await expect(receive(frame, { ...lasting, turnId: 'another-turn' })).resolves.toBe('permission_request_not_found');
      await expect(receive(frame, { ...lasting, requestCreatedAt: 3 })).resolves.toBe('permission_request_not_found');
      await expect(receive(frame, lasting)).resolves.toBe('applied');
      expect(reply).toHaveBeenCalledTimes(1);
      await expect(receive(frame, lasting)).resolves.toBe('applied');
      expect(reply).toHaveBeenCalledTimes(1);
    } finally { await handler.reset(); }
  });

  it.each([
    ['resolved', 'applied'], ['invalid', 'permission_response_invalid'], ['not_found', 'permission_request_not_found'],
  ] as const)('gives a retained answer to an Action confirmation first (%s)', async (confirmation, outcome) => {
    const respondToSessionActionConfirmation = vi.fn(async () => confirmation);
    const session = Object.assign(new FakeSession(), { respondToSessionActionConfirmation });
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Retained confirmation]' });
    const actor = { kind: 'accountUser', accountId: 'shared-user', relationship: 'sharedApprover' } as const;
    const response = { id: 'confirmation', turnId: 'waiting-turn', requestCreatedAt: 100, approved: true };
    try {
      await expect(session.pendingNativeAnswerReceiver!({
        localId: 'aa'.repeat(16), method: RPC_METHODS.SESSION_PERMISSION_RESPOND, content: { t: 'plain', v: response },
        authorization: { kind: 'session.permission.respond', sessionId: session.sessionId, actor },
      }, response)).resolves.toBe(outcome);
      expect(respondToSessionActionConfirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(response), actor);
    } finally { await handler.reset(); }
  });

  it('replays a retained Run question only when its native target acknowledges the exact occurrence', async () => {
    const session = new FakeSession();
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Retained Run question]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    const removeResponseTarget = store.registerResponseTargetHandler('execution_run_host_bridge', reply, { application: 'beforeCompletion' });
    const turnId = 'worker-turn';
    const question = { turnId, toolName: 'AskUserQuestion', source: 'execution_run', kind: 'user_action' as const,
      toolInput: { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] },
      responseTarget: { kind: 'execution_run_host_bridge' } };
    const response = { id: 'run-native-question', turnId, requestCreatedAt: 1, approved: true, answers: { color: ['Blue'] } };
    const frame: PendingNativeAnswerV1 = {
      localId: 'aa'.repeat(16), method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, content: { t: 'plain', v: response },
      authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
        actor: { kind: 'accountUser', accountId: 'session-owner', relationship: 'owner' } },
    };
    const receive = session.pendingNativeAnswerReceiver!;
    try {
      await store.publishRequestAndWait({ ...question, requestId: response.id, createdAt: 1 });
      await expect(receive(frame, { ...response, requestCreatedAt: 2 })).resolves.toBe('permission_request_not_found');
      expect(reply).not.toHaveBeenCalled();
      await expect(receive(frame, response)).resolves.toBe('applied');
      // The same row again, after its settlement was lost: given, and not given twice.
      await expect(receive(frame, response)).resolves.toBe('applied');
      expect(reply).toHaveBeenCalledOnce();
      expect(session.agentState.completedRequests[response.id]).toMatchObject({
        status: 'approved', structuredAnswersV1: response.answers,
      });
      removeResponseTarget();
      const other = { ...response, id: 'other-run-question', requestCreatedAt: 2 };
      await store.publishRequestAndWait({ ...question, requestId: other.id, createdAt: other.requestCreatedAt });
      await expect(receive(frame, other)).resolves.toBe('permission_request_not_found');
      expect(session.agentState.requests[other.id]).toBeDefined();
      expect(session.agentState.completedRequests[other.id]).toBeUndefined();
    } finally { store.dispose(); }
  });

  const keptAnswer = (session: FakeSession, method: PendingNativeAnswerV1['method'], response: Readonly<{ id: string; [field: string]: unknown }>) =>
    session.pendingNativeAnswerReceiver!({ localId: 'aa'.repeat(16), method, content: { t: 'plain', v: response },
      authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
        actor: { kind: 'accountUser', accountId: 'session-owner', relationship: 'owner' } } }, response);

  it.each([
    { run: 'running', outcome: 'applied', open: false },
    { run: 'gone', outcome: 'permission_request_not_found', open: true },
  ] as const)('gives a kept answer to the Run that asked, and ends it when that Run is $run', async ({ run, outcome, open }) => {
    const session = new FakeSession();
    // The Run asked in its own turn, which never becomes a turn of this Session.
    session.turns = [['session-turn', 'in_progress']];
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Kept Run answer]' });
    const store = session.getAgentStateRequestStore()!;
    const target = vi.fn(async (_dispatch: Readonly<{ requestId: string }>) => run === 'running');
    store.registerResponseTargetHandler('execution_run_host_bridge', target, { application: 'beforeCompletion' });
    try {
      await store.publishRequestAndWait({ requestId: 'run-permission', turnId: 'run-turn', createdAt: 1, toolName: 'Bash',
        toolInput: { command: 'echo harmless' }, responseTarget: { kind: 'execution_run_host_bridge' } });
      await expect(keptAnswer(session, RPC_METHODS.SESSION_PERMISSION_RESPOND,
        { id: 'run-permission', turnId: 'run-turn', requestCreatedAt: 1, approved: true, decision: 'approved' })).resolves.toBe(outcome);
      expect(target.mock.calls.map(([dispatch]) => dispatch.requestId)).toEqual(['run-permission']);
      expect('run-permission' in session.agentState.requests).toBe(open);
    } finally { store.dispose(); }
  });

  it.each([
    { state: 'failed, and a later turn ended too', turns: [['asked', 'failed'], ['later', 'completed']], waits: false },
    { state: 'left open while a later turn runs', turns: [['asked', 'in_progress'], ['later', 'in_progress']], waits: false },
    { state: 'unknown to a Home that answered', turns: [], waits: false },
    { state: 'not told, because the read had no result', turns: null, waits: true },
    { state: 'not told, because the read failed', turns: 'fails', waits: true },
    { state: 'still in progress', turns: [['asked', 'in_progress']], waits: true },
  ] as const)('keeps an answer waiting only for a turn in progress: $state', async ({ turns, waits }) => {
    const session = new FakeSession();
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Kept answer of an earlier turn]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async (_dispatch: Readonly<{ requestId: string }>) => true);
    store.registerResponseTargetHandler('session_question_answer', reply);
    session.turns = turns;
    try {
      await store.publishRequestAndWait({ requestId: 'question', turnId: 'asked', createdAt: 1, toolName: 'AskUserQuestion',
        toolInput: { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] },
        kind: 'user_action', questionV1: { mode: 'wait', lasting: false, type: 'decision' } });
      await store.publishRequestAndWait({ requestId: 'permission', turnId: 'asked', createdAt: 2, toolName: 'Bash',
        toolInput: { command: 'echo harmless' } });
      const answers = {
        question: await keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER,
          { id: 'question', turnId: 'asked', requestCreatedAt: 1, approved: true, answers: { color: ['Blue'] } }),
        permission: await keptAnswer(session, RPC_METHODS.SESSION_PERMISSION_RESPOND,
          { id: 'permission', turnId: 'asked', requestCreatedAt: 2, approved: true, decision: 'approved' }),
      };
      expect(answers).toEqual(waits ? { question: 'waiting', permission: 'waiting' }
        : { question: 'applied', permission: 'permission_request_not_found' });
      // As after a direct answer, the question's answer goes to the Session; nobody still holds the permission.
      expect(reply.mock.calls.map(([dispatch]) => dispatch.requestId)).toEqual(waits ? [] : ['question']);
      expect(Object.keys(session.agentState.requests)).toEqual(waits ? ['question', 'permission'] : ['permission']);
      if (!waits) expect(session.agentState.completedRequests.question).toMatchObject({ structuredAnswersV1: { color: ['Blue'] },
        answeredBy: { kind: 'person', accountId: 'session-owner' } });
    } finally { store.dispose(); }
  });

  it.each(['a local Stop', 'process loss'] as const)('delivers only the kept question answer after %s', async (endedBy) => {
    const stoppedLocally = endedBy === 'a local Stop';
    const session = new FakeSession();
    session.turns = [['asked', stoppedLocally ? 'cancelled' : 'failed']];
    const ended = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Stopped Session]' });
    const input = { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] };
    const waiters = [ended.handleToolCall('question', 'AskUserQuestion', input, { turnId: 'asked' }),
      ended.handleToolCall('permission', 'Bash', { command: 'echo harmless' }, { turnId: 'asked' })];
    for (const waiter of waiters) void waiter.catch(() => {});
    await vi.waitFor(() => expect(Object.keys(session.agentState.requests)).toEqual(['question', 'permission']));
    const createdAt = { question: session.agentState.requests.question.createdAt, permission: session.agentState.requests.permission.createdAt };
    const left = structuredClone(session.agentState);
    if (stoppedLocally) await ended.reset({ scope: 'foreground' });

    const resumed = new FakeSession();
    resumed.turns = session.turns;
    resumed.agentState = stoppedLocally ? structuredClone(session.agentState) : left;
    const handler = new ProviderEnforcedPermissionHandler(resumed as never, { logPrefix: '[Resumed after Stop]' });
    const reply = vi.fn(async (_dispatch: Readonly<{ requestId: string }>) => true);
    resumed.getAgentStateRequestStore()!.registerResponseTargetHandler('session_question_answer', reply);
    try {
      await expect(keptAnswer(resumed, RPC_METHODS.SESSION_PERMISSION_RESPOND, { id: 'permission', turnId: 'asked',
        requestCreatedAt: createdAt.permission, approved: true, decision: 'approved' })).resolves.toBe('permission_request_not_found');
      expect(resumed.agentState.completedRequests.permission?.status).not.toBe('approved');
      await expect(keptAnswer(resumed, RPC_METHODS.SESSION_USER_ACTION_ANSWER, { id: 'question', turnId: 'asked',
        requestCreatedAt: createdAt.question, approved: true, answers: { color: ['Blue'] } })).resolves.toBe('applied');
      expect(reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 'question' }));
    } finally {
      await handler.reset();
      await ended.reset();
    }
  });

  it("still lists a Run's question when a Stop ended only the lead's turn and the process is lost later", async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Stopped lead, asking Run]' });
    const store = session.getAgentStateRequestStore()!;
    const input = { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] };
    const lead = handler.handleToolCall('lead-question', 'AskUserQuestion', input, { turnId: 'lead-turn' });
    void lead.catch(() => {});
    const runQuestion = 'execution-run:run-1:controller-1:question';
    try {
      await vi.waitFor(() => expect(session.agentState.requests['lead-question']).toBeDefined());
      await store.publishRequestAndWait({ requestId: runQuestion, turnId: 'worker-turn', createdAt: 1, toolName: 'AskUserQuestion',
        toolInput: input, kind: 'user_action', source: 'execution_run', responseTarget: { kind: 'execution_run_host_bridge' } });
      await handler.reset({ scope: 'foreground' });
      expect(listPendingRequests({ sessionId: session.sessionId, active: false, archivedAt: null,
        latestTurnId: 'lead-turn', latestTurnStatus: 'cancelled', agentState: AgentStateSchema.parse(session.agentState),
        actionConfirmations: null, presentationCompletedRequests: null, projected: null }, []).map(request => request.id))
        .toEqual([runQuestion]);
    } finally { await handler.reset(); }
  });

  it.each([
    { order: 'before the restarted Agent closes it', closed: false },
    { order: 'after the restarted Agent closed it', closed: true },
  ])('sends an answer kept over a crash once as a message $order, and leaves a question asked again open', async ({ closed }) => {
    const asking = { owner: { kind: 'plugin' as const, pluginId: 'agent' }, origin: 'host_occurrence_question' as const, lifetime: 'occurrence' as const };
    const lost = new FakeSession();
    lost.turns = [['asked', 'in_progress']];
    const ended = new ProviderEnforcedPermissionHandler(lost as never, { logPrefix: '[Lost process]' });
    const input = { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }, { id: 'Green', label: 'Green' }] }] };
    void ended.handleToolCall('first-id', 'AskUserQuestion', input, { ...asking, turnId: 'asked' }).catch(() => {});
    await vi.waitFor(() => expect(lost.agentState.requests['first-id']).toBeDefined());
    const resumed = new FakeSession();
    resumed.turns = [['asked', 'failed'], ['resumed', 'in_progress']];
    resumed.agentState = structuredClone(lost.agentState);
    const handler = new ProviderEnforcedPermissionHandler(resumed as never, { logPrefix: '[Resumed after a crash]' });
    const reply = vi.fn(async (_dispatch: Readonly<{ requestId: string; completedRequest: Readonly<Record<string, unknown>> }>) => true);
    resumed.getAgentStateRequestStore()!.registerResponseTargetHandler('session_question_answer', reply);
    if (closed) {
      await handler.cancelByPlugin('agent', 'agent_runtime_replaced');
      expect(resumed.agentState.completedRequests['first-id']).toMatchObject({ status: 'canceled', reason: 'agent_runtime_replaced' });
    }
    let settled = false;
    // As real Agents do, it asks under a new ID, here even with the same words.
    const again = handler.handleToolCall('second-id', 'AskUserQuestion', input, { ...asking, turnId: 'resumed' }).finally(() => { settled = true; });
    void again.catch(() => {});
    try {
      await vi.waitFor(() => expect(resumed.agentState.requests['second-id']).toBeDefined());
      await expect(keptAnswer(resumed, RPC_METHODS.SESSION_USER_ACTION_ANSWER, { id: 'first-id', turnId: 'asked',
        requestCreatedAt: lost.agentState.requests['first-id'].createdAt, approved: true, answers: { color: ['Blue'] } })).resolves.toBe('applied');
      // The Home may hand the same answer out again when its first confirmation was lost.
      await expect(keptAnswer(resumed, RPC_METHODS.SESSION_USER_ACTION_ANSWER, { id: 'first-id', turnId: 'asked',
        requestCreatedAt: lost.agentState.requests['first-id'].createdAt, approved: true, answers: { color: ['Blue'] } })).resolves.toBe('applied');
      expect(reply.mock.calls.map(([{ requestId, completedRequest }]) => [requestId, completedRequest.structuredAnswersV1, completedRequest.arguments]))
        .toEqual([['first-id', { color: ['Blue'] }, expect.objectContaining({ questions: [expect.objectContaining({ question: 'Color?' })] })]]);
      expect(settled).toBe(false);
      expect(Object.keys(resumed.agentState.requests)).toEqual(['second-id']);
      await expect(keptAnswer(resumed, RPC_METHODS.SESSION_USER_ACTION_ANSWER, { id: 'second-id', turnId: 'resumed',
        requestCreatedAt: resumed.agentState.requests['second-id'].createdAt, approved: true, answers: { color: ['Green'] } })).resolves.toBe('applied');
      await expect(again).resolves.toMatchObject({ answers: { color: ['Green'] } });
      expect(reply).toHaveBeenCalledTimes(1);
    } finally {
      await handler.reset();
      await ended.reset();
    }
  });

  it.each([
    { order: 'before the restarted Agent closes it', closed: false },
    { order: 'after the restarted Agent closed it', closed: true },
  ])('ends a dismissal kept over a crash without a word to the Agent $order', async ({ closed }) => {
    const session = new FakeSession();
    session.turns = [['asked', 'failed']];
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Dismissed after a crash]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    store.registerResponseTargetHandler('session_question_answer', reply);
    await store.publishRequestAndWait({ requestId: 'question', turnId: 'asked', createdAt: 1, toolName: 'AskUserQuestion',
      toolInput: { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] },
      owner: { kind: 'plugin', pluginId: 'agent' } });
    const dismiss = () => keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      { id: 'question', turnId: 'asked', requestCreatedAt: 1, approved: false });
    try {
      if (closed) await handler.cancelByPlugin('agent', 'agent_runtime_replaced');
      await expect(dismiss()).resolves.toBe('applied');
      // The Home may hand it out again when its first confirmation was lost.
      await expect(dismiss()).resolves.toBe('applied');
      expect(session.agentState.requests).toEqual({});
      expect(session.agentState.completedRequests.question.status).not.toBe('approved');
      expect(reply).not.toHaveBeenCalled();
    } finally { await handler.reset(); }
  });

  it.each([
    { order: 'before the restarted Agent closes it', closed: false },
    { order: 'after the restarted Agent closed it', closed: true },
  ])('never makes a message of an answer to a form that asks for a secret $order', async ({ closed }) => {
    const session = new FakeSession();
    session.turns = [['asked', 'failed']];
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Secret after a crash]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    store.registerResponseTargetHandler('session_question_answer', reply);
    await store.publishRequestAndWait({ requestId: 'form', turnId: 'asked', createdAt: 1, toolName: 'AskUserQuestion',
      toolInput: { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] },
        { id: 'token', question: 'Token?', options: [], isSecret: true }] },
      owner: { kind: 'plugin', pluginId: 'agent' } });
    try {
      if (closed) await handler.cancelByPlugin('agent', 'agent_runtime_replaced');
      // Also when only its ordinary question is answered.
      for (const answers of [{ color: ['Blue'], token: ['tok-4711'] }, { color: ['Blue'] }]) {
        await expect(keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER, { id: 'form', turnId: 'asked', requestCreatedAt: 1,
          approved: true, answers })).resolves.toBe('permission_request_not_found');
      }
      expect(reply).not.toHaveBeenCalled();
      expect(JSON.stringify(session.agentState)).not.toContain('tok-4711');
      // It can still be dismissed.
      await expect(keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        { id: 'form', turnId: 'asked', requestCreatedAt: 1, approved: false })).resolves.toBe('applied');
      expect(reply).not.toHaveBeenCalled();
    } finally { await handler.reset(); }
  });

  it('ends a dismissal quietly when another device has already answered the question, whose answer stays', async () => {
    const session = new FakeSession();
    session.turns = [['asked', 'failed']];
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Answered and dismissed after a crash]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    store.registerResponseTargetHandler('session_question_answer', reply);
    await store.publishRequestAndWait({ requestId: 'question', turnId: 'asked', createdAt: 1, toolName: 'AskUserQuestion',
      toolInput: { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] },
      owner: { kind: 'plugin', pluginId: 'agent' } });
    const give = (response: Record<string, unknown>) => keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      { id: 'question', turnId: 'asked', requestCreatedAt: 1, ...response });
    try {
      await expect(give({ approved: true, answers: { color: ['Blue'] } })).resolves.toBe('applied');
      const answered = structuredClone(session.agentState.completedRequests.question);
      await expect(give({ approved: false })).resolves.toBe('applied');
      expect(answered).toMatchObject({ status: 'approved', structuredAnswersV1: { color: ['Blue'] } });
      expect(session.agentState.completedRequests.question).toEqual(answered);
      expect(reply).toHaveBeenCalledTimes(1);
    } finally { await handler.reset(); }
  });

  it('ends a permission answer kept over a crash without any effect when the restarted Agent closed its request', async () => {
    const session = new FakeSession();
    session.turns = [['asked', 'failed']];
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Restarted]' });
    const reply = vi.fn(async () => true);
    session.getAgentStateRequestStore()!.registerResponseTargetHandler('session_question_answer', reply);
    await session.getAgentStateRequestStore()!.publishRequestAndWait({ requestId: 'permission', turnId: 'asked', createdAt: 1,
      toolName: 'Bash', toolInput: { command: 'rm important' }, owner: { kind: 'plugin', pluginId: 'agent' } });
    await handler.cancelByPlugin('agent', 'agent_runtime_replaced');
    try {
      await expect(keptAnswer(session, RPC_METHODS.SESSION_PERMISSION_RESPOND, { id: 'permission', turnId: 'asked',
        requestCreatedAt: 1, approved: true, decision: 'approved_for_session' })).resolves.toBe('permission_request_not_found');
      expect(session.agentState.completedRequests.permission).toMatchObject({ status: 'canceled', reason: 'agent_runtime_replaced' });
      expect(reply).not.toHaveBeenCalled();
    } finally { await handler.reset(); }
  });

  it('never gives a kept permission answer to a later request that uses its ID again', async () => {
    const session = new FakeSession();
    session.turns = [['asked', 'failed'], ['resumed', 'in_progress']];
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Reused ID after a restart]' });
    const store = session.getAgentStateRequestStore()!;
    // The ended process left this request behind; the resumed one asks for something else under the same ID.
    await store.publishRequestAndWait({ requestId: 'reused', turnId: 'asked', createdAt: 1, toolName: 'Bash',
      toolInput: { command: 'echo harmless' } });
    const later = handler.handleToolCall('reused', 'Bash', { command: 'rm important' }, { turnId: 'resumed' });
    void later.catch(() => {});
    try {
      await expect(keptAnswer(session, RPC_METHODS.SESSION_PERMISSION_RESPOND,
        { id: 'reused', turnId: 'asked', requestCreatedAt: 1, approved: true, decision: 'approved' }))
        .resolves.toBe('permission_request_not_found');
      // The later command never runs with the old yes.
      await expect(later).rejects.toThrow();
    } finally {
      await handler.reset();
    }
  });

  it('gives a kept answer to an Agent that asks again while the turn is read', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Rejoined during the read]' });
    const store = session.getAgentStateRequestStore()!;
    const reply = vi.fn(async () => true);
    store.registerResponseTargetHandler('session_question_answer', reply);
    const input = { questions: [{ id: 'color', question: 'Color?', options: [{ id: 'Blue', label: 'Blue' }] }] };
    await store.publishRequestAndWait({ requestId: 'question', turnId: 'asked', createdAt: 1, toolName: 'AskUserQuestion',
      toolInput: input, kind: 'user_action', questionV1: { mode: 'wait', lasting: false, type: 'decision' } });
    let waiter: Promise<PermissionResult> | undefined;
    session.readSessionTurnsProjection = async () => {
      waiter ??= handler.handleToolCall('question', 'AskUserQuestion', input, { turnId: 'asked' });
      return null;
    };
    try {
      await expect(keptAnswer(session, RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        { id: 'question', turnId: 'asked', requestCreatedAt: 1, approved: true, answers: { color: ['Blue'] } })).resolves.toBe('applied');
      await expect(waiter).resolves.toMatchObject({ answers: { color: ['Blue'] } });
      expect(reply).not.toHaveBeenCalled();
    } finally { await handler.reset(); }
  });

  it('retires an aborted Run waiter without dispatching another native answer', async () => {
    const session = new FakeSession();
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Run withdrawal]' });
    const store = session.getAgentStateRequestStore()!;
    let applications = 0;
    store.registerResponseTargetHandler('execution_run_host_bridge', async () => {
      applications++;
      return false;
    }, { application: 'beforeCompletion' });
    try {
      await store.publishRequestAndWait({ requestId: 'withdrawn-run-waiter', toolName: 'Bash',
        toolInput: { command: 'echo harmless' }, createdAt: 1,
        responseTarget: { kind: 'execution_run_host_bridge' } });
      await expect(store.completeRequest({ requestId: 'withdrawn-run-waiter', status: 'canceled', decision: 'abort',
        reason: 'The local waiter was detached', extraCompletedFields: { responseTarget: undefined } })).resolves.toBe(true);
      expect(session.agentState.requests['withdrawn-run-waiter']).toBeUndefined();
      expect(session.agentState.completedRequests['withdrawn-run-waiter']).toMatchObject({ status: 'canceled', decision: 'abort' });
      expect(applications).toBe(0);
    } finally { store.dispose(); }
  });

  it.each(['refused', 'notHandled', 'pending', 'replaced'] as const)('keeps a Run question answer pending until native application is acknowledged: %s', async state => {
    const session = new FakeSession();
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Run question application]' });
    const store = session.getAgentStateRequestStore()!;
    const entered = createDeferred<void>();
    const nativeAck = createDeferred<void>();
    let refuse = state === 'refused';
    let notHandled = state === 'notHandled';
    let applications = 0;
    // Only the native application boundary is replaced; question RPC admission,
    // answer validation, request coordination and persistence remain real.
    store.registerResponseTargetHandler('execution_run_host_bridge', async dispatch => {
      applications++;
      expect(dispatch.completedRequest).toMatchObject({ structuredAnswersV1: { color: ['Blue'] },
        answerDetails: { color: { note: 'Native note' } } });
      if (refuse) throw new Error('Native answer refused');
      if (notHandled) return false;
      entered.resolve();
      await nativeAck.promise;
      return true;
    }, { application: 'beforeCompletion' });
    await store.publishRequestAndWait({ requestId: 'run-native-question', toolName: 'AskUserQuestion',
      toolInput: { questions: [{ id: 'color', question: 'Color?', selection: 'single',
        options: [{ id: 'Blue', label: 'Blue' }], allowCustom: true, allowNote: true }] },
      createdAt: 1, lifetime: 'occurrence', kind: 'user_action', source: 'native-question',
      questionV1: { mode: 'wait', lasting: false, type: 'decision' }, currentHandler: { kind: 'person' },
      responseTarget: { kind: 'execution_run_host_bridge' } });
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const answer = { id: 'run-native-question', approved: true, answers: { color: ['Blue'] },
      answerDetails: { color: { note: 'Native note' } } };
    let acknowledged = false;
    try {
      if (refuse) {
        await expect(rpc(answer)).rejects.toThrow('Native answer refused');
        expect(session.agentState.requests['run-native-question']).toBeDefined();
        expect(session.agentState.completedRequests['run-native-question']).toBeUndefined();
        refuse = false;
      }
      if (notHandled) {
        await expect(rpc(answer)).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        expect(session.agentState.requests['run-native-question']).toBeDefined();
        expect(session.agentState.completedRequests['run-native-question']).toBeUndefined();
        notHandled = false;
      }
      const answering = Promise.resolve(rpc(answer)).then(value => { acknowledged = true; return value; });
      await entered.promise;
      expect(acknowledged).toBe(false);
      expect(session.agentState.requests['run-native-question']).toBeDefined();
      expect(session.agentState.completedRequests['run-native-question']).toBeUndefined();
      if (state === 'replaced') {
        session.updateAgentState((current: import('@/api/types').AgentState) => ({ ...current, requests: { ...current.requests,
          'run-native-question': { ...current.requests?.['run-native-question'], createdAt: 2 } } }));
      }
      nativeAck.resolve();
      if (state === 'replaced') {
        await expect(answering).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
        expect(session.agentState.requests['run-native-question'].createdAt).toBe(2);
        expect(session.agentState.completedRequests['run-native-question']).toBeUndefined();
      } else {
        await expect(answering).resolves.toBeUndefined();
        expect(session.agentState.requests['run-native-question']).toBeUndefined();
        expect(session.agentState.completedRequests['run-native-question']).toMatchObject({ status: 'approved',
          structuredAnswersV1: answer.answers, answerDetails: answer.answerDetails });
        expect(session.agentState.completedRequests['run-native-question'].responseTarget).toBeFalsy();
      }
      expect(applications).toBe(state === 'refused' || state === 'notHandled' ? 2 : 1);
    } finally { nativeAck.resolve(); store.dispose(); }
  });

  it('preserves selected answers, custom text and notes through RPC application and completed state', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Question details]' });
    let applied: PermissionResult | undefined;
    const pending = handler.handleToolCall('detailed-question', 'AskUserQuestion', {
      questions: [{ question: 'Choose?', options: [{ label: 'Yes', description: 'Continue' }], multiSelect: true,
        allowCustom: true, allowNote: true }],
    }, { acknowledgeDecisionApplication: async result => { applied = result; } });
    const answers = { 'Choose?': ['Yes'] };
    const answerDetails = { 'Choose?': { freeText: 'A custom alternative', note: 'Keep the selected answer too' } };
    await vi.waitFor(() => expect(session.agentState.requests['detailed-question']).toBeDefined());
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    await expect(rpc({ id: 'detailed-question', approved: true, answers, answerDetails })).resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ decision: 'approved', answers, answerDetails });
    expect(applied).toMatchObject({ decision: 'approved', answers, answerDetails });
    expect(session.agentState.completedRequests['detailed-question']).toMatchObject({
      status: 'approved', structuredAnswersV1: answers, answerDetails,
    });
  });

  it('passes one spoken text answer to native application', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Spoken text]' });
    const pending = handler.handleToolCall('spoken-text-question', 'AskUserQuestion', {
      questions: [{ id: 'choice', question: 'What short label should Marigold use?', options: [] }],
    });
    try {
      await vi.waitFor(() => expect(session.agentState.requests['spoken-text-question']).toBeDefined());
      const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
      await expect(rpc({
        id: 'spoken-text-question',
        approved: true,
        answers: { choice: [] },
        answerDetails: { choice: { freeText: 'Blue sky' } },
      })).resolves.toBeUndefined();
      const answered = await pending;
      expect(answered.answers).toEqual({ choice: ['Blue sky'] });
      expect(answered.answerDetails).toBeUndefined();
    } finally {
      await handler.reset({ scope: 'foreground' });
    }
  });

  it('takes an answer that names the question and its choice in the words the person read', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Question words]' });
    const pending = handler.handleToolCall('worded-question', 'AskUserQuestion', { questions: [
      { id: 'q:0', question: 'Which colour?', options: [{ id: 'q:0:1', label: 'Green' }], allowNote: true },
      { id: 'q:1', question: 'Sure?', options: [{ id: 'q:1:0', label: 'Yes' }] },
      { id: 'q:2', question: 'Sure?', options: [{ id: 'q:2:0', label: 'Yes' }] },
    ] });
    await vi.waitFor(() => expect(session.agentState.requests['worded-question']).toBeDefined());
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const answer = (answers: Record<string, string[]>, answerDetails?: Record<string, { note: string }>) =>
      rpc({ id: 'worded-question', approved: true, answers, ...(answerDetails ? { answerDetails } : {}) });
    // Two questions with the same words, one question named twice, or a choice that isn't offered: say so and keep waiting.
    const refusedAnswers: Record<string, string[]>[] = [
      { 'Which colour?': ['Green'], 'Sure?': ['Yes'], 'q:2': ['Yes'] },
      { 'Which colour?': ['Green'], 'q:0': ['Green'], 'q:1': ['Yes'], 'q:2': ['Yes'] },
      { 'Which size?': ['Green'], 'q:1': ['Yes'], 'q:2': ['Yes'] },
    ];
    for (const answers of refusedAnswers) expect(await answer(answers)).toMatchObject({ ok: false, errorCode: 'permission_response_invalid',
      errorMessage: expect.stringContaining('question') });
    expect(session.agentState.requests['worded-question']).toBeDefined();

    await expect(answer({ 'Which colour?': ['Green'], 'q:1': ['Yes'], 'q:2': ['Yes'] }, { 'Which colour?': { note: 'Light' } }))
      .resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ decision: 'approved',
      answers: { 'q:0': ['q:0:1'], 'q:1': ['q:1:0'], 'q:2': ['q:2:0'] }, answerDetails: { 'q:0': { note: 'Light' } } });
  });

  it('withdraws an open native question on explicit foreground Stop', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Stop]' });
    const pending = handler.handleToolCall('stopped-question', 'AskUserQuestion', {
      questions: [{ question: 'Continue?', options: [{ label: 'Yes', description: 'Continue' }], multiSelect: false }],
    }).catch(() => null);
    await vi.waitFor(() => expect(session.agentState.requests['stopped-question']).toBeDefined());
    await handler.reset({ scope: 'foreground' });
    await pending;
    expect(session.agentState.requests['stopped-question']).toBeUndefined();
    expect(session.agentState.completedRequests['stopped-question'])
      .toMatchObject({ status: 'canceled', reason: 'Foreground turn stopped' });
  });

  it.each(['reset', 'plugin', 'turn', 'acp-finalization'] as const)('keeps native questions answerable after incidental %s', async (lifecycle) => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Lifetime]' });
    const owner = { kind: 'plugin' as const, pluginId: 'plugin-a' };
    const context = { owner, turnId: 'question-turn' };
    const question = handler.handleToolCall('retained-question', 'AskUserQuestion', {
      questions: [{ question: 'Choose?', options: [{ label: 'Yes', description: 'Continue' }], multiSelect: false }],
    }, context).catch(() => null);
    const approval = handler.handleToolCall('retired-approval', 'Write', { path: '/tmp/x', content: 'hi' },
      context).catch(() => null);
    await vi.waitFor(() => {
      expect(session.agentState.requests['retained-question']).toBeDefined();
      expect(session.agentState.requests['retired-approval']).toBeDefined();
    });
    if (lifecycle === 'reset') await handler.reset();
    if (lifecycle === 'plugin') await handler.cancelByPlugin('plugin-a', 'agent_runtime_replaced');
    if (lifecycle === 'turn') await handler.cancelByPluginTurn('plugin-a', 'question-turn', 'turn ended');
    if (lifecycle === 'acp-finalization') await abortPendingAcpPermissionRequests(handler, 'ACP turn failed');
    expect(session.agentState.requests['retained-question']).toBeDefined();
    expect(session.agentState.completedRequests['retired-approval']).toMatchObject({ status: 'canceled' });
    await Promise.all([question, approval]);
    const replacement = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Replacement]' });
    const rpc = session.rpcHandlerManager.handlers.get('permission')!;
    await expect(rpc({ id: 'retained-question', approved: true, answers: { 'Choose?': 'Yes' } })).resolves.toBeUndefined();
    expect(session.agentState.requests['retained-question']).toBeUndefined();
    expect(session.agentState.completedRequests['retained-question']).toMatchObject({ status: 'approved' });
    await replacement.reset();
  });

  it.each([
    { name: 'unknown request', requestId: 'unknown', turnId: 'turn-current', decision: 'allow', errorCode: 'permission_request_not_found' },
    { name: 'stale turn', requestId: 'pending', turnId: 'turn-old', decision: 'allow', errorCode: 'permission_request_not_found' },
    { name: 'non-offered Session grant', requestId: 'pending', turnId: 'turn-current', decision: 'approved_for_session', errorCode: 'permission_response_invalid' },
  ] as const)('refuses an agent Action answer for $name without settling the current request', async ({ requestId, turnId, decision, errorCode }) => {
    const session = new FakeSession();
    session.agentState.requests.pending = {
      tool: 'Happier Action', kind: 'permission', source: 'happier_action',
      arguments: { actionId: 'session.message.send', sessionId: session.sessionId },
      turnId: 'turn-current', createdAt: 1,
    };
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    const settings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'session.permission.respond': ['agent'] } });
    // Only the Session RPC transport is replaced; admission, policy, codecs,
    // request currentness and offered-answer validation are the real owners.
    const deps = {
      readActionsSettings: () => settings,
      sessionPermissionRespond: async ({ requestId: id, turnId: turn, decision: answer }) => rpc(
        buildSessionPermissionRespondRpcParamsV1({ id: id ?? '', turnId: turn ?? undefined, decision: answer }),
      ),
    } satisfies Pick<ActionExecutorDeps, 'readActionsSettings' | 'sessionPermissionRespond'>;
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    const result = await executor.execute('session.permission.respond', { sessionId: session.sessionId, requestId, turnId, decision }, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' }, defaultSessionId: session.sessionId,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode });
    expect(session.agentState.requests.pending).toMatchObject({ turnId: 'turn-current' });
    expect(session.agentState.completedRequests.pending).toBeUndefined();
  });
  it('rejects unknown permission RPC fields before settling the pending request', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    handler.setPermissionMode('safe-yolo');
    const pending = handler.handleToolCall('contradictory-request', 'Write', { path: '/tmp/x', content: 'hi' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    const result = await rpc({ id: 'contradictory-request', approved: true, decision: 'approved', actor: 'forged' });
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
    expect(session.agentState.requests['contradictory-request']).toBeDefined();
    const canceled = expect(pending).rejects.toThrow('Session reset');
    await handler.reset();
    await canceled;
  });
  it('keeps predecessor scalar question answers on the legacy permission route', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    const pending = handler.handleToolCall('legacy-question', 'AskUserQuestion', {
      questions: [{ question: 'Choose?', options: [{ label: 'Yes', description: 'Continue' }], multiSelect: false }],
    });
    const rpc = session.rpcHandlerManager.handlers.get('permission')!;
    await expect(rpc({ id: 'legacy-question', approved: true, answers: { 'Choose?': 'Yes' } })).resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ decision: 'approved', answers: { 'Choose?': ['Yes'] } });
  });
  it.each(['approve', 'reset'] as const)('preserves live Action confirmation delivery after handler replacement: %s', async (completion) => {
    const session = new FakeSession();
    const initialHandler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Initial]' });
    const initialStore = session.getAgentStateRequestStore()!;
    const adapter = createSessionActionConfirmationAdapter({
      sessionId: session.sessionId, store: initialStore,
      sessionSignal: new AbortController().signal,
      getAuthenticatedAccountId: async () => 'account-owner',
    });
    await initialHandler.reset();
    let resolvedDecision: string | undefined;
    const pending = adapter.confirm({
      actionId: 'session.activity.get', input: { sessionId: session.sessionId },
      preview: { sessionId: session.sessionId }, sessionId: session.sessionId,
      context: {
        surface: 'agent', authority: 'account_automation', defaultSessionId: session.sessionId,
        sessionInputSource: { sourceSessionId: session.sessionId, sourceTurnId: 'turn-action', via: 'action' },
      },
    }, { turnId: 'turn-action', lifetimeSignal: new AbortController().signal, isCurrent: () => true })
      .then((result) => { resolvedDecision = result?.decision; });
    await vi.waitFor(() => expect(initialStore.listOutstandingRequests()).toHaveLength(1));
    const requestId = initialStore.listOutstandingRequests()[0]!.requestId;
    // Retained metadata preserves its presentation kind across handler replacement.
    const retained = SessionActionConfirmationsV1Schema.parse({
      v: 1, requests: session.agentState.requests, completedRequests: {},
    });
    expect(retained.requests[requestId]?.kind).toBe('user_action');
    session.agentState = readSharedMetadataActionConfirmationState({ actionConfirmationsV1: retained }, 1);
    expect(session.agentState.requests[requestId]).toBeDefined();
    const currentHandler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Current]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    if (completion === 'approve') {
      await rpc({ id: requestId, turnId: 'turn-action', approved: true, decision: 'approved' });
    } else {
      await currentHandler.reset();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    const decisionAfterResponse = resolvedDecision;
    await adapter.dispose();
    await pending;
    expect(decisionAfterResponse).toBe(completion === 'approve' ? 'approve' : 'canceled');
    expect(session.agentState.completedRequests[requestId]).toMatchObject(completion === 'approve'
      ? { status: 'approved', decision: 'approved' }
      : { status: 'canceled', decision: 'abort' });
  });

  it.each([
    { decision: 'approved_for_session' },
    { decision: 'approved', allowedTools: ['Bash'] },
    { decision: 'approved', allowTools: ['Bash'] },
  ])('rejects native permission grants on a Happier Action confirmation: %j', async (grant) => {
    const session = new FakeSession();
    session.agentState.requests['action-confirmation'] = {
      tool: 'Bash',
      kind: 'permission',
      arguments: { command: 'echo hi' },
      source: 'happier_action',
      createdAt: 1,
    };
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond');
    const result = await rpc!({ id: 'action-confirmation', approved: true, ...grant });
    expect(result).toEqual(expect.objectContaining({ ok: false }));
    expect(session.agentState.requests['action-confirmation']).toBeDefined();
    expect(session.agentState.completedRequests['action-confirmation']).toBeUndefined();
  });

  it('keeps a member start open after a terminal or legacy permission answer', async () => {
    const session = new FakeSession();
    const id = 'member-start';
    session.agentState.requests[id] = {
      tool: 'Happier Action confirmation', kind: 'user_action', source: 'happier_action',
      arguments: { actionId: 'session.spawn_new', sessionId: session.sessionId,
        preview: { kind: 'member_start', input: {}, workDepth: 1 } },
      turnId: 'turn-action', createdAt: 1,
    };
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    const answer = { id, turnId: 'turn-action', requestCreatedAt: 1, approved: true };
    const handler = session.rpcHandlerManager.handlers;
    await expect(handler.get('session.permission.respond')!(answer, keyContext(session.sessionId)))
      .resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
    await expect(handler.get('permission')!(answer)).resolves.toMatchObject({ ok: false });
    expect(session.agentState.requests[id]).toBeDefined();
    expect(session.agentState.completedRequests[id]).toBeUndefined();
  });

  it('accepts one authenticated request-scoped Action decision with exact turn custody', async () => {
    const session = new FakeSession();
    session.agentState.requests['action-confirmation'] = {
      tool: 'Happier Action',
      kind: 'permission',
      arguments: { actionId: 'session.message.send', sessionId: session.sessionId },
      source: 'happier_action',
      turnId: 'turn-action',
      createdAt: 1,
    };
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond');
    await expect(rpc!({
      id: 'action-confirmation', turnId: 'turn-action', approved: true, decision: 'approved', answeringClientCategory: 'ios',
    })).resolves.toBeUndefined();
    expect(session.agentState.requests['action-confirmation']).toBeUndefined();
    expect(session.agentState.completedRequests['action-confirmation']).toEqual(expect.objectContaining({
      status: 'approved',
      decision: 'approved',
      turnId: 'turn-action',
      answeringClientCategory: 'ios',
      permissionDecisionActorV1: expect.objectContaining({ accountId: 'account-owner' }),
    }));
  });

  it('returns a typed permission_request_not_found for an unknown explicit id over the RPC route', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as any, { logPrefix: '[Test]' });
    handler.setPermissionMode('safe-yolo');

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    const result = await rpc!({ id: 'never-seen-request', approved: true, decision: 'approved' });
    expect(result).toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      requestId: 'never-seen-request',
    });
  });

  it('returns void (success) over the RPC route when the explicit id resolves a pending request', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as any, { logPrefix: '[Test]' });
    handler.setPermissionMode('safe-yolo');

    const promise = handler.handleToolCall('tool-1', 'Write', { path: '/tmp/x', content: 'hi' });

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    const result = await rpc!({ id: 'tool-1', approved: true, decision: 'approved' });
    expect(result).toBeUndefined();
    expect((await promise).decision).toBe('approved');
  });

  it.each(['approved', 'denied'] as const)('settles a two-device permission race in one write (%s first)', async firstDecision => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Test]' });
    handler.setPermissionMode('safe-yolo');
    const id = 'direct-permission-race';
    const provider = handler.handleToolCall(id, 'Write', { path: '/tmp/x', content: 'hi' });
    await vi.waitFor(() => expect(session.agentState.requests[id]).toBeDefined());
    const writesAtPublication = session.agentStateWriteCount;
    const first = { id, approved: firstDecision === 'approved', decision: firstDecision };
    const second = { id, approved: !first.approved, decision: first.approved ? 'denied' : 'approved' };
    const respond = session.rpcHandlerManager.handlers.get('session.permission.respond')!;

    const started = performance.now();
    const providerResume = provider.then(() => performance.now() - started);
    const [winner, loser] = await Promise.all([respond(first), respond(second)]);
    expect(winner).toBeUndefined();
    const alreadyAnswered = {
      ok: false, errorCode: 'permission_request_not_found', errorMessage: `Already answered: ${firstDecision}`,
      details: { decision: firstDecision },
    };
    expect(loser).toMatchObject(alreadyAnswered);
    await expect(provider).resolves.toMatchObject({ decision: firstDecision });
    expect(session.agentState.requests[id]).toBeUndefined();
    expect(session.agentState.completedRequests[id]).toMatchObject({ decision: firstDecision });
    const writes = session.agentStateWriteCount - writesAtPublication;
    expect(writes, `AgentState writes, provider resumed in ${await providerResume} ms`).toBe(1);

    // Replay through a fresh handler backed by the same persisted state.
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Reload]' });
    const replay = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    await expect(replay(first)).resolves.toBeUndefined();
    await expect(replay(second)).resolves.toMatchObject(alreadyAnswered);
    const cliExecutor = createActionExecutor({
      sessionPermissionRespond: async ({ decision, requestId }) => replay(
        buildSessionPermissionRespondRpcParamsV1({ id: requestId ?? '', decision }),
      ),
    });
    const cli = normalizeActionExecuteResult(await cliExecutor.execute('session.permission.respond', {
      sessionId: session.sessionId, requestId: id, decision: second.decision,
    }, { surface: 'cli', authority: 'present_user', defaultSessionId: session.sessionId }));
    expect(cli).toMatchObject(alreadyAnswered);
    if (!cli.ok) expect(formatCliActionFailureText(undefined, cli, { actionId: 'session.permission.respond' })).toContain(alreadyAnswered.errorMessage);

    const anotherPerson = serverStampedPermissionContext(session.sessionId);
    await expect(replay(second, { ...anotherPerson, authorization: {
      ...anotherPerson.authorization, actor: { kind: 'accountUser', accountId: 'other-account', relationship: 'sharedApprover' },
    } })).resolves.toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId: id });
    await expect(replay({ ...second, turnId: 'different-turn' })).resolves
      .toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId: id });
  });

  it('binds a provided question answer turn to the published request while preserving ordinary turnless answers', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[QuestionTurn]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const input = { questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }, { id: 'release', label: 'Release' }] }] };
    const turnA = handler.handleToolCall('reused-question', 'AskUserQuestion', input, { turnId: 'turn-a' });
    await vi.waitFor(() => expect(session.agentState.requests['reused-question']).toMatchObject({ turnId: 'turn-a' }));
    await expect(rpc({ id: 'reused-question', turnId: 'turn-a', approved: true, answers: { branch: ['main'] } })).resolves.toBeUndefined();
    await expect(turnA).resolves.toMatchObject({ decision: 'approved', answers: { branch: ['main'] } });

    const turnB = handler.handleToolCall('reused-question', 'AskUserQuestion', input, { turnId: 'turn-b' });
    let turnBSettled = false;
    void turnB.then(() => { turnBSettled = true; }, () => { turnBSettled = true; });
    await vi.waitFor(() => expect(session.agentState.requests['reused-question']).toMatchObject({ turnId: 'turn-b' }));
    await expect(rpc({ id: 'reused-question', turnId: 'turn-a', approved: true, answers: { branch: ['main'] } }))
      .resolves.toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId: 'reused-question' });
    expect(turnBSettled).toBe(false);
    expect(session.agentState.requests['reused-question']).toMatchObject({ turnId: 'turn-b' });
    await expect(rpc({ id: 'reused-question', turnId: 'turn-b', approved: true, answers: { branch: ['release'] } })).resolves.toBeUndefined();
    await expect(turnB).resolves.toMatchObject({ decision: 'approved', answers: { branch: ['release'] } });

    const ordinary = handler.handleToolCall('ordinary-question', 'AskUserQuestion', input, { turnId: 'turn-c' });
    await vi.waitFor(() => expect(session.agentState.requests['ordinary-question']).toMatchObject({ turnId: 'turn-c' }));
    await expect(rpc({ id: 'ordinary-question', approved: true, answers: { branch: ['main'] } })).resolves.toBeUndefined();
    await expect(ordinary).resolves.toMatchObject({ decision: 'approved', answers: { branch: ['main'] } });
    await handler.reset();
  });

  it('does not write a turn-bound question answer over a replacement published during settlement', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[QuestionTurnWrite]' });
    const pending = handler.handleToolCall('inflight-question', 'AskUserQuestion', {
      questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }] }],
    }, { turnId: 'turn-a' });
    void pending.catch(() => undefined);
    await vi.waitFor(() => expect(session.agentState.requests['inflight-question']).toMatchObject({ turnId: 'turn-a' }));
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    let reached!: () => void;
    const writing = new Promise<void>((resolve) => { reached = resolve; });
    const update = session.updateAgentState.bind(session);
    session.updateAgentState = async (updater) => {
      reached();
      await paused;
      return update(updater);
    };
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const answering = rpc({ id: 'inflight-question', turnId: 'turn-a', approved: true, answers: { branch: ['main'] } });
    await writing;
    session.agentState.requests['inflight-question'] = { ...session.agentState.requests['inflight-question'], turnId: 'turn-b' };
    release();
    await expect(answering).resolves.toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId: 'inflight-question' });
    expect(session.agentState.requests['inflight-question']).toMatchObject({ turnId: 'turn-b' });
    expect(session.agentState.completedRequests['inflight-question']).toBeUndefined();
    session.updateAgentState = update;
    await handler.reset({ scope: 'foreground' });
  });

  it.each([
    {
      tool: 'AskUserQuestion',
      method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      originalInput: { questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }] }] },
      replacementInput: { questions: [{ id: 'branch', question: 'Which branch for the replacement?', options: [{ id: 'main', label: 'Main' }] }] },
      answer: { approved: true, answers: { branch: ['main'] } },
      result: { decision: 'approved', answers: { branch: ['main'] } },
    },
    {
      tool: 'Write',
      method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
      originalInput: { path: '/tmp/held-original', content: 'one' },
      replacementInput: { path: '/tmp/held-replacement', content: 'two' },
      answer: { approved: true, decision: 'approved' },
      result: { decision: 'approved' },
    },
  ] as const)('does not give a kept $tool answer without an occurrence to its replacement', async (scenario) => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Retained occurrence]' });
    handler.setPermissionMode('safe-yolo');
    const rpc = session.rpcHandlerManager.handlers.get(scenario.method)!;
    const id = 'reused-within-turn';
    const turnId = 'turn-a';
    const context = {
      turnId,
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1' as const,
        admittedPermissionCeiling: 'default' as const,
      },
    };
    const response = { id, turnId, ...scenario.answer };
    const frame: PendingNativeAnswerV1 = {
      localId: 'aa'.repeat(16),
      method: scenario.method,
      content: { t: 'plain', v: response },
      authorization: {
        kind: 'session.permission.respond',
        sessionId: session.sessionId,
        actor: { kind: 'accountUser', accountId: 'session-owner', relationship: 'owner' },
      },
    };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const first = handler.handleToolCall(id, scenario.tool, scenario.originalInput, context);
      void first.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests[id]).toMatchObject({ turnId, createdAt: 100 }));
      await expect(rpc(response)).resolves.toBeUndefined();
      await expect(first).resolves.toMatchObject(scenario.result);

      const replacement = handler.handleToolCall(id, scenario.tool, scenario.replacementInput, context);
      void replacement.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests[id]).toMatchObject({ turnId }));
      const receive = session.pendingNativeAnswerReceiver!;
      const unbound = await receive(frame, response);
      const stale = await receive(frame, { ...response, requestCreatedAt: 100 });
      expect({ unbound, stale }).toEqual({ unbound: 'permission_request_not_found', stale: 'permission_request_not_found' });

      const requestCreatedAt = session.agentState.requests[id].createdAt;
      expect(requestCreatedAt).not.toBe(100);
      await expect(receive(frame, { ...response, requestCreatedAt })).resolves.toBe('applied');
      await expect(replacement).resolves.toMatchObject(scenario.result);
    } finally {
      clock.mockRestore();
      await handler.reset({ scope: 'foreground' });
    }
  });

  it('recognizes the exact kept permission already applied by the direct path', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Retained permission]' });
    handler.setPermissionMode('safe-yolo');
    const id = 'direct-then-retained';
    const turnId = 'turn-a';
    const waiter = handler.handleToolCall(id, 'Write', { path: '/tmp/held-original', content: 'one' }, {
      turnId,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    });
    void waiter.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests[id]).toMatchObject({ turnId }));
      const requestCreatedAt = session.agentState.requests[id].createdAt;
      const response = { id, turnId, requestCreatedAt, approved: true, decision: 'approved' };
      const method = RPC_METHODS.SESSION_PERMISSION_RESPOND;
      const { authorization } = serverStampedPermissionContext(session.sessionId);
      const frame: PendingNativeAnswerV1 = { localId: 'aa'.repeat(16), method, content: { t: 'plain', v: response }, authorization };
      await expect(session.rpcHandlerManager.handlers.get(method)!(response)).resolves.toBeUndefined();
      await expect(waiter).resolves.toMatchObject({ decision: 'approved' });
      const receive = session.pendingNativeAnswerReceiver!;
      const writes = session.agentStateWriteCount;
      await expect(receive(frame, { ...response, requestCreatedAt: requestCreatedAt - 1 })).resolves.toBe('permission_request_not_found');
      await expect(receive(frame, { ...response, approved: false, decision: 'denied' })).resolves.toBe('permission_request_not_found');
      await expect(receive(frame, response)).resolves.toBe('applied');
      expect(session.agentStateWriteCount).toBe(writes);
    } finally {
      await handler.reset();
    }
  });

  it.each([
    { changed: false, stamped: false }, { changed: true, stamped: false },
    { changed: false, stamped: true }, { changed: true, stamped: true },
  ])('checks a kept answer days after restart (changed: $changed, stamped: $stamped)', async ({ changed, stamped }) => {
    const original = new FakeSession();
    const restarted = new FakeSession();
    const first = new ProviderEnforcedPermissionHandler(original as never, { logPrefix: '[Initial request]' });
    const id = 'rejoined-question';
    const turnId = 'restored-turn';
    const input = { questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }] }] };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    const originalWaiter = first.handleToolCall(id, 'AskUserQuestion', input, { turnId });
    void originalWaiter.catch(() => undefined);
    let restored: ProviderEnforcedPermissionHandler | undefined;
    let replacementAfterRestart: ProviderEnforcedPermissionHandler | undefined;
    try {
      await vi.waitFor(() => expect(original.agentState.requests[id]).toMatchObject({ turnId, createdAt: 100 }));
      if (changed) {
        const direct = original.rpcHandlerManager.handlers.get(RPC_METHODS.SESSION_USER_ACTION_ANSWER)!;
        await expect(direct({ id, turnId, approved: true, requestCreatedAt: 100, answers: { branch: ['main'] } }))
          .resolves.toBeUndefined();
        await originalWaiter;
      }
      restarted.agentState = structuredClone(original.agentState);
      const restartedAt = 3 * 24 * 60 * 60 * 1000;
      clock.mockReturnValue(restartedAt);
      restored = new ProviderEnforcedPermissionHandler(restarted as never, { logPrefix: '[Restored request]' });
      const reoffered = changed
        ? { questions: [{ ...input.questions[0]!, question: 'Which branch for the replacement?' }] }
        : input;
      const response = { id, turnId, ...(stamped ? { requestCreatedAt: 100 } : {}), approved: true, answers: { branch: ['main'] } };
      const frame: PendingNativeAnswerV1 = {
        localId: 'aa'.repeat(16), method: RPC_METHODS.SESSION_USER_ACTION_ANSWER, content: { t: 'plain', v: response },
        authorization: { kind: 'session.permission.respond', sessionId: restarted.sessionId,
          actor: { kind: 'accountUser', accountId: 'session-owner', relationship: 'owner' } },
      };
      if (!changed) {
        restarted.turns = [[turnId, 'in_progress']];
        await expect(restarted.pendingNativeAnswerReceiver!(frame, response)).resolves.toBe('waiting');
        expect(restarted.agentState.requests[id]).toMatchObject({ turnId, createdAt: 100 });
      }
      const waiter = restored.handleToolCall(id, 'AskUserQuestion', reoffered, { turnId });
      void waiter.catch(() => undefined);
      await vi.waitFor(() => expect(restarted.agentState.requests[id]).toMatchObject({
        turnId, createdAt: changed ? restartedAt : 100,
      }));
      if (changed) {
        const afterSecondRestart = new FakeSession();
        afterSecondRestart.agentState = structuredClone(restarted.agentState);
        clock.mockReturnValue(restartedAt + 72 * 60 * 60 * 1000);
        replacementAfterRestart = new ProviderEnforcedPermissionHandler(afterSecondRestart as never, { logPrefix: '[Restored replacement]' });
        const rejoined = replacementAfterRestart.handleToolCall(id, 'AskUserQuestion', reoffered, { turnId });
        void rejoined.catch(() => undefined);
        const receive = afterSecondRestart.pendingNativeAnswerReceiver!;
        await expect(receive(frame, response)).resolves.toBe('permission_request_not_found');
        expect(afterSecondRestart.agentState.requests[id]).toMatchObject({ turnId, createdAt: restartedAt });
        await expect(receive(frame, { ...response, requestCreatedAt: restartedAt })).resolves.toBe('applied');
        await expect(rejoined).resolves.toMatchObject({ answers: { branch: ['main'] } });
      } else {
        await expect(restarted.pendingNativeAnswerReceiver!(frame, response)).resolves.toBe('applied');
        await expect(waiter).resolves.toMatchObject({ answers: { branch: ['main'] } });
      }
    } finally {
      clock.mockRestore();
      await replacementAfterRestart?.reset();
      await restored?.reset();
      await first.reset();
    }
  });

  it('settles concurrent direct and retained replies to the same question once', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Concurrent retained answer]' });
    const id = 'concurrent-question';
    const turnId = 'answer-turn';
    const input = { questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }] }] };
    const store = session.getAgentStateRequestStore()!;
    const started = createDeferred<void>();
    const providerAck = createDeferred<void>();
    const apply = vi.fn(async () => {
      started.resolve();
      await providerAck.promise;
      return true;
    });
    store.registerResponseTargetHandler('session_question_answer', apply, { application: 'beforeCompletion' });
    await store.publishRequestAndWait({
      requestId: id, turnId, createdAt: 100, toolName: 'AskUserQuestion', toolInput: input,
      kind: 'user_action', questionV1: { mode: 'continue', assumption: 'Main', lasting: true, type: 'decision' },
      responseTarget: { kind: 'session_question_answer', sessionId: session.sessionId, sourceTurnId: turnId },
    });
    const response = { id, turnId, requestCreatedAt: 100, approved: true, answers: { branch: ['main'] } };
    const frame: PendingNativeAnswerV1 = {
      localId: 'bb'.repeat(16),
      method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      content: { t: 'plain', v: response },
      authorization: {
        kind: 'session.permission.respond',
        sessionId: session.sessionId,
        actor: { kind: 'accountUser', accountId: 'account-owner', relationship: 'owner' },
      },
    };
    try {
      const direct = session.rpcHandlerManager.handlers.get(frame.method)!(response, serverStampedPermissionContext(session.sessionId));
      await Promise.race([started.promise, Promise.resolve(direct).then(() => { throw new Error('Direct answer did not reach provider'); })]);
      const kept = session.pendingNativeAnswerReceiver!(frame, response);
      providerAck.resolve();
      await expect(direct).resolves.toBeUndefined();
      await expect(kept).resolves.toBe('applied');
      const other = { ...frame, authorization: { ...frame.authorization,
        actor: { ...frame.authorization.actor, accountId: 'another-person' } } };
      await expect(session.pendingNativeAnswerReceiver!(other, response)).resolves.toBe('permission_request_not_found');
      await expect(session.pendingNativeAnswerReceiver!(frame, { ...response, answers: { branch: [] } }))
        .resolves.toBe('permission_request_not_found');
      expect(apply).toHaveBeenCalledTimes(1);
      expect(session.agentState.requests[id]).toBeUndefined();
    } finally {
      providerAck.resolve();
      await handler.reset();
    }
  });

  it('refuses a stale answer when the provider republishes the same question id in the same turn', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Question occurrence]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
    const input = { questions: [{ id: 'branch', question: 'Which branch?', options: [{ id: 'main', label: 'Main' }, { id: 'release', label: 'Release' }] }] };
    const requestId = 'reused-within-turn';
    const turnId = 'turn-a';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const first = handler.handleToolCall(requestId, 'AskUserQuestion', input, { turnId });
      await vi.waitFor(() => expect(session.agentState.requests[requestId]).toMatchObject({ turnId, createdAt: 100 }));
      const firstCreatedAt = session.agentState.requests[requestId].createdAt;
      await expect(rpc({ id: requestId, turnId, approved: true, answers: { branch: ['main'] } })).resolves.toBeUndefined();
      await expect(first).resolves.toMatchObject({ decision: 'approved', answers: { branch: ['main'] } });

      clock.mockReturnValue(200);
      const replacement = handler.handleToolCall(requestId, 'AskUserQuestion', input, { turnId });
      void replacement.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests[requestId]).toMatchObject({ turnId, createdAt: 200 }));
      const replacementCreatedAt = session.agentState.requests[requestId].createdAt;
      expect(await rpc({ id: requestId, turnId, requestCreatedAt: firstCreatedAt, approved: true, answers: { branch: ['main'] } }))
        .toEqual({ ok: false, errorCode: 'permission_request_not_found', requestId });
      expect(session.agentState.requests[requestId]).toMatchObject({ turnId, createdAt: replacementCreatedAt });
      expect(await rpc({ id: requestId, turnId, requestCreatedAt: replacementCreatedAt, approved: true, answers: { branch: ['release'] } }))
        .toBeUndefined();
      await expect(replacement).resolves.toMatchObject({ decision: 'approved', answers: { branch: ['release'] } });
    } finally {
      clock.mockRestore();
      await handler.reset({ scope: 'foreground' });
    }
  });

  it('does not let a delayed answer from turn A settle a reused request id in turn B', async () => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as any, { logPrefix: '[Test]' });
    handler.setPermissionMode('safe-yolo');
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond');
    const causalContext = (turnId: string) => ({
      turnId,
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1' as const,
        admittedPermissionCeiling: 'default' as const,
      },
    });

    const turnA = handler.handleToolCall(
      'reused-request',
      'Write',
      { path: '/tmp/a', content: 'a' },
      causalContext('turn-a'),
    );
    await expect(rpc!({
      id: 'reused-request',
      turnId: 'turn-a',
      approved: false,
      decision: 'denied',
    })).resolves.toBeUndefined();
    await expect(turnA).resolves.toEqual(expect.objectContaining({ decision: 'denied' }));
    await expect(rpc!({
      id: 'reused-request',
      turnId: 'turn-a',
      approved: false,
      decision: 'denied',
    })).resolves.toBeUndefined();

    const turnB = handler.handleToolCall(
      'reused-request',
      'Write',
      { path: '/tmp/b', content: 'b' },
      causalContext('turn-b'),
    );
    await expect(rpc!({
      id: 'reused-request',
      turnId: 'turn-a',
      approved: true,
      decision: 'approved',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      requestId: 'reused-request',
    });
    expect(session.agentState.requests['reused-request']).toEqual(expect.objectContaining({ turnId: 'turn-b' }));

    await expect(rpc!({
      id: 'reused-request',
      turnId: 'turn-b',
      approved: true,
      decision: 'approved',
    })).resolves.toBeUndefined();
    await expect(turnB).resolves.toEqual(expect.objectContaining({ decision: 'approved' }));
  });

  it('keeps a claimed present-user answer nonauthorizing after handler reset', async () => {
    const session = new FakeSession();
    const original = new ProviderEnforcedPermissionHandler(session as any, { logPrefix: '[Original]' });
    original.setPermissionMode('safe-yolo');

    const originalWaiter = original.handleToolCall(
      'generation-transition-request',
      'Write',
      { path: '/tmp/x', content: 'hi' },
    );
    const originalOutcome = originalWaiter.then(
      () => ({ status: 'resolved' as const }),
      (error: unknown) => ({ status: 'rejected' as const, error }),
    );
    await Promise.resolve();
    const claimedPresentUserAnswer = {
      version: 1,
      origin: 'presentUser',
      actor: {
        kind: 'accountUser',
        accountId: 'account-owner',
        relationship: 'owner',
      },
      decision: 'approved',
      scope: 'request',
    } satisfies PermissionResponseClaim;
    session.agentState.requests['generation-transition-request'].permissionResponseClaimV1 = claimedPresentUserAnswer;

    // Reset is a lifecycle cancellation boundary. Its Agent-state terminal
    // cancellation, not the in-flight answer claim, survives replacement.
    await original.reset();
    const replacement = new ProviderEnforcedPermissionHandler(session as any, { logPrefix: '[Replacement]' });
    replacement.setPermissionMode('safe-yolo');
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond');
    expect(rpc).toBeDefined();

    await expect(rpc!({
      id: 'generation-transition-request',
      approved: false,
      decision: 'denied',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      requestId: 'generation-transition-request',
    });
    expect(session.agentState.requests['generation-transition-request']).toBeUndefined();
    expect(session.agentState.completedRequests['generation-transition-request']).toEqual(expect.objectContaining({
      status: 'canceled',
      decision: 'abort',
      reason: 'Session reset',
    }));

    await expect(rpc!({
      id: 'generation-transition-request',
      approved: true,
      decision: 'approved',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      requestId: 'generation-transition-request',
    });
    expect(session.agentState.completedRequests['generation-transition-request']).toEqual(expect.objectContaining({
      status: 'canceled',
      decision: 'abort',
    }));

    const settledOriginal = await originalOutcome;
    expect(settledOriginal.status).toBe('rejected');
    expect(settledOriginal.status === 'rejected' ? settledOriginal.error : null).toEqual(
      expect.objectContaining({ message: 'Session reset' }),
    );
    await original.reset();
    await replacement.reset();
  });

});

const nativeChoicesFixture = {
  requirementId: 'native-requirement', source: 'native-test',
  origin: { sessionId: 'native-parent', subagentId: 'child' },
  choices: [
    { id: 'opaque-once', label: 'Run this operation', decision: 'approved', scope: 'once', allowsFeedback: true, response: { approved: true, decision: 'approved' } },
    { id: 'opaque-session', label: 'Allow this Session', decision: 'approved_for_session', scope: 'session', response: { approved: true, decision: 'approved_for_session' } },
    { id: 'opaque-save', label: 'Save local rule', decision: 'approved', scope: 'localPersistent', response: { approved: true, decision: 'approved' } },
    { id: 'opaque-stop', label: 'Stop native work', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } },
  ],
} as const satisfies NativePermissionChoicesV1;

class NativeChoicesHandler extends ProviderEnforcedPermissionHandler {
  requestNative(acknowledgeDecisionApplication?: (result: PermissionResult) => Promise<void>, nativeChoices: NativePermissionChoicesV1 = nativeChoicesFixture) {
    return this.handleToolCall('native-pending', 'NativeTool', {}, {
      nativeChoices, acknowledgeDecisionApplication,
    });
  }
}

/** Home stamps a key's call with its owner's Account and the authority of automation. */
function keyContext(sessionId: string) {
  return { ...serverStampedPermissionContext(sessionId), callerAuthority: 'account_automation' as const,
    callerInputAuthorization: { v: 1 as const, token: 'verified-bound-token', binding: {
      accountId: 'account-owner', principalId: 'principal', credentialId: 'credential',
      grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true, targets: { sessions: [sessionId], machines: [] } },
      serverIdentityId: 'home', machineId: 'machine', custodianAccountId: 'account-owner', installationId: 'installation',
      actionId: 'session.permission.respond', requestId: 'answer-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'session' as const, sessionId },
    } } } satisfies RpcHandlerContext;
}

function workflowContext(sessionId: string): RpcHandlerContext {
  return {
    ...serverStampedPermissionContext(sessionId),
    localActionContext: {
      surface: 'agent',
      authority: 'account_automation',
      actionCaller: {
        kind: 'workflowRun',
        runId: 'run-one',
        workflowId: 'answer-worker',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    },
  };
}

function sharedApproverContext(sessionId: string) {
  return { signal: new AbortController().signal, authorization: {
    kind: 'session.permission.respond', sessionId,
    actor: { kind: 'accountUser', accountId: 'shared-user', relationship: 'sharedApprover' },
  } };
}

describe('native offered permission ingress', () => {
  describe('a plain abort', () => {
    const allow = { id: 'allow', label: 'Allow', decision: 'approved', scope: 'once', response: { approved: true } } as const;
    const deny = { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } } as const;
    const ask = async (choices: NativePermissionChoicesV1['choices']) => {
      const session = new FakeSession();
      const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Plain abort]' });
      const pending = handler.requestNative(undefined, { requirementId: 'plain-abort', source: 'agent', choices });
      void pending.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      return { session, handler, pending, abort: () => session.rpcHandlerManager.handlers.get('session.permission.respond')!(
        buildSessionPermissionRespondRpcParamsV1({ id: 'native-pending', decision: 'abort' })) };
    };

    it('presses the Stop the question offers, whatever its scope', async () => {
      const { handler, pending, abort } = await ask([allow, deny,
        { id: 'stop', label: 'Stop', decision: 'abort', scope: 'session', response: { approved: false, decision: 'abort', mode: 'read-only' } }]);
      try {
        await expect(abort()).resolves.toBeUndefined();
        await expect(pending).resolves.toMatchObject({ decision: 'abort', nativeChoice: { choiceId: 'stop' } });
      } finally { await handler.reset(); }
    });

    it('is refused with the reason and the way to stop when the question offers no Stop', async () => {
      const { session, handler, abort } = await ask([allow, deny]);
      try {
        await expect(abort()).resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid',
          errorMessage: expect.stringContaining('session.turn.cancel'), failureCause: { errorCode: 'stop_not_offered' } });
        expect(session.agentState.requests['native-pending']).toBeDefined();
      } finally { await handler.reset(); }
    });
  });

  describe('Machine permission ceiling on a mode-changing choice', () => {
    // Claude's ExitPlanMode offer: each plan approval switches Claude's live mode.
    const planChoices = {
      requirementId: 'plan-requirement', source: 'claude',
      choices: [
        ...(['default', 'acceptEdits', 'bypassPermissions'] as const).map(mode => ({
          id: `approve:${mode}`, label: `Approve plan (${mode})`, decision: 'approved' as const, scope: 'session' as const,
          response: { approved: true, decision: 'approved' as const, mode,
            updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] },
        })),
        { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
      ],
    } as const satisfies NativePermissionChoicesV1;
    const originalPolicy = configuration.organizationPolicy;
    afterEach(() => { Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy }); });

    async function startPlanApproval(ceiling: string | null) {
      if (ceiling) {
        Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
          schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: ceiling },
        })) });
      }
      const session = new FakeSession();
      const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Plan ceiling]' });
      const pending = handler.requestNative(undefined, planChoices);
      void pending.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      const answer = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      const choose = (choiceId: string) => answer(buildSessionPermissionRespondRpcParamsV1({ id: 'native-pending',
        nativeChoice: { requirementId: planChoices.requirementId, choiceId } }));
      return { session, handler, pending, choose };
    }

    it('refuses the owner a plan approval that switches above the ceiling and keeps the request pending', async () => {
      const { session, handler, pending, choose } = await startPlanApproval('default');
      try {
        expect(session.agentState.requests['native-pending']?.nativeChoiceAvailability).toEqual([
          { choiceId: 'approve:default', allowed: true },
          { choiceId: 'approve:acceptEdits', allowed: false, reason: 'permission_exceeds_ceiling' },
          { choiceId: 'approve:bypassPermissions', allowed: false, reason: 'permission_exceeds_ceiling' },
          { choiceId: 'deny', allowed: true },
        ]);
        const facts = { sessionId: 'session', active: true, agentState: AgentStateSchema.parse(session.agentState),
          actionConfirmations: null, presentationCompletedRequests: null, projected: null };
        expect(listPendingPermissionRequests({ ...facts, permissionRelationship: 'owner' }, [])[0]?.nativeChoiceAvailability)
          .toEqual(session.agentState.requests['native-pending']?.nativeChoiceAvailability);
        expect(listPendingPermissionRequests({ ...facts, permissionRelationship: 'sharedApprover' }, [])[0]?.nativeChoiceAvailability)
          .toContainEqual({ choiceId: 'approve:default', allowed: false, reason: 'owner_required' });
        for (const choiceId of ['approve:bypassPermissions', 'approve:acceptEdits']) {
          await expect(choose(choiceId)).resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid',
            requestId: 'native-pending', failureCause: { errorCode: 'permission_exceeds_ceiling' } });
          expect(session.agentState.requests['native-pending']).toBeDefined();
        }
        await expect(choose('approve:default')).resolves.toBeUndefined();
        await expect(pending).resolves.toMatchObject({ decision: 'approved',
          nativeChoice: { requirementId: planChoices.requirementId, choiceId: 'approve:default' } });
      } finally { await handler.reset(); }
    });

    it('withholds the grouped Claude edit choice and refuses it at admission above the Machine ceiling', async () => {
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'default' },
      })) });
      const session = new FakeSession();
      const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Edit ceiling]' });
      const choices = buildClaudePermissionChoices({ requestId: 'edit-requirement', toolName: 'Write', toolInput: { file_path: 'draft.txt' } });
      const pending = handler.requestNative(undefined, choices);
      void pending.catch(() => undefined);
      try {
        await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
        const answer = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
        const choose = (choiceId: string) => answer(buildSessionPermissionRespondRpcParamsV1({ id: 'native-pending',
          nativeChoice: { requirementId: choices.requirementId, choiceId } }));
        const offered = session.agentState.requests['native-pending']?.nativeChoiceAvailability;
        const denied = await choose('allow_all_edits');
        expect.soft(offered).toContainEqual({ choiceId: 'allow_all_edits', allowed: false, reason: 'permission_exceeds_ceiling' });
        expect(denied).toMatchObject({ ok: false, errorCode: 'permission_response_invalid',
          failureCause: { errorCode: 'permission_exceeds_ceiling' } });
        expect(session.agentState.requests['native-pending']).toBeDefined();
        await expect(choose('allow')).resolves.toBeUndefined();
        await expect(pending).resolves.toMatchObject({ decision: 'approved', nativeChoice: { choiceId: 'allow' } });
      } finally { await handler.reset(); }
    });

    it('keeps every plan approval available without a ceiling', async () => {
      const { session, handler, pending, choose } = await startPlanApproval(null);
      try {
        expect(session.agentState.requests['native-pending']?.nativeChoiceAvailability)
          .toEqual(planChoices.choices.map(choice => ({ choiceId: choice.id, allowed: true })));
        await expect(choose('approve:bypassPermissions')).resolves.toBeUndefined();
        await expect(pending).resolves.toMatchObject({ decision: 'approved',
          nativeChoice: { choiceId: 'approve:bypassPermissions' } });
      } finally { await handler.reset(); }
    });
  });

  it("lets another person approve Claude's plan with a plain yes, but not choose its next mode", async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Shared plan]' });
    const pending = handler.requestNative(undefined,
      buildClaudePermissionChoices({ requestId: 'plan', toolName: 'ExitPlanMode', toolInput: {} }));
    void pending.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      const answer = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      const context = sharedApproverContext(session.sessionId);
      await expect(answer(buildSessionPermissionRespondRpcParamsV1({ id: 'native-pending',
        nativeChoice: { requirementId: 'plan', choiceId: 'approve:default' } }), context)).resolves.toMatchObject({ ok: false });
      await expect(answer({ id: 'native-pending', approved: true, decision: 'approved' }, context)).resolves.toBeUndefined();
      await expect(pending).resolves.toMatchObject({ decision: 'approved', nativeChoice: { choiceId: 'allow' } });
    } finally { await handler.reset(); }
  });

  it('settles Allow once after the Session RPC routes are registered again', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native rebound]' });
    const pending = handler.requestNative();
    void pending.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      registerSessionPermissionRpcHandlers({
        rpcHandlerManager: session.rpcHandlerManager,
        actionExecutor: createActionExecutor({} as ActionExecutorDeps),
      });
      const choice = { requirementId: 'native-requirement', choiceId: 'opaque-once' };
      const answer = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      await expect(answer(buildSessionPermissionRespondRpcParamsV1({ id: 'native-pending', nativeChoice: choice })))
        .resolves.toBeUndefined();
      await expect(pending).resolves.toMatchObject({ decision: 'approved', nativeChoice: choice });
    } finally { await handler.reset(); }
  });

  it.each([
    { name: 'bash persistent', sessionId: 'cmwcukh1p008omcjqre7ahinv',
      requestId: 'call_01a1cd4c44ec7686b40259ad68a30416', approvalId: '01a1cd4c-483f-70f3-bc29-714e650316a2',
      turnId: 'native-turn-8381f964-b71e-4e72-9064-b7ebd2e04fee-1', tool: 'bash', mode: 'default',
      choiceId: 'allow_local_prefix', decision: 'approved_execpolicy_amendment', scope: 'localPersistent' },
    { name: 'Happier MCP Session', sessionId: 'cmwcupz7u00dvmcjqkn0r7wir',
      requestId: 'call_01a1cd4f877f765db523ac357e6446d8', approvalId: '01a1cd4f-8a1e-7fc0-8c39-c1dff893e381',
      turnId: 'native-turn-bdf1eb38-c2fc-4220-8d4a-e49bb19bf7de-1', tool: 'mcp__happier__action_spec_get', mode: 'safe-yolo',
      choiceId: 'allow_session', decision: 'approved_for_session', scope: 'session' },
  ] as const)('answers the R1112A $name Action without a turn override and rejoins its exact retry', async (sample) => {
    const session = new FakeSession();
    session.sessionId = sample.sessionId;
    session.rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(session.sessionId);
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[R1112A]' });
    handler.setPermissionMode(sample.mode);
    // QA exposes the native requirement object as an opaque JSON string at
    // the Action boundary. Keep it opaque through the real ingress owners.
    const nativeChoice = { requirementId: JSON.stringify({ approvalId: sample.approvalId, sourceIndex: 0 }),
      choiceId: sample.choiceId };
    const pending = handler.handleToolCall(sample.requestId, sample.tool, {}, {
      turnId: sample.turnId,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      nativeChoices: { requirementId: nativeChoice.requirementId, source: 'muse', choices: [{
        id: sample.choiceId, label: sample.name, decision: sample.decision, scope: sample.scope,
        response: { approved: true, decision: sample.decision },
      }] },
    });
    void pending.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests[sample.requestId]).toMatchObject({ turnId: sample.turnId }));
      const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      const settings = ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.permission.respond': ['agent'] } });
      // Replace the authenticated Session network boundary only. Admission,
      // Action dispatch, RPC codec, pending/claim owners and policy stay real.
      const deps = {
        readActionsSettings: () => settings,
        sessionPermissionRespond: async ({ requestId, turnId, nativeChoice: choice }) => {
          const result = await rpc(buildSessionPermissionRespondRpcParamsV1({ id: requestId ?? '',
            ...(turnId == null ? {} : { turnId }), ...(choice ? { nativeChoice: choice } : {}),
          }));
          return result ?? { ok: true };
        },
      } satisfies Pick<ActionExecutorDeps, 'readActionsSettings' | 'sessionPermissionRespond'>;
      const executor = createActionExecutor(deps as ActionExecutorDeps);
      const answer = (overrides = {}) => executor.execute('session.permission.respond', {
        sessionId: sample.sessionId, requestId: sample.requestId, nativeChoice, ...overrides,
      }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
        defaultSessionId: sample.sessionId });
      await expect(answer({ turnId: 'another-turn' })).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      await expect(answer({ nativeChoice: { ...nativeChoice,
        requirementId: JSON.stringify({ approvalId: sample.approvalId, sourceIndex: 1 }) } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      expect(session.agentState.requests[sample.requestId]).toBeDefined();
      await expect(answer()).resolves.toMatchObject({ ok: true });
      await expect(pending).resolves.toMatchObject({ decision: sample.decision, nativeChoice });
      expect(session.agentState.requests[sample.requestId]).toBeUndefined();
      expect(session.agentState.completedRequests[sample.requestId]).toMatchObject({ turnId: sample.turnId,
        decision: sample.decision, nativeChoice });
      await expect(answer()).resolves.toMatchObject({ ok: true });
      expect(session.permissionResponseClaimWriteCount).toBe(1);
    } finally { await handler.reset(); }
  });

  it('keeps the native offer pending when another request grants the same tool for the Session', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native allowlist]' });
    const native = handler.requestNative();
    void native.catch(() => undefined);
    const legacy = handler.handleToolCall('legacy-grant', 'NativeTool', {});
    void legacy.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['legacy-grant']).toBeDefined());
      const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      await expect(rpc({ id: 'legacy-grant', approved: true, decision: 'approved_for_session', allowedTools: ['NativeTool'] }))
        .resolves.toBeUndefined();
      await expect(legacy).resolves.toMatchObject({ decision: 'approved_for_session' });
      await new Promise(resolve => setImmediate(resolve));
      expect(session.agentState.requests['native-pending']).toMatchObject({ nativeChoices: nativeChoicesFixture });
      expect(session.agentState.completedRequests['native-pending']).toBeUndefined();
      await expect(rpc({ id: 'native-pending', nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-once' } }))
        .resolves.toBeUndefined();
      await expect(native).resolves.toMatchObject({ nativeChoice: { choiceId: 'opaque-once' } });
    } finally { await handler.reset(); }
  });
  it.each([
    { answer: { approved: true }, choiceId: 'opaque-once' },
    { answer: { approved: true, decision: 'approved_for_session' }, choiceId: 'opaque-session' },
    { answer: { approved: false, decision: 'denied' }, choiceId: 'opaque-stop' },
    { answer: { approved: false, decision: 'abort' }, choiceId: 'opaque-stop' },
  ] as const)('answers a native offer with the plain Action decision $answer through its one matching offered choice', async ({ answer, choiceId }) => {
    // `session.permission.respond` advertises Allow/Deny to CLI, Agent, MCP and voice callers.
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native plain]' });
    const native = handler.requestNative();
    void native.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'native-pending', ...answer }))
        .resolves.toBeUndefined();
      await expect(native).resolves.toMatchObject({ nativeChoice: { requirementId: 'native-requirement', choiceId } });
      expect(Object.keys(session.agentState.completedRequests)).toEqual(['native-pending']);
    } finally { await handler.reset(); }
  });

  it('refuses a plain Action decision that matches more than one offered native choice', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native plain]' });
    const native = handler.requestNative(undefined, { ...nativeChoicesFixture, choices: [...nativeChoicesFixture.choices,
      { id: 'opaque-once-2', label: 'Run with sandbox', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } }] });
    void native.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'native-pending', approved: true }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      expect(Object.keys(session.agentState.completedRequests)).toEqual([]);
    } finally { await handler.reset(); }
  });

  it.each(['permission', 'session.permission.respond'])('requires a current offered answer on %s and keeps refusals pending', async (route) => {
    const session = new FakeSession();
    session.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1, nativeChoices: nativeChoicesFixture };
    new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    const rpc = session.rpcHandlerManager.handlers.get(route)!;
    for (const nativeChoice of [undefined,
      { requirementId: 'old-requirement', choiceId: 'opaque-once' },
      { requirementId: 'native-requirement', choiceId: 'unoffered' }]) {
      // A plain grant that native choices cannot carry (a tool rule) is unoffered.
      await expect(rpc({ id: 'pending', ...(nativeChoice ? { nativeChoice } : { approved: true, allowedTools: ['NativeTool'] }) }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      expect(session.agentState.requests.pending).toBeDefined();
      expect(session.agentState.completedRequests.pending).toBeUndefined();
    }
  });

  it('does not downgrade malformed native metadata to legacy approval', async () => {
    const session = new FakeSession();
    session.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1,
      nativeChoices: { requirementId: 'broken' } };
    new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    await expect(session.rpcHandlerManager.handlers.get('permission')!({ id: 'pending', approved: true }))
      .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
    expect(session.agentState.requests.pending).toBeDefined();
  });

  it('uses the stored offered outcome for an opaque native answer', async () => {
    const session = new FakeSession();
    session.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1, nativeChoices: nativeChoicesFixture };
    new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    await expect(session.rpcHandlerManager.handlers.get('permission')!({ id: 'pending',
      nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-stop' },
      approved: true, decision: 'approved_for_session', mode: 'bypassPermissions', allowedTools: ['NativeTool'] })).resolves.toBeUndefined();
    expect(session.agentState.completedRequests.pending).toMatchObject({ status: 'denied', decision: 'abort' });
  });

  it.each(['opaque-once', 'opaque-session', 'opaque-save'])('enforces owner-only durable native scope for %s', async (choiceId) => {
    const session = new FakeSession();
    session.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1, nativeChoices: nativeChoicesFixture };
    new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    const result = await session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'pending',
      nativeChoice: { requirementId: 'native-requirement', choiceId } }, sharedApproverContext(session.sessionId));
    if (choiceId === 'opaque-save') {
      expect(result).toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      expect(session.agentState.requests.pending).toBeDefined();
    } else {
      expect(result).toBeUndefined();
      expect(session.agentState.requests.pending).toBeUndefined();
    }
  });

  it.each([
    { mode: 'acceptEdits' },
    { allowedTools: ['NativeTool'] },
    { updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }] },
    { execPolicyAmendment: { command: ['echo', 'hi'] } },
  ] as const)('requires the owner for a durable offered payload even at once scope: %j', async response => {
    const session = new FakeSession();
    const choices = { ...nativeChoicesFixture, choices: [{ id: 'durable', label: 'Grant',
      scope: 'once', decision: 'approved', response: { approved: true, decision: 'approved', ...response } }] };
    session.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1, nativeChoices: choices };
    new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    const result = await session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'pending',
      nativeChoice: { requirementId: 'native-requirement', choiceId: 'durable' } }, sharedApproverContext(session.sessionId));
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
    expect(session.agentState.requests.pending).toBeDefined();
    const ownerSession = new FakeSession();
    ownerSession.agentState.requests.pending = { tool: 'NativeTool', arguments: {}, createdAt: 1, nativeChoices: choices };
    new NativeChoicesHandler(ownerSession as never, { logPrefix: '[NativeOwner]' });
    await expect(ownerSession.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'pending',
      nativeChoice: { requirementId: 'native-requirement', choiceId: 'durable' } })).resolves.toBeUndefined();
    expect(ownerSession.agentState.completedRequests.pending).toMatchObject({ decision: 'approved' });
  });

  it.each([
    { nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-save' } },
    { approved: true, decision: 'approved', mode: 'acceptEdits' },
    { approved: true, decision: 'approved', allowedTools: ['Write'] },
    { approved: true, decision: 'approved', updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Write' }] }] },
  ] as const)('refuses from the owner’s own key an answer that lasts: %j', async answer => {
    const native = 'nativeChoice' in answer;
    const open = () => {
      const session = new FakeSession();
      session.agentState.requests.pending = { tool: native ? 'NativeTool' : 'Write', arguments: {}, createdAt: 1,
        ...(native ? { nativeChoices: nativeChoicesFixture } : {}) };
      new NativeChoicesHandler(session as never, { logPrefix: '[Key]' });
      return { session, rpc: session.rpcHandlerManager.handlers.get('session.permission.respond')! };
    };
    const { session, rpc } = open();
    const key = keyContext(session.sessionId);
    await expect(rpc({ id: 'pending', ...answer }, key)).resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
    expect(session.agentState.requests.pending).toBeDefined();
    expect(session.agentState.completedRequests.pending).toBeUndefined();
    // The same key may allow this once, and the person may give the lasting answer.
    await expect(rpc({ id: 'pending', ...(native ? { nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-once' } }
      : { approved: true, decision: 'approved' }) }, key)).resolves.toBeUndefined();
    await expect(open().rpc({ id: 'pending', ...answer })).resolves.toBeUndefined();
  });

  it.each([
    ['key', keyContext('session-test')],
    ['Workflow', workflowContext('session-test')],
    ['Agent', { ...serverStampedPermissionContext('session-test'), callerAuthority: 'account_automation' as const,
      sessionActionOrigin: { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'manager', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'manager-turn', callerPermissionMode: 'default' as const, requestId: 'manager-action' } }],
  ])('leaves the question of a Happier Action to the person when a %s answers it', async (_caller, context) => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Key]' });
    const store = session.getAgentStateRequestStore()!;
    const adapter = createSessionActionConfirmationAdapter({ sessionId: session.sessionId, store,
      sessionSignal: new AbortController().signal, getAuthenticatedAccountId: async () => 'account-owner' });
    const pending = adapter.confirm({
      actionId: 'session.activity.get', input: { sessionId: session.sessionId },
      preview: { sessionId: session.sessionId }, sessionId: session.sessionId,
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: session.sessionId,
        sessionInputSource: { sourceSessionId: session.sessionId, sourceTurnId: 'turn-action', via: 'action' } },
    }, { turnId: 'turn-action', lifetimeSignal: new AbortController().signal, isCurrent: () => true });
    try {
      await vi.waitFor(() => expect(store.listOutstandingRequests()).toHaveLength(1));
      const id = store.listOutstandingRequests()[0]!.requestId;
      const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      const answer = { id, turnId: 'turn-action', approved: true, decision: 'approved' };
      for (const given of [answer, { ...answer, approved: false, decision: 'denied' }]) {
        await expect(rpc(given, context)).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
      }
      expect(session.agentState.requests[id]).toBeDefined();
      expect(session.agentState.completedRequests[id]).toBeUndefined();
      await expect(rpc(answer)).resolves.toBeUndefined();
      await expect(pending).resolves.toMatchObject({ decision: 'approve' });
    } finally {
      await adapter.dispose();
      await handler.reset();
    }
  });

  it('still takes a Workflow’s answer to an ordinary tool question', async () => {
    const session = new FakeSession();
    session.agentState.requests.pending = { tool: 'Write', arguments: {}, createdAt: 1 };
    new NativeChoicesHandler(session as never, { logPrefix: '[Workflow]' });
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    await expect(rpc({ id: 'pending', approved: true, decision: 'approved' }, workflowContext(session.sessionId))).resolves.toBeUndefined();
    expect(session.agentState.completedRequests.pending).toMatchObject({ status: 'approved',
      permissionDecisionActorV1: { kind: 'automation', workflowRunId: 'run-one' } });
  });

  it('publishes a replacement native offer on the existing pending request', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[NativeReplacement]' });
    const original = handler.requestNative();
    void original.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']?.nativeChoices?.requirementId).toBe('native-requirement'));
      const replacement = handler.requestNative(undefined, { ...nativeChoicesFixture, requirementId: 'new-offer' });
      void replacement.catch(() => undefined);
      await vi.waitFor(() => expect(session.agentState.requests['native-pending']?.nativeChoices?.requirementId).toBe('new-offer'));
      const rpc = session.rpcHandlerManager.handlers.get('permission')!;
      await expect(rpc({ id: 'native-pending', nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-once' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      await expect(rpc({ id: 'native-pending', nativeChoice: { requirementId: 'new-offer', choiceId: 'opaque-once' } }))
        .resolves.toBeUndefined();
      await expect(replacement).resolves.toMatchObject({ nativeChoice: { requirementId: 'new-offer' } });
    } finally { await handler.reset(); }
  });

  it('uses the replaced requirement after reconstruction and refuses feedback unless offered', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    let applications = 0;
    const pending = handler.requestNative(async () => { applications += 1; });
    await vi.waitFor(() => expect(session.agentState.requests['native-pending']).toBeDefined());
    session.agentState.requests['native-pending'] = { ...session.agentState.requests['native-pending'],
      nativeChoices: { ...nativeChoicesFixture, requirementId: 'replacement' } };
    const rpc = session.rpcHandlerManager.handlers.get('permission')!;
    for (const nativeChoice of [
      { requirementId: 'native-requirement', choiceId: 'opaque-once' },
      { requirementId: 'replacement', choiceId: 'opaque-session', feedback: 'unoffered feedback' },
    ]) {
      await expect(rpc({ id: 'native-pending', nativeChoice })).resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
    }
    expect(applications).toBe(0);
    expect(session.agentState.requests['native-pending']).toBeDefined();
    await expect(rpc({ id: 'native-pending', nativeChoice: { requirementId: 'replacement', choiceId: 'opaque-once' } }))
      .resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ nativeChoice: { requirementId: 'replacement' } });
    expect(applications).toBe(1);
    await handler.reset();
  });

  it('preserves the choice through publication and awaits native application, leaving native rejection pending', async () => {
    const session = new FakeSession();
    const handler = new NativeChoicesHandler(session as never, { logPrefix: '[Native]' });
    handler.setPermissionMode('yolo');
    let release!: () => void;
    let rejectApplication = true;
    const applied: PermissionResult[] = [];
    const pending = handler.requestNative(async result => {
      applied.push(result);
      if (rejectApplication) throw new Error('native refused');
      await new Promise<void>(resolve => { release = resolve; });
    });
    await vi.waitFor(() => expect(session.agentState.requests['native-pending']?.nativeChoices).toEqual(nativeChoicesFixture));
    const answer = { id: 'native-pending',
      nativeChoice: { requirementId: 'native-requirement', choiceId: 'opaque-once', feedback: 'apply this operation' } };
    const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
    await expect(rpc(answer)).rejects.toThrow('native refused');
    expect(session.agentState.requests['native-pending']).toBeDefined();
    rejectApplication = false;
    let returned = false;
    const response = Promise.resolve(rpc(answer)).then(result => { returned = true; return result; });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(returned).toBe(false);
    expect(session.agentState.completedRequests['native-pending']).toBeUndefined();
    release();
    await expect(response).resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ decision: 'approved', nativeChoice: answer.nativeChoice });
    expect(applied).toHaveLength(2);
    await handler.reset();
  });
});

describe('native offer grants: stored masked, delivered raw from the waiting Agent', () => {
  const SECRET = 'pg-secret-9f2';
  const command = ['psql', `postgresql://app:${SECRET}@db/app`];
  const toolInput = { command: command.join(' ') };
  // Offer shapes as each Agent plugin's own builder produces them:
  // codex core/permissionChoices.ts, claude permissions/permissionChoices.ts, opencode server/permissionBridge.ts,
  // pi rpc/operations.ts, muse interactions.ts (Muse offers no grant fields).
  const codexOffer = (requirementId = 'codex-approval-1'): NativePermissionChoicesV1 => ({ requirementId, source: 'codex', choices: [
    { id: 'accept', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
    { id: 'acceptForSession', label: 'Allow for this session', decision: 'approved_for_session', scope: 'session', response: { approved: true, decision: 'approved_for_session' } },
    { id: 'execpolicy:2', label: 'Allow this command rule', decision: 'approved_execpolicy_amendment', scope: 'localPersistent',
      rulePreview: command.join(' '), response: { approved: true, decision: 'approved_execpolicy_amendment', execPolicyAmendment: { command } } },
    { id: 'decline', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
    { id: 'cancel', label: 'Stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } },
  ] });
  const claudeOffer = (cmd: string): NativePermissionChoicesV1 => ({ requirementId: 'toolu_claude_1', source: 'claude', choices: [
    { id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
    { id: 'always_allow', label: 'Allow Bash for this session', decision: 'approved', scope: 'session', rulePreview: 'Bash',
      response: { approved: true, decision: 'approved', allowedTools: ['Bash'], updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash' }] }] } },
    { id: 'allow_command', label: `Allow ${cmd} for this session`, decision: 'approved', scope: 'session', rulePreview: `Bash(${cmd}:*)`,
      response: { approved: true, decision: 'approved', allowedTools: [`Bash(${cmd}:*)`],
        updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash', ruleContent: `${cmd}:*` }] }] } },
    { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
    { id: 'stop', label: 'Stop', decision: 'abort', scope: 'session', response: { approved: false, decision: 'abort', mode: 'read-only' } },
  ] });
  const sessionToolOffer = (source: 'opencode' | 'pi', toolName: string): NativePermissionChoicesV1 => ({ requirementId: `${source}-ask-1`, source, choices: [
    { id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
    { id: 'allow_session', label: 'Allow for this session', decision: 'approved_for_session', scope: 'session',
      response: { approved: true, decision: 'approved_for_session', allowedTools: [toolName] } },
    { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
    { id: 'stop', label: 'Stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } },
  ] });
  const museOffer: NativePermissionChoicesV1 = { requirementId: JSON.stringify({ approvalId: 'a-1', sourceIndex: 1 }), source: 'muse', choices: [
    { id: 'allow_once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
    { id: 'allow_session', label: 'Allow bash for this session', decision: 'approved_for_session', scope: 'session', response: { approved: true, decision: 'approved_for_session' } },
    { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', allowsFeedback: true, response: { approved: false, decision: 'denied' } },
  ] };
  const masked = (text: string) => text.split(SECRET).join(TRANSCRIPT_SECRET_REDACTED);
  const exactFacts = (offer: NativePermissionChoicesV1) => ({ requirementId: offer.requirementId, source: offer.source,
    choices: offer.choices.map(({ id, decision, scope, response }) => ({ id, decision, scope,
      response: { approved: response.approved, decision: response.decision, mode: response.mode } })) });

  // The Agent harness boundary: its native request waits here, and `applied` is what it receives.
  const askAgent = (handler: ProviderEnforcedPermissionHandler, requestId: string, tool: string, input: unknown, nativeChoices: NativePermissionChoicesV1) => {
    const applied: PermissionResult[] = [];
    const decision = handler.handleToolCall(requestId, tool, input, {
      nativeChoices, acknowledgeDecisionApplication: async result => { applied.push(result); } });
    void decision.catch(() => undefined);
    return { applied, decision };
  };
  const delivered = (offer: NativePermissionChoicesV1, choiceId: string) =>
    resolveNativePermissionChoice(offer, { requirementId: offer.requirementId, choiceId })!.result;

  it('stores a Codex execpolicy offer masked, delivers its exact raw command rule once, and stores the completion masked', async () => {
    const release = registerTranscriptSecret(SECRET);
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Codex grant]' });
    const offer = codexOffer();
    try {
      const agent = askAgent(handler, 'codex-call', 'bash', toolInput, offer);
      await vi.waitFor(() => expect(session.agentState.requests['codex-call']).toBeDefined());
      const pending = session.agentState.requests['codex-call'];
      expect(JSON.stringify(pending)).not.toContain(SECRET);
      expect(pending.nativeChoices.choices[2]).toEqual({ ...offer.choices[2], rulePreview: masked(command.join(' ')),
        response: { ...offer.choices[2]!.response, execPolicyAmendment: { command: command.map(masked) } } });
      expect(exactFacts(pending.nativeChoices)).toEqual(exactFacts(offer));

      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'codex-call',
        nativeChoice: { requirementId: offer.requirementId, choiceId: 'execpolicy:2' } })).resolves.toBeUndefined();
      await expect(agent.decision).resolves.toEqual(delivered(offer, 'execpolicy:2'));
      expect(agent.applied).toEqual([delivered(offer, 'execpolicy:2')]);
      expect(agent.applied[0]!.execPolicyAmendment).toEqual({ command });

      const completed = session.agentState.completedRequests['codex-call'];
      expect(JSON.stringify(completed)).not.toContain(SECRET);
      expect(completed).toMatchObject({ decision: 'approved_execpolicy_amendment' });
      expect(completed.nativeChoices.choices[2].response.execPolicyAmendment).toEqual({ command: command.map(masked) });
    } finally { release(); await handler.reset(); }
  });

  const reloadedRunner = (stored: import('@/api/types').AgentState) => {
    // A new runner process reads the Session's committed Agent state; the Agent's native request
    // died with the old process, so only the stored (masked) offer remains until the Agent asks again.
    const session = new FakeSession();
    session.agentState = structuredClone(stored);
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Reloaded runner]' });
    return { session, handler };
  };
  const storedPendingCodexRequest = async () => {
    const first = new FakeSession();
    const original = new ProviderEnforcedPermissionHandler(first as never, { logPrefix: '[Original runner]' });
    askAgent(original, 'codex-call', 'bash', toolInput, codexOffer());
    await vi.waitFor(() => expect(first.agentState.requests['codex-call']).toBeDefined());
    const stored = structuredClone(first.agentState);
    await original.reset();
    return stored;
  };

  it('delivers the raw rule to an answer resolved through the stored occurrence once the Agent asks again after a reload', async () => {
    const release = registerTranscriptSecret(SECRET);
    try {
      const { session, handler } = reloadedRunner(await storedPendingCodexRequest());
      try {
        const offer = codexOffer();
        const agent = askAgent(handler, 'codex-call', 'bash', toolInput, offer);
        await new Promise(resolve => setImmediate(resolve));
        // Another device answers on the predecessor route, resolved against the stored occurrence.
        await expect(session.rpcHandlerManager.handlers.get('permission')!({ id: 'codex-call',
          nativeChoice: { requirementId: offer.requirementId, choiceId: 'execpolicy:2' } })).resolves.toBeUndefined();
        await expect(agent.decision).resolves.toEqual(delivered(offer, 'execpolicy:2'));
        expect(agent.applied).toEqual([delivered(offer, 'execpolicy:2')]);
        expect(JSON.stringify(session.agentState.completedRequests['codex-call'])).not.toContain(SECRET);
      } finally { await handler.reset(); }
    } finally { release(); }
  });

  it('refuses a masked stored rule with no waiting Agent, keeps the request pending, and delivers the raw rule after the Agent asks again', async () => {
    const release = registerTranscriptSecret(SECRET);
    try {
      const { session, handler } = reloadedRunner(await storedPendingCodexRequest());
      const rpc = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
      const answer = { id: 'codex-call', nativeChoice: { requirementId: 'codex-approval-1', choiceId: 'execpolicy:2' } };
      try {
        await expect(rpc(answer)).resolves.toEqual({ ok: false, errorCode: 'permission_response_invalid', requestId: 'codex-call',
          failureCause: { phase: 'rpc.handler.permission.native_choice', errorCode: 'native_choice_grant_unavailable', errorClass: 'RpcError', httpStatus: null } });
        expect(session.agentState.requests['codex-call']).toBeDefined();
        expect(session.agentState.completedRequests['codex-call']).toBeUndefined();

        const offer = codexOffer();
        const agent = askAgent(handler, 'codex-call', 'bash', toolInput, offer);
        await new Promise(resolve => setImmediate(resolve));
        await expect(rpc(answer)).resolves.toBeUndefined();
        await expect(agent.decision).resolves.toEqual(delivered(offer, 'execpolicy:2'));
        expect(agent.applied).toEqual([delivered(offer, 'execpolicy:2')]);
      } finally { await handler.reset(); }
    } finally { release(); }
  });

  it('lets a child Run answered in its parent Session deliver its own raw grant through the response target', async () => {
    const release = registerTranscriptSecret(SECRET);
    const session = new FakeSession();
    new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Parent Session]' });
    const store = session.getAgentStateRequestStore()!;
    // The child Run's own permission owner holds the live raw offer; the parent holds no waiter.
    const run = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: 'codex',
      getPermissionRequestStore: () => store,
      publishPendingRequest: async request => { await store.publishRequestAndWait({ ...request, createdAt: 1,
        responseTarget: { kind: 'execution_run_host_bridge' } }); } });
    store.registerResponseTargetHandler('execution_run_host_bridge', async dispatch => {
      const response = readExecutionRunPermissionResponseFromDispatch(dispatch);
      const outcome = response === null ? null : await run.respondToPermissionRequest(dispatch.requestId, response);
      return outcome !== null && outcome !== false;
    }, { application: 'beforeCompletion' });
    const offer = codexOffer();
    try {
      const decision = run.handleToolCall('child-call', 'bash', toolInput, { nativeChoices: offer, source: 'codex' });
      await vi.waitFor(() => expect(session.agentState.requests['child-call']).toBeDefined());
      expect(JSON.stringify(session.agentState.requests['child-call'])).not.toContain(SECRET);
      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'child-call',
        nativeChoice: { requirementId: offer.requirementId, choiceId: 'execpolicy:2' } })).resolves.toBeUndefined();
      await expect(decision).resolves.toEqual(delivered(offer, 'execpolicy:2'));
      expect(JSON.stringify(session.agentState.completedRequests['child-call'])).not.toContain(SECRET);
    } finally { release(); store.dispose(); }
  });

  it.each([
    { agent: 'codex', tool: 'bash', input: toolInput, offer: codexOffer(), choiceId: 'execpolicy:2' },
    { agent: 'claude', tool: 'Bash', input: toolInput, offer: claudeOffer('psql'), choiceId: 'allow_command' },
    { agent: 'opencode', tool: 'bash', input: { patterns: ['psql *'] }, offer: sessionToolOffer('opencode', 'bash'), choiceId: 'allow_session' },
    { agent: 'pi', tool: 'mcp__db__query', input: { sql: 'select 1' }, offer: sessionToolOffer('pi', 'mcp__db__query'), choiceId: 'allow_session' },
    { agent: 'muse', tool: 'bash', input: toolInput, offer: museOffer, choiceId: 'allow_session' },
  ])('stores and delivers the $agent offer byte-identically when no secret is registered', async ({ tool, input, offer, choiceId }) => {
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[No secret]' });
    try {
      const agent = askAgent(handler, 'plain-call', tool, input, offer);
      await vi.waitFor(() => expect(session.agentState.requests['plain-call']).toBeDefined());
      expect(session.agentState.requests['plain-call'].nativeChoices).toEqual(offer);
      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'plain-call',
        nativeChoice: { requirementId: offer.requirementId, choiceId } })).resolves.toBeUndefined();
      await expect(agent.decision).resolves.toEqual(delivered(offer, choiceId));
      expect(session.agentState.completedRequests['plain-call'].nativeChoices).toEqual(offer);
    } finally { await handler.reset(); }
  });

  it.each([
    { agent: 'muse', tool: 'bash', offer: museOffer, choiceId: 'allow_session' },
    { agent: 'claude', tool: 'Bash', offer: claudeOffer('main'), choiceId: 'allow_command' },
    { agent: 'codex', tool: 'bash', offer: codexOffer('native-1'), choiceId: 'acceptForSession' },
    { agent: 'codex', tool: 'bash', offer: codexOffer('native-1'), choiceId: 'execpolicy:2' },
  ])('resolves a $agent approval ($choiceId) with control words and a tool name registered as secret values', async ({ tool, offer, choiceId }) => {
    const releases = ['native', 'main', 'true', '1', 'Bash'].map(registerTranscriptSecret);
    const session = new FakeSession();
    const handler = new ProviderEnforcedPermissionHandler(session as never, { logPrefix: '[Over-mask]' });
    try {
      const agent = askAgent(handler, 'overmask-call', tool, { command: 'git main' }, offer);
      await vi.waitFor(() => expect(session.agentState.requests['overmask-call']).toBeDefined());
      expect(exactFacts(session.agentState.requests['overmask-call'].nativeChoices)).toEqual(exactFacts(offer));
      await expect(session.rpcHandlerManager.handlers.get('session.permission.respond')!({ id: 'overmask-call',
        nativeChoice: { requirementId: offer.requirementId, choiceId } })).resolves.toBeUndefined();
      await expect(agent.decision).resolves.toEqual(delivered(offer, choiceId));
      expect(agent.applied).toEqual([delivered(offer, choiceId)]);
      expect(session.agentState.completedRequests['overmask-call']).toMatchObject({ decision: offer.choices.find(choice => choice.id === choiceId)!.decision });
    } finally { for (const release of releases) release(); await handler.reset(); }
  });
});
