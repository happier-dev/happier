import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ resolveState: () => ({ contentLength: 286, scrollLength: 286 }) });
});

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const appStateAddListener = vi.hoisted(() => vi.fn(() => ({ remove: vi.fn() })));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                                            Platform: {
                                                OS: 'web',
                                            },
                                            AppState: {
                                                currentState: 'active',
                                                addEventListener: appStateAddListener,
                                            },
                                        }
    );
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/track/tracking', () => ({ tracking: null }));

const requestMock = vi.hoisted(() => vi.fn());

const machineExternalSessionTranscriptPageMock = vi.hoisted(() => vi.fn());
const machineExternalSessionTranscriptReadAfterMock = vi.hoisted(() => vi.fn());

import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';

let accountConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

async function restorePagingAccount() {
    const machine = MachinePublishedRowV1Schema.parse({ ...createOnlineMachine('machine-1'),
        metadata: null, daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    installDisconnectedServerSocketBoundary((socket) => {
        // Keep real SDK/host RPC codecs and replace only the remote ACK boundary.
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            if (!payload || typeof payload !== 'object' || !('method' in payload)
                || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Malformed test RPC');
            const method = payload.method.slice(payload.method.indexOf(':') + 1);
            const result = method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE
                ? await machineExternalSessionTranscriptPageMock(payload.params)
                : method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER
                    ? await machineExternalSessionTranscriptReadAfterMock(payload.params)
                    : { ok: false, errorCode: 'agent_unavailable', error: 'Unavailable fixture RPC' };
            return { ok: true, result };
        });
    });
    accountConnection = await restoreServerAccountForTest({
        serverUrl: 'https://paging.example.test',
        request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                id => id === machine.id ? machine : null);
            if (url.pathname === '/v1/machines/machine-1') return Response.json({ machine });
            if (url.pathname.endsWith('/messages')) return requestMock(url.pathname + url.search, init);
            return Response.json({}, { status: 404 });
        },
    });
}

afterEach(async () => {
    await accountConnection?.dispose();
    accountConnection = undefined;
});

function plainChildContent() {
    return { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: 'child', sidechainId: 'tool_task_1' } } } };
}

import { storage } from './domains/state/storage';
import { getPersistenceStorage } from './domains/state/persistenceStorage';
import type { Machine, Session } from './domains/state/storageTypes';

const initialStorageState = storage.getState();

function createSession(params: { sessionId: string }): Session {
    const now = Date.now();
    return {
        id: params.sessionId,
        encryptionMode: 'plain',
        seq: 0,
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function createOnlineMachine(machineId: string): Machine {
    const now = Date.now();
    return {
        id: machineId,
        storageMode: 'plain',
        seq: 0,
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        revokedAt: null,
        metadata: null,
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

function createLiveAgentSession(sessionId: string): Session {
    return {
        ...createSession({ sessionId }),
        currentStorageState: 'machine_only',
        metadata: {
            path: '',
            host: '',
            machineId: 'machine-1',
            externalSessionV1: {
                v: 1,
                agentId: 'codex',
                machineId: 'machine-1',
                remoteSessionId: 'vendor-session-1',
                source: { kind: 'codexHome', home: 'user' },
                linkedAtMs: 1,
                qualifiedIdentity: {
                    v: 1,
                    agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    source: { kind: 'codexHome', contractVersion: 1 },
                },
            },
        },
    };
}

function agentToolCallItem(id: string, callId: string) {
    return {
        id,
        createdAtMs: 10,
        raw: {
            role: 'agent',
            content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'tool-call', callId, name: 'SubAgent', id },
            },
        },
    };
}

function agentChildMessageItem(id: string, sidechainId: string, message: string) {
    return {
        id,
        createdAtMs: 5,
        sidechainId,
        raw: {
            role: 'agent',
            content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'message', message },
            },
        },
    };
}

/** `fetchMessages` is Sync-private; this narrow alias reaches it without a broad `any`. */
type SyncTranscriptFetchTestAccess = Readonly<{
    fetchMessages: (sessionId: string) => Promise<void>;
}>;

function readSidechainRowCount(sessionId: string, sidechainId: string): number {
    const sidechains = storage.getState().sessionMessages[sessionId]?.reducerState?.sidechains;
    return sidechains?.get(sidechainId)?.length ?? 0;
}

describe('sync sidechain paging', () => {
    beforeEach(async () => {
        storage.setState(initialStorageState, true);
        getPersistenceStorage().clearAll();
        appStateAddListener.mockClear();
        requestMock.mockReset();

        await restorePagingAccount();

        storage.getState().applySessions([createSession({ sessionId: 's1' })]);
        storage.getState().resetSessionMessages('s1');

    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('fetches sidechain latest page without marking the main transcript as loaded', async () => {
        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    messages: [
                        {
                            id: 'm1',
                            seq: 123,
                            localId: null,
                            sidechainId: 'tool_task_1',
                            content: plainChildContent(),
                            createdAt: 1,
                            updatedAt: 1,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                    nextAfterSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const { sync } = await import('./sync');
        expect(storage.getState().sessionMessages['s1']?.isLoaded ?? false).toBe(false);

        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_1');

        expect(requestMock).toHaveBeenCalledTimes(1);
        const requestedPath = requestMock.mock.calls[0]?.[0];
        expect(String(requestedPath)).toContain('/v1/sessions/s1/messages?');
        expect(String(requestedPath)).toContain('scope=sidechain');
        expect(String(requestedPath)).toContain('sidechainId=tool_task_1');

        expect(storage.getState().sessionMessages['s1']?.isLoaded ?? false).toBe(false);
    });

    it('reopens a stored side question after its Session arrives and pages by the question’s own id', async () => {
        const sessionId = 'cold-session';
        const sidechainId = 'subagent_run_side_question_example';
        const { sync } = await import('./sync');
        const { useSessionSidechainMessages } = await import('./domains/state/storage');
        const { renderHook } = await import('@/dev/testkit');
        const { createAppSidechainHistoryLoader } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { readSideQuestionAnswer } = await import('./domains/session/subagents/sideQuestions/sessionSideQuestionActions');

        const cursors = [null, '9', '6'];
        const paths: Array<string | null> = [];
        requestMock.mockImplementation((path: string) => {
            const url = new URL(path, 'https://paging.example.test');
            const beforeSeq = url.searchParams.get('beforeSeq');
            expect(url.pathname).toBe(`/v1/sessions/${sessionId}/messages`);
            expect(url.searchParams.get('scope')).toBe('sidechain');
            expect(url.searchParams.get('sidechainId')).toBe(sidechainId);
            expect(url.searchParams.has('afterSeq')).toBe(false);
            expect(beforeSeq).toBe(cursors[paths.length]);
            paths.push(beforeSeq);
            const seq = beforeSeq === null ? 9 : Number(beforeSeq) - 3;
            return Response.json({
                messages: [{
                    id: `answer-${seq}`, seq, localId: null, sidechainId, createdAt: seq, updatedAt: seq,
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude',
                        data: { type: 'message', message: `Answer ${seq}`, sidechainId } } } },
                }],
                hasMore: seq > 3, nextBeforeSeq: seq > 3 ? seq : null, nextAfterSeq: null,
            });
        });

        const firstRead = await sync.ensureSidechainMessagesLoaded(sessionId, sidechainId);
        storage.getState().applySessions([createSession({ sessionId })]);
        const chat = await renderHook(() => readSideQuestionAnswer(useSessionSidechainMessages(sessionId, sidechainId)));
        try {
            await act(async () => { await sync.ensureSidechainMessagesLoaded(sessionId, sidechainId); });
            expect(chat.getCurrent()).toBe('Answer 9');
            expect(firstRead).toBe('not_ready');
            const loadOlder = createAppSidechainHistoryLoader(sessionId, sidechainId);
            await act(async () => {
                expect(await loadOlder()).toMatchObject({ loaded: 1, hasMore: true });
                expect(await loadOlder()).toMatchObject({ loaded: 1, hasMore: false });
            });
            expect(chat.getCurrent()?.match(/Answer [369]/g)).toEqual(['Answer 3', 'Answer 6', 'Answer 9']);
            expect(paths).toEqual(cursors);
        } finally {
            await chat.unmount();
        }
    });

    it('does not refetch sidechain latest page when pagination state is already initialized', async () => {
        requestMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    messages: [
                        {
                            id: 'm1',
                            seq: 123,
                            localId: null,
                            sidechainId: 'tool_task_1',
                            content: plainChildContent(),
                            createdAt: 1,
                            updatedAt: 1,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                    nextAfterSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const { sync } = await import('./sync');

        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_1');
        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_1');

        expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('does not refetch sidechain latest page when the sidechain is currently empty', async () => {
        requestMock.mockImplementation(async () => {
            return new Response(
                JSON.stringify({
                    messages: [],
                    hasMore: false,
                    nextBeforeSeq: null,
                    nextAfterSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
        });

        const { sync } = await import('./sync');

        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_empty');
        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_empty');

        expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('catches up a retained sidechain on renewed demand only after the known Session head advances', async () => {
        const sidechainId = 'tool_task_1';
        const row = (seq: number) => ({
            id: `child-${seq}`, seq, localId: null, sidechainId,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude',
                data: { type: 'message', message: `answer-${seq}`, sidechainId } } } },
            createdAt: seq, updatedAt: seq,
        });
        let latestSeq = 3;
        requestMock.mockImplementation(async (path: string) => {
            const afterSeq = new URL(path, 'https://paging.example.test').searchParams.get('afterSeq');
            return Response.json({
                messages: afterSeq === '3' ? [row(4)] : afterSeq === '4' ? [row(5)]
                    : [row(2), row(3), ...(latestSeq === 5 ? [row(4), row(5)] : [])],
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: afterSeq === '3' ? 4 : null,
            });
        });
        const { sync } = await import('./sync');
        storage.getState().applySessions([{ ...createSession({ sessionId: 's1' }), seq: 3 }]);
        await sync.ensureSidechainMessagesLoaded('s1', sidechainId);
        expect(readSidechainRowCount('s1', sidechainId)).toBe(2);
        await sync.ensureSidechainMessagesLoaded('s1', sidechainId);
        expect(requestMock).toHaveBeenCalledTimes(1);

        // While the view is away, the durable Session head advances without materializing its body.
        latestSeq = 5;
        storage.getState().applySessions([{ ...storage.getState().sessions.s1!, seq: latestSeq }]);
        expect(readSidechainRowCount('s1', sidechainId)).toBe(2);
        expect(await sync.ensureSidechainMessagesLoaded('s1', sidechainId)).toBe('loaded');
        expect(storage.getState().sessionMessages.s1?.reducerState.sidechains.get(sidechainId)?.map(row => row.text))
            .toEqual(['answer-2', 'answer-3', 'answer-4', 'answer-5']);
        await sync.ensureSidechainMessagesLoaded('s1', sidechainId);
        expect(requestMock).toHaveBeenCalledTimes(3);
        expect(requestMock.mock.calls.slice(1).map(([path]) => new URL(path, 'https://paging.example.test').searchParams.get('afterSeq')))
            .toEqual(['3', '4']);
        expect(storage.getState().sessionMessages.s1?.isLoaded ?? false).toBe(false);
    });

    it.each(['Run transcript', 'cold link'] as const)('reopens an attached Run helper from the %s', async entry => {
        const { sync } = await import('./sync');
        const { SESSION_MESSAGES_PAGE_SIZE } = await import('@happier-dev/protocol/sessions/messages/sessionMessagesPageV1');
        const { projectSidechainMessages } = await import('@happier-dev/session-core/reducer');
        const { createAppSidechainHistoryLoader } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { resolveToolTranscriptSidechainId } = await import('@/components/tools/shell/views/resolveToolTranscriptSidechainId');
        const runId = 'attached-run-chain';
        const helperId = 'native-helper-chain';
        const requests: Array<[string | null, string | null]> = [];
        const row = (seq: number, sidechainId: string, data: object) => ({
            id: 'm-' + seq, seq, localId: null, sidechainId, createdAt: seq, updatedAt: seq,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'qwen', data } } },
        });
        const helperLaunch = row(1, runId, { type: 'tool-call', callId: 'native-launch', name: 'SubAgent', input: { sidechainId: helperId } });
        const helperAnswer = row(2, helperId, { type: 'message', message: 'Older helper answer' });
        const latest = Array.from({ length: SESSION_MESSAGES_PAGE_SIZE }, (_, index) =>
            row(index + 3, helperId, { type: 'message', message: 'Helper history ' + index }));
        const helperResult = row(latest.length + 4, runId, {
            type: 'tool-result', callId: 'native-launch', output: { status: 'completed' },
        });
        const runProgress = row(helperResult.seq - 1, runId, { type: 'thinking', text: 'Waiting for the helper' });
        const page = (messages: readonly object[], nextBeforeSeq: number | null = null, nextAfterSeq: number | null = null) =>
            Response.json({ messages, nextBeforeSeq, hasMore: nextBeforeSeq !== null || nextAfterSeq !== null, nextAfterSeq });
        requestMock.mockImplementation((path: string) => {
            const url = new URL(path, 'https://paging.example.test');
            if (url.pathname !== '/v1/sessions/s1/messages') return Response.json({}, { status: 404 });
            const scope = url.searchParams.get('scope');
            if (scope === 'all' && url.searchParams.get('messageId') === helperLaunch.id) return page([helperLaunch]);
            if (scope === null || scope === 'main') return page([]);
            if (scope !== 'sidechain') return Response.json({}, { status: 404 });
            const id = url.searchParams.get('sidechainId');
            const before = url.searchParams.get('beforeSeq');
            const after = url.searchParams.get('afterSeq');
            if (id === runId && after !== null) {
                requests.push([id, `after:${after}`]);
                if (after === String(helperLaunch.seq)) {
                    return page([runProgress], null, runProgress.seq);
                }
                if (after === String(helperResult.seq - 1)) return page([helperResult]);
                return Response.json({}, { status: 404 });
            }
            requests.push([id, before]);
            if (id === runId && before === null) {
                return page([
                    helperLaunch,
                    runProgress,
                    helperResult,
                    row(helperResult.seq + 1, runId, { type: 'message', message: 'Run answer' }),
                ]);
            }
            if (id === helperId && before === null) return page(latest, latest[0].seq);
            if (id === helperId && before === String(latest[0].seq)) return page([helperAnswer]);
            return Response.json({}, { status: 404 });
        });
        const read = (id: string) => projectSidechainMessages(storage.getState().sessionMessages.s1!.reducerState, id);

        if (entry === 'cold link') {
            await sync.loadOlderMessages('s1', { routeMessageId: 'server:m-1' });
        } else {
            expect(await sync.ensureSidechainMessagesLoaded('s1', runId)).toBe('loaded');
        }
        const launch = (storage.getState().sessionMessages.s1?.reducerState
            ? read(runId)
            : []).find(message => message.kind === 'tool-call');
        if (launch?.kind !== 'tool-call') throw new Error('The saved Run did not contain the helper launch');
        expect(launch.children).toEqual([]);

        const { useMessage, useResolvedSessionMessageRouteId } = await import('@/sync/store/hooks');
        const { buildMessageRouteId, buildToolCallMessageRouteId } = await import('@happier-dev/session-core/messages');
        const routeId = buildToolCallMessageRouteId({ toolId: launch.tool.id, fallbackMessageId: buildMessageRouteId(launch) });
        if (!routeId?.startsWith('server:')) throw new Error('The saved helper launch did not open its committed route');
        const detail = await renderHook(() => {
            const messageId = useResolvedSessionMessageRouteId('s1', routeId);
            return useMessage('s1', messageId ?? routeId, { includeSidechainTool: true });
        });
        const openedLaunch = detail.getCurrent();
        await detail.unmount();
        expect(openedLaunch).toMatchObject({ id: launch.id, kind: 'tool-call', tool: { state: 'completed' } });
        if (openedLaunch?.kind !== 'tool-call') throw new Error('The helper detail route did not read the saved launch');
        const openedId = resolveToolTranscriptSidechainId({ tool: openedLaunch.tool, normalizedToolName: openedLaunch.tool.name });
        if (openedId === null) throw new Error('The saved helper launch did not open a sidechain');
        expect(await sync.ensureSidechainMessagesLoaded('s1', openedId)).toBe('loaded');
        expect(read(openedId)).toHaveLength(SESSION_MESSAGES_PAGE_SIZE);
        expect(await createAppSidechainHistoryLoader('s1', openedId)()).toEqual({ loaded: 1, hasMore: false, status: 'no_more' });

        expect(requests).toEqual([
            ...(entry === 'Run transcript'
                ? [[runId, null]]
                : [[runId, `after:${helperLaunch.seq}`], [runId, `after:${helperResult.seq - 1}`]]),
            [helperId, null],
            [helperId, String(latest[0].seq)],
        ]);
        expect(read(openedId)).toHaveLength(SESSION_MESSAGES_PAGE_SIZE + 1);
        expect(read(openedId).filter(message => message.kind === 'agent-text' && message.text === 'Older helper answer')).toHaveLength(1);
        expect(read(runId).filter(message => message.kind === 'agent-text').map(message => message.text))
            .toEqual(entry === 'Run transcript' ? ['Waiting for the helper', 'Run answer'] : ['Waiting for the helper']);
    });

    it('automatically pages a folded sidechain measured before the opening read publishes its cursor', async () => {
        const sessionId = 's1';
        const sidechainId = 'tool_task_1';
        const { sync } = await import('./sync');
        const { ChainTranscriptList } = await import('@/components/sessions/transcript/ChainTranscriptList');
        const { createAppSidechainHistoryLoader } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { makeToolCall } = await import('@/dev/testkit');
        const firstPage = createDeferred<Response>();
        const paths: string[] = [];
        requestMock.mockImplementation((path: string) => {
            paths.push(path);
            if (paths.length === 1) return firstPage.promise;
            return Response.json({
                messages: [{
                    id: 'older-answer', seq: 10, localId: null, sidechainId,
                    content: plainChildContent(), createdAt: 1, updatedAt: 1,
                }],
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
        });
        const opening = sync.ensureSidechainMessagesLoaded(sessionId, sidechainId);
        await vi.waitFor(() => expect(paths).toHaveLength(1));

        const loadOlder = vi.fn(createAppSidechainHistoryLoader(sessionId, sidechainId));
        const source = createTestSessionTranscriptSource({ sessionId, history: { loadOlder } });
        const screen = await renderScreen(wrapWithSessionTranscriptSource(
            React.createElement(ChainTranscriptList, {
                sessionId, datasetKey: sidechainId, metadata: null, loadOlder,
                interaction: { canSendMessages: false, canApprovePermissions: false },
                messages: Array.from({ length: 50 }, (_, index) => ({
                    kind: 'tool-call' as const, id: 'tool-' + index, localId: null, createdAt: index + 20,
                    tool: makeToolCall({ name: 'Other', createdAt: index + 20 }), children: [],
                })),
            }),
            source,
        ));
        try {
            const list = screen.findByType('LegendList');
            expect(list.props.data.length).toBeLessThan(50);
            let host = list.parent;
            while (host && host.type !== View) host = host.parent;
            expect(host?.props.onLayout).toBeTypeOf('function');
            await act(async () => {
                host!.props.onLayout({ nativeEvent: { layout: { height: 286 } } });
                list.props.onLoad({ elapsedTimeInMs: 0 });
            });
            expect(loadOlder).toHaveBeenCalledTimes(1);
            expect(paths).toHaveLength(1);

            await act(async () => {
                firstPage.resolve(Response.json({
                    messages: [{
                        id: 'latest', seq: 107, localId: null, sidechainId,
                        content: plainChildContent(), createdAt: 2, updatedAt: 2,
                    }],
                    hasMore: true, nextBeforeSeq: 107, nextAfterSeq: null,
                }));
                expect(await opening).toBe('loaded');
                expect(await loadOlder.mock.results[0]?.value).toEqual({ loaded: 1, hasMore: false, status: 'no_more' });
            });

            expect(paths.map(path => new URL(path, 'https://paging.example.test').searchParams.get('beforeSeq')))
                .toEqual([null, '107']);
            expect(readSidechainRowCount(sessionId, sidechainId)).toBe(2);
        } finally {
            firstPage.resolve(Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null }));
            await opening;
            await screen.unmount();
        }
    });

    it('uses nextBeforeSeq from the latest sidechain page as the cursor for older paging', async () => {
        requestMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        messages: [
                            {
                                id: 'm_new',
                                seq: 200,
                                localId: null,
                                sidechainId: 'tool_task_1',
                                content: plainChildContent(),
                                createdAt: 1,
                                updatedAt: 1,
                            },
                            {
                                id: 'm_oldest_in_page',
                                seq: 51,
                                localId: null,
                                sidechainId: 'tool_task_1',
                                content: plainChildContent(),
                                createdAt: 1,
                                updatedAt: 1,
                            },
                        ],
                        hasMore: true,
                        nextBeforeSeq: 51,
                        nextAfterSeq: null,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        messages: [],
                        hasMore: false,
                        nextBeforeSeq: null,
                        nextAfterSeq: null,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                ),
            );

        const { sync } = await import('./sync');

        await sync.ensureSidechainMessagesLoaded('s1', 'tool_task_1');
        await sync.loadOlderSidechainMessages('s1', 'tool_task_1');

        expect(requestMock).toHaveBeenCalledTimes(2);
        const olderPath = String(requestMock.mock.calls[1]?.[0] ?? '');
        expect(olderPath).toContain('scope=sidechain');
        expect(olderPath).toContain('sidechainId=tool_task_1');
        expect(olderPath).toContain('beforeSeq=51');
    });
});

describe('sync live-Agent sidechain demand', () => {
    beforeEach(async () => {
        storage.setState(initialStorageState, true);
        getPersistenceStorage().clearAll();
        appStateAddListener.mockClear();
        requestMock.mockReset();
        machineExternalSessionTranscriptPageMock.mockReset();
        machineExternalSessionTranscriptReadAfterMock.mockReset();

        await restorePagingAccount();

        storage.getState().applyMachines([createOnlineMachine('machine-1')], false);
        storage.getState().applySessions([createLiveAgentSession('s-live')]);
        storage.getState().resetSessionMessages('s-live');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('hydrates a sidechain from the Agent global cursor instead of the server sidechain scope', async () => {
        // The parent SubAgent tool call is in the bounded latest Agent page; its child rows
        // are one older Agent page back. This is the ordinary Codex root-family layout.
        machineExternalSessionTranscriptPageMock
            .mockResolvedValueOnce({
                ok: true,
                items: [agentToolCallItem('parent-1', 'tool_task_1')],
                nextCursor: 'older-1',
                tailCursor: 'tail-1',
                hasMore: true,
            })
            .mockResolvedValueOnce({
                ok: true,
                items: [agentChildMessageItem('child-1', 'tool_task_1', 'child output')],
                nextCursor: null,
                hasMore: false,
            });
        machineExternalSessionTranscriptReadAfterMock.mockResolvedValue({
            ok: true,
            items: [],
            nextCursor: 'tail-1',
        });

        const { sync } = await import('./sync');
        await (sync as unknown as SyncTranscriptFetchTestAccess).fetchMessages('s-live');
        expect(readSidechainRowCount('s-live', 'tool_task_1')).toBe(0);

        let status = await sync.ensureSidechainMessagesLoaded('s-live', 'tool_task_1');
        for (let attempt = 0; attempt < 5 && status !== 'loaded'; attempt += 1) {
            status = await sync.ensureSidechainMessagesLoaded('s-live', 'tool_task_1');
        }

        expect(status).toBe('loaded');
        // The server `/messages` sidechain scope is not peer authority for a live Agent:
        // its persisted rows are filtered out, so calling it can only report a false empty.
        expect(requestMock.mock.calls.map((call) => String(call[0]))
            .filter((path) => path.includes('scope=sidechain'))).toEqual([]);
        expect(readSidechainRowCount('s-live', 'tool_task_1')).toBeGreaterThan(0);
    });

    it('routes older sidechain paging through the one Agent global cursor', async () => {
        machineExternalSessionTranscriptPageMock
            .mockResolvedValueOnce({
                ok: true,
                items: [agentToolCallItem('parent-1', 'tool_task_1')],
                nextCursor: 'older-1',
                tailCursor: 'tail-1',
                hasMore: true,
            })
            .mockResolvedValueOnce({
                ok: true,
                items: [agentChildMessageItem('child-1', 'tool_task_1', 'older child output')],
                nextCursor: 'older-2',
                hasMore: true,
            });
        machineExternalSessionTranscriptReadAfterMock.mockResolvedValue({
            ok: true,
            items: [],
            nextCursor: 'tail-1',
        });

        const { sync } = await import('./sync');
        await (sync as unknown as SyncTranscriptFetchTestAccess).fetchMessages('s-live');

        const result = await sync.loadOlderSidechainMessages('s-live', 'tool_task_1');

        expect(result).toMatchObject({ loaded: 1, hasMore: true, status: 'loaded' });
        expect(machineExternalSessionTranscriptPageMock.mock.calls[1]?.[0])
            .toMatchObject({ direction: 'older', cursor: 'older-1' });
        expect(requestMock.mock.calls.map((call) => String(call[0]))
            .filter((path) => path.includes('scope=sidechain'))).toEqual([]);
        expect(readSidechainRowCount('s-live', 'tool_task_1')).toBeGreaterThan(0);
    });

    it.each([
        { conversation: 'whole', pages: [false], offersOlder: false },
        { conversation: 'longer', pages: [true, false], offersOlder: true },
    ])('offers older messages in a Session forked from a $conversation Agent transcript only while the Agent has some', async ({ pages, offersOlder }) => {
        const remaining = [...pages];
        machineExternalSessionTranscriptPageMock.mockImplementation(async () => {
            const hasMore = remaining.shift() === true;
            return { ok: true, items: [agentToolCallItem(`page-${remaining.length}`, `call-${remaining.length}`)],
                hasMore, nextCursor: hasMore ? 'older-1' : null, tailCursor: 'tail-1', truncated: false };
        });
        requestMock.mockImplementation(async () => Response.json({ messages: [], hasMore: false, nextBeforeSeq: null }));
        const { sync } = await import('./sync');
        const access = sync as unknown as SyncTranscriptFetchTestAccess & { activeServerSessionIds: Set<string>; hasFetchedSessionsSnapshotForActiveServer: boolean };
        const serverId = accountConnection!.serverId;
        storage.getState().applySessions([
            { ...createLiveAgentSession('s-live'), serverId },
            { ...createSession({ sessionId: 'child' }), serverId, metadata: { path: '', host: '',
                forkV1: { v: 1, parentSessionId: 's-live', parentCutoffSeqInclusive: 1, createdAtMs: 1, strategy: 'replay' } } },
        ]);
        access.activeServerSessionIds = new Set(['s-live', 'child']);
        access.hasFetchedSessionsSnapshotForActiveServer = true;
        await access.fetchMessages('s-live');
        await access.fetchMessages('child');

        expect(sync.getSessionOlderMessagesAvailability('child')).toBe(offersOlder);
        expect(await sync.loadOlderMessagesForkAware('child')).toEqual({ loaded: pages.length - 1, hasMore: false, status: 'no_more' });
        expect(sync.getSessionOlderMessagesAvailability('child')).toBe(false);
        expect(machineExternalSessionTranscriptPageMock).toHaveBeenCalledTimes(pages.length);
    });
});
