import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountSettingsParse, buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol';
import { NATIVE_TOOL_APPROVAL_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import type { Message } from '@happier-dev/session-core/messages';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import type { AgentState } from '@/api/types';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { prepareAcpTranscriptDispatch } from '@/api/session/outbound/transcriptDispatch';
import type { CommittedTranscriptMessageOptions } from '@/api/session/transcriptPort';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { buildClaudePermissionChoices } from '../../../../../packages/plugins/claude/src/agent/permissions/permissionChoices';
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

const approverFacts = {
    sessionId: 'shared-session', active: true, agentState: null, permissionRelationship: 'sharedApprover' as const,
    actionConfirmations: null, presentationCompletedRequests: null,
    projected: { permissionCount: 1, userActionCount: null, observedAt: null },
};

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
