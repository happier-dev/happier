import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { NATIVE_TOOL_APPROVAL_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import type { Message } from '@happier-dev/session-core/messages';
import {
    captureSemanticSessionFollowRuleSourceEvidenceV1,
    type SessionFollowRuleSourceEvidenceV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionFollowSelectedDeliveryV1, type FollowEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import type { AgentState } from '@/api/types';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { prepareAcpTranscriptDispatch } from '@/api/session/outbound/transcriptDispatch';
import type { CommittedTranscriptMessageOptions } from '@/api/session/transcriptPort';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { normalizeAskUserQuestionInputForPublication } from '../../../../../packages/plugins/claude/src/agent/permissions/askUserQuestion';
import { createNativeAgentSessionServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { requestNativePermissionDecision } from '@/session/services/pluginSessionHandleCapabilities';
import { buildClaudePermissionChoices } from '../../../../../packages/plugins/claude/src/agent/permissions/permissionChoices';
import {
    buildClaudeUnifiedDialogQuestion,
    createClaudeUnifiedUnrecognizedDialogNotice,
    type ClaudeUnifiedVisibleDialog,
} from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/dialogRegistry';
import {
    CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE,
    CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
} from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/constants';
import { registerCodexAppServerInteractionHandlers } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/interactions';
import type { DisposableCodexAppServerClient } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/client';
import { createContextFixture } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import { createOpenCodeServerClient, type OpenCodeRuntimeFetch } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeServerClient';
import { createOpenCodeServerRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/runtime';
import { ProviderEnforcedPermissionHandler } from './providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from './testkit/serverBoundPermissionRpcHandlerManager';

const requestId = 'toolu_write';
const input = { file_path: '/workspace/notes.txt', content: 'hello' };

/** Only the Session transport is replaced: rows and Agent state are what Home would relay. */
class RecordingSession {
    sessionId = 'shared-session';
    rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(this.sessionId);
    agentState: AgentState = { requests: {}, completedRequests: {} };
    rows: NormalizedMessage[] = [];
    toolMaps = { toolCallCanonicalNameByProviderAndId: new Map(), permissionToolCallRawInputByProviderAndId: new Map(),
        toolCallInputByProviderAndId: new Map() };
    getServerBinding() { return { serverId: 'test-home' }; }
    getMetadataSnapshot() { return null; }
    getAgentStateSnapshot() { return this.agentState; }
    updateAgentState(updater: (state: AgentState) => AgentState) { this.agentState = updater(this.agentState); }
    async updateAgentStateRequestSettlement(updater: (state: AgentState) => AgentState) { this.updateAgentState(updater); }
    write(body: ACPMessageData, localId: string, createdAt: number, meta?: Record<string, unknown>, provider = 'claude') {
        const { content } = prepareAcpTranscriptDispatch({ provider, body, localId, ...(meta ? { meta } : {}), ...this.toolMaps,
            // As in the real Session: the Agent's own rows name their source, the request store's rows do not.
            ...(provider === 'claude' ? { source: { protocol: 'acp', agent: { pluginId: 'claude', localId: 'claude' } } as const } : {}) });
        const seq = this.rows.length + 1;
        const row = normalizeRawMessage(localId, localId, createdAt, JSON.parse(JSON.stringify(content)), { seq });
        if (row) this.rows.push(row);
    }
    async enqueueAgentMessageCommitted(provider: string, body: ACPMessageData, options: CommittedTranscriptMessageOptions) {
        this.write(body, options.localId, options.createdAt ?? Date.now(), options.meta, provider);
        return { persisted: true, delivered: true };
    }
}

/** Records what reaches the lead at the committed-source transport boundary. */
class RecordingWorkerSession extends RecordingSession {
    constructor(private readonly managerSessionId: string) { super(); }
    leadAlerts: Array<{ sessionId: string; requestId: string; event: FollowEventV1 }> = [];

    captureSessionFollowRuleEvidence(event: FollowEventV1) {
        return captureSemanticSessionFollowRuleSourceEvidenceV1({
            serverId: this.getServerBinding().serverId, ownerAccountId: 'owner', origin: { kind: 'none' }, event,
        });
    }

    notifySessionFollowRuleRequestCommitted({ requestId, evidence }: {
        requestId: string; evidence: SessionFollowRuleSourceEvidenceV1;
    }) {
        const delivery = resolveSessionFollowSelectedDeliveryV1({
            policies: [DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1.managerPolicy], event: evidence.event, ownWorker: true,
        });
        if (delivery) this.leadAlerts.push({ sessionId: this.managerSessionId, requestId, event: evidence.event });
    }
}

const approverFacts = {
    sessionId: 'shared-session', active: true, agentState: null, permissionRelationship: 'sharedApprover' as const,
    actionConfirmations: null, presentationCompletedRequests: null,
    projected: { permissionCount: 1, userActionCount: null, observedAt: null },
};

const questionFacts = {
    ...approverFacts, projected: { permissionCount: null, userActionCount: 1, observedAt: null },
};

function createQuestionHandler(session: RecordingSession) {
    return new ProviderEnforcedPermissionHandler(
        session as unknown as ConstructorParameters<typeof ProviderEnforcedPermissionHandler>[0], { logPrefix: '[Shared question]' });
}

function askClaudeDialog(handler: ProviderEnforcedPermissionHandler, dialog: ClaudeUnifiedVisibleDialog, id: string, turnId: string) {
    const pending = requestNativePermissionDecision({
        permissionHandler: handler, owner: { kind: 'plugin', pluginId: 'claude' },
        permissionContext: { turnId, causalPermissionAuthority: null },
        request: {
            provider: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
            source: CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE,
            requestId: id,
            ...(dialog.kind === 'native' ? { toolCallId: dialog.occurrenceId } : {}),
            toolName: 'AskUserQuestion',
            input: buildClaudeUnifiedDialogQuestion(dialog).input,
        },
    });
    void pending.catch(() => undefined);
    return pending;
}

function writeToolCall(session: RecordingSession) {
    session.write({ type: 'tool-call', callId: requestId, id: 'call', name: 'Write', input }, 'call', Date.now() - 5);
}

function writeToolResult(session: RecordingSession, output: string) {
    session.write({ type: 'tool-result', callId: requestId, id: 'result', output }, 'result', Date.now() + 5,
        { source: 'runtime', runtimeEventKind: 'tool-result' });
}

/** One person's open App: applies each new row once and keeps the latest version of every message. */
function openTranscript(session: RecordingSession, readAgentState: () => AgentState | null = () => null) {
    const state = createReducer();
    const messages = new Map<string, Message>();
    let applied = 0;
    return () => {
        for (const message of reducer(state, session.rows.slice(applied), readAgentState()).messages) messages.set(message.id, message);
        applied = session.rows.length;
        return [...messages.values()];
    };
}

function toolMessages(messages: readonly Message[]) {
    return messages.flatMap(message => message.kind === 'tool-call' ? [message.tool] : []);
}

function ask(session: RecordingSession) {
    const handler = new ProviderEnforcedPermissionHandler(
        session as unknown as ConstructorParameters<typeof ProviderEnforcedPermissionHandler>[0], { logPrefix: '[Shared approver]' });
    const pending = handler.handleToolCall(requestId, 'Write', input, {
        source: NATIVE_TOOL_APPROVAL_REQUEST_SOURCE,
        nativeChoices: buildClaudePermissionChoices({ requestId, toolName: 'Write', toolInput: input, allowSessionPersistence: true }),
    });
    void pending.catch(() => undefined);
    return { handler, pending };
}

function answerAsColleague(session: RecordingSession, choiceId: 'allow' | 'deny') {
    const approved = choiceId === 'allow';
    return session.rpcHandlerManager.handlers.get('session.permission.respond')!(
        { ...buildSessionPermissionRespondRpcParamsV1({ id: requestId, approved, decision: approved ? 'approved' : 'denied' }),
            nativeChoice: { requirementId: requestId, choiceId } },
        { signal: new AbortController().signal, authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
            actor: { kind: 'accountUser', accountId: 'colleague', relationship: 'sharedApprover' } } });
}

beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ scopeKey: 'shared-approver', source: 'network', settingsVersion: 1, settings: accountSettingsParse({}),
        rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
        promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
});
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

describe('a request in a shared Session', () => {
    it('keeps an unrecognized Claude terminal notice out of the transcript and the colleague form', async () => {
        const session = new RecordingSession();
        const handler = createQuestionHandler(session);
        const id = 'unrecognized-dialog';
        const pending = askClaudeDialog(handler, createClaudeUnifiedUnrecognizedDialogNotice(), id, 'claude-turn');
        try {
            await vi.waitFor(() => expect(session.agentState.requests).toHaveProperty(id));
            expect.soft(session.rows).toHaveLength(0);
            expect(listPendingRequests(questionFacts, openTranscript(session)())).toEqual([]);
        } finally {
            await handler.reset();
            await pending.catch(() => undefined);
        }
    });

    it('keeps a Codex secret question with no tool-call ID out of the transcript', async () => {
        const session = new RecordingSession();
        const handler = createQuestionHandler(session);
        const lifetime = new AbortController();
        const requestHandlers = new Map<string, Parameters<DisposableCodexAppServerClient['registerRequestHandler']>[1]>();
        const client: DisposableCodexAppServerClient = {
            registerRequestHandler(method, handle) {
                requestHandlers.set(method, handle);
                return () => { requestHandlers.delete(method); };
            },
            registerNotificationHandler: () => () => {},
            onNativeEvent: () => () => {},
            onExit: () => () => {},
            launchFeatures: {},
            request: async () => ({}),
            notify: async () => {},
            dispose: async () => {},
        };
        const { interactions } = createNativeAgentSessionServices({
            permissionHandler: handler, sessionId: session.sessionId, pluginId: 'happier.agent.codex', contributionId: 'codex',
            runtimeId: 'codex-runtime', occurrenceId: 'occurrence-1', isCurrent: () => true, signal: lifetime.signal,
        });
        registerCodexAppServerInteractionHandlers({ client, ui: interactions, getThreadId: () => 'thread' });
        const pending = requestHandlers.get('item/tool/requestUserInput')!({
            threadId: 'thread', questions: [{ id: 'secret', question: 'Private Codex prompt', isSecret: true }],
        }, { id: 'codex-rpc' });
        try {
            await vi.waitFor(() => expect(Object.values(session.agentState.requests ?? {})).toMatchObject([
                { arguments: { questions: [{ question: 'Private Codex prompt', isSecret: true }] } },
            ]));
            expect.soft(session.rows).toHaveLength(0);
            expect(listPendingRequests(questionFacts, openTranscript(session)())).toEqual([]);
        } finally {
            lifetime.abort();
            await handler.reset();
            await pending;
        }
    });

    it.each([
        { child: true, turnId: 'opencode-turn' },
        { child: true, turnId: null },
        { child: false, turnId: null },
    ])('keeps an OpenCode question without a main tool row off the shared transcript (helper: $child, turn: $turnId)',
        async ({ child, turnId }) => {
            const leadSessionId = 'lead-session';
            const session = new RecordingWorkerSession(leadSessionId);
            const handler = createQuestionHandler(session);
            const lifetime = new AbortController();
            const rootId = 'native-root';
            const childId = 'native-helper';
            const nativeSessionId = child ? childId : rootId;
            const nativeRequestId = 'native-question';
            const callId = 'question-call';
            const questions = [{ header: 'Label', question: 'Choose a label', options: [{ label: 'Amber' }] }];
            const { interactions } = createNativeAgentSessionServices({
                permissionHandler: handler, sessionId: session.sessionId, pluginId: 'happier.agent.opencode',
                contributionId: 'opencode', runtimeId: 'opencode-runtime', occurrenceId: 'occurrence-1',
                isCurrent: () => !lifetime.signal.aborted, signal: lifetime.signal, readObservedActiveTurnId: () => turnId,
            });
            const request = vi.fn<OpenCodeRuntimeFetch>(async ({ url, method }) => {
                const path = new URL(url, 'http://localhost').pathname;
                const body = method === 'POST' && path === '/session' ? { id: rootId } : [];
                return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(body),
                    json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
            });
            const client = createOpenCodeServerClient({
                dialect: 'v1', transport: { request, fetch: async () => new Response() },
            });
            const context = createContextFixture({ managedServerBaseUrl: 'http://localhost' });
            const runtime = createOpenCodeServerRuntime({
                ctx: { ...context, ui: { askQuestions: interactions.askQuestions } },
                directory: '/repo', happierSessionId: session.sessionId, client, dialect: 'v1',
                mcpRegistration: Promise.resolve({ requiredHappier: { status: 'ready' }, registeredServers: [] }),
                mcpProjection: { registrations: [], requiredHappierServerName: null, requiredHappierConfigurationPresent: false },
            });
            const stop = runtime.subscribeRuntimeEvents(event => {
                if (event.kind === 'transcript-agent-message-committed') {
                    // This subscriber replaces the transport. The Agent supplies the original row and its scope.
                    session.write(event.body as ACPMessageData, event.localId, event.emittedAtMs,
                        event.meta as Record<string, unknown> | undefined, event.agentId);
                }
            });
            let pending: Promise<void> | undefined;
            try {
                await runtime.openSession({ kind: 'create' });
                if (turnId) runtime.beginTurnLifecycle(turnId);
                if (child) await runtime.handleProviderEvent({ type: 'session.created', properties: {
                    info: { id: childId, parentID: rootId },
                } });
                await runtime.handleProviderEvent({ type: 'message.part.updated', properties: {
                    part: { type: 'tool', id: 'tool-part', sessionID: nativeSessionId, messageID: 'assistant-message',
                        callID: callId, tool: 'question', state: { status: 'running', input: { questions } } },
                } });

                const colleague = openTranscript(session);
                const before = colleague();
                const baselineRows = [...session.rows];
                if (child) expect(baselineRows).toMatchObject([{
                    sidechainId: childId, content: [{ id: callId, type: 'tool-call' }],
                }]);
                else expect(baselineRows).toEqual([]);

                pending = runtime.handleProviderEvent({ type: 'question.asked', properties: {
                    id: nativeRequestId, sessionID: nativeSessionId, tool: { callID: callId }, questions,
                } });
                await vi.waitFor(() => expect(session.agentState.requests).toHaveProperty(callId));
                const stored = session.agentState.requests![callId]!;
                if (child && turnId) {
                    const socket = createApiSessionSocketStub();
                    const worker = new ApiSessionClient('fixture-token', createPlainSessionFixture({
                        id: session.sessionId, agentState: session.agentState, agentStateVersion: 1,
                    }), {
                        metadataAuthority: { kind: 'owner', credentials: { token: 'fixture-token', encryption: null } },
                        getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                        durableMutationDeliveryInitiallyActive: false,
                        transport: { serverId: 'test-home', serverUrl: 'https://test-home.invalid',
                            createSessionSocketTransport: () => ({
                                socket: socket as unknown as ReturnType<SessionClientTransport['createSessionSocketTransport']>['socket'],
                                transport: createSocketTransportAdapter(socket),
                            }),
                        },
                    });
                    try {
                        expect.soft(session.leadAlerts).toMatchObject([{
                            sessionId: leadSessionId, requestId: callId, event: { kind: 'needs_you' },
                        }]);
                        expect.soft(worker.isForegroundTurnWaitingForPerson(turnId)).toBe(true);
                    } finally {
                        await worker.close();
                    }
                }
                expect.soft(session.rows).toEqual(baselineRows);
                expect.soft(colleague()).toEqual(before);
                expect.soft(listPendingRequests({
                    ...questionFacts,
                    projected: { permissionCount: 1, userActionCount: 1, observedAt: null },
                }, colleague())).toEqual([]);

                const answer = session.rpcHandlerManager.handlers.get('session.user_action.answer')!;
                expect(await answer({
                    id: callId, turnId: stored.turnId, requestCreatedAt: stored.createdAt,
                    approved: true, answers: { [`${callId}:0`]: ['Cerulean'] },
                }, {
                    signal: lifetime.signal, callerAuthority: 'present_user',
                    authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
                        actor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } },
                })).toBeUndefined();
                await pending;
                expect(request).toHaveBeenCalledWith(expect.objectContaining({
                    method: 'POST', url: `/question/${nativeRequestId}/reply`, body: JSON.stringify({ answers: [['Cerulean']] }),
                }));
                expect.soft(session.rows).toEqual(baselineRows);
                expect.soft(colleague()).toEqual(before);
            } finally {
                lifetime.abort();
                await handler.reset();
                await pending;
                stop();
                await runtime.resetOrDisposeRuntime();
            }
        });

    it.each([
        { custom: true, order: 'before' },
        { custom: true, order: 'after' },
        { custom: false, order: 'before' },
    ])('shows admitted question answers to a colleague with no Agent State ($custom, tool call $order publication)', async ({ custom, order }) => {
        const session = new RecordingSession();
        const colleague = openTranscript(session);
        const id = 'toolu_ask';
        const turnId = 'claude-turn';
        const raw = { questions: [{ question: 'Where should we go?', options: [
            { label: 'Paris', ...(custom ? {} : { preview: 'A preview of Paris' }) }, { label: 'Nice' },
        ] }] };
        const offered = normalizeAskUserQuestionInputForPublication('AskUserQuestion', {
            questions: [{ ...raw.questions[0], required: false, multiSelect: custom }],
        }, { native: true });
        const dialog: ClaudeUnifiedVisibleDialog = {
            kind: 'native', dialogId: 'ask_user_question', occurrenceId: id, toolName: 'AskUserQuestion',
            toolInput: raw, questions: (offered as { questions: unknown[] }).questions, responseLocation: 'app_and_terminal',
            owner: null, questionId: 'q', requestReason: 'claude_native_question', header: 'Claude question',
            question: '', options: [],
        };
        let snapshots = 0;
        const writeCall = () => {
            const localId = `question-call:${++snapshots}`;
            session.write(
                { type: 'tool-call', callId: id, id: localId, name: 'AskUserQuestion', input: raw },
                localId, Date.now(), {
                    source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: turnId, runtimeToolSnapshotV1: { v: 1, mode: 'full' },
                },
            );
        };
        const handler = createQuestionHandler(session);
        const expectForm = (messages: readonly Message[]) => {
            const requests = listPendingRequests(questionFacts, messages);
            expect(requests.map(request => request.id)).toEqual([id]);
            expect(toolMessages(messages)).toHaveLength(1);
            for (const toolInput of [requests[0]?.arguments, toolMessages(messages)[0]?.input]) {
                expect(buildAgentRequestSemanticSummary({ toolName: 'AskUserQuestion', kind: 'user_action', toolInput }).questions)
                    .toMatchObject([{ allowCustom: custom, required: false, selection: custom ? 'multiple' : 'single' }]);
            }
        };
        if (order === 'before') {
            writeCall();
            colleague();
        }
        const pending = askClaudeDialog(handler, dialog, id, turnId);
        try {
            await vi.waitFor(() => expect(session.agentState.requests).toHaveProperty(id));
            const publishedOffer = session.rows.find(row => row.localId?.startsWith('permission-request:'));
            expect(publishedOffer).toBeDefined();
            expect.soft(JSON.stringify(publishedOffer)).not.toContain('Where should we go?');
            expect.soft(JSON.stringify(publishedOffer)).not.toContain('Paris');
            if (order === 'after') {
                expect(buildAgentRequestSemanticSummary({
                    toolName: 'AskUserQuestion', kind: 'user_action', toolInput: toolMessages(colleague())[0]?.input,
                }).questions).toEqual([]);
                writeCall();
            }
            expectForm(colleague());
            expectForm(openTranscript(session)());
            writeCall();
            expectForm(colleague());
        } finally { await handler.reset(); }
    });

    it.each(['before', 'after'] as const)('reaches a colleague who may approve, whose answer settles it (tool call %s the request)', async order => {
        const session = new RecordingSession();
        const colleague = openTranscript(session);
        if (order === 'before') writeToolCall(session);
        const { handler, pending } = ask(session);
        try {
            if (order === 'after') writeToolCall(session);
            expect(listPendingRequests(approverFacts, colleague())).toEqual([expect.objectContaining({
                id: requestId, tool: 'Write', kind: 'permission', arguments: expect.objectContaining(input),
                nativeChoiceAvailability: expect.arrayContaining([{ choiceId: 'allow', allowed: true }]),
            })]);

            expect(await answerAsColleague(session, 'allow')).toBeUndefined();
            await expect(pending).resolves.toMatchObject({ decision: 'approved' });
            expect(listPendingRequests(approverFacts, colleague())).toEqual([]);
            // The answer starts the tool; only its own result finishes it.
            expect(toolMessages(colleague())).toMatchObject([{ state: 'running', permission: { status: 'approved' } }]);

            writeToolResult(session, 'File written');
            expect(toolMessages(colleague())).toMatchObject([{ state: 'completed', result: expect.objectContaining({ message: 'File written' }) }]);
            const reopened = openTranscript(session)();
            expect(toolMessages(reopened)).toMatchObject([{ state: 'completed', result: expect.objectContaining({ message: 'File written' }), permission: { status: 'approved' } }]);
            expect(listPendingRequests(approverFacts, reopened)).toEqual([]);
        } finally { await handler.reset(); }
    });

    it.each(['denied', 'canceled'] as const)('leaves the colleague after it was %s', async outcome => {
        const session = new RecordingSession();
        const colleague = openTranscript(session);
        writeToolCall(session);
        const { handler } = ask(session);
        try {
            expect(listPendingRequests(approverFacts, colleague())).toHaveLength(1);
            if (outcome === 'denied') await answerAsColleague(session, 'deny');
            else await handler.abortPendingRequestsAndFlush('Turn stopped');
            expect(listPendingRequests(approverFacts, colleague())).toEqual([]);
            expect(toolMessages(colleague())).toMatchObject([{ state: 'error', permission: { status: outcome } }]);
        } finally { await handler.reset(); }
    });

    it('stays one card for the owner, also after reopening', async () => {
        const session = new RecordingSession();
        const owner = openTranscript(session, () => session.agentState);
        const ownerFacts = () => ({ ...approverFacts, agentState: session.agentState, permissionRelationship: 'owner' as const,
            presentationCompletedRequests: session.agentState.completedRequests ?? null });
        writeToolCall(session);
        const { handler, pending } = ask(session);
        try {
            expect(toolMessages(owner())).toHaveLength(1);
            expect(listPendingRequests(ownerFacts(), owner())).toMatchObject([{ id: requestId }]);
            expect(toolMessages(openTranscript(session, () => session.agentState)())).toHaveLength(1);

            await answerAsColleague(session, 'allow');
            await pending;
            expect(listPendingRequests(ownerFacts(), owner())).toEqual([]);
            expect(toolMessages(owner())).toMatchObject([{ state: 'running', permission: { status: 'approved' } }]);
        } finally { await handler.reset(); }
    });
});
