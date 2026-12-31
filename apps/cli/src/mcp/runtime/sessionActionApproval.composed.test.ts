import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { accountSettingsParse, getActionSpec, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { READ_CHANNEL_ANSWER_ROUTE_ACTION_REF, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import type { AgentState } from '@/api/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { createSessionActionConfirmationAdapter } from '@/session/actions/approvals/sessionActionConfirmation';
import { createScopedRuntimeActionSettingsProvider } from '@/settings/scopedRuntimeActionSettingsProvider';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSwapAwareRpcHandlerRegistrar } from '@/agent/runtime/session/loop/createSwapAwareRpcHandlerRegistrar';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import { registerSessionQuestionAnswerDelivery } from '@/agent/permissions/sessionQuestionAnswerDelivery';
import { createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createSessionDaemonAuthorityFixture } from './sessionDaemonAuthority.testkit';

// Daemon IPC is outside the Session process; the MCP/executor/approval owners stay real.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));
afterEach(() => vi.restoreAllMocks());

class WorkerQuestionHandler extends BasePermissionHandler {
  protected getLogPrefix() { return '[C7 worker question]'; }
}

it.each(['bound', 'guest', 'foreign-owner', 'missing-witness', 'proposal only'] as const)(
  'routes an Agent MCP question with the bound Session origin: %s', async binding => {
    const sessionId = 'c7-worker';
    // The canonical fixture substitutes Session persistence/Home facts, not
    // MCP, Action admission, RPC origin, question routing or request custody.
    const session = createMutableApiSessionClientFixture({
      sessionId: binding === 'foreign-owner' ? 'another-worker' : sessionId,
      metadata: {},
      serverBinding: { serverId: 'c7-home', serverUrl: 'https://c7-home.test' },
      agentState: { requests: {}, completedRequests: {} },
      overrides: { readQuestionSessionSnapshot: async id => ({
        sessionId: id, accountId: 'c7-account', managerSessionId: id === sessionId ? 'c7-manager' : null,
        managerPolicy: { preset: 'everything' }, available: true, answersWorkerQuestions: true,
      }) },
    });
    new WorkerQuestionHandler(session);
    const proposal = binding === 'proposal only' ? {
      sentence: 'Send accepted answers into the support conversation.',
      actionRef: SEND_CHANNEL_ANSWER_ACTION_REF,
      bindingId: 'c7-support-binding',
    } : undefined;
    const destination = { accountName: 'Support team', ownerName: 'Mila', people: 'Rae and Noor', targetKey: 'c7-customer-support' };
    // A question starts no work. Only a proposal reads the verified Channels route.
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
      execute: async operation => {
        if (proposal && operation.actionId === 'action.spec.get') {
          expect(operation.input).toEqual({ id: READ_CHANNEL_ANSWER_ROUTE_ACTION_REF });
          const descriptor = actionSpecToActionDefinitionV1(getActionSpec('action.spec.get'), { includeOutputSchema: false });
          return { ok: true, result: { actionSpec: {
            ...descriptor, id: READ_CHANNEL_ANSWER_ROUTE_ACTION_REF, executionPlacement: 'machine',
          } } };
        }
        if (proposal && operation.actionId === 'action.invoke') {
          expect(operation.input).toEqual({ action: parseQualifiedPluginActionId(READ_CHANNEL_ANSWER_ROUTE_ACTION_REF),
            input: { bindingId: proposal.bindingId },
          });
          return { ok: true, result: destination };
        }
        throw new Error('Unexpected question Action at the daemon boundary');
      },
    });
    const asks = binding === 'bound' || binding === 'guest' || proposal !== undefined;
    const runtime = createHappierMcpServer({ ...session, sessionId,
      ...(binding === 'guest' ? { hasOwnerMetadataAuthority: () => false } : {}),
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
      ...(proposal ? { getActiveTurnAdmissionWitness: () => ({
        turnId: 'c7-native-turn', inputId: 'c7-input', userMessageSeq: 1, userMessageSeqs: [1],
        agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
      }) } : {}),
      getActiveTurnPermissionWitness: () => binding === 'missing-witness' ? null : {
        turnId: 'c7-native-turn', inputId: 'c7-input',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
      },
    }, { authorityScope: 'session', sessionCredentials: { token: 'c7-session-token', encryption: null },
      // This computer can't read a guest's Settings.
      actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(
        binding === 'guest' ? createWithheldRequesterAccountSettings({ token: 'c7-guest-token', encryption: null }, 1).settings.actionsSettingsV1
          : normalizeActionsSettingsV1({ v: 1 })),
    });
    const client = new Client({ name: 'c7-question', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const input = {
        mode: 'continue', assumption: 'Use the shorter title', lasting: false, type: 'decision', questionKind: 'wording',
        ...(proposal ? { proposal } : {
          questions: [{ id: 'c7-decision', prompt: 'How should this worker word the report title?', type: 'text' }],
        }),
      };
      if (asks) {
        expect((await client.listTools()).tools).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'session_needs_you_raise', inputSchema: expect.objectContaining({
            properties: expect.objectContaining({ questionKind: expect.any(Object) }),
          }) }),
        ]));
      }
      const response = CallToolResultSchema.parse(await client.callTool(asks
        ? { name: 'session_needs_you_raise', arguments: input }
        : { name: 'action_execute', arguments: { actionId: 'session.needs_you.raise', input } }));
      const requests = Object.values(session.getAgentStateSnapshot()?.requests ?? {});
      if (asks) {
        expect(response, JSON.stringify(response)).not.toHaveProperty('isError', true);
        expect(requests).toEqual([expect.objectContaining({ kind: 'user_action', source: 'session.needs_you.raise',
          turnId: 'c7-native-turn', questionKind: 'wording',
          currentHandler: proposal ? { kind: 'person' } : { kind: 'session', sessionId: 'c7-manager' },
          questionV1: { mode: 'continue', lasting: Boolean(proposal), type: 'decision', assumption: 'Use the shorter title',
            ...(proposal ? { proposal: { actionRef: proposal.actionRef, sentence: proposal.sentence,
              accountName: destination.accountName, ownerName: destination.ownerName, people: destination.people,
              scope: { kind: 'plugin_target', targetKey: destination.targetKey } } } : {}) },
          ...(proposal ? { arguments: { questions: [] } } : {}),
          responseTarget: { kind: 'session_question_answer', sessionId, sourceTurnId: 'c7-native-turn', sourceInputId: 'c7-input' },
        })]);
      } else {
        expect(response).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining(
          binding === 'foreign-owner' ? 'question_author_forbidden' : 'target_unavailable',
        ) }] });
        expect(requests).toEqual([]);
      }
    } finally {
      await client.close();
      await runtime.mcp.close();
      await daemon.close();
    }
  },
);

it('returns MCP questions to the Run occurrence that asked, alongside the lead’s question', async () => {
  const sessionId = 'lead-session';
  const credentials = { token: 'question-token', encryption: null };
  const lifetime = new AbortController();
  // Only the Home and daemon transport are substituted. The original request
  // goes through the real response handler and returned-input admission.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'question-machine' }),
    }) } };
    return { status: 404, data: {} };
  });
  const admitReturn = vi.fn<NonNullable<Parameters<typeof registerSessionQuestionAnswerDelivery>[0]['machineAdmissionTransport']>>(
    async request => ({ status: 'accepted', localId: request.localId }),
  );
  const runChanges = vi.fn();
  const foregroundChanges = vi.fn();
  const session = createMutableApiSessionClientFixture({ sessionId, metadata: {},
    agentState: { requests: {}, completedRequests: {} },
    serverBinding: { serverId: 'question-home', serverUrl: 'https://question-home.test' },
    overrides: {
      bindAgentStateRequestStore: store => {
        store.subscribeToRunRequestChanges(runChanges);
        store.subscribeToForegroundRequestChanges(foregroundChanges);
        registerSessionQuestionAnswerDelivery({ store, sessionId, serverUrl: 'https://question-home.test',
          readCredentials: async () => credentials, readAdmittedCause: async () => undefined,
          machineAdmissionTransport: admitReturn, signal: lifetime.signal });
      },
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: {}, capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
          currentProtocolVersion: 4, declarationTransport: 'http-header-and-socket-auth-v1' } },
      }) }),
      prepareQuestionTurnYield: () => async () => true,
    },
  });
  new WorkerQuestionHandler(session);
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
    execute: async () => { throw new Error('Own questions use the Session request store'); } });
  const ask = async (turnId: string, mode: 'wait' | 'continue', run?: { runId: string; occurrenceId: string }) => {
    const runtime = createHappierMcpServer({ ...session,
      getWorkDepth: () => run ? 1 : 0, getHostTurnWorkDepth: () => 0,
      getActiveTurnPermissionWitness: () => ({ turnId, inputId: `input-${turnId}`,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } }),
      ...(run ? {
        getAgentStartRunCaller: () => ({ hostSessionId: sessionId, callingRunId: run.runId, callingRunDepth: 1 }),
        getSessionActionConfirmationBinding: () => ({ turnId, lifetimeSignal: lifetime.signal,
          isCurrent: () => true, run: { ...run, sidechainId: `side-${run.runId}` } }),
      } : {}),
    }, { authorityScope: 'session', sessionCredentials: credentials,
      actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({ v: 1 })) });
    const client = new Client({ name: turnId, version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const input = {
        ...(mode === 'continue' ? { assumption: 'Use plain text' } : {}),
        mode, type: 'decision', questions: [{ id: 'format', prompt: 'Which format?', type: 'singleChoice',
          choices: [{ id: 'text', label: 'Plain text' }] }],
      };
      const response = CallToolResultSchema.parse(await client.callTool(mode === 'wait'
        ? { name: 'session_needs_you_raise', arguments: input }
        : { name: 'action_execute', arguments: { actionId: 'session.needs_you.raise', input } }));
      expect(response, JSON.stringify(response)).not.toHaveProperty('isError', true);
      const entry = Object.entries(session.getAgentStateSnapshot()?.requests ?? {}).find(([, row]) => row.turnId === turnId);
      expect(entry?.[1].questionV1).toMatchObject({ mode });
      return entry![0];
    } finally {
      await client.close();
      await runtime.mcp.close();
    }
  };
  try {
    const lead = await ask('lead-turn', 'wait');
    const first = await ask('first-run-turn', 'wait', { runId: 'first-run', occurrenceId: 'first-occurrence' });
    const second = await ask('second-run-turn', 'continue', { runId: 'second-run', occurrenceId: 'second-occurrence' });
    expect(readRunScopedExecutionPermissionRequestIdentity(lead)).toBeNull();
    expect.soft(readRunScopedExecutionPermissionRequestIdentity(first)).toMatchObject({
      runId: 'first-run', controllerOccurrenceId: 'first-occurrence',
    });
    expect.soft(readRunScopedExecutionPermissionRequestIdentity(second)).toMatchObject({
      runId: 'second-run', controllerOccurrenceId: 'second-occurrence',
    });
    expect.soft(runChanges.mock.calls).toEqual([
      [expect.objectContaining({ runId: 'first-run', controllerOccurrenceId: 'first-occurrence' })],
      [expect.objectContaining({ runId: 'second-run', controllerOccurrenceId: 'second-occurrence' })],
    ]);
    expect.soft(foregroundChanges).toHaveBeenCalledTimes(1);

    const question = session.getAgentStateSnapshot()?.requests?.[first];
    if (!question) throw new Error('Expected the original question occurrence');
    await session.rpcHandlerManager.handleRequest({
      method: `${sessionId}:session.user_action.answer`, requestId: 'person-answers-run',
      params: { id: first, turnId: 'first-run-turn', requestCreatedAt: question.createdAt,
        approved: true, answers: { format: ['text'] } },
      callerAuthority: 'present_user',
      authorization: { kind: 'session.permission.respond', sessionId,
        actor: { kind: 'accountUser', accountId: 'account-owner', relationship: 'owner' } },
    });
    expect(session.getAgentStateSnapshot()?.completedRequests?.[first]).toMatchObject({ status: 'approved' });
    expect(Object.keys(session.getAgentStateSnapshot()?.requests ?? {}).sort()).toEqual([lead, second].sort());
    await vi.waitFor(() => expect(admitReturn).toHaveBeenCalledTimes(1));
    expect(admitReturn.mock.calls[0]?.[0]).toMatchObject({ v: 2, recipient: { kind: 'execution_run', runId: 'first-run' },
      content: { t: 'plain', v: { meta: { happierInputRequestV1: { returnedAnswer: {
        requestLocalId: first, outcome: 'answer',
      } } } } },
    });
  } finally {
    lifetime.abort();
    await daemon.close();
  }
});

it.each(['approve', 'deny', 'cancel', 'foreign', 'pending-deny', 'dialog_open', 'unsupported', 'precise_failure'] as const)('settles MCP terminal controls through the bound Session approval and transport: %s', async decision => {
  const sessionId = 'actionwait-session';
  let state: AgentState = { requests: {}, completedRequests: {} };
  const session = { sessionId, getAgentStateSnapshot: () => state,
    updateAgentState: (update: (current: AgentState) => AgentState) => { state = update(state); },
    updateAgentStateRequestSettlement: async (update: (current: AgentState) => AgentState) => {
      session.updateAgentState(update);
    } };
  const store = new AgentStateRequestStore({ session, logPrefix: '[actionwait]' });
  const lifetime = new AbortController();
  const adapter = createSessionActionConfirmationAdapter({ sessionId, store, sessionSignal: lifetime.signal,
    getAuthenticatedAccountId: async () => 'actionwait-account' });
  let rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
  const currentRpc = createSwapAwareRpcHandlerRegistrar(() => rpc);
  let composer = 'own terminal draft';
  const refusedClear = decision === 'dialog_open' || decision === 'unsupported'
    ? { ok: false, status: decision, sessionId }
    : decision === 'precise_failure'
      ? { ok: false, status: 'unsupported', sessionId, errorCode: 'unsupported_session_runtime_method' }
      : null;
  const approved = decision === 'approve' || refusedClear !== null;
  // The terminal is an OS boundary; the real Action reaches its registered Session RPC.
  currentRpc.registrar.registerHandler(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, async () => {
    if (refusedClear) return refusedClear;
    composer = '';
    return { ok: true, status: 'cleared', sessionId };
  });
  const witness = { turnId: 'actionwait-turn',
    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } };
  // Both Actions drive the Session's Machine, so the host first reads the current Agent policy from its daemon (blocker 45).
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
    execute: async () => { throw new Error('Session Actions run in the Session, not the daemon'); } });
  const runtime = createHappierMcpServer({ sessionId, rpcHandlerManager: currentRpc.registrar, updateMetadata() {},
    getMetadataSnapshot: () => ({}),
    getServerBinding: () => ({ serverId: 'actionwait-home', serverUrl: 'https://actionwait.test' }),
    getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
    getActiveTurnPermissionWitness: () => witness,
    getRuntimeLifetimeSignal: () => lifetime.signal,
    confirmSessionAction: (request, binding) => adapter.confirm(request, binding),
  }, { authorityScope: 'session',
    actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({ v: 1,
      ...(decision === 'foreign' ? { approvalWaivedSurfaces: { 'session.terminalComposer.clear': ['agent'] } } : {}),
    })) });
  const client = new Client({ name: 'actionwait', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let execution: Promise<unknown> | undefined;
  let settled: unknown;
  try {
    await runtime.mcp.connect(serverTransport);
    await client.connect(clientTransport);
    execution = client.callTool({ name: 'action_execute', arguments: {
      actionId: decision === 'pending-deny' ? 'session.pendingInput.interruptAndRun' : 'session.terminalComposer.clear',
      input: decision === 'foreign' ? { sessionId: 'other-session' } : decision === 'pending-deny' ? { localId: 'own-pending-input' } : {},
    } }).then(result => { settled = result; return result; });
    if (decision === 'foreign') {
      // A user waiver changes approval policy, never the runner's Session custody.
      const result = CallToolResultSchema.parse(await execution);
      expect(result).toMatchObject({ isError: true, content: [{ type: 'text',
        text: expect.stringContaining('unsupported_action'),
      }] });
      expect(composer).toBe('own terminal draft');
      expect(store.listOutstandingRequests()).toHaveLength(0);
      return;
    }
    await vi.waitFor(() => expect(store.listOutstandingRequests(), JSON.stringify(settled)).toHaveLength(1));
    expect(composer).toBe('own terminal draft');
    const request = store.listOutstandingRequests()[0]!;
    expect(request).toMatchObject({ kind: 'user_action', source: 'happier_action', turnId: witness.turnId });
    if (decision === 'approve') {
      const retiredRpc = rpc;
      rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
      currentRpc.rebindTo(rpc);
      retiredRpc.registerHandler(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, async () => {
        throw new Error('Local invocation reached the retired Session transport');
      });
    }
    if (decision === 'cancel') lifetime.abort();
    else await store.completeRequest({ requestId: request.requestId,
      status: approved ? 'approved' : 'denied',
      decision: approved ? 'approved' : 'denied',
      extraCompletedFields: { permissionDecisionActorV1: {
        kind: 'accountUser', accountId: 'actionwait-account', relationship: 'owner',
      } } });
    const result = CallToolResultSchema.parse(await execution);
    expect.soft(result.isError, JSON.stringify(result.content)).toBe(decision !== 'approve');
    const text = result.content.find(block => block.type === 'text');
    expect(text?.type).toBe('text');
    const payload: unknown = text?.type === 'text' ? JSON.parse(text.text) : null;
    expect(payload).toMatchObject(decision === 'approve'
      ? { ok: true, status: 'cleared', sessionId }
      : refusedClear
        ? { errorCode: refusedClear.errorCode ?? refusedClear.status, details: refusedClear }
        : { errorCode: decision === 'deny' || decision === 'pending-deny' ? 'approval_rejected' : 'approval_canceled' });
    expect(composer).toBe(decision === 'approve' ? '' : 'own terminal draft');
    expect(store.listOutstandingRequests()).toHaveLength(0);
  } finally {
    lifetime.abort();
    await adapter.dispose();
    await client.close();
    await runtime.mcp.close();
    await execution?.catch(() => undefined);
    await daemon.close();
  }
});

it('never delivers another Session target to the host-bound terminal transport', async () => {
  let composer = 'own terminal draft';
  const rpc = new RpcHandlerManager({ scopePrefix: 'actionwait-session', encryptionMode: 'plain' });
  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, async () => {
    composer = '';
    return { ok: true, status: 'cleared', sessionId: 'actionwait-session' };
  });
  const deps = createCliActionDeps({ token: '', sessionId: 'actionwait-session', mode: 'plain', ctx: null,
    invokeBoundSessionRpc: (method, input) => rpc.invokeLocal(method, input) });
  const result = await deps.sessionTerminalComposerClear!({ sessionId: 'other-session' });
  expect(result).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
  expect(composer).toBe('own terminal draft');
});
