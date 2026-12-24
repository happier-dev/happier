/// <reference lib="dom" />
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { VoiceRealtimeJsonValue, VoiceRealtimeToolResultV1 } from '@happier-dev/protocol/voice/realtime/events';
import type { VoiceRealtimeCanonicalEvent } from '@happier-dev/plugin-sdk/voice/client';

import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsDefaults } from '@/sync/domains/settings/settings';

// The socket to the Session's Machine is the network boundary. Everything that decides what to ask it stays real.
const machine = vi.hoisted(() => ({ answer: (_request: { sessionId: string; method: string; payload: unknown }): unknown => { throw new Error('no Machine'); } }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')>(),
    sessionRpcWithServerScope: async (request: Parameters<typeof machine.answer>[0]) => machine.answer(request),
    sessionRpcWithServerAccountScope: async (request: Parameters<typeof machine.answer>[0]) => machine.answer(request),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: async (request: { method: string }) => {
        if (request.method !== 'daemon.executionRuns.list') throw new Error(`Unexpected Machine request ${request.method}`);
        return { runs: Object.entries(WORK).flatMap(([happySessionId, work]) => work.runs.map(entry => ({ ...entry, happySessionId, pid: 1, updatedAtMs: 1 }))) };
    },
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { createVoiceToolHandlers } = await import('./handlers');
const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
const { createVoiceConversationController } = await import('../runtime/controller/VoiceConversationController');
const { createSdkHandleConnection } = await import('../runtime/connection/VoiceRealtimeConnection');
const { createOpenAiRealtimeProtocolAdapter } = await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
const { readVoicePrivacySettings } = await import('@/sync/domains/settings/readVoicePrivacySettings');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storage');
const initial = storage.getState();

const MACHINE = 'desk-machine';
const run = (runId: string, status: ExecutionRunPublicState['status'], display: string): ExecutionRunPublicState => ({
    runId, callId: `call-${runId}`, sidechainId: `side-${runId}`, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status, startedAtMs: 1,
    display: { title: display },
});
/** Two Sessions with a Run and a message of the same number each, so a wrong one shows. */
const WORK = {
    'blue-notes': { title: 'Blue notes', runs: [run('run-ok', 'succeeded', 'Review')], messages: { 3: 'The blue plan', 7: 'Ship blue' } },
    'red-notes': { title: 'Red notes', runs: [run('run-bad', 'failed', 'Review')], messages: { 4: 'Nothing here', 7: 'The red decision' } },
} as const;
type SessionId = keyof typeof WORK;
const GONE = { ok: false, error: 'Not found', errorCode: 'execution_run_not_found' } as const;

/** One call as it runs. Only the model, whose tool calls the test supplies, the Home's HTTP and the Machine's socket are not real. */
async function startCall(privacy: Partial<typeof settingsDefaults.voice.privacy> = {}, { screenRefuses = false } = {}) {
    const accountId = 'alice';
    const serverId = await home.addHome({ name: 'Studio', serverUrl: 'https://voice-shows.test', serverIdentityId: 'srv_voice_shows', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const voice = { ...settingsDefaults.voice, providerId: 'local_conversation' as const, privacy: { ...settingsDefaults.voice.privacy, shareRecentMessages: true, ...privacy } };
    const features = createRootLayoutFeaturesResponse({ features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } }, voice: { enabled: true } } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) home.answer(serverId, path, { body: features });
    home.answer(serverId, 'GET /v2/account/settings', { body: { content: { t: 'plain', v: { voice } }, version: 1 } });
    const sessions = Object.fromEntries(Object.entries(WORK).map(([id, work]) => {
        const metadata = { path: `/work/${id}`, host: 'desk', machineId: MACHINE, summary: { text: work.title, updatedAt: 1 } };
        for (const query of ['', '?accessProjectionVersion=1']) {
            home.answer(serverId, `/v2/sessions/${id}${query}`, { body: { session: createPlainSessionCurrentProjectionRecordFixture({ id, active: true, metadata }) } });
        }
        home.answer(serverId, `GET /v1/sessions/${id}/messages`, { select: (_body, request) => {
            const query = new URL(request.url).searchParams;
            const [after, before, limit] = ['afterSeq', 'beforeSeq', 'limit'].map(name => query.has(name) ? Number(query.get(name)) : null);
            const rows = Object.entries(work.messages).map(([seq, text]) => ({ id: `${id}-message-${seq}`, localId: null, seq: Number(seq), createdAt: 1,
                messageRole: 'user' as const, content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text } } } }))
                .filter(row => (after == null || row.seq > after) && (before == null || row.seq < before));
            const messages = after == null ? rows.reverse().slice(0, limit ?? undefined) : rows.slice(0, limit ?? undefined);
            return { body: SessionMessagesPageV1Schema.parse({ messages, hasMore: messages.length < rows.length, nextBeforeSeq: null,
                nextAfterSeq: after != null && messages.length < rows.length ? messages.at(-1)!.seq : null }) };
        } });
        return [id, createSessionFixture({ id, serverId: scope.serverId, active: true, encryptionMode: 'plain', metadata,
            viewer: createSessionViewerFixture({ follow: { follows: true, notificationLevel: 'all_messages', includeInVoice: true } }) })];
    }));
    home.answer(serverId, '/v2/sessions/gone-notes', { status: 404, body: { error: 'Session not found' } });
    home.answer(serverId, '/v2/sessions/gone-notes?accessProjectionVersion=1', { status: 404, body: { error: 'Session not found' } });
    machine.answer = ({ sessionId, method, payload }) => {
        if (!(sessionId in WORK)) throw Object.assign(new Error('Method not available'), { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
        const { runs } = WORK[sessionId as SessionId];
        if (method === 'execution.run.list') return { runs };
        if (method !== 'execution.run.get') throw new Error(`Unexpected Machine request ${method}`);
        const found = runs.find(candidate => candidate.runId === (payload as { runId: string }).runId);
        return found ? { run: found } : GONE;
    };
    // The Machine's records of finished Runs, asked when its live Session doesn't have the Run.
    await answerExternalActionAccountForHome(home, serverId, { machineId: MACHINE, tokenEpoch: 0, requesterInvocation: 'optional',
        actionId: 'execution.run.get', execute: async () => GONE, failure: () => GONE });
    const desk = createAnsweredMachineFixture({ id: MACHINE, kind: 'persistent', active: true, activeAt: Date.now() });
    storage.setState(state => ({ ...state, profileScope: scope, sessions, machines: { [MACHINE]: desk },
        machineListByServerId: { ...state.machineListByServerId, [serverId]: [desk] }, settings: { ...state.settings, voice: voice as typeof state.settings.voice } }));

    const opened: URL[] = [];
    const unmount = registerMountedWorkspaceAction(async ({ actionId, input }) => {
        if (actionId !== 'workspace.tabs.open') throw new Error(`Unexpected workspace request ${actionId}`);
        if (screenRefuses) return { ok: false, errorCode: 'workspace_destination_unavailable', error: 'workspace_destination_unavailable' };
        opened.push(new URL((input as { href: string }).href, 'https://app.test'));
        return { ok: true };
    });
    let deliver: (event: VoiceRealtimeJsonValue) => void = () => {};
    let answer: (results: readonly VoiceRealtimeToolResultV1[]) => void = () => {};
    let continued = () => {};
    const controller: ReturnType<typeof createVoiceConversationController> = createVoiceConversationController({
        adapter: { ...createOpenAiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) }), id: 'shows',
            turnControls: { cancelResponse: 'unsupported', truncatePlayback: 'unsupported', clearInput: false, stopSession: true, resumption: 'none', exactMessage: false },
            decodeControl: event => [event as VoiceRealtimeCanonicalEvent],
            prepare: async () => ({ kind: 'prepared', session: { config: {}, safeMetadata: null } }) },
        machine: { connecting() {}, connected() {}, ending() {}, disconnected() {}, failed() {} },
        createConnection: async () => createSdkHandleConnection({ driver: {
            open: async ({ onControl }) => { deliver = onControl; }, close: async () => {}, sendControl: async () => {} } }),
        isSelectionCurrent: () => true, onCanonicalEvent: async () => {},
        createToolBarrier: ({ decisionLedger }) => createRealtimeToolBarrierForVoiceHandlers({
            handlers: createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId, decisionLedger }),
            readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
            submitResults: async (_id, results) => { answer(results); },
            continueResponse: async (_id, _signal, turnOrigin, personTurnSeq) => {
                await controller.sendClientControl({}, { turnOrigin, continuation: true, personTurnSeq });
                continued();
            } }),
    });
    expect(await controller.start({ controlSessionId: 'shows' })).toEqual({ status: 'connected' });
    deliver({ type: 'input_transcript_finished' });
    let reply = 0;
    return {
        /** Where the screen went, as the route it now shows. */
        shown: () => opened.map(url => ({ path: url.pathname, home: url.searchParams.get('serverId'), message: url.searchParams.get('jumpSeq') })),
        serverId: scope.serverId,
        async calls(toolName: string, args: Record<string, unknown>): Promise<Record<string, any>> { // Untyped tool-result JSON.
            const responseId = `reply-${++reply}`;
            const answered = new Promise<readonly VoiceRealtimeToolResultV1[]>(resolve => { answer = resolve; });
            const goesOn = new Promise<void>(resolve => { continued = resolve; });
            deliver({ type: 'response_created', responseId });
            deliver({ type: 'tool_calls', responseId, calls: [{ v: 1, responseId, callId: `call-${reply}`, toolName, order: 0, arguments: args as VoiceRealtimeJsonValue }] });
            const [result] = await answered;
            deliver({ type: 'response_finished', responseId });
            await goesOn;
            return result!;
        },
        async end() { unmount(); await controller.stop(); },
    };
}

describe('Voice shows a Run or a message on the screen', () => {
    let call: Awaited<ReturnType<typeof startCall>>;
    beforeEach(async () => { await home.reset(); });
    afterEach(async () => {
        await call.end();
        storage.setState(initial, true);
        await home.reset();
    });

    it('opens the Run that failed, of the Session it belongs to', async () => {
        call = await startCall();
        // The person named no Session: the refusal says where the Runs of all of them are listed.
        const refused = await call.calls('listExecutionRuns', { status: 'failed' });
        expect(refused, JSON.stringify(refused)).toMatchObject({ status: 'error', errorCode: 'execution_run_target_not_selected' });
        const [, optionsSourceId] = /"optionsSourceId":"([^"]+)"/.exec(refused.errorDetails.nextStep) ?? [];
        const listed = await call.calls('action_execute', { actionId: 'action.options.resolve', input: { optionsSourceId } });
        expect(listed, JSON.stringify(listed)).toMatchObject({ status: 'success' });
        const runs: { sessionId: string; runId: string; status: string }[] = listed.output.result.executionRunDetails;
        expect(runs.map(({ sessionId, status }) => [sessionId, status])).toEqual([['blue-notes', 'succeeded'], ['red-notes', 'failed']]);
        const { sessionId, runId } = runs.find(({ status }) => status === 'failed')!;
        const result = await call.calls('openSession', { sessionId, destination: { kind: 'run', runId } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(call.shown()).toEqual([{ path: '/session/red-notes/runs/run-bad', home: call.serverId, message: null }]);
    });

    it('opens the message it found, of the Session it belongs to', async () => {
        call = await startCall();
        const read = await call.calls('getSessionTranscript', { sessionId: 'red-notes' });
        const item = read.output.items.find((candidate: { text?: string }) => candidate.text?.includes('decision'));
        expect(item, JSON.stringify(read)).toBeDefined();
        const result = await call.calls('openSession', { sessionId: 'red-notes', destination: { kind: 'message', seq: item.seq } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(call.shown()).toEqual([{ path: '/session/red-notes', home: call.serverId, message: '7' }]);
    });

    it('shows a message by its place while messages are not shared, and learns no text', async () => {
        call = await startCall({ shareRecentMessages: false });
        const result = await call.calls('openSession', { sessionId: 'blue-notes', destination: { kind: 'message', seq: 3 } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(JSON.stringify(result)).not.toContain('blue plan');
        expect(call.shown()).toEqual([{ path: '/session/blue-notes', home: call.serverId, message: '3' }]);
    });

    it.each([
        ['a Run of another Session', 'blue-notes', { kind: 'run', runId: 'run-bad' }, 'execution_run_not_found'],
        ['a message that is gone', 'red-notes', { kind: 'message', seq: 5 }, 'session_message_not_found'],
        ['a message of a Session the person cannot open', 'gone-notes', { kind: 'message', seq: 7 }, 'target_unavailable'],
        ['a Run of a Session the person cannot open', 'gone-notes', { kind: 'run', runId: 'run-bad' }, 'target_unavailable'],
        ['a Run that is gone, asked for in its own window', 'red-notes', { kind: 'run', runId: 'run-old' }, 'execution_run_not_found', 'window'],
    ])('refuses %s and leaves the screen alone', async (_name, sessionId, destination, errorCode, presentation?: string) => {
        call = await startCall();
        const result = await call.calls('openSession', { sessionId, destination, ...(presentation ? { presentation } : {}) });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'error', errorCode });
        expect(call.shown()).toEqual([]);
    });

    it('does not say it is open when the screen stayed where it was', async () => {
        call = await startCall({}, { screenRefuses: true });
        const result = await call.calls('openSession', { sessionId: 'red-notes', destination: { kind: 'message', seq: 7 } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'error', errorCode: 'navigation_failed' });
    });

    it('says how to name the Session when no Run list can be chosen', async () => {
        call = await startCall();
        const result = await call.calls('listExecutionRuns', {});
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'error', errorCode: 'execution_run_target_not_selected' });
        expect(JSON.stringify(result)).toContain('listSessions');
        expect(JSON.stringify(result)).toContain('sessionId');
    });
});
