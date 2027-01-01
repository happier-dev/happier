import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { createSessionFixture, createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import {
    chatListHarnessState,
    createChatListHarnessWebElement,
    createChatListHarnessWebScroller,
    resetChatListHarness,
    triggerLegendChatListInitialFill,
    triggerLegendChatListScroll,
    triggerLegendChatListWheel,
    withChatListHarnessWebScrollerDom,
} from '@/dev/testkit/harness/chatListHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { resolveTranscriptMessageItemId } from './events/contextCompactionLifecycleProjection';
import type { Message } from '@happier-dev/session-core/messages';
import type { CapturingLegendListMockState } from '@/dev/testkit/mocks/legendList';
import type { LegendListProps } from '@legendapp/list/react-native';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/harness/chatListHarness')).createChatListHarnessReactNativeMock({ platformOs: 'web' }));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@legendapp/list/react-native')>()),
    ...(await import('@/dev/testkit/harness/chatListHarness')).createLegendChatListModuleMock(),
}));
vi.mock('react-native-safe-area-context', async () =>
    (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock({ top: 0, bottom: 0, left: 0, right: 0 }));

await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { ChatList } = await import('./ChatList');

const session = createSessionFixture({ id: 'session-1', serverId: 'test-server', metadata: null });
const viewportGeometry = {
    contentSize: { height: 3000, width: 400 },
    layoutMeasurement: { height: 600, width: 400 },
    isTrusted: true,
} as const;

async function detachFromTail(scroller: ReturnType<typeof createChatListHarnessWebScroller>) {
    await triggerLegendChatListScroll(scroller.scrollTop, viewportGeometry, { turns: 1 });
    await triggerLegendChatListWheel(-100, { turns: 1 });
    // Input arrives before DOM movement; the renderer classifies the actual
    // scrollTop change against its last observed/programmatic position.
    scroller.scrollTop = 200;
    chatListHarnessState.legendListState = {
        contentLength: 3000, scrollLength: 600, scroll: 200,
        isAtEnd: false, isNearEnd: false, isWithinMaintainScrollAtEndThreshold: false,
    };
    await triggerLegendChatListScroll(200, viewportGeometry, { turns: 1 });
}

beforeEach(() => {
    resetChatListHarness();
    storage.setState({
        sessions: { [session.id]: session },
        settings: {
            ...settingsDefaults,
            transcriptGroupingMode: 'linear',
            transcriptGroupToolCalls: false,
            transcriptScrollPinEnabled: true,
            transcriptScrollPinOffsetThresholdPx: 72,
            transcriptScrollJumpToBottomEnabled: true,
            transcriptScrollJumpToBottomMinNewCount: 1,
            transcriptScrollJumpToBottomAnimateScroll: false,
            transcriptMotionPreset: 'off',
            transcriptAnimateNewItemsEnabled: false,
        },
    });
    // The recycler's real settle monitor needs an asynchronous native frame boundary.
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        Number(setTimeout(() => callback(Date.now()), 0)));
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
});

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.unstubAllGlobals();
});

describe('ChatList (jump-to-bottom)', () => {
    it.each([true, false])('uses the pinned auto-follow setting (%s) for new transcript activity', async (enabled) => {
        let settingReads = 0;
        const settings = { ...storage.getState().settings };
        Object.defineProperty(settings, 'transcriptScrollAutoFollowWhenPinned', {
            configurable: true,
            enumerable: true,
            get: () => { settingReads += 1; return enabled; },
        });
        storage.setState({ settings });

        const message = { kind: 'agent-text', id: 'a1', localId: null, createdAt: 1, text: 'First line' } as const;
        const source = createTestSessionTranscriptSource({ sessionId: session.id, messages: [message] });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000, scrollTop: 2400 });
        const onRender = vi.fn();
        const render = (followBottomIntentKey = 0) => (
            <React.Profiler id="transcript" onRender={onRender}>
                <ChatList session={session} sessionSurfaceKey={JSON.stringify(['test-server', session.id])}
                    followBottomIntentKey={followBottomIntentKey} />
            </React.Profiler>
        );
        await withChatListHarnessWebScrollerDom(scroller, async () => {
            const screen = await renderWithSessionTranscriptSource(render(), source);
            try {
                const readLegendProps = () => chatListHarnessState.legendListProps as LegendListProps<unknown>;
                await triggerLegendChatListInitialFill(screen, {
                    contentHeight: 3000, layoutHeight: 600,
                    state: { startBuffered: 0, endBuffered: readLegendProps().data!.length - 1, scroll: 2400 },
                });
                await act(async () => readLegendProps().onLoad?.({ elapsedTimeInMs: 0 }));
                expect(readLegendProps().initialScrollAtEnd).toBe(true);
                expect(scroller.scrollTop).toBe(2400);

                onRender.mockClear();
                const readsBeforeStream = settingReads;
                for (const piece of ['second line', 'third line', 'fourth line']) {
                    await act(async () => {
                        source.update({
                            messages: [{ ...message, text: piece }],
                            metadata: null, agentState: null, reducerState: null,
                        });
                    });
                    expect(screen.getTextContent()).toContain(piece);
                }
                const streamReads = settingReads - readsBeforeStream;
                expect(streamReads).toBe(0);
                if (enabled) {
                    expect(onRender.mock.calls.length).toBeLessThanOrEqual(7);
                    expect(readLegendProps().maintainScrollAtEnd).toMatchObject({
                        isMaintainingScrollAtEnd: expect.any(Function),
                    });
                } else {
                    expect(readLegendProps().maintainScrollAtEnd).toBe(false);
                }

                await detachFromTail(scroller);
                expect(readLegendProps().maintainScrollAtEnd).toBe(false);
                await act(async () => {
                    source.update({
                        messages: [message, { ...message, id: 'a2', createdAt: 2, text: 'New message' }],
                        metadata: null, agentState: null, reducerState: null,
                    });
                });
                expect(scroller.scrollTop).toBe(200);
                const list = chatListHarnessState.legendListRefHandle as CapturingLegendListMockState['refHandle'];
                list.scrollToEnd.mockImplementation(() => {
                    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
                    return Promise.resolve();
                });
                await screen.pressByTestIdAsync('transcript-jump-to-bottom');
                expect(scroller.scrollTop).toBe(2400);

                await detachFromTail(scroller);
                // The composer increments this key after accepting a local send.
                await screen.update(render(1));
                expect(scroller.scrollTop).toBe(2400);
                if (!enabled) expect(readLegendProps().maintainScrollAtEnd).toBe(false);
            } finally {
                await screen.unmount();
            }
        });
    });

    it('shows a jump-to-bottom button when unpinned and new messages arrive', async () => {
        const onViewportChange = vi.fn();
        const messages: Message[] = [
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: 'u1' },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 2, text: 'a1' },
        ];
        const source = createTestSessionTranscriptSource({ sessionId: session.id, messages });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000, scrollTop: 2400 });
        await withChatListHarnessWebScrollerDom(scroller, async () => {
        const screen = await renderWithSessionTranscriptSource(
            <ChatList session={session} sessionSurfaceKey={JSON.stringify(['test-server', session.id])} onViewportChange={onViewportChange} />,
            source,
        );
        try {
        await triggerLegendChatListInitialFill(screen, { contentHeight: 3000, layoutHeight: 600 });
        await detachFromTail(scroller);
        expect(onViewportChange).toHaveBeenCalledWith(expect.objectContaining({ isPinned: false }));

        // The canonical dataset owner publishes the new row; equal Session props
        // are not an internal-store notification and cannot force a memoized root.
        await act(async () => {
            source.update({
                messages: [...messages, { kind: 'agent-text', id: 'a2', localId: null, createdAt: 3, text: 'a2' }],
                metadata: null, agentState: null, reducerState: null,
            });
        });

        const jumpButtons = screen.findAllByTestId('transcript-jump-to-bottom');
        expect(jumpButtons.length).toBeGreaterThan(0);
        onViewportChange.mockClear();
        await act(async () => { jumpButtons[0]?.props.onPress(); });
        expect(onViewportChange).toHaveBeenCalledWith({
            isPinned: true, offsetY: 0, shouldRestoreViewport: false,
        });
        } finally {
            await screen.unmount();
        }
        });
    });

    it.each([600, 0])('shows a jump-to-bottom button when an existing newest turn streams with host layout height %i', async (hostLayoutHeight) => {
        const onViewportChange = vi.fn();
        storage.setState({ settings: { ...storage.getState().settings, transcriptGroupingMode: 'turns' } });
        const messages: Message[] = [
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: 'u1' },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 2, text: 'First streamed line' },
        ];
        const source = createTestSessionTranscriptSource({ sessionId: session.id, messages });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000, scrollTop: 2400 });
        await withChatListHarnessWebScrollerDom(scroller, async () => {
        const screen = await renderWithSessionTranscriptSource(
            <ChatList session={session} sessionSurfaceKey={JSON.stringify(['test-server', session.id])} onViewportChange={onViewportChange} />,
            source,
        );
        try {
        await triggerLegendChatListInitialFill(screen, { contentHeight: 3000, layoutHeight: hostLayoutHeight,
            state: { scrollLength: 600 } });
        if (hostLayoutHeight > 0) {
            await detachFromTail(scroller);
            expect(onViewportChange).toHaveBeenCalledWith(expect.objectContaining({ isPinned: false }));
        } else {
            // Web can retain its previous at-end/pin report during a growing row.
            // Only the scroller has the current viewport and physical position.
            await triggerLegendChatListWheel(-100, { turns: 1 });
            scroller.scrollTop = 200;
            chatListHarnessState.legendListState = {
                ...chatListHarnessState.legendListState, scroll: 200,
                isAtEnd: false, isNearEnd: false, isWithinMaintainScrollAtEndThreshold: false,
            };
        }

        const releasedScrollTop = scroller.scrollTop;
        const previousContentHeight = scroller.scrollHeight;
        scroller.scrollHeight = 3600;
        chatListHarnessState.legendListState = {
            ...chatListHarnessState.legendListState,
            contentLength: 3600,
        };
        const list = chatListHarnessState.legendListRefHandle as CapturingLegendListMockState['refHandle'];
        await act(async () => {
            source.update({
                messages: [messages[0]!, {
                    kind: 'agent-text', id: 'a1', localId: null, createdAt: 2,
                    text: 'First streamed line\nSecond streamed line\nThird streamed line',
                }],
                metadata: null, agentState: null, reducerState: null,
            });
            // Legend publishes the physical row growth independently of scroll events.
            const legendProps = chatListHarnessState.legendListProps as LegendListProps<unknown>;
            const streamedRowKey = resolveTranscriptMessageItemId(messages[1]!);
            const index = legendProps.data!.findIndex((item, itemIndex) => legendProps.keyExtractor?.(item, itemIndex) === streamedRowKey);
            expect(index).toBeGreaterThanOrEqual(0);
            const previous = list.getState().sizeAtIndex(index);
            legendProps.onItemSizeChanged?.({ index, previous, size: previous + scroller.scrollHeight - previousContentHeight, itemKey: streamedRowKey, itemData: legendProps.data![index] });
        });

        expect(screen.getTextContent()).toContain('Third streamed line');
        expect(scroller.scrollTop).toBe(releasedScrollTop);
        expect(screen.findAllByTestId('transcript-jump-to-bottom').length).toBeGreaterThan(0);
        onViewportChange.mockClear();
        // The third-party list boundary applies its requested physical landing.
        list.scrollToEnd.mockImplementation(() => {
            scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
            return Promise.resolve();
        });
        await screen.pressByTestIdAsync('transcript-jump-to-bottom');
        expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
        if (hostLayoutHeight > 0) {
            expect(onViewportChange).toHaveBeenCalledWith({
                isPinned: true, offsetY: 0, shouldRestoreViewport: false,
            });
        }
        } finally {
            await screen.unmount();
        }
        });
    });
});

describe('Task live preview transcript', () => {
    const preview = { transcriptViewport: 'livePreview' as const };
    const session = createSessionFixture({ id: 'preview-session', serverId: 'test-server', metadata: null });
    const surfaceKey = JSON.stringify(['test-server', session.id]);
    const saveViewport = () => {
        sync.onSessionViewportChange(session.id, { isPinned: false, shouldRestoreViewport: true, offsetY: 960 });
        return sync.getSessionViewport(session.id);
    };

    it('opens at the tail and follows a new message with the reader’s auto-follow off', async () => {
        saveViewport();
        storage.setState({ settings: { ...storage.getState().settings, transcriptScrollAutoFollowWhenPinned: false } });
        const message = { kind: 'agent-text', id: 'preview-1', localId: null, createdAt: 1, text: 'First line' } as const;
        const source = createTestSessionTranscriptSource({ sessionId: session.id, messages: [message] });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000 });
        await withChatListHarnessWebScrollerDom(scroller, async () => {
            const screen = await renderWithSessionTranscriptSource(
                <ChatList session={session} sessionSurfaceKey={surfaceKey} {...preview} />, source,
            );
            try {
                await triggerLegendChatListInitialFill(screen, { contentHeight: 3000, layoutHeight: 600 });
                const readProps = () => chatListHarnessState.legendListProps as LegendListProps<unknown>;
                expect(readProps().initialScrollAtEnd).toBe(true);
                await act(async () => readProps().onLoad?.({ elapsedTimeInMs: 0 }));
                await act(async () => source.update({
                    messages: [message, { ...message, id: 'preview-2', createdAt: 2, text: 'Newest line' }],
                    metadata: null, agentState: null, reducerState: null,
                }));
                expect(screen.getTextContent()).toContain('Newest line');
                expect(readProps().maintainScrollAtEnd).toMatchObject({ isMaintainingScrollAtEnd: expect.any(Function) });
            } finally {
                await screen.unmount();
            }
        });
    });

    it('preserves the reader’s viewport during observations and after preview exit', async () => {
        const saved = saveViewport();
        const message = { kind: 'agent-text', id: 'worker-update', localId: null, createdAt: 1, text: 'Worker update' } as const;
        const source = createTestSessionTranscriptSource({ sessionId: session.id });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000, scrollTop: 2400 });
        const writeViewport = (state: Parameters<typeof sync.onSessionViewportChange>[1]) => sync.onSessionViewportChange(session.id, state);
        await withChatListHarnessWebScrollerDom(scroller, async () => {
            const reader = await renderWithSessionTranscriptSource(<ChatList session={session} sessionSurfaceKey={surfaceKey} />, source);
            try {
                expect(chatListHarnessState.legendListProps?.initialScrollAtEnd).not.toBe(true);
                const screen = await renderWithSessionTranscriptSource(
                    <ChatList session={session} sessionSurfaceKey={surfaceKey} onViewportChange={writeViewport} {...preview} />, source,
                );
                try {
                    await triggerLegendChatListInitialFill(screen, { contentHeight: 3000, layoutHeight: 600 });
                    await act(async () => chatListHarnessState.legendListProps?.onLoad?.({ elapsedTimeInMs: 0 }));
                    await act(async () => source.update({
                        messages: [message], metadata: null, agentState: null, reducerState: null,
                    }));
                    await triggerLegendChatListScroll(2400, viewportGeometry, { turns: 1 });
                    expect(screen.getTextContent()).toContain('Worker update');
                    expect.soft(sync.getSessionViewport(session.id)).toEqual(saved);
                } finally {
                    await screen.unmount();
                }
                expect(sync.getSessionViewport(session.id)).toEqual(saved);
            } finally {
                await reader.unmount();
            }

            const fullSize = await renderWithSessionTranscriptSource(<ChatList session={session} sessionSurfaceKey={surfaceKey} />, source);
            try {
                expect(chatListHarnessState.legendListProps?.initialScrollAtEnd).not.toBe(true);
            } finally {
                await fullSize.unmount();
            }
        });
    });

    it('omits viewport overlays while the full Session shows catch-up and jump controls', async () => {
        saveViewport();
        storage.getState().beginSessionCatchUpNewer(session.id);
        const source = createTestSessionTranscriptSource({ sessionId: session.id });
        const scroller = createChatListHarnessWebScroller({ clientHeight: 600, scrollHeight: 3000, scrollTop: 200 });
        await withChatListHarnessWebScrollerDom(scroller, async () => {
            const render = (livePreview: boolean) => <ChatList session={session} sessionSurfaceKey={surfaceKey} {...livePreview ? preview : {}} />;
            const screen = await renderWithSessionTranscriptSource(render(true), source);
            try {
                await triggerLegendChatListInitialFill(screen, { contentHeight: 3000, layoutHeight: 600 });
                await detachFromTail(scroller);
                const fullSize = await renderWithSessionTranscriptSource(render(false), source);
                try {
                    await triggerLegendChatListInitialFill(fullSize, { contentHeight: 3000, layoutHeight: 600 });
                    await detachFromTail(scroller);
                    await vi.waitFor(() => {
                        expect(Boolean(fullSize.findByTestId('transcript-jump-to-bottom'))).toBe(true);
                        expect(Boolean(fullSize.findByTestId('transcript-catch-up-progress-overlay'))).toBe(true);
                    });
                    expect.soft(Boolean(screen.findByTestId('transcript-jump-to-bottom'))).toBe(false);
                    expect(Boolean(screen.findByTestId('transcript-catch-up-progress-overlay'))).toBe(false);
                } finally {
                    await fullSize.unmount();
                }
            } finally {
                await screen.unmount();
            }
        });
    });
});

describe('ChatList cold reload', () => {
    it.each([
        { detail: 'previous row key', delayMs: 0, rotatedKey: true, pinned: false },
        { detail: 'delayed rows with the same key', delayMs: 12_000, rotatedKey: false, pinned: false },
        { detail: 'rows that settle before the next frame', delayMs: 12_000, rotatedKey: false, pinned: false, holdFrames: true },
        { detail: 'delayed rows after a live-tail exit', delayMs: 12_000, rotatedKey: false, pinned: true },
    ])('places the reader from the saved viewport with $detail', async ({ delayMs, rotatedKey, pinned, holdFrames }) => {
        vi.useFakeTimers();
        try {
            const messages: Message[] = Array.from({ length: 25 }, (_, i) => ({
                kind: 'agent-text', id: `reload-${i}`, localId: null, seq: i + 1, createdAt: i + 1, text: `Reload row ${i}`,
            }));
            const wanted = messages[12]!;
            const savedItemId = rotatedKey ? 'msg:from-the-previous-reload' : resolveTranscriptMessageItemId(wanted);
            if (pinned) {
                storage.setState({ settings: { ...storage.getState().settings, transcriptScrollAutoFollowWhenPinned: false } });
                sync.markSessionLiveTailIntent(session.id);
            } else {
                sync.onSessionViewportChange(session.id, {
                    isPinned: false, shouldRestoreViewport: true, offsetY: 960,
                    anchor: {
                        kind: 'message', messageId: wanted.id, itemId: savedItemId,
                        itemOffsetPx: 24, seq: 13, capturedAtMs: Date.now(),
                    },
                });
            }

            // The session has hydrated, but its visible rows may reach the renderer much later.
            const loadTargetWindow = vi.fn(async () => ({
                status: 'retryable_error' as const, targetPresent: false, windowId: 'reload', targetSeq: 13,
                rawSeqs: [], appliedSeqs: [], olderCursor: null, newerCursor: null, hasMoreOlder: null, hasMoreNewer: null,
            }));
            const source = createTestSessionTranscriptSource({
                sessionId: session.id, messages: delayMs === 0 ? messages : [],
                history: { loadTargetWindow },
            });
            const scroller = createChatListHarnessWebScroller({
                clientHeight: 600, scrollHeight: delayMs === 0 ? 3000 : 600,
            });
            const row = createChatListHarnessWebElement(
                `transcript-item-${resolveTranscriptMessageItemId(wanted)}`, { top: 1440, bottom: 1560 },
            );
            const rect = row.getBoundingClientRect.bind(row);
            row.getBoundingClientRect = () => ({
                ...rect(), top: 1440 - scroller.scrollTop, bottom: 1560 - scroller.scrollTop,
            });
            if (delayMs === 0) scroller.setQuerySelectorAll('[data-testid]', [row]);
            const heldFrames: FrameRequestCallback[] = [];
            let frames: MockInstance<typeof requestAnimationFrame> | null = null;
            await withChatListHarnessWebScrollerDom(scroller, async () => {
                const screen = await renderWithSessionTranscriptSource(
                    <ChatList session={session} sessionSurfaceKey={JSON.stringify(['test-server', session.id])} />, source,
                );
                try {
                    const list = chatListHarnessState.legendListRefHandle as CapturingLegendListMockState['refHandle'];
                    list.scrollToIndex.mockImplementation(({ index }: { index: number }) => {
                        scroller.scrollTop = index * 120;
                        return Promise.resolve();
                    });
                    list.scrollToOffset.mockImplementation(({ offset }: { offset: number }) => {
                        scroller.scrollTop = offset;
                        return Promise.resolve();
                    });
                    list.scrollToEnd.mockImplementation(() => {
                        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
                        return Promise.resolve();
                    });
                    await triggerLegendChatListInitialFill(screen, {
                        contentHeight: scroller.scrollHeight, layoutHeight: 600,
                        state: { startBuffered: 0, endBuffered: delayMs === 0 ? 8 : -1, scroll: 0 },
                    });
                    if (delayMs > 0) {
                        expect(chatListHarnessState.legendListProps?.data).toHaveLength(0);
                        await triggerLegendChatListInitialFill(screen, {
                            contentHeight: 600, layoutHeight: 594,
                            state: { startBuffered: 0, endBuffered: -1, scroll: 0 },
                        });
                        await act(async () => { await vi.advanceTimersByTimeAsync(delayMs); });
                        expect(scroller.scrollTop).toBe(0);
                        // A busy page can publish, measure and settle its rows without painting a frame.
                        const measuredState = {
                            contentLength: 3000, scrollLength: 600, startBuffered: 0, endBuffered: 8, scroll: 0,
                            positionAtIndex: (index: number) => index * 120,
                        };
                        if (holdFrames) {
                            // Legend publishes its scroll node, and its content length precedes the page's height.
                            Object.assign(list, { getScrollableNode: () => document.querySelector('div') });
                            chatListHarnessState.legendListState = measuredState;
                            frames = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
                                heldFrames.push(callback);
                                return heldFrames.length;
                            });
                        }
                        // React publishes the page before Legend measures the new rows.
                        await act(async () => {
                            source.update({ messages, metadata: null, agentState: null, reducerState: null });
                        });
                        expect(scroller.scrollTop).toBe(0);
                        scroller.scrollHeight = 3000;
                        scroller.setQuerySelectorAll('[data-testid]', [row]);
                        // The mounted rows replace the list's estimates.
                        chatListHarnessState.legendListState = { ...measuredState, contentLength: 2990 };
                    }
                    const props = chatListHarnessState.legendListProps as LegendListProps<{ id: string }>;
                    expect(props.data!.some((item) => item.id === resolveTranscriptMessageItemId(wanted))).toBe(true);
                    await act(async () => {
                        props.onLoad?.({ elapsedTimeInMs: 0 });
                        await vi.advanceTimersByTimeAsync(48);
                    });
                    if (frames) {
                        frames.mockRestore();
                        await act(async () => {
                            for (const callback of heldFrames.splice(0)) callback(performance.now());
                            await vi.advanceTimersByTimeAsync(48);
                        });
                    }
                    if (pinned) {
                        expect(scroller.scrollTop).toBe(2400);
                    } else {
                        expect(row.getBoundingClientRect().top).toBe(24);
                        expect(loadTargetWindow).not.toHaveBeenCalled();
                    }
                } finally {
                    await screen.unmount();
                }
            });
        } finally {
            sync.markSessionLiveTailIntent(session.id);
            vi.useRealTimers();
        }
    });
});
