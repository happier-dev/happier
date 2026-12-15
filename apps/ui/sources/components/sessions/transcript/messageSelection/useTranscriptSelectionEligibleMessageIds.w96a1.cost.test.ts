import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { clearSessionMessageDerivedCachesForServerScopeReset } from '@/sync/store/hooks';
import type { Metadata } from '@happier-dev/session-core/state';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

import * as selectableTextModule from './resolveSelectableMessageText';
import {
    TranscriptMessageSelectionProvider,
    useTranscriptSelectionActions,
    useTranscriptSelectionRow,
    useTranscriptSelectionState,
    type TranscriptMessageSelectionActions,
    type TranscriptMessageSelectionSnapshot,
} from './TranscriptMessageSelectionContext';
import * as eligibleIdsModule from './useTranscriptSelectionEligibleMessageIds';

const SESSION_ID = 's-w96a1-cost';
const BASE_COMMITTED_COUNT = 200;
const STREAM_CHUNK_COUNT = 30;
const STREAM_SEGMENT_ID = 'assistant-stream-w96a1';

type BoundaryComponent = React.ComponentType<Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
    enabled: boolean;
    locked: boolean;
    children: React.ReactNode;
}>>;

// On unmodified HEAD, SessionTranscriptSelectionBoundary lives inline in SessionView.tsx:2159-2175
// with this exact wiring. Once W96A-1 exports the canonical SessionTranscriptSelectionBoundary from
// useTranscriptSelectionEligibleMessageIds.ts (and SessionView.tsx imports it directly), this test
// drives that exact exported production boundary.
function HeadSessionViewSelectionBoundary(props: Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
    enabled: boolean;
    locked: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const eligibleMessageIds = eligibleIdsModule.useTranscriptSelectionEligibleMessageIds(props.sessionId, {
        enabled: props.enabled,
        metadata: props.metadata ?? null,
    });
    return React.createElement(
        TranscriptMessageSelectionProvider,
        {
            sessionId: props.sessionId,
            eligibleMessageIdsInOrder: eligibleMessageIds,
            enabled: props.enabled && !props.locked,
        },
        props.children,
    );
}

function resolveBoundaryComponent(): BoundaryComponent {
    const exported = (eligibleIdsModule as Readonly<{
        SessionTranscriptSelectionBoundary?: BoundaryComponent;
    }>).SessionTranscriptSelectionBoundary;
    return exported ?? HeadSessionViewSelectionBoundary;
}

function makeCommittedNormalizedMessage(index: number, seq: number): NormalizedMessage {
    const id = `msg-committed-${index}`;
    const createdAt = 1_000 + seq;
    if (index % 2 === 0) {
        return {
            id,
            seq,
            localId: `local-${id}`,
            createdAt,
            isSidechain: false,
            role: 'user',
            content: { type: 'text', text: `User prompt #${index}` },
        };
    }
    return {
        id,
        seq,
        localId: `local-${id}`,
        createdAt,
        isSidechain: false,
        role: 'agent',
        content: [{ type: 'text', text: `Assistant response #${index}`, uuid: id, parentUUID: null }],
    };
}

function makeStreamingNormalizedMessage(
    seq: number,
    text: string,
    state: 'streaming' | 'complete',
    tick: number,
): NormalizedMessage {
    return {
        id: STREAM_SEGMENT_ID,
        seq,
        localId: STREAM_SEGMENT_ID,
        createdAt: 5_000,
        sourceUpdatedAt: 5_000 + tick,
        isSidechain: false,
        role: 'agent',
        content: [{ type: 'text', text, uuid: STREAM_SEGMENT_ID, parentUUID: null }],
        meta: {
            happierStreamSegmentV1: {
                v: 1,
                segmentKind: 'assistant',
                segmentLocalId: STREAM_SEGMENT_ID,
                segmentState: state,
                startedAtMs: 5_000,
                updatedAtMs: 5_000 + tick,
            },
        },
    };
}

function seedSessionWithRealReducer(committedCount = BASE_COMMITTED_COUNT): Readonly<{
    committedNormalized: NormalizedMessage[];
    committedMessageIds: string[];
    streamingMessageId: string;
}> {
    const session = createSessionFixture({ id: SESSION_ID, seq: committedCount + 1 });
    storage.setState((state) => ({
        ...state,
        sessions: {
            ...state.sessions,
            [SESSION_ID]: session,
        },
    }));

    const committedNormalized = Array.from({ length: committedCount }, (_, index) =>
        makeCommittedNormalizedMessage(index, index + 1),
    );
    const initialStream = makeStreamingNormalizedMessage(committedCount + 1, 'stream chunk 0', 'streaming', 0);

    storage.getState().applyMessagesLoaded(SESSION_ID);
    storage.getState().applyMessages(SESSION_ID, [...committedNormalized, initialStream]);

    const transcript = storage.getState().sessionMessages[SESSION_ID];
    expect(transcript?.messageIdsOldestFirst).toHaveLength(committedCount + 1);
    const streamingMessageId = transcript!.messageIdsOldestFirst.find(
        (id) => transcript!.messagesById[id]?.localId === STREAM_SEGMENT_ID,
    );
    expect(streamingMessageId).toBeTruthy();
    const committedMessageIds = transcript!.messageIdsOldestFirst.filter((id) => id !== streamingMessageId);
    expect(committedMessageIds).toHaveLength(committedCount);

    return {
        committedNormalized,
        committedMessageIds,
        streamingMessageId: streamingMessageId!,
    };
}

async function streamTextChunks(count: number, seq: number, startTick = 1): Promise<void> {
    for (let step = 0; step < count; step += 1) {
        const tick = startTick + step;
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeStreamingNormalizedMessage(seq, `stream chunk 0 ${'delta '.repeat(tick)}`, 'streaming', tick),
            ]);
        });
    }
}

beforeEach(() => {
    storage.setState(storage.getInitialState(), true);
});

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
});

describe('W96A-1 useTranscriptSelectionEligibleMessageIds idle gate + transcriptStructureVersion memo', () => {
    it('performs 0 scans and 0 re-renders while idle across 30 streamed text chunks and structural appends, then populates all eligible ids immediately on toggle ON', async () => {
        const { committedMessageIds } = seedSessionWithRealReducer(BASE_COMMITTED_COUNT);
        const streamingCheckSpy = vi.spyOn(selectableTextModule, 'isAgentTextMessageActivelyStreamingForSelection');

        let isSelectionMode = false;
        let renders = 0;

        const hook = await renderHook(
            () => {
                renders += 1;
                return eligibleIdsModule.useTranscriptSelectionEligibleMessageIds(SESSION_ID, {
                    enabled: true,
                    isSelectionMode,
                    metadata: null,
                } as Parameters<typeof eligibleIdsModule.useTranscriptSelectionEligibleMessageIds>[1]);
            },
            { flushOptions: { cycles: 1, turns: 4 } },
        );

        const idleInitialCount = hook.getCurrent().length;
        const mountScans = streamingCheckSpy.mock.calls.length;

        streamingCheckSpy.mockClear();
        const rendersBeforeStreaming = renders;
        const beforeTranscript = storage.getState().sessionMessages[SESSION_ID]!;
        const initialMessagesVersion = beforeTranscript.messagesVersion;
        const initialStructureVersion = beforeTranscript.transcriptStructureVersion;

        await streamTextChunks(STREAM_CHUNK_COUNT, BASE_COMMITTED_COUNT + 1, 1);

        const afterStreamingTranscript = storage.getState().sessionMessages[SESSION_ID]!;
        expect(afterStreamingTranscript.messagesVersion).toBe(initialMessagesVersion + STREAM_CHUNK_COUNT);
        expect(afterStreamingTranscript.transcriptStructureVersion).toBe(initialStructureVersion);
        expect(afterStreamingTranscript.messageIdsOldestFirst).toBe(beforeTranscript.messageIdsOldestFirst);

        const streamScans = streamingCheckSpy.mock.calls.length;
        const streamRenders = renders - rendersBeforeStreaming;

        // Structural appends while idle must also perform 0 scans and 0 re-renders.
        streamingCheckSpy.mockClear();
        const rendersBeforeAppend = renders;
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeCommittedNormalizedMessage(BASE_COMMITTED_COUNT, BASE_COMMITTED_COUNT + 2),
                makeCommittedNormalizedMessage(BASE_COMMITTED_COUNT + 1, BASE_COMMITTED_COUNT + 3),
            ]);
        });

        expect(storage.getState().sessionMessages[SESSION_ID]!.transcriptStructureVersion).toBeGreaterThan(
            initialStructureVersion!,
        );
        const appendScans = streamingCheckSpy.mock.calls.length;
        const appendRenders = renders - rendersBeforeAppend;

        expect({
            idleInitialCount,
            mountScans,
            streamScans,
            streamRenders,
            appendScans,
            appendRenders,
        }).toEqual({
            idleInitialCount: 0,
            mountScans: 0,
            streamScans: 0,
            streamRenders: 0,
            appendScans: 0,
            appendRenders: 0,
        });

        // Toggling selection mode ON immediately returns the exact complete eligible IDs list.
        isSelectionMode = true;
        await hook.rerender();

        const eligibleOnEnter = hook.getCurrent();
        expect(eligibleOnEnter).toHaveLength(BASE_COMMITTED_COUNT + 2);
        for (const id of committedMessageIds) {
            expect(eligibleOnEnter).toContain(id);
        }

        await hook.unmount();
    });

    it('performs 0 rescans and preserves reference identity across 30 active-mode text-only streaming chunks, and updates exactly once on completion, append, and removal', async () => {
        const { committedNormalized, streamingMessageId } = seedSessionWithRealReducer(BASE_COMMITTED_COUNT);
        const streamingCheckSpy = vi.spyOn(selectableTextModule, 'isAgentTextMessageActivelyStreamingForSelection');

        let renders = 0;
        const hook = await renderHook(
            () => {
                renders += 1;
                return eligibleIdsModule.useTranscriptSelectionEligibleMessageIds(SESSION_ID, {
                    enabled: true,
                    isSelectionMode: true,
                    metadata: null,
                } as Parameters<typeof eligibleIdsModule.useTranscriptSelectionEligibleMessageIds>[1]);
            },
            { flushOptions: { cycles: 1, turns: 4 } },
        );

        const beforeStreaming = hook.getCurrent();
        expect(beforeStreaming).toHaveLength(BASE_COMMITTED_COUNT);
        expect(beforeStreaming).not.toContain(streamingMessageId);

        streamingCheckSpy.mockClear();
        const rendersBeforeStreaming = renders;
        const beforeTranscript = storage.getState().sessionMessages[SESSION_ID]!;
        const initialMessagesVersion = beforeTranscript.messagesVersion;
        const initialStructureVersion = beforeTranscript.transcriptStructureVersion;

        await streamTextChunks(STREAM_CHUNK_COUNT, BASE_COMMITTED_COUNT + 1, 1);

        const afterStreamingTranscript = storage.getState().sessionMessages[SESSION_ID]!;
        expect(afterStreamingTranscript.messagesVersion).toBe(initialMessagesVersion + STREAM_CHUNK_COUNT);
        expect(afterStreamingTranscript.transcriptStructureVersion).toBe(initialStructureVersion);
        expect({
            activeStreamScans: streamingCheckSpy.mock.calls.length,
            activeStreamRenders: renders - rendersBeforeStreaming,
            referenceStable: hook.getCurrent() === beforeStreaming,
        }).toEqual({
            activeStreamScans: 0,
            activeStreamRenders: 0,
            referenceStable: true,
        });

        // Completing the streaming message bumps transcriptStructureVersion and triggers 1 exact update.
        const rendersBeforeComplete = renders;
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeStreamingNormalizedMessage(BASE_COMMITTED_COUNT + 1, 'final completed answer', 'complete', 99),
            ]);
        });

        expect(storage.getState().sessionMessages[SESSION_ID]!.transcriptStructureVersion).toBe(
            initialStructureVersion! + 1,
        );
        expect(renders - rendersBeforeComplete).toBe(1);
        const afterComplete = hook.getCurrent();
        expect(afterComplete).toHaveLength(BASE_COMMITTED_COUNT + 1);
        expect(afterComplete).toContain(streamingMessageId);

        // Appending a new eligible message triggers 1 exact update.
        const rendersBeforeAppend = renders;
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeCommittedNormalizedMessage(BASE_COMMITTED_COUNT, BASE_COMMITTED_COUNT + 2),
            ]);
        });
        expect(renders - rendersBeforeAppend).toBe(1);
        expect(hook.getCurrent()).toHaveLength(BASE_COMMITTED_COUNT + 2);

        // Removing a message via replaceExisting triggers 1 exact update.
        const rendersBeforeRemove = renders;
        await act(async () => {
            storage.getState().applyMessages(
                SESSION_ID,
                committedNormalized.slice(1),
                { replaceExisting: true },
            );
        });
        expect(renders - rendersBeforeRemove).toBe(1);
        expect(hook.getCurrent()).toHaveLength(BASE_COMMITTED_COUNT - 1);

        await hook.unmount();
    });

    it('SessionTranscriptSelectionBoundary gates idle streaming at 0 scans/re-renders, enters/selects/prunes identically, and tears down subscriptions on exit', async () => {
        const { committedMessageIds, streamingMessageId } = seedSessionWithRealReducer(BASE_COMMITTED_COUNT);
        const streamingCheckSpy = vi.spyOn(selectableTextModule, 'isAgentTextMessageActivelyStreamingForSelection');
        const Boundary = resolveBoundaryComponent();

        let latestState = null as TranscriptMessageSelectionSnapshot | null;
        let latestActions: TranscriptMessageSelectionActions | null = null;
        let latestFirstRowSelected = false;
        let probeRenders = 0;

        function SelectionProbe() {
            probeRenders += 1;
            const selection = useTranscriptSelectionState();
            const actions = useTranscriptSelectionActions();
            const firstRow = useTranscriptSelectionRow(committedMessageIds[0]!);
            latestState = selection;
            latestActions = actions;
            latestFirstRowSelected = firstRow.isSelected;
            return null;
        }

        const renderBoundary = (metadata: Metadata | null) => React.createElement(
            Boundary,
            {
                sessionId: SESSION_ID,
                metadata,
                enabled: true,
                locked: false,
                children: React.createElement(SelectionProbe),
            },
        );

        const screen = await renderScreen(renderBoundary(null));

        expect(latestState?.isSelectionMode).toBe(false);
        const mountScans = streamingCheckSpy.mock.calls.length;

        // Stream 30 text chunks + 1 structural append while idle: 0 scans, 0 probe re-renders.
        streamingCheckSpy.mockClear();
        const rendersBeforeIdleWork = probeRenders;
        await streamTextChunks(STREAM_CHUNK_COUNT, BASE_COMMITTED_COUNT + 1, 1);
        const idleStreamScans = streamingCheckSpy.mock.calls.length;
        streamingCheckSpy.mockClear();
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeCommittedNormalizedMessage(BASE_COMMITTED_COUNT, BASE_COMMITTED_COUNT + 2),
            ]);
        });
        const idleAppendScans = streamingCheckSpy.mock.calls.length;
        const idleProbeRenders = probeRenders - rendersBeforeIdleWork;

        expect({
            mountScans,
            idleStreamScans,
            idleAppendScans,
            idleProbeRenders,
        }).toEqual({
            mountScans: 0,
            idleStreamScans: 0,
            idleAppendScans: 0,
            idleProbeRenders: 0,
        });

        const allCommittedIdsNow = storage.getState().sessionMessages[SESSION_ID]!.messageIdsOldestFirst.filter(
            (id) => id !== streamingMessageId,
        );
        expect(allCommittedIdsNow).toHaveLength(BASE_COMMITTED_COUNT + 1);

        // Attempting to enter selection mode on an actively streaming message stays idle.
        await act(async () => {
            latestActions!.enter(streamingMessageId);
        });
        expect(latestState?.isSelectionMode).toBe(false);

        // Entering selection mode on a committed message immediately hydrates eligible IDs and enters.
        await act(async () => {
            latestActions!.enter(committedMessageIds[0]!);
        });
        expect(latestState?.isSelectionMode).toBe(true);
        expect(latestState?.count).toBe(1);
        expect(latestFirstRowSelected).toBe(true);

        // Select-All selects all 201 eligible committed messages.
        await act(async () => {
            latestActions!.selectAll(allCommittedIdsNow);
        });
        expect(latestState?.count).toBe(BASE_COMMITTED_COUNT + 1);

        // Active-mode streaming: 30 text-only chunks cause 0 eligibility scans and 0 selection updates.
        streamingCheckSpy.mockClear();
        const versionBeforeActiveStream = latestState!.selectionVersion;
        await streamTextChunks(STREAM_CHUNK_COUNT, BASE_COMMITTED_COUNT + 1, 40);
        expect(streamingCheckSpy).toHaveBeenCalledTimes(0);
        expect(latestState!.selectionVersion).toBe(versionBeforeActiveStream);

        // Completing the streaming segment updates live eligible IDs so toggling it succeeds.
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeStreamingNormalizedMessage(BASE_COMMITTED_COUNT + 1, 'final answer', 'complete', 99),
            ]);
        });
        await act(async () => {
            latestActions!.toggle(streamingMessageId);
        });
        expect(latestState?.count).toBe(BASE_COMMITTED_COUNT + 2);

        // Discarding a selected committed user message prunes it cleanly while preserving the rest.
        await screen.update(renderBoundary({
            discardedCommittedMessageLocalIds: ['local-msg-committed-0'],
        } as Metadata));
        expect(latestState?.count).toBe(BASE_COMMITTED_COUNT + 1);
        expect(latestFirstRowSelected).toBe(false);

        // Exiting selection mode tears down the live subscription so subsequent streaming does 0 scans.
        await act(async () => {
            latestActions!.deselectAll();
        });
        expect(latestState?.isSelectionMode).toBe(false);

        streamingCheckSpy.mockClear();
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeStreamingNormalizedMessage(BASE_COMMITTED_COUNT + 10, 'post-exit chunk 0', 'streaming', 200),
            ]);
        });
        await streamTextChunks(10, BASE_COMMITTED_COUNT + 10, 201);
        expect(streamingCheckSpy).toHaveBeenCalledTimes(0);

        await screen.unmount();
    });

    it('releases SessionMessages and Message roots (WeakMap) and clears cached eligibility across server/account scope reset', async () => {
        const readEligibleIds = (sessionId: string): readonly string[] => {
            const reader = (eligibleIdsModule as Readonly<{
                readTranscriptSelectionEligibleMessageIds?: (
                    id: string,
                    opts?: Readonly<{ enabled?: boolean; metadata?: Metadata | null }>,
                ) => readonly string[];
            }>).readTranscriptSelectionEligibleMessageIds;
            expect(reader).toBeTypeOf('function');
            return reader!(sessionId, { enabled: true, metadata: null });
        };

        const populateAndCaptureWeakRefs = (sessionId: string, marker: string) => {
            const session = createSessionFixture({ id: sessionId, seq: 5 });
            storage.setState((state) => ({
                ...state,
                sessions: { ...state.sessions, [sessionId]: session },
            }));
            storage.getState().applyMessagesLoaded(sessionId);
            storage.getState().applyMessages(
                sessionId,
                Array.from({ length: 5 }, (_, index) => ({
                    id: `${sessionId}-m-${index}`,
                    seq: index + 1,
                    localId: `local-${sessionId}-${index}`,
                    createdAt: 10_000 + index,
                    isSidechain: false,
                    role: 'agent' as const,
                    content: [{ type: 'text' as const, text: `${marker}-${index}-${'x'.repeat(256)}`, uuid: `${sessionId}-m-${index}`, parentUUID: null }],
                })),
            );

            const eligible = readEligibleIds(sessionId);
            expect(eligible).toHaveLength(5);
            const firstId = eligible[0]!;
            const transcript = storage.getState().sessionMessages[sessionId]!;
            const firstMessage = transcript.messagesById[firstId]!;
            return {
                transcriptRef: new WeakRef(transcript),
                reducerStateRef: new WeakRef(transcript.reducerState),
                messageRef: new WeakRef(firstMessage),
                firstId,
            };
        };

        const runGcPasses = async () => {
            for (let pass = 0; pass < 6; pass += 1) {
                await new Promise((resolve) => setTimeout(resolve, 0));
                collectGarbage();
            }
        };

        // 1. Canonical server/account scope reset (matches sync.resetServerScopedRuntimeState:
        //    clears server-scoped derived caches + resets sessionMessages to {} WITHOUT per-session eviction).
        const scopeResetSessionId = 's-w96a1-scope-reset';
        const scopeRefs = populateAndCaptureWeakRefs(scopeResetSessionId, 'scope-a-secret');

        clearSessionMessageDerivedCachesForServerScopeReset();
        storage.setState((state) => ({
            ...state,
            sessions: {},
            sessionMessages: {},
            sessionUserMessageHistory: {},
            sessionMessagesHistoryStartLoaded: {},
            sessionPending: {},
        }));
        await runGcPasses();

        // Zero strong transcript, reducerState, or decrypted Message roots remain.
        expect(scopeRefs.transcriptRef.deref()).toBeUndefined();
        expect(scopeRefs.reducerStateRef.deref()).toBeUndefined();
        expect(scopeRefs.messageRef.deref()).toBeUndefined();

        // Auxiliary string-only cache was also cleared on scope reset, so a transiently unloaded
        // placeholder for the same sessionId in the new scope MUST NOT leak pre-reset eligible IDs.
        storage.setState((state) => ({
            ...state,
            sessionMessages: {
                ...state.sessionMessages,
                [scopeResetSessionId]: {
                    isLoaded: false,
                    messageIdsOldestFirst: [],
                    messagesById: {},
                    messagesMap: {},
                    messagesVersion: 0,
                } as never,
            },
        }));
        const hookAfterReset = await renderHook(
            () => eligibleIdsModule.useTranscriptSelectionEligibleMessageIds(scopeResetSessionId, {
                enabled: true,
                isSelectionMode: true,
                metadata: null,
            } as Parameters<typeof eligibleIdsModule.useTranscriptSelectionEligibleMessageIds>[1]),
            { flushOptions: { cycles: 1, turns: 4 } },
        );
        expect(hookAfterReset.getCurrent()).toEqual([]);
        expect(hookAfterReset.getCurrent()).not.toContain(scopeRefs.firstId);
        await hookAfterReset.unmount();

        // 2. Even a bare `sessionMessages: {}` reset WITHOUT invoking any clear hook MUST hold
        //    zero strong references to SessionMessages, reducerState, or Message objects (WeakMap guarantee).
        const bareResetSessionId = 's-w96a1-bare-reset';
        const bareRefs = populateAndCaptureWeakRefs(bareResetSessionId, 'bare-scope-secret');
        storage.setState((state) => ({
            ...state,
            sessions: {},
            sessionMessages: {},
            sessionUserMessageHistory: {},
            sessionMessagesHistoryStartLoaded: {},
            sessionPending: {},
        }));
        await runGcPasses();

        expect(bareRefs.transcriptRef.deref()).toBeUndefined();
        expect(bareRefs.reducerStateRef.deref()).toBeUndefined();
        expect(bareRefs.messageRef.deref()).toBeUndefined();
    });

    it('bumps transcriptStructureVersion in O(1) when a completed whitespace-only assistant row becomes non-blank (and back to whitespace), while 30 non-blank streaming chunks still perform 0 bumps and 0 scans', async () => {
        const session = createSessionFixture({ id: SESSION_ID, seq: 4 });
        storage.setState((state) => ({
            ...state,
            sessions: { ...state.sessions, [SESSION_ID]: session },
        }));

        const completedSegmentId = 'completed-whitespace-segment';
        const plainWhitespaceId = 'plain-whitespace-assistant';
        const makeCompletedSegment = (text: string, tick: number): NormalizedMessage => ({
            id: completedSegmentId,
            seq: 3,
            localId: completedSegmentId,
            createdAt: 4_000,
            sourceUpdatedAt: 4_000 + tick,
            isSidechain: false,
            role: 'agent',
            content: [{ type: 'text', text, uuid: completedSegmentId, parentUUID: null }],
            meta: {
                happierStreamSegmentV1: {
                    v: 1,
                    segmentKind: 'assistant',
                    segmentLocalId: completedSegmentId,
                    segmentState: 'complete',
                    startedAtMs: 4_000,
                    updatedAtMs: 4_000 + tick,
                },
            },
        });
        const makePlainAssistant = (id: string, text: string, seq: number): NormalizedMessage => ({
            id,
            seq,
            localId: null,
            createdAt: 4_500,
            isSidechain: false,
            role: 'agent',
            content: [{ type: 'text', text, uuid: id, parentUUID: null }],
            meta: {
                happierStreamKey: plainWhitespaceId,
            },
        });

        storage.getState().applyMessagesLoaded(SESSION_ID);
        storage.getState().applyMessages(SESSION_ID, [
            makeCommittedNormalizedMessage(0, 1),
            makeCommittedNormalizedMessage(1, 2),
            makeCompletedSegment('   ', 1),
            makePlainAssistant(`${plainWhitespaceId}-1`, ' \n\t ', 4),
        ]);

        const initialTranscript = storage.getState().sessionMessages[SESSION_ID]!;
        const completedSegmentMessageId = initialTranscript.messageIdsOldestFirst.find(
            (id) => initialTranscript.messagesById[id]?.localId === completedSegmentId,
        )!;
        const plainWhitespaceMessageId = initialTranscript.messageIdsOldestFirst.find(
            (id) => {
                const msg = initialTranscript.messagesById[id];
                return msg?.kind === 'agent-text' && msg.text === ' \n\t ';
            },
        )!;
        expect(completedSegmentMessageId).toBeTruthy();
        expect(plainWhitespaceMessageId).toBeTruthy();

        const hook = await renderHook(
            () => eligibleIdsModule.useTranscriptSelectionEligibleMessageIds(SESSION_ID, {
                enabled: true,
                isSelectionMode: true,
                metadata: null,
            } as Parameters<typeof eligibleIdsModule.useTranscriptSelectionEligibleMessageIds>[1]),
            { flushOptions: { cycles: 1, turns: 4 } },
        );

        // Initially neither whitespace-only assistant message is selectable.
        expect(hook.getCurrent()).toHaveLength(2);
        expect(hook.getCurrent()).not.toContain(completedSegmentMessageId);
        expect(hook.getCurrent()).not.toContain(plainWhitespaceMessageId);

        const beforeEdit = storage.getState().sessionMessages[SESSION_ID]!;
        const versionBeforeEdit = beforeEdit.transcriptStructureVersion!;

        // 1. Completed whitespace-only stream-segmented assistant row edited to non-blank text -> becomes selectable.
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeCompletedSegment('Corrected selectable answer', 2),
            ]);
        });
        const afterGainText = storage.getState().sessionMessages[SESSION_ID]!;
        expect(afterGainText.messageIdsOldestFirst).toBe(beforeEdit.messageIdsOldestFirst);
        expect(afterGainText.reducerState).toBe(beforeEdit.reducerState);
        expect(afterGainText.transcriptStructureVersion).toBe(versionBeforeEdit + 1);
        expect(hook.getCurrent()).toContain(completedSegmentMessageId);

        // 2. Plain non-stream-segmented whitespace-only assistant row merged with non-blank text -> becomes selectable.
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makePlainAssistant(`${plainWhitespaceId}-2`, 'Plain corrected answer', 4),
            ]);
        });
        const afterPlainGain = storage.getState().sessionMessages[SESSION_ID]!;
        expect(afterPlainGain.messageIdsOldestFirst).toBe(beforeEdit.messageIdsOldestFirst);
        expect(afterPlainGain.reducerState).toBe(beforeEdit.reducerState);
        expect(afterPlainGain.transcriptStructureVersion).toBe(versionBeforeEdit + 2);
        expect(hook.getCurrent()).toContain(plainWhitespaceMessageId);

        // 3. Completed non-blank assistant row edited back to whitespace-only -> becomes unselectable again.
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeCompletedSegment('   ', 3),
            ]);
        });
        const afterBlankAgain = storage.getState().sessionMessages[SESSION_ID]!;
        expect(afterBlankAgain.messageIdsOldestFirst).toBe(beforeEdit.messageIdsOldestFirst);
        expect(afterBlankAgain.reducerState).toBe(beforeEdit.reducerState);
        expect(afterBlankAgain.transcriptStructureVersion).toBe(versionBeforeEdit + 3);
        expect(hook.getCurrent()).not.toContain(completedSegmentMessageId);

        // 4. Cost contract preserved: 30 streaming text-only chunks on a non-blank assistant row
        //    keep transcriptStructureVersion unchanged (+0) and perform 0 scans.
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [
                makeStreamingNormalizedMessage(10, 'stream chunk 0', 'streaming', 1),
            ]);
        });
        const versionBeforeStream = storage.getState().sessionMessages[SESSION_ID]!.transcriptStructureVersion!;
        const streamingCheckSpy = vi.spyOn(selectableTextModule, 'isAgentTextMessageActivelyStreamingForSelection');
        await streamTextChunks(STREAM_CHUNK_COUNT, 10, 2);
        expect(storage.getState().sessionMessages[SESSION_ID]!.transcriptStructureVersion).toBe(versionBeforeStream);
        expect(streamingCheckSpy).toHaveBeenCalledTimes(0);

        await hook.unmount();
    });
});
