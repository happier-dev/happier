import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import Ajv from 'ajv';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { accountSettingsParse, getActionSpec, normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { SESSION_PLAN_OFFER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { READ_CHANNEL_ANSWER_ROUTE_ACTION_REF, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, TriageReadConfiguredSourceInstancesResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import type { AgentState } from '@/api/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { createSessionActionConfirmationAdapter } from '@/session/actions/approvals/sessionActionConfirmation';
import { createScopedRuntimeActionSettingsProvider } from '@/settings/scopedRuntimeActionSettingsProvider';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSwapAwareRpcHandlerRegistrar } from '@/agent/runtime/session/loop/createSwapAwareRpcHandlerRegistrar';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import { registerSessionQuestionAnswerDelivery } from '@/agent/permissions/sessionQuestionAnswerDelivery';
import { createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { buildAcpTranscriptAgentEnvelope } from '@happier-dev/agent-session-host/transcriptPort';
import { RawRecordSchema } from '@happier-dev/session-core/raw';
import { hasWaitingSessionPlanOffer } from '@/agent/permissions/sessionPlanOfferState';
import { openSessionMessageContent, sealSessionMessageContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import type { TranscriptMessageLookupResult } from '@/api/session/transcriptMessageLookup';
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
    const runtime = createHappierMcpServer({ ...session, sessionId, getServerBinding: () => session.getServerBinding(),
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
      getServerBinding: () => session.getServerBinding(),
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


it.each([
    { flavor: 'pi', supported: true, held: false },
    { flavor: 'pi', supported: true, held: false, tracker: 'disconnected' as const },
    { flavor: 'pi', supported: true, held: false, tracker: 'connected' as const },
    { flavor: 'pi', supported: false, held: false },
    { flavor: undefined, supported: true, held: false },
    { flavor: 'codex', supported: true, held: true },
    { flavor: 'codex', supported: true, held: true, encrypted: true },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'decline' as const },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'editorStart' as const },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'sharedEditorStart' as const },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'sharedApproverStart' as const },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'ownerStart' as const },
    { flavor: 'codex', supported: true, held: true, personalDecision: 'approverStart' as const },
    { flavor: 'codex', supported: true, held: true, continuing: true, planIsLive: true, exitEarly: true },
    { flavor: 'claude', supported: false, held: true, continuing: true, planIsLive: true },
    { flavor: 'codex', supported: true, held: true, continuing: true, planIsLive: false },
    { flavor: 'pi', supported: true, held: false, continuing: true, planIsLive: false },
])('offers a $flavor plan through the Session tool (Home waiting support $supported, continuing $continuing, answer $personalDecision)', async ({ flavor, supported, held, encrypted, continuing, planIsLive, personalDecision, exitEarly, tracker }) => {
    const sessionId = 'plan-offer-session';
    let turn = 'offer-turn';
    const waitSettlements: { turnId: string; action: unknown }[] = [];
    const nativePrompts: string[] = [];
    const nativeModes: string[] = [];
    const offerRpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', encryptionMode: 'plain', logger: () => {} });
    const transcript: { body: unknown; meta: unknown }[] = [];
    const retained = new Map<string, TranscriptMessageLookupResult>();
    let rejectNextTranscriptWrite = false;
    const crypto: SessionStoredContentCryptoContext = encrypted
        ? { mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'dataKey' } }
        : { mode: 'plain', ctx: null };
    const yielded: string[] = [];
    const session = createMutableApiSessionClientFixture({
        sessionId,
        metadata: personalDecision ? applyAcpSessionModeIntentSessionMetadata({ flavor }, {
            v: 1, modeId: 'plan', updatedAt: 1,
        }) : { flavor },
        serverBinding: { serverId: 'offer-home', serverUrl: 'https://offer.test' },
        overrides: {
            rpcHandlerManager: offerRpc,
            clearQuestionWaitTurn: async (turnIds = [], action) => {
                waitSettlements.push(...turnIds.map(turnId => ({ turnId, action })));
            },
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: {}, capabilities: { accountStoredContentCompatibility: { v: 1,
                    minimumProtocolVersion: 2, currentProtocolVersion: supported ? 4 : 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' } },
            }) }),
            getStoredContentEncryptionContext: () => crypto,
            readCommittedTranscriptMessageByLocalId: async localId => {
                const message = retained.get(localId);
                return message ? { type: 'found', message } : { type: 'not_found' };
            },
            enqueueAgentMessageCommitted: async (provider, body, opts) => {
                if (rejectNextTranscriptWrite) {
                    rejectNextTranscriptWrite = false;
                    return { persisted: false, delivered: false };
                }
                transcript.push({ body, meta: opts?.meta });
                const localId = opts?.localId;
                if (!localId) throw new Error('Expected a stable offer row');
                const payload = RawRecordSchema.parse(buildAcpTranscriptAgentEnvelope({ provider, body, meta: opts.meta ?? {} }));
                retained.set(localId, {
                    id: localId, localId, sidechainId: null, seq: 1,
                    createdAt: opts.createdAt ?? 1, updatedAt: opts.updatedAt ?? 1,
                    content: sealSessionMessageContent({ ...crypto, payload }),
                });
                return { persisted: true, delivered: true };
            },
            prepareQuestionTurnYield: turnId => async () => {
                expect(transcript.length).toBeGreaterThan(0);
                expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
                yielded.push(turnId);
                return true;
            },
        },
    });
    new WorkerQuestionHandler(session);
    const trackerDestination = tracker ? {
        source: { pluginId: 'happier.linear', localId: 'issues' },
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
    } : undefined;
    let trackerReads = 0;
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
        execute: async operation => {
            if (!trackerDestination) throw new Error('Unexpected Account Action at the daemon boundary');
            if (operation.actionId === 'action.spec.get') {
                const id = formatQualifiedPluginActionId(TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1);
                expect(operation.input).toEqual({ id });
                const descriptor = actionSpecToActionDefinitionV1(getActionSpec('action.spec.get'), { includeOutputSchema: false });
                return { ok: true, result: { actionSpec: { ...descriptor, id, executionPlacement: 'machine' } } };
            }
            expect(operation.actionId).toBe('action.invoke');
            expect(operation.input).toEqual({ action: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
                input: { v: 1, source: trackerDestination.source } });
            trackerReads++;
            const instances = tracker === 'connected' ? [{ v: 1, lifecycle: 'active', configured: {
                v: 1, localInstanceKey: 'work', configuration: { v: 1, token: 'work' },
                instance: { source: trackerDestination.source, sourceInstanceId: trackerDestination.sourceInstanceId },
                binding: { purpose: 'issues', account: { service: { pluginId: 'happier.linear', localId: 'linear' }, accountId: 'work' } },
            } }] : [];
            return { ok: true, result: TriageReadConfiguredSourceInstancesResultV1Schema.parse({
                kind: 'read', status: 'complete', instances,
            }) };
        },
    });
    if (held) applyRunnerMcpSessionContext(session, { async applySessionPlanConfinement(modeId, prepareContinuation) {
        nativeModes.push(modeId);
        if (continuing) {
            expect(prepareContinuation).toBe(false);
            return planIsLive ? true : 'next_turn';
        }
        return prepareContinuation === false ? true : () => nativePrompts.push(modeId);
    } });
    const runtime = createHappierMcpServer({ ...session,
        getServerBinding: () => session.getServerBinding(),
        getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
        ...(tracker ? { getActiveTurnAdmissionWitness: () => ({
            turnId: turn, inputId: 'offer-input', userMessageSeq: 1, userMessageSeqs: [1],
            agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
            causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
        }) } : {}),
        getActiveTurnPermissionWitness: () => ({
            turnId: turn, inputId: 'offer-input',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
        }),
    }, { authorityScope: 'session', sessionCredentials: { token: 'offer-token', encryption: null },
        actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({ v: 1 })),
    });
    const client = new Client({ name: 'offer-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
        await runtime.mcp.connect(serverTransport);
        await client.connect(clientTransport);
        const planTool = (await client.listTools()).tools.find(tool => tool.name === 'session_plan_offer');
        expect(planTool).toBeDefined();
        const sharedWorkflow = personalDecision === 'editorStart' || personalDecision === 'approverStart' ? undefined : {
            version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'step', id: 'check', name: 'Check the repair',
                document: { text: 'Check the keyboard changes', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        };
        const argumentsForOffer = {
            mode: continuing ? 'continue' : 'wait',
            ...(continuing ? { begunParts: [{ title: 'Handle keyboard events', taskId: 'events' }] } : {}),
            plan: {
                summary: 'Improve keyboard navigation',
                ...(trackerDestination && { trackerDestination }),
                ...(!continuing && tracker !== 'disconnected' && sharedWorkflow && { sharedWorkflow }),
                sections: [{ title: 'Changes', items: ['Support the Escape key'] }],
                tasks: [
                    { id: 'events', title: 'Handle keyboard events', agent: 'lead',
                        ...(tracker === 'connected' && { parts: ['Handle Escape', 'Handle Tab'] }) },
                    { id: 'focus', title: 'Restore focus', blockedBy: ['events'], baseFromTaskId: 'events' },
                    { id: 'verify', title: 'Verify keyboard navigation', blockedBy: ['focus'] },
                ],
            },
        };
        if (tracker === 'connected') {
            if (!planTool) throw new Error('Missing advertised Plan tool');
            expect(planTool.description).toContain('action_spec_get');
            expect(planTool.description).toContain(SESSION_PLAN_OFFER_ACTION_ID_V1);
            expect(JSON.stringify(planTool.inputSchema)).not.toMatch(/"(trackerDestination|sharedWorkflow|parts)"/);

            const definition = await readCompleteActionSpecV1({
                actionId: SESSION_PLAN_OFFER_ACTION_ID_V1,
                read: async input => {
                    const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: input }));
                    expect(reply.isError, JSON.stringify(reply)).not.toBe(true);
                    const content = reply.content.find(item => item.type === 'text');
                    if (content?.type !== 'text') throw new Error('Missing Plan discovery result');
                    return JSON.parse(content.text);
                },
            });
            expect(definition.id).toBe(SESSION_PLAN_OFFER_ACTION_ID_V1);
            const fullSchema = JSON.stringify(definition.inputSchema);
            for (const field of ['trackerDestination', 'sharedWorkflow', 'parts']) {
                expect(fullSchema).toContain(JSON.stringify(field));
            }
            const ajv = new Ajv({ strict: false, validateFormats: false });
            expect(ajv.compile(planTool.inputSchema)(argumentsForOffer)).toBe(true);
            expect(ajv.compile(definition.inputSchema)(argumentsForOffer)).toBe(true);
        }
        const offer = async () => CallToolResultSchema.parse(await client.callTool({ name: 'session_plan_offer', arguments: argumentsForOffer }));
        const result = await offer();
        if (tracker === 'disconnected') {
            expect(trackerReads).toBe(1);
            expect(JSON.stringify(result)).toContain('taskSourceUnavailable');
            expect(transcript).toEqual([]);
            return;
        }
        if (tracker === 'connected') {
            expect(result, JSON.stringify(result)).not.toHaveProperty('isError', true);
            expect(trackerReads).toBe(1);
            expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.plan).toEqual(argumentsForOffer.plan);
            expect(transcript).toHaveLength(1);
            expect(transcript[0]?.meta).toMatchObject({ happier: { payload: { plan: {
                summary: argumentsForOffer.plan.summary,
                sharedWorkflow,
                tasks: argumentsForOffer.plan.tasks,
            } } } });
            expect(JSON.stringify(transcript[0]?.meta)).not.toContain('trackerDestination');
            return;
        }
        if (continuing) {
            expect(result, JSON.stringify(result)).not.toHaveProperty('isError', true);
            const first = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer;
            expect(first).toMatchObject({ status: 'continuing', held: false,
                begunParts: [{ title: 'Handle keyboard events', taskId: 'events' }] });
            expect(yielded).toEqual([]);
            expect(nativeModes).toEqual([]);
            expect(hasWaitingSessionPlanOffer(session.getAgentStateSnapshot(), session.getMetadataSnapshot())).toBe(false);

            turn = 'revised-turn';
            const revised = await offer();
            expect(revised, JSON.stringify(revised)).not.toHaveProperty('isError', true);
            const second = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer;
            expect(second?.offerId).not.toBe(first?.offerId);
            expect(second).toMatchObject({ revisesOfferId: first?.offerId });
            turn = 'third-turn';
            const third = await offer();
            expect(third, JSON.stringify(third)).not.toHaveProperty('isError', true);
            const current = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer;
            expect(current).toMatchObject({ revisesOfferId: first?.offerId });
            const previousRow = first && retained.get(first.offerId);
            if (!previousRow) throw new Error('Expected the previous offer to remain in the transcript');
            expect(openSessionMessageContent({ ...crypto, content: previousRow.content })).toMatchObject({
                meta: { happier: { payload: { status: 'replaced', replacedByOfferId: second?.offerId } } },
            });
            const respond = (offerId: string | undefined, decision: 'wait' | 'start' | 'check_start', admitted = true) => offerRpc.handleRequest({
                method: `${sessionId}:session.planOffer.respond.v1`, params: { offerId, decision },
                ...(admitted ? { actingAccountId: 'writing-colleague',
                    authorization: { kind: 'session.write' as const, sessionId }, callerAuthority: 'present_user' as const } : {}),
            }, undefined, 'authenticated_home_socket');
            expect(await respond(current?.offerId, 'wait', false)).toMatchObject({ errorCode: 'plan_offer_response_forbidden' });
            expect(await respond(first?.offerId, 'wait')).toMatchObject({ errorCode: 'plan_offer_stale' });
            expect(await respond(first?.offerId, 'check_start')).toMatchObject({ errorCode: 'plan_offer_stale' });
            expect(await respond(current?.offerId, 'check_start')).toEqual({ ok: true });
            expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer).toEqual(current);
            expect(nativeModes).toEqual([]);
            expect(await respond(current?.offerId, 'wait')).toEqual({ ok: true });
            expect(await respond(current?.offerId, 'wait')).toEqual({ ok: true });
            expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer).toMatchObject({
                status: 'waiting', mode: 'wait', held: planIsLive, begunParts: first?.begunParts,
            });
            expect(hasWaitingSessionPlanOffer(session.getAgentStateSnapshot(), session.getMetadataSnapshot())).toBe(true);
            expect(nativeModes).toEqual(held ? ['plan'] : []);
            if (exitEarly) {
                await session.updateMetadataAsCurrentPublisher(current =>
                    applyAcpSessionModeIntentSessionMetadata(current, { v: 1, modeId: null, updatedAt: Date.now() + 1 }));
                turn = 'after-manual-exit';
                const afterExit = await offer();
                expect(afterExit, JSON.stringify(afterExit)).not.toHaveProperty('isError', true);
                expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer).not.toHaveProperty('revisesOfferId');
                return;
            }
            const whileWaiting = await offer();
            expect(JSON.stringify(whileWaiting)).toContain('plan_offer_waiting_for_answer');
            expect(yielded).toEqual([]);
            expect(await respond(current?.offerId, 'start')).toEqual({ ok: true });
            expect(hasWaitingSessionPlanOffer(session.getAgentStateSnapshot(), session.getMetadataSnapshot())).toBe(false);
            expect(waitSettlements).toEqual([]);
            const afterStart = await offer();
            expect(afterStart, JSON.stringify(afterStart)).not.toHaveProperty('isError', true);
            expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer).not.toHaveProperty('revisesOfferId');
            const settled = current && retained.get(current.offerId);
            if (!settled) throw new Error('Expected the settled plan to remain in the transcript');
            expect(openSessionMessageContent({ ...crypto, content: settled.content })).toMatchObject({
                meta: { happier: { payload: { status: 'started', replacedByOfferId: session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.offerId } } },
            });
            expect(await respond(current?.offerId, 'start')).toMatchObject({
                errorCode: 'plan_offer_stale', details: { status: 'started' },
            });
            return;
        }
        if (!supported) {
            expect(JSON.stringify(result)).toContain('plan_offer_turn_yield_unavailable');
            expect(transcript).toEqual([]);
            expect(yielded).toEqual([]);
            return;
        }
        expect(result, JSON.stringify(result)).not.toHaveProperty('isError', true);
        expect(yielded).toEqual(['offer-turn']);
        const waiting = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1;
        expect(session.getAgentStateSnapshot()?.requests ?? {}).toEqual({});
        expect(waiting).toMatchObject({ responseTarget: {
            sourceTurnId: 'offer-turn', sourceInputId: 'offer-input',
        } });
        expect(transcript).toEqual([{ body: expect.objectContaining({ type: 'message',
            message: expect.stringContaining('Improve keyboard navigation') }),
            meta: expect.objectContaining({ happier: expect.objectContaining({ kind: 'session_plan_offer.v1', payload: expect.objectContaining({
                offerId: waiting?.offer.offerId, mode: 'wait', held,
                plan: expect.objectContaining({ ...(sharedWorkflow && { sharedWorkflow }), tasks: expect.arrayContaining([expect.objectContaining({
                    id: 'focus', blockedBy: ['events'], baseFromTaskId: 'events',
                })]) }),
            }) }) }),
        }]);
        expect(hasWaitingSessionPlanOffer(AgentStateSchema.parse(JSON.parse(JSON.stringify(session.getAgentStateSnapshot()))), session.getMetadataSnapshot())).toBe(true);
        if (!held) return;
        if (personalDecision) {
            const owner = personalDecision === 'ownerStart' || personalDecision === 'decline';
            const approver = personalDecision === 'approverStart' || personalDecision === 'sharedApproverStart';
            const original = { modeId: 'plan', updatedAt: 1 };
            const afterPublish = readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {});
            const decision = personalDecision === 'decline' ? 'decline' : 'start';
            const responseId = '874dd532-c185-4832-87a2-184988343ca2';
            const respond = (answer: typeof decision | 'check_start') => offerRpc.handleRequest({
                method: `${sessionId}:session.planOffer.respond.v1`,
                params: { offerId: waiting?.offer.offerId, decision: answer, ...(answer !== 'decline' ? { responseId } : {}) },
                actingAccountId: owner ? 'session-owner' : 'writing-colleague',
                authorization: { kind: 'session.write', sessionId,
                    ...(owner ? { authority: 'sessionOwner' as const } : {}),
                    ...(approver ? { approveRuntimePermissions: true as const } : {}) },
                callerAuthority: 'present_user',
            }, undefined, 'authenticated_home_socket');
            if (personalDecision === 'sharedEditorStart' || personalDecision === 'sharedApproverStart') {
                const refusal = { ok: false, errorCode: 'plan_offer_response_forbidden' };
                expect.soft(await respond('check_start')).toEqual(refusal);
                expect.soft(await respond('start')).toEqual(refusal);
                expect.soft(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
                expect.soft(waitSettlements).toEqual([]);
                const row = waiting && retained.get(waiting.offer.offerId);
                if (!row) throw new Error('Expected the waiting plan in the transcript');
                expect(openSessionMessageContent({ ...crypto, content: row.content })).toMatchObject({
                    meta: { happier: { payload: { status: 'waiting' } } },
                });
                return;
            }
            if (decision === 'start') expect(await respond('check_start')).toEqual({ ok: true });
            expect(await respond(decision)).toEqual({ ok: true });
            expect(waitSettlements).toEqual([{ turnId: 'offer-turn', action: 'complete' }]);
            expect(afterPublish).toMatchObject(original);
            const afterAnswer = readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {});
            if (decision === 'start' && (owner || approver)) expect(afterAnswer?.modeId ?? null).toBeNull();
            else expect(afterAnswer).toEqual(afterPublish);
            return;
        }
        expect(nativeModes).toEqual(['plan']);
        expect(nativePrompts).toEqual([]);
        expect(readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {})?.modeId).toBe('plan');

        const method = `${sessionId}:session.planOffer.respond.v1`;
        const respond = (offerId: string | undefined, decision: 'start' | 'change' | 'decline', admitted = true, owner = false) => offerRpc.handleRequest({
            method, params: { offerId, decision },
            ...(admitted ? { actingAccountId: owner ? 'session-owner' : 'writing-colleague',
                authorization: { kind: 'session.write' as const, sessionId, ...(owner ? { authority: 'sessionOwner' as const } : {}) },
                callerAuthority: 'present_user' as const } : {}),
        }, undefined, 'authenticated_home_socket');
        expect(await respond(waiting?.offer.offerId, 'start', false)).toMatchObject({ ok: false, errorCode: 'plan_offer_response_forbidden' });
        expect(await respond(waiting?.offer.offerId, 'change')).toEqual({ ok: true });
        expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('changed');
        expect(waitSettlements).toEqual([{ turnId: 'offer-turn', action: 'complete' }]);
        expect(readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {})?.modeId).toBe('plan');
        for (const decision of ['start', 'change'] as const) {
            expect(await respond(waiting?.offer.offerId, decision)).toMatchObject({ ok: false, errorCode: 'plan_offer_stale' });
        }

        for (const replacement of ['replacement-1', 'replacement-2']) {
            turn = replacement;
            const next = await offer();
            expect(next, JSON.stringify(next)).not.toHaveProperty('isError', true);
        }
        const current = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1;
        expect(current?.offer.offerId).not.toBe(waiting?.offer.offerId);
        expect(await respond(waiting?.offer.offerId, 'start')).toMatchObject({ ok: false, errorCode: 'plan_offer_stale' });
        expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.offerId).toBe(current?.offer.offerId);
        if (encrypted && current) {
            rejectNextTranscriptWrite = true;
            expect(await respond(current.offer.offerId, 'start', true, true)).not.toMatchObject({ ok: true });
            const saved = retained.get(current.offer.offerId);
            if (!saved) throw new Error('Expected the waiting plan in the retained transcript');
            expect(openSessionMessageContent({ ...crypto, content: saved.content })).toMatchObject({
                meta: { happier: { payload: { status: 'waiting' } } },
            });
            expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
            expect(readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {})?.modeId).toBe('plan');
        }
        expect(await respond(current?.offer.offerId, 'start', true, true)).toEqual({ ok: true });
        expect(await respond(current?.offer.offerId, 'start', true, true)).toMatchObject({ ok: false, errorCode: 'plan_offer_stale', details: { status: 'started' } });
        const reopened = retained.get(current!.offer.offerId);
        if (!reopened) throw new Error('Expected the current plan in the reopened transcript');
        expect(reopened.content.t).toBe(encrypted ? 'encrypted' : 'plain');
        if (encrypted) expect(JSON.stringify(reopened.content)).not.toContain('Improve keyboard navigation');
        expect(openSessionMessageContent({ ...crypto, content: reopened.content })).toMatchObject({
            meta: { happier: { kind: 'session_plan_offer.v1', payload: { offerId: current?.offer.offerId, status: 'started' } } },
        });
        expect(hasWaitingSessionPlanOffer(AgentStateSchema.parse(JSON.parse(JSON.stringify(session.getAgentStateSnapshot()))), session.getMetadataSnapshot())).toBe(false);
        const rowStatuses = transcript.map(row => (row.meta as { happier: { payload: { status: string } } }).happier.payload.status);
        expect(rowStatuses).toEqual(['waiting', 'changed', 'waiting', 'replaced', 'waiting', 'replaced', 'started']);
        expect(session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('started');
        expect(readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {})?.modeId ?? null).toBeNull();
        expect(waitSettlements).toEqual([
            { turnId: 'offer-turn', action: 'complete' },
            { turnId: 'replacement-1', action: 'complete' },
            { turnId: 'replacement-2', action: 'complete' },
        ]);
        expect(nativeModes).toEqual(['plan']);
        expect(nativePrompts).toEqual([]);
    } finally {
        await client.close();
        await runtime.mcp.close();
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
    getMetadataSnapshot: () => createTestMetadata(),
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

it.each([
  ['plain', 'stop'], ['e2ee', 'stop'], ['plain', 'started'], ['e2ee', 'started'],
  ['plain', 'off'], ['e2ee', 'typed-refusal'], ['e2ee', 'reject'],
] as const)('waits for the Restricted %s member start: %s', async (encryptionMode, answer) => {
  const sessionId = 'guest-lead';
  let state: AgentState = { requests: {}, completedRequests: {} };
  const session = { sessionId, getAgentStateSnapshot: () => state,
    updateAgentState: (update: (current: AgentState) => AgentState) => { state = update(state); },
    updateAgentStateRequestSettlement: async (update: (current: AgentState) => AgentState) => {
      session.updateAgentState(update);
    } };
  const store = new AgentStateRequestStore({ session, logPrefix: '[guest-member]' });
  const lifetime = new AbortController();
  const adapter = createSessionActionConfirmationAdapter({ sessionId, store, sessionSignal: lifetime.signal,
    getAuthenticatedAccountId: async () => 'guest-account' });
  const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
    execute: async () => { throw new Error('The Restricted computer cannot start the guest’s member'); },
  });
  const runtime = createHappierMcpServer({ sessionId, rpcHandlerManager: rpc, updateMetadata() {},
    getMetadataSnapshot: () => createTestMetadata(),
    getServerBinding: () => ({ serverId: 'guest-home', serverUrl: 'https://guest-home.test' }),
    hasOwnerMetadataAuthority: () => false,
    getSignedSession: () => ({ sessionId, accountId: 'guest-account', encryptionMode, token: 'guest-session-token' }),
    getWorkDepth: () => 1, getHostTurnWorkDepth: () => 1,
    getRuntimeLifetimeSignal: () => lifetime.signal,
    getActiveTurnPermissionWitness: () => ({ turnId: 'guest-turn', inputId: 'guest-input',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } }),
    confirmSessionAction: (request, binding) => adapter.confirm(request, binding),
  }, { authorityScope: 'session', sessionCredentials: { token: 'guest-session-token', encryption: null },
    actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(
      createWithheldRequesterAccountSettings({ token: 'guest-session-token', encryption: null }, 1).settings.actionsSettingsV1),
  });
  const client = new Client({ name: 'guest-member', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let execution: Promise<unknown> | undefined;
  let settled: unknown;
  try {
    await runtime.mcp.connect(serverTransport);
    await client.connect(clientTransport);
    execution = client.callTool({ name: 'action_execute', arguments: {
      actionId: 'session.spawn_new', input: { directory: { kind: 'path', path: '/fixture' }, title: 'Review the test' },
    } }).then(result => { settled = result; return result; });
    await vi.waitFor(() => expect(store.listOutstandingRequests(), JSON.stringify(settled)).toHaveLength(1));
    expect(settled).toBeUndefined();
    expect(store.listOutstandingRequests()[0]).toMatchObject({
      kind: 'user_action', source: 'happier_action', turnId: 'guest-turn',
      responseTarget: { sessionId, actionId: 'session.spawn_new', runtimeAccountId: 'guest-account' },
    });
    const pending = store.listOutstandingRequests()[0]!;
    expect(pending.toolInput).toMatchObject({
      preview: { kind: 'member_start', workDepth: 2, input: { directory: { kind: 'path', path: '/fixture' } } },
    });
    if (answer === 'stop') {
      lifetime.abort();
    } else {
      const approved = answer === 'started' || answer === 'typed-refusal';
      await store.completeRequest({ requestId: pending.requestId,
        status: approved ? 'approved' : 'denied', decision: approved ? 'approved' : 'denied',
        extraCompletedFields: answer === 'started' ? { memberStartResult: { status: 'started', sessionId: 'new-member' } }
          : answer === 'off' || answer === 'typed-refusal' ? {
            memberStartResult: { status: 'refused', errorCode: answer === 'off' ? 'action_disabled' : 'target_unavailable' },
          } : {},
      });
    }
    const expected = answer === 'started' ? 'new-member' : answer === 'stop' ? 'approval_canceled'
      : answer === 'off' ? 'action_disabled' : answer === 'typed-refusal' ? 'target_unavailable' : 'approval_rejected';
    await expect(execution).resolves.toMatchObject({
      ...(answer === 'started' ? {} : { isError: true }),
      content: [expect.objectContaining({ type: 'text', text: expect.stringContaining(expected) })],
    });
    expect(store.listOutstandingRequests()).toHaveLength(0);
    expect(daemon.actionRequestCount).toBe(0);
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
