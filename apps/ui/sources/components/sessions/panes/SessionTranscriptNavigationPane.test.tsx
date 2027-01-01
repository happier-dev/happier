import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, invokeTestInstanceHandler, renderScreen, createRootLayoutFeaturesResponse, createSessionFixture, createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import type { Message } from "@happier-dev/session-core/messages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const persistedStorage = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return persistedStorage.get(key);
        }

        set(key: string, value: string) {
            persistedStorage.set(key, value);
        }

        delete(key: string) {
            persistedStorage.delete(key);
        }

        getAllKeys() {
            return [...persistedStorage.keys()];
        }

        clearAll() {
            persistedStorage.clear();
        }
    }

    return { MMKV };
});

const transcriptState = vi.hoisted(() => ({
    ids: [] as string[],
    messagesById: {} as Record<string, Message>,
    isLoaded: true,
}));

installNavigationCommonModuleMocks({
    // The real typography owner: the pane's states render the shared state composition, whose graph
    // reads the full Typography module (weights, mono), not a two-function stub.
    typography: async () => vi.importActual('@/constants/Typography'),
    storage: async (importOriginal) => importOriginal(),
});

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const { installSessionPaneRuntimeTestHarness } = await import('./sessionPaneRuntimeTestHarness');
const { storage } = await import('@/sync/domains/state/storage');
const request = vi.fn<(url: RequestInfo | URL) => Promise<Response | undefined>>();
const runtime = installSessionPaneRuntimeTestHarness({
    sessionId: 'session-1',
    features: () => createRootLayoutFeaturesResponse({
        capabilities: { session: { ...DEFAULT_SESSION_CAPABILITIES, messages: { role: true, turns: true } } },
    }),
    request: async (url) => await request(url) ?? null,
});

const ENTRY_TEST_ID = 'nav-entry:session-1:user-turn:3';

function userMessage(id: string, seq: number, text: string): Message {
    return {
        id,
        localId: null,
        seq,
        createdAt: seq * 1000,
        kind: 'user-text',
        text,
        displayText: text,
    } as unknown as Message;
}

function seedTranscript() {
    const messages = [
        userMessage('m1', 1, 'Set up the project'),
        userMessage('m3', 3, 'Run the tests'),
    ];
    transcriptState.ids = messages.map((message) => message.id);
    transcriptState.messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
    transcriptState.isLoaded = true;
    storage.setState({
        sessionMessagesHistoryStartLoaded: {},
        sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: runtime.serverId }) },
        sessionMessages: { 'session-1': createSessionMessagesFixture({
            messageIdsOldestFirst: transcriptState.ids, messagesById: transcriptState.messagesById, isLoaded: true,
        }) },
    });
}

async function flushDeferredJump() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

describe('SessionTranscriptNavigationPane', () => {
    beforeEach(async () => {
        request.mockReset();
        const { resetUserMessageHistoryRemoteEntriesForTests } = await import('@/hooks/session/useUserMessageHistory');
        resetUserMessageHistoryRemoteEntriesForTests();
        seedTranscript();
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        transcriptNavigationPaneStore.set('session-1', null);
        const { clearTranscriptNavigationVisibilityStore } = await import('@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore');
        clearTranscriptNavigationVisibilityStore('session-1');
    });

    it('renders the session timeline with no transcript host mounted for the session', async () => {
        storage.getState().markSessionMessagesHistoryStartLoaded('session-1');
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const screen = await renderScreen(
            <runtime.Wrapper>
                <SessionTranscriptNavigationPane sessionId="session-1" serverId={runtime.serverId} testIDPrefix="nav" />
            </runtime.Wrapper>,
        );

        expect(screen.findByTestId('nav-pane')).toBeTruthy();
        expect(screen.findByTestId('nav-session-start')).toBeTruthy();
        expect(screen.findByTestId(ENTRY_TEST_ID)).toBeTruthy();
        expect(screen.getTextContent()).toContain('Set up the project');
        expect(screen.getTextContent()).toContain('Run the tests');
    });

    it('retries the next outline page from All without paging the full transcript', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { SessionMessagesPageV1Schema } = await import('@happier-dev/protocol');
        const { sync } = await import('@/sync/sync');
        storage.setState({
            sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: runtime.serverId, seq: 10 }) },
            sessionMessages: {},
        });
        const prompt = (seq: number, text: string) => ({
            id: `prompt-${seq}`, seq, localId: null, createdAt: seq * 1000,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
        });
        const outlineCursors: Array<string | null> = [];
        const olderTranscriptCursors: string[] = [];
        request.mockImplementation(async (url) => {
            const path = new URL(String(url));
            if (path.pathname !== '/v1/sessions/session-1/messages') return undefined;
            const before = path.searchParams.get('beforeSeq');
            if (path.searchParams.get('projection') === 'turns') {
                outlineCursors.push(before);
                if (outlineCursors.length === 1) return new Response(null, { status: 500 });
                return Response.json(SessionMessagesPageV1Schema.parse({
                    messages: [prompt(1, 'Oldest prompt')], hasMore: false, nextBeforeSeq: null,
                }));
            }
            if (before) olderTranscriptCursors.push(before);
            return Response.json(SessionMessagesPageV1Schema.parse({
                messages: before ? [prompt(1, 'Oldest prompt')] : [prompt(10, 'Recent prompt')],
                hasMore: !before, nextBeforeSeq: before ? null : 10,
            }));
        });
        expect(await sync.ensureSessionVisibleForMessageRoute('session-1', {
            serverId: runtime.serverId, forceRefresh: true, awaitMessageHydration: true,
        })).toMatchObject({ kind: 'available' });

        const screen = await renderScreen(<runtime.Wrapper><SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" /></runtime.Wrapper>);
        await vi.waitFor(() => expect(outlineCursors).toEqual(['10']));
        expect(screen.getTextContent()).not.toContain('Oldest prompt');
        await screen.pressByTestIdAsync('nav-load-earlier-action');
        await vi.waitFor(() => expect(outlineCursors).toEqual(['10', '10']));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Oldest prompt'));
        expect(screen.findByTestId('nav-load-earlier-action')).toBeNull();
        expect(olderTranscriptCursors).toEqual([]);
    });

    it('loads older questions, approvals and failures after the outline reaches its beginning', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { SessionMessagesPageV1Schema } = await import('@happier-dev/protocol');
        const { sync } = await import('@/sync/sync');
        storage.setState({
            sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: runtime.serverId, seq: 10 }) },
            sessionMessages: {},
        });
        const prompt = (seq: number, text: string) => ({
            id: `prompt-${seq}`, seq, localId: null, createdAt: seq * 1000,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
        });
        const tool = (seq: number, data: object) => ({
            id: `tool-${seq}`, seq, localId: null, createdAt: seq * 1000,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'test-agent', data } } },
        });
        const turn = (seq: number, text: string, questionResult: 'approved' | 'canceled') => {
            const callId = `call-${seq}`;
            const questionCallId = `question-${seq}`;
            return [
                tool(seq + 4, {
                    type: 'tool-result', callId: questionCallId, output: 'Done',
                    permissions: { result: questionResult, date: (seq + 4) * 1000 },
                }),
                tool(seq + 3, { type: 'tool-call', callId: questionCallId, name: 'AskUserQuestion', input: {} }),
                tool(seq + 2, {
                    type: 'tool-result', callId, output: 'Failed', isError: true,
                    permissions: { result: 'approved', date: (seq + 2) * 1000 },
                }),
                tool(seq + 1, { type: 'tool-call', callId, name: 'Bash', input: { command: 'sample' } }),
                prompt(seq, text),
            ];
        };
        const olderPageStarted = createDeferred<void>();
        const heldOlderPage = createDeferred<Response>();
        let olderAttempts = 0;
        request.mockImplementation(async (url) => {
            const path = new URL(String(url));
            if (path.pathname !== '/v1/sessions/session-1/messages') return undefined;
            const outline = path.searchParams.get('projection') === 'turns';
            const older = path.searchParams.has('beforeSeq');
            if (!outline && older) {
                olderAttempts += 1;
                if (olderAttempts === 1) {
                    olderPageStarted.resolve();
                    return heldOlderPage.promise;
                }
            }
            return Response.json(SessionMessagesPageV1Schema.parse({
                messages: outline ? [prompt(1, 'Older prompt')] : older ? turn(1, 'Older prompt', 'canceled') : turn(6, 'Recent prompt', 'approved'),
                hasMore: !outline && !older,
                nextBeforeSeq: !outline && !older ? 6 : null,
            }));
        });
        expect(await sync.ensureSessionVisibleForMessageRoute('session-1', {
            serverId: runtime.serverId, forceRefresh: true, awaitMessageHydration: true,
        })).toMatchObject({ kind: 'available' });

        const screen = await renderScreen(<runtime.Wrapper><SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" /></runtime.Wrapper>);
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('Older prompt');
            expect(screen.findByTestId('nav-load-earlier')).toBeNull();
        });
        await screen.pressByTestIdAsync('nav-filter:approvals');
        expect(screen.findByTestId('nav-partial-action'), screen.getTextContent()).toBeTruthy();
        await screen.pressByTestIdAsync('nav-filter:errors');
        expect(screen.findByTestId('nav-partial-action'), screen.getTextContent()).toBeTruthy();
        await screen.pressByTestIdAsync('nav-filter:questions');
        expect(screen.getTextContent()).toContain('Recent prompt');
        expect(screen.getTextContent()).not.toContain('Older prompt');
        const existingPage = sync.loadOlderMessages('session-1');
        try {
            await olderPageStarted.promise;
            await screen.pressByTestIdAsync('nav-load-earlier-action');
            expect(screen.findByTestId('nav-loading-earlier')).toBeTruthy();
            expect(screen.findByTestId('nav-load-earlier-action')).toBeNull();
            expect(olderAttempts).toBe(1);
        } finally {
            await act(async () => {
                heldOlderPage.resolve(new Response(null, { status: 500 }));
                await existingPage;
            });
        }
        expect(screen.findByTestId('nav-loading-earlier')).toBeNull();
        expect(screen.findByTestId('nav-load-earlier-action')).toBeTruthy();
        await screen.pressByTestIdAsync('nav-load-earlier-action');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('Older prompt');
            expect(screen.findByTestId('nav-load-earlier-action')).toBeNull();
        });

        await screen.pressByTestIdAsync('nav-filter:errors');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('Older prompt');
            expect(screen.findByTestId('nav-filter-end')).toBeTruthy();
        });
        await screen.pressByTestIdAsync('nav-filter:approvals');
        expect(screen.getTextContent()).toContain('Older prompt');
        expect(screen.findByTestId('nav-filter-end')).toBeTruthy();
        expect(screen.findByTestId('nav-partial-action')).toBeNull();
    });

    it('keeps an older answered question with the turn that asked it after a cold page load', async ({ onTestFinished }) => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { SessionMessagesPageV1Schema, SESSION_MESSAGES_PAGE_SIZE } = await import('@happier-dev/protocol');
        const { sync } = await import('@/sync/sync');
        const { clearPersistedSessionMessagePins, savePersistedSessionMessagePins } = await import('@/sync/domains/state/sessionMessagePinsPersistence');
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        const sessionId = 'session-1';
        const olderEntryId = 'nav-entry:session-1:user-turn:1';
        const recentEntryId = 'nav-entry:session-1:user-turn:7';
        const row = (seq: number, value: object) => ({
            id: 'm' + seq, seq, localId: null, createdAt: seq * 1000, content: { t: 'plain', v: value },
        });
        const prompt = (seq: number, text: string) => row(seq, { role: 'user', content: { type: 'text', text } });
        const reply = (seq: number, text: string) => row(seq, {
            role: 'agent', content: { type: 'output', data: {
                type: 'assistant', uuid: 'reply-' + seq, message: { role: 'assistant', content: [{ type: 'text', text }] },
            } },
        });
        const tool = (seq: number, data: object) => row(seq, {
            role: 'agent', content: { type: 'acp', agentId: 'test-agent', data },
        });
        const toolPair = (seq: number, name: string, input: object, description: string) => {
            const callId = 'call-' + seq;
            return [
                tool(seq, { type: 'tool-call', callId, name, input: { ...input, description } }),
                tool(seq + 1, { type: 'tool-result', callId, output: 'Done' }),
            ];
        };
        const oldPrompt = prompt(1, 'QA21_QUESTION_DE_R26OLD');
        const oldReply = reply(6, 'QA21 SELECTED cedar');
        const recentPrompt = prompt(7, 'QA20_HISTORY');
        const recentReply = reply(180, 'History complete');
        const recentReads = Array.from({ length: 86 }, (_, index) =>
            toolPair(8 + index * 2, 'Read', { file_path: 'history.txt' }, 'Read history.txt')).flat();
        const allRows = [
            oldPrompt,
            ...toolPair(2, 'Read', { file_path: 'cedar.txt' }, 'Read cedar.txt'),
            ...toolPair(4, 'Bash', { command: 'print cedar' }, 'Run print cedar'),
            oldReply, recentPrompt, ...recentReads, recentReply,
        ];
        storage.setState({
            sessions: { [sessionId]: createSessionFixture({
                id: sessionId, serverId: runtime.serverId, seq: recentReply.seq,
                agentState: { completedRequests: { choice: {
                    tool: 'AskUserQuestion', arguments: { questions: [] }, createdAt: 5500,
                    completedAt: 5600, status: 'approved', answers: { choice: 'cedar' },
                } } },
            }) },
            sessionMessages: {},
        });
        const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
        transcriptNavigationPaneStore.set(sessionId, { onEntryPress });
        const accountScope = runtime.accountScope;
        onTestFinished(() => clearPersistedSessionMessagePins(sessionId, accountScope));
        savePersistedSessionMessagePins(sessionId, [{
            version: 1, sessionId, seq: 1, transcriptBlockIndex: null,
            routeMessageId: 'server:m1', role: 'user', pinnedAtMs: 2000, label: null,
        }], accountScope);
        request.mockImplementation(async (url) => {
            const path = new URL(String(url));
            if (path.pathname !== '/v1/sessions/session-1/messages') return undefined;
            const before = Number(path.searchParams.get('beforeSeq') ?? Infinity);
            if (path.searchParams.get('projection') === 'turns') {
                // A turn projection returns the prompt and final reply for each selected turn,
                // including a final reply above the cursor when the turn began below it.
                const rows = [
                    ...(recentPrompt.seq < before ? [recentReply, recentPrompt] : []),
                    ...(oldPrompt.seq < before ? [oldReply, oldPrompt] : []),
                ];
                return Response.json(SessionMessagesPageV1Schema.parse({ messages: rows, hasMore: false, nextBeforeSeq: null }));
            }
            const limit = Number(path.searchParams.get('limit') ?? SESSION_MESSAGES_PAGE_SIZE);
            const matching = allRows.filter(message => message.seq < before).reverse();
            const messages = matching.slice(0, limit);
            const hasMore = matching.length > limit;
            return Response.json(SessionMessagesPageV1Schema.parse({
                messages, hasMore, nextBeforeSeq: hasMore ? messages.at(-1)?.seq : null,
            }));
        });

        expect(await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: runtime.serverId, forceRefresh: true, awaitMessageHydration: true,
        })).toMatchObject({ kind: 'available' });
        const screen = await renderScreen(<runtime.Wrapper><SessionTranscriptNavigationPane sessionId={sessionId} testIDPrefix="nav" /></runtime.Wrapper>);
        await vi.waitFor(() => {
            expect(screen.findByTestId(olderEntryId)).toBeTruthy();
            expect(screen.findByTestId(recentEntryId)).toBeTruthy();
        });
        expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst.map(id =>
            storage.getState().sessionMessages[sessionId]?.messagesById[id]?.seq)).not.toContain(7);
        await screen.pressByTestIdAsync('nav-filter:questions');
        expect(screen.findByTestId(olderEntryId)).toBeNull();
        expect(screen.findByTestId(recentEntryId)).toBeNull();
        await screen.pressByTestIdAsync('nav-load-earlier-action');
        await vi.waitFor(() => {
            expect(screen.findByTestId('nav-load-earlier-action')).toBeNull();
            expect(screen.findByTestId(olderEntryId) ?? screen.findByTestId(recentEntryId)).toBeTruthy();
        });

        const transcript = storage.getState().sessionMessages[sessionId]!;
        const storedRows = transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]!);
        const questionIndex = storedRows.findIndex(message => message.kind === 'tool-call' && message.tool.name === 'AskUserQuestion');
        expect(questionIndex).toBeGreaterThan(storedRows.findIndex(message => message.seq === 1));
        expect(questionIndex).toBeLessThan(storedRows.findIndex(message => message.seq === 7));
        expect(storedRows[questionIndex]?.seq).toBeUndefined();

        expect(screen.getTextContent()).toContain('QA21_QUESTION_DE_R26OLD');
        expect(screen.findByTestId(recentEntryId)).toBeNull();
        await screen.pressByTestIdAsync(olderEntryId);
        expect(onEntryPress).toHaveBeenLastCalledWith(expect.objectContaining({
            seq: 1, promptPreview: 'QA21_QUESTION_DE_R26OLD', responsePreview: 'QA21 SELECTED cedar',
            facts: expect.objectContaining({ questionCount: 1, toolCount: 3 }),
            responsePreviewSources: expect.arrayContaining([
                expect.objectContaining({ preview: 'Read cedar.txt' }),
                expect.objectContaining({ preview: 'Run print cedar' }),
                expect.objectContaining({ preview: 'AskUserQuestion' }),
            ]),
        }));

        await screen.pressByTestIdAsync('nav-filter:all');
        await screen.pressByTestIdAsync(recentEntryId);
        expect(onEntryPress).toHaveBeenLastCalledWith(expect.objectContaining({
            seq: 7, responsePreview: 'History complete',
            facts: expect.objectContaining({ toolCount: 86 }),
        }));
        await screen.pressByTestIdAsync(olderEntryId);
        expect(onEntryPress).toHaveBeenLastCalledWith(expect.objectContaining({
            seq: 1, facts: expect.objectContaining({ questionCount: 1 }),
        }));
        await screen.pressByTestIdAsync('nav-filter:pinned');
        expect(screen.getTextContent()).toContain('QA21_QUESTION_DE_R26OLD');
        expect(screen.getTextContent()).toContain('QA21 SELECTED cedar');
        expect(screen.findByTestId(recentEntryId)).toBeNull();
    });

    it('filters Questions to the current Session and jumps to its transcript without offering an answer form', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
        transcriptNavigationPaneStore.set('session-1', { onEntryPress });

        const question = createToolCallMessageFixture({
            id: 'question', seq: 4, createdAt: 4000,
            tool: {
                name: 'AskUserQuestion', state: 'running', input: {},
                createdAt: 4000, startedAt: 4000, completedAt: null, description: null,
                permission: { id: 'request', status: 'pending', kind: 'user_action' },
            },
        });
        const peerTurn = userMessage('peer-turn', 1, 'Question in a different Session');
        const peerQuestion = { ...question, id: 'peer-question', seq: 2, createdAt: 2000 };
        storage.setState(({ sessions }) => ({
            sessions: { ...sessions, peer: createSessionFixture({ id: 'peer', serverId: runtime.serverId }) },
            sessionMessages: {
                'session-1': createSessionMessagesFixture({
                    messageIdsOldestFirst: [...transcriptState.ids, question.id],
                    messagesById: { ...transcriptState.messagesById, [question.id]: question },
                    isLoaded: true,
                }),
                peer: createSessionMessagesFixture({
                    messageIdsOldestFirst: [peerTurn.id, peerQuestion.id],
                    messagesById: { [peerTurn.id]: peerTurn, [peerQuestion.id]: peerQuestion },
                    isLoaded: true,
                }),
            },
        }));

        const screen = await renderScreen(<runtime.Wrapper><SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" /></runtime.Wrapper>);
        await screen.pressByTestIdAsync('nav-filter:questions');
        expect(screen.getTextContent()).toContain('Run the tests');
        expect(screen.findByTestId('nav-entry:session-1:user-turn:1')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Question in a different Session');
        expect(screen.findByTestId('ask-user-question.submit')).toBeNull();

        await screen.pressByTestIdAsync(ENTRY_TEST_ID);
        expect(onEntryPress).toHaveBeenCalledTimes(1);
        expect(onEntryPress).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', seq: 3 }));
    });

    it('marks the reader position from the session visibility store rather than a host payload', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { getTranscriptNavigationVisibilityStore } = await import('@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore');
        const screen = await renderScreen(
            <SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" />,
        );

        expect(screen.findByTestId('nav-node-current:session-1:user-turn:3')).toBeNull();

        await act(async () => {
            getTranscriptNavigationVisibilityStore('session-1').set({
                currentAnchorId: 'session-1:user-turn:3',
                visibleAnchorIds: ['session-1:user-turn:3'],
            });
        });

        expect(screen.findByTestId('nav-node-current:session-1:user-turn:3')).toBeTruthy();
    });

    it('reveals the transcript BEFORE the jump and lands on the handler the revealed host republishes', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');

        const order: string[] = [];
        const jumpedEntries: Array<{ id: string; seq: number | null }> = [];
        const onRevealTranscript = vi.fn(() => {
            order.push('reveal');
        });
        const onEntryPress = vi.fn((entry: { id: string; seq: number | null }) => {
            order.push('jump');
            jumpedEntries.push(entry);
            return { status: 'scrolled' as const };
        });

        const screen = await renderScreen(
            <SessionTranscriptNavigationPane
                sessionId="session-1"
                onRevealTranscript={onRevealTranscript}
                testIDPrefix="nav"
            />,
        );

        // The mobile right-panel route case: the transcript screen is a different route, so
        // React tore the host's layout effect down and no jump handler is registered.
        await screen.pressByTestIdAsync(ENTRY_TEST_ID);

        expect(onRevealTranscript).toHaveBeenCalledTimes(1);
        expect(onEntryPress).not.toHaveBeenCalled();

        await act(async () => {
            transcriptNavigationPaneStore.set('session-1', { onEntryPress });
        });
        await flushDeferredJump();

        expect(onEntryPress).toHaveBeenCalledTimes(1);
        expect(jumpedEntries[0]).toMatchObject({ id: 'session-1:user-turn:3', seq: 3 });
        expect(order).toEqual(['reveal', 'jump']);
    });

    it('never jumps into a still-hidden scene: an already-registered handler still waits for the reveal to commit', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
        transcriptNavigationPaneStore.set('session-1', { onEntryPress });

        const screen = await renderScreen(
            <SessionTranscriptNavigationPane
                sessionId="session-1"
                onRevealTranscript={() => {}}
                testIDPrefix="nav"
            />,
        );

        act(() => {
            screen.pressByTestId(ENTRY_TEST_ID);
            expect(onEntryPress).not.toHaveBeenCalled();
        });
        await flushDeferredJump();
        expect(onEntryPress).toHaveBeenCalledTimes(1);
    });

    it('jumps straight through the registered handler when the transcript is already visible beside the pane', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const { transcriptNavigationPaneStore } = await import('@/components/sessions/transcript/navigation/transcriptNavigationPaneStore');
        const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
        transcriptNavigationPaneStore.set('session-1', { onEntryPress });

        const screen = await renderScreen(
            <SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" />,
        );

        await screen.pressByTestIdAsync(ENTRY_TEST_ID);

        expect(onEntryPress).toHaveBeenCalledTimes(1);
    });

    it('exits through Escape; the pane header owns the only close', async () => {
        const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
        const onRequestClose = vi.fn();
        const screen = await renderScreen(
            <SessionTranscriptNavigationPane
                sessionId="session-1"
                onRequestClose={onRequestClose}
                testIDPrefix="nav"
            />,
        );

        expect(screen.findByTestId('nav-close')).toBeNull();

        invokeTestInstanceHandler(screen.findByTestId('nav-entry-list'), 'onKeyDown', {
            nativeEvent: { key: 'Escape' },
            preventDefault: () => {},
        });
        expect(onRequestClose).toHaveBeenCalledTimes(1);
    });
});
