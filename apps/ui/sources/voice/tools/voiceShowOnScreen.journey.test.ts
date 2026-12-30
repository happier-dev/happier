/// <reference lib="dom" />
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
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
const machine = vi.hoisted(() => ({ answer: (_request: { sessionId: string; method: string; payload: unknown }): unknown => { throw new Error('no Machine'); }, atticListFails: false }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')>(),
    sessionRpcWithServerScope: async (request: Parameters<typeof machine.answer>[0]) => machine.answer(request),
    sessionRpcWithServerAccountScope: async (request: Parameters<typeof machine.answer>[0]) => machine.answer(request),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: async (request: { method: string; machineId: string; payload: unknown }) => {
        if (request.machineId === ATTIC) {
            if (request.method === 'daemon.executionRuns.list') {
                if (machine.atticListFails) throw new Error('Connection lost');
                return { runs: [{ ...LOOSE_RUN, happySessionId: null, pid: 2, updatedAtMs: 2 }] };
            }
            if (request.method === 'execution.run.get' && (request.payload as { runId: string }).runId === LOOSE_RUN.runId) return { run: LOOSE_RUN };
            throw new Error(`Unexpected Machine request ${request.method}`);
        }
        if (request.method === 'daemon.memory.status') return {
            v: 1, enabled: true, indexMode: 'deep', hintsIndexReady: true, deepIndexReady: true, activeIndexReady: true,
            embeddingsEnabled: false, embeddingsMode: 'disabled', embeddingsPresetId: null, embeddingsProviderKind: null,
            embeddingsModelId: null, embeddingsRuntimeState: 'unavailable', embeddingsUsingFallback: false,
            tier1DbPath: null, deepDbPath: null, tier1DbBytes: null, deepDbBytes: null, documentSearchSupported: true,
        };
        // The index holds a range of messages as one text, without the place of each.
        if (request.method === 'daemon.memory.search') return { v: 1, ok: true, documents: { state: 'ready' }, hits: [{ sessionId: 'amber-notes', seqFrom: 1, seqTo: 33,
            createdAtFromMs: 1, createdAtToMs: 1, score: 0.9, summary: Object.values(WORK['amber-notes'].messages).map(text => `User: ${text}`).join('\n') }] };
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
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const initial = storage.getState();

const MACHINE = 'desk-machine';
const SEARCH_ON = { 'memory.search': true };
const run = (runId: string, status: ExecutionRunPublicState['status'], display: string): ExecutionRunPublicState => ({
    runId, callId: `call-${runId}`, sidechainId: `side-${runId}`, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status, startedAtMs: 1,
    display: { title: display },
});
/** Two Sessions with a Run and a message of the same number each, so a wrong one shows. */
const WORK = {
    'blue-notes': { title: 'Blue notes', runs: [run('run-ok', 'succeeded', 'Review')], messages: { 3: 'The blue plan', 7: 'Ship blue' } },
    'red-notes': { title: 'Red notes', runs: [run('run-bad', 'failed', 'Review')], messages: { 4: 'Nothing here', 7: 'The red decision' } },
    'amber-notes': { title: 'Amber notes', runs: [], messages: { 1: 'When does the van leave for Oslo?', 14: 'Is the delivery on Thursday or on Friday?',
        25: 'Decided: we move the delivery to Oslo to Thursday, because the van is in repair.', 33: 'Thanks, that is all' } },
} as const;
type SessionId = keyof typeof WORK;
/** A Run without a Session, on another computer than the Sessions. */
const ATTIC = 'attic-machine';
const LOOSE_RUN: ExecutionRunPublicState = { ...run('run-loose', 'failed', 'Night check'), intent: 'task', startedAtMs: 2 };
const GONE = { ok: false, error: 'Not found', errorCode: 'execution_run_not_found' } as const;

/** One call as it runs. Only the model, whose tool calls the test supplies, the Home's HTTP and the Machine's socket are not real. */
async function startCall(privacy: Partial<typeof settingsDefaults.voice.privacy> = {}, { screenRefuses = false, attic = false, atticOffline = false } = {}) {
    const accountId = 'alice';
    const serverId = await home.addHome({ name: 'Studio', serverUrl: 'https://voice-shows.test', serverIdentityId: 'srv_voice_shows', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const voice = { ...settingsDefaults.voice, providerId: 'local_conversation' as const, privacy: { ...settingsDefaults.voice.privacy, shareRecentMessages: true, ...privacy } };
    const features = createRootLayoutFeaturesResponse({ features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } }, voice: { enabled: true } } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) home.answer(serverId, path, { body: features });
    home.answer(serverId, 'GET /v2/account/settings', { body: { content: { t: 'plain', v: { voice, featureToggles: SEARCH_ON } }, version: 1 } });
    const records = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
    home.answer(serverId, 'POST /v2/sessions/read-batch', { select: body => {
        const { sessionIds, includeTurns } = SessionReadBatchRequestV1Schema.parse(body);
        return { body: SessionReadBatchResponseV1Schema.parse({ results: sessionIds.map(sessionId => {
            const session = records.get(sessionId);
            return session ? { sessionId, detail: { status: 200, body: { session } },
                ...(includeTurns === false ? {} : { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } }) }
                : { sessionId, detail: { status: 404, body: { error: 'Session not found' } } };
        }) }) };
    } });
    const sessions = Object.fromEntries(Object.entries(WORK).map(([id, work]) => {
        const metadata = { path: `/work/${id}`, host: 'desk', machineId: MACHINE, summary: { text: work.title, updatedAt: 1 } };
        const session = createPlainSessionCurrentProjectionRecordFixture({ id, seq: 40, active: true, metadata });
        records.set(id, session);
        for (const query of ['', '?accessProjectionVersion=1']) {
            home.answer(serverId, `/v2/sessions/${id}${query}`, { body: { session } });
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
    const machines = attic ? [desk, createAnsweredMachineFixture({ id: ATTIC, kind: 'persistent', active: !atticOffline, activeAt: atticOffline ? 0 : Date.now() })] : [desk];
    storage.setState(state => ({ ...state, profileScope: scope, sessions, machines: Object.fromEntries(machines.map(row => [row.id, row])),
        machineListByServerId: { ...state.machineListByServerId, [serverId]: machines }, settings: { ...state.settings, featureToggles: { ...state.settings.featureToggles, ...SEARCH_ON }, voice: voice as typeof state.settings.voice } }));

    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());

    const opened: URL[] = [];
    const unmount = registerMountedWorkspaceAction(async ({ actionId, input }) => {
        if (actionId !== 'workspace.tabs.open') throw new Error(`Unexpected workspace request ${actionId}`);
        if (screenRefuses) return { ok: false, errorCode: 'workspace_destination_unavailable', error: 'workspace_destination_unavailable' };
        opened.push(new URL((input as { href: string }).href, 'https://app.test'));
        return { ok: true };
    });
    const boundSessionId = attic ? 'blue-notes' : null;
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
            handlers: createVoiceToolHandlers({ resolveSessionId: () => boundSessionId, currentServerId: scope.serverId, decisionLedger }),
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
        publishAppliedActiveServerRuntimeAvailability(false);
        storage.setState(initial, true);
        await home.reset();
    });

    // As the model calls it by itself: no Session, and a backend it made up from an id it had at hand.
    it.each([
        ['', {}],
        [', whatever backend was made up', { backendId: 'srv_voice_shows' }],
        [', whatever backend kind was made up', { backendTarget: { kind: 'machine', backendId: MACHINE } }],
    ])('opens the Run that failed, of the Session it belongs to%s', async (_name, madeUp) => {
        call = await startCall();
        const listed = await call.calls('listExecutionRuns', { status: 'failed', ...madeUp });
        expect(listed, JSON.stringify(listed)).toMatchObject({ status: 'success' });
        const runs: { sessionId: string; runId: string }[] = listed.output.runs;
        expect(runs).toEqual([{ runId: 'run-bad', sessionId: 'red-notes', intent: 'delegate', title: 'Review', status: 'failed', startedAtMs: 1 }]);
        const { sessionId, runId } = runs[0]!;
        const result = await call.calls('openSession', { sessionId, destination: { kind: 'run', runId } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(call.shown()).toEqual([{ path: '/session/red-notes/runs/run-bad', home: call.serverId, message: null }]);
    });

    // As the model calls it: with the id from the list alone, or with the Session beside it.
    it.each([
        ['without a Session, on another computer', 'run-loose', {}, 'Night check'],
        ['without a Session, said to have none', 'run-loose', { sessionId: null }, 'Night check'],
        ['of another Session than the one Voice works in', 'run-bad', {}, 'Review'],
        ['of the Session it is asked in', 'run-ok', {}, 'Review'],
    ])('reads a Run %s, by its id', async (_name, runId, scope, title) => {
        call = await startCall({}, { attic: true });
        const listed = await call.calls('listExecutionRuns', { status: 'failed' });
        expect(listed.output, JSON.stringify(listed)).toMatchObject({ total: 2, runs: [{ runId: 'run-loose' }, { runId: 'run-bad' }] });
        const read = await call.calls('getExecutionRun', { runId, ...scope });
        expect(read, JSON.stringify(read)).toMatchObject({ status: 'success', output: { run: { runId, display: { title } } } });
    });

    it('says that a Run nobody has is not there', async () => {
        call = await startCall({}, { attic: true });
        const read = await call.calls('getExecutionRun', { runId: 'run-old' });
        expect(read, JSON.stringify(read)).toMatchObject({ status: 'error', errorCode: 'execution_run_not_found' });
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

    it('reads the bound Session transcript when Voice omits the Session id', async () => {
        call = await startCall({}, { attic: true });
        const read = await call.calls('getSessionTranscript', { limit: 10 });
        expect(read, JSON.stringify(read)).toMatchObject({ status: 'success' });
        expect(JSON.stringify(read.output.items)).toContain('blue plan');
        expect(JSON.stringify(read.output.items)).not.toContain('decision');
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

    it('reports an incomplete Run list when a computer fails to answer', async () => {
        call = await startCall({}, { attic: true });
        const complete = await call.calls('listExecutionRuns', {});
        expect(complete.output).toMatchObject({ total: 3 });
        machine.atticListFails = true;
        try {
            const partial = await call.calls('listExecutionRuns', {});
            expect(partial).toMatchObject({ status: 'success', output: {
                incomplete: true, runs: expect.arrayContaining([expect.objectContaining({ runId: 'run-ok' })]),
            } });
            expect(partial.output).not.toHaveProperty('total');
        } finally {
            machine.atticListFails = false;
        }
    });

    it('reports an incomplete Run list when a known computer is offline', async () => {
        call = await startCall({}, { attic: true, atticOffline: true });
        const partial = await call.calls('listExecutionRuns', {});
        expect(partial).toMatchObject({ status: 'success', output: {
            incomplete: true, runs: expect.arrayContaining([expect.objectContaining({ runId: 'run-ok' })]),
        } });
        expect(partial.output).not.toHaveProperty('total');
    });

    it('lists the Runs of one Session when that Session is named', async () => {
        call = await startCall();
        const listed = await call.calls('listExecutionRuns', { sessionId: 'blue-notes' });
        expect(listed, JSON.stringify(listed)).toMatchObject({ status: 'success', output: { runs: [{ runId: 'run-ok' }] } });
        expect(JSON.stringify(listed)).not.toContain('run-bad');
    });

    const search = () => call.calls('memorySearch', { machineId: MACHINE,
        query: { v: 1, scope: { type: 'global' }, mode: 'auto', query: 'delivery Thursday', corpora: ['sessions', 'documents'] } });

    it('opens the message where it was decided from what the search found', async () => {
        call = await startCall();
        const found = await search();
        expect(found, JSON.stringify(found)).toMatchObject({ status: 'success' });
        const [hit] = found.output.hits;
        // The model knows the decision by its words, so the words have to come with their own place.
        const decision = hit.messages?.find(({ text }: { text: string }) => text.startsWith('Decided:'));
        expect(decision, JSON.stringify(found)).toBeDefined();
        const result = await call.calls('openSession', { sessionId: hit.sessionId, destination: { kind: 'message', seq: decision.seq } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(call.shown()).toEqual([{ path: '/session/amber-notes', home: call.serverId, message: '25' }]);
    });

    it('opens it on the device of the call when the model makes up a device', async () => {
        call = await startCall();
        const result = await call.calls('openSession', { presentation: 'main', clientId: 'voice', sessionId: 'amber-notes', destination: { kind: 'message', seq: 25 } });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' });
        expect(call.shown()).toEqual([{ path: '/session/amber-notes', home: call.serverId, message: '25' }]);
    });

    // As the model calls it by itself, in a call that no Session is bound to.
    it.each([
        ['no scope and a field that does not exist', { corpora: ['sessions', 'documents'], minItems: 1, query: 'delivery Thursday', v: 1, mode: 'auto' }],
        ['no scope and a field that does not exist, Sessions only', { minItems: 1, v: 1, corpora: ['sessions'], query: 'Thursday', mode: 'auto' }],
        ['only no scope', { corpora: ['sessions', 'documents'], query: 'delivery Thursday', v: 1, mode: 'auto' }],
        ['only a field that does not exist', { corpora: ['sessions', 'documents'], minItems: 1, query: 'delivery Thursday', v: 1, mode: 'auto', scope: { type: 'global' } }],
    ])('finds where it was decided with %s', async (_name, query) => {
        call = await startCall();
        const found = await call.calls('memorySearch', { machineId: MACHINE, query });
        expect(found, JSON.stringify(found)).toMatchObject({ status: 'success', output: { hits: [{ sessionId: 'amber-notes',
            messages: expect.arrayContaining([expect.objectContaining({ seq: 25 })]) }] } });
    });

    it('finds the place without the words while messages are not shared', async () => {
        call = await startCall({ shareRecentMessages: false });
        const found = await search();
        expect(found.output.hits[0].messages.map(({ seq }: { seq: number }) => seq), JSON.stringify(found)).toEqual([14, 25]);
        expect(JSON.stringify(found)).not.toContain('Thursday');
    });

    it('says that only the start is known when no message of the hit can be read', async () => {
        call = await startCall();
        home.answer(call.serverId, 'GET /v1/sessions/amber-notes/messages', { status: 500, body: { error: 'unavailable' } });
        const found = await search();
        const [hit] = found.output.hits;
        expect(hit, JSON.stringify(found)).toMatchObject({ seqFrom: 1, summary: expect.stringContaining('Decided:'), messageUnknown: expect.any(String) });
        expect(hit.messages).toBeUndefined();
    });
});
