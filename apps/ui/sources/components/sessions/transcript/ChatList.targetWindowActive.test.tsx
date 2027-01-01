import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    chatListHarnessState, renderChatList, requireCapturedLegendListProps, resetChatListHarness,
    triggerLegendChatListInitialFill, triggerLegendChatListScroll, triggerLegendChatListWheel,
    createChatListHarnessWebElement, createChatListHarnessWebScroller, withChatListHarnessWebScrollerDom,
} from '@/dev/testkit/harness/chatListHarness';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { ChatTranscriptListItem } from './chatListTypes';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/harness/chatListHarness')).createChatListHarnessReactNativeMock({ platformOs: 'ios' }));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const scrollToIndex = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        resolveState: () => chatListHarnessState.legendListState,
        refHandle: {
            scrollToIndex,
            getScrollableNode: vi.fn(() => Platform.OS === 'web'
                ? document.querySelector<HTMLElement>('[data-testid="history-window-scroller"]')
                : null),
        },
        onCommit: (props) => { chatListHarnessState.legendListProps = props; },
    }).module;
});

vi.mock('react-native-safe-area-context', async () => ({
    ...(await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock()),
    initialWindowMetrics: null,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

await initializeRealAppRuntimeForTests();
const { sync } = await import('@/sync/sync');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { deletePersistedSessionViewport, readPersistedSessionViewport, upsertPersistedSessionViewport } = await import('@/sync/domains/state/sessionViewportPersistence');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ChatList } = await import('./ChatList');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
const { useTranscriptTargetWindowContinuationOwner } = await import('./viewport/window/useTranscriptTargetWindowContinuationOwner');

function AppSource({ children }: React.PropsWithChildren) {
    return <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>{children}</AppSessionTranscriptSourceProvider>;
}

const sessionId = 'session-target-window';
const serverId = 'srv_target_window';
const newestSeq = 60;
let home: Awaited<ReturnType<typeof serveAccountHomes>> | null = null;
const messageRequests: URL[] = [];
const homeUrl = 'https://target-window.test';
const accountId = 'viewer-account';

function plainMessage(seq: number) {
    return {
        id: `message-${seq}`, seq, localId: null, sidechainId: null,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Message ${seq}` } } },
        createdAt: seq, updatedAt: seq,
    };
}

beforeEach(() => {
    messageRequests.length = 0;
    resetChatListHarness({ platformOs: 'ios' });
});

async function openTargetWindow({
    active = true,
    otherHome = false,
    computerOffline = false,
    pagedNewer = false,
    routeTarget = false,
    onNextNewerPageRequested,
}: {
    active?: boolean;
    otherHome?: boolean;
    computerOffline?: boolean;
    pagedNewer?: boolean;
    routeTarget?: boolean;
    onNextNewerPageRequested?: () => Promise<void>;
} = {}) {
    const session = createSessionFixture({ id: sessionId, serverId, active, seq: newestSeq });
    const machine = createMachineFixture({ active: !computerOffline, activeAt: computerOffline ? 1 : Date.now() });
    const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
    const sessions = createSessionMetadataHttpBoundary(() => ({ [sessionId]: session }));
    home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: homeUrl, serverIdentityId: serverId, accountId, settings: {
            transcriptGroupingMode: 'linear', transcriptMotionPreset: 'off', transcriptScrollPinOffsetThresholdPx: 72,
        } }, ...(otherHome ? [{ key: 'focused', serverUrl: 'https://focused-window.test',
            serverIdentityId: 'srv_focused_window', accountId: 'focused-account' }] : [])],
        route: createSessionReadBatchHttpBoundary(async ({ path, url }) => {
            if (url.origin === homeUrl && path === `/v1/sessions/${sessionId}/messages`) {
                messageRequests.push(url);
                if (url.searchParams.get('beforeSeq') === '21') return Response.json({
                    messages: [plainMessage(20), plainMessage(19)], hasMore: true, nextBeforeSeq: 19,
                });
                if (url.searchParams.get('beforeSeq') === '19') return Response.json({
                    messages: [plainMessage(18)], hasMore: false, nextBeforeSeq: 18,
                });
                const newerMessages = Array.from({ length: newestSeq - 20 }, (_, index) => plainMessage(21 + index));
                if (url.searchParams.has('afterSeq')) {
                    const afterSeq = Number(url.searchParams.get('afterSeq'));
                    if (afterSeq === newestSeq - 1) await onNextNewerPageRequested?.();
                    const remaining = newerMessages.filter(message => message.seq > afterSeq);
                    const page = pagedNewer && afterSeq === 20 ? remaining.slice(0, -1) : remaining;
                    return Response.json({
                        messages: page, hasMore: page.length < remaining.length,
                        nextAfterSeq: page.at(-1)?.seq ?? null,
                    });
                }
                return Response.json({ messages: [...newerMessages.reverse(), plainMessage(20), plainMessage(19)],
                    hasMore: true, nextBeforeSeq: 19 });
            }
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/machines') return Response.json(url.origin === homeUrl ? [machineRow] : []);
            return url.origin === homeUrl ? sessions.handle(url) ?? undefined : undefined;
        }).handle,
    });
    expect(await sync.ensureSessionVisibleForMessageRoute(sessionId, {
        serverId, forceRefresh: true, awaitMessageHydration: true,
    })).toMatchObject({ kind: 'available' });
    const target = routeTarget
        ? { kind: 'route-message-id' as const, routeMessageId: 'message-20', seqHint: 20 }
        : { kind: 'seq' as const, seq: 20 };
    expect(await sync.loadTargetWindowMessages(sessionId, target)).toMatchObject({
        status: 'loaded', targetPresent: true, olderCursor: 19, hasMoreOlder: true, hasMoreNewer: pagedNewer,
    });
    chatListHarnessState.sessionState = getStorage().getState().sessions[sessionId];
    vi.useFakeTimers();
    if (typeof globalThis.requestAnimationFrame !== 'function') {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0));
        vi.stubGlobal('cancelAnimationFrame', (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
    }
}

afterEach(async () => {
    standardCleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    await home?.dispose();
    home = null;
    vi.unstubAllGlobals();
});

async function renderAtBottom() {
    const screen = await renderChatList(<ChatList
        session={chatListHarnessState.sessionState}
        sessionSurfaceKey={sessionAddressKey({ serverId, sessionId })}
    />);
    // A two-row viewport is already inside the real item-prefetch threshold even
    // at the bottom. Serve a longer newer side and measure its bottom viewport so
    // the older frontier remains untouched until this test reaches that edge.
    const rowCount = requireCapturedLegendListProps().data.length;
    const rowHeight = 60;
    const layoutHeight = 600;
    const contentHeight = rowCount * rowHeight;
    const scroll = contentHeight - layoutHeight;
    const start = Math.floor(scroll / rowHeight);
    await triggerLegendChatListInitialFill(screen, { contentHeight, layoutHeight,
        state: { scroll, start, end: rowCount - 1, startBuffered: start - 2, endBuffered: rowCount - 1,
            positionAtIndex: index => index * rowHeight, sizeAtIndex: () => rowHeight },
        flushOptions: { advanceTimersMs: 0, cycles: 1, turns: 1 } });
    await act(async () => {
        const list = requireCapturedLegendListProps();
        // The transcript adapter synthesizes content size from Legend's measured
        // state on load; Legend itself has no onContentSizeChange callback.
        list.onLoad?.({ elapsedTimeInMs: 12 });
    });
    await triggerLegendChatListScroll(scroll, {
        contentSize: { width: 400, height: contentHeight }, layoutMeasurement: { width: 400, height: layoutHeight },
    }, { advanceTimersMs: 0, cycles: 1, turns: 1 });
    await screen.settle({ advanceTimersMs: 160, cycles: 1, turns: 1 });
    expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({ olderCursor: 19, hasMoreOlder: true });
    expect(messageRequests.some(url => url.searchParams.get('beforeSeq') === '19')).toBe(false);
    messageRequests.length = 0;
    return screen;
}

describe('ChatList target-window active live-tail gating', () => {
    it.each([
        { entry: 'the first message', anchorSeq: 1, hasMoreOlder: false },
        { entry: 'a window with earlier messages', anchorSeq: 151, hasMoreOlder: true },
    ])('restores the Task opening correctly at $entry', async ({ anchorSeq, hasMoreOlder }) => {
        const reloadId = `task-opening-reload-${anchorSeq}`;
        const total = 320;
        const messages = Array.from({ length: total }, (_, index) => plainMessage(index + 1));
        const session = createSessionFixture({ id: reloadId, serverId, seq: total });
        const sessions = createSessionMetadataHttpBoundary(() => ({ [reloadId]: session }));
        home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: homeUrl, serverIdentityId: serverId, accountId, settings: {
                transcriptGroupingMode: 'linear', transcriptMotionPreset: 'off',
            } }],
            route: createSessionReadBatchHttpBoundary(async ({ path, url }) => {
                if (path === `/v1/sessions/${reloadId}/messages`) {
                    messageRequests.push(url);
                    const before = url.searchParams.get('beforeSeq');
                    const after = url.searchParams.get('afterSeq');
                    const remaining = after !== null
                        ? messages.filter(message => message.seq > Number(after))
                        : messages.filter(message => before === null || message.seq < Number(before)).reverse();
                    const page = remaining.slice(0, Number(url.searchParams.get('limit')));
                    return Response.json({
                        messages: page, hasMore: page.length < remaining.length,
                        [after === null ? 'nextBeforeSeq' : 'nextAfterSeq']: page.at(-1)?.seq ?? null,
                    });
                }
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
                if (path === '/v1/artifacts' || path === '/v1/machines') return Response.json([]);
                return sessions.handle(url) ?? undefined;
            }).handle,
        });
        const scope = getActiveServerAccountScope()!;
        const messageId = `message-${anchorSeq}`;
        upsertPersistedSessionViewport(reloadId, {
            isPinned: false, offsetY: (total - anchorSeq) * 60, lastUpdatedAt: Date.now(),
            anchor: { kind: 'message', messageId, itemId: `msg:${messageId}`, seq: anchorSeq, itemOffsetPx: 0, capturedAtMs: Date.now() },
        }, scope);
        const originalPlatform = Platform.OS;
        try {
            expect(await sync.ensureSessionVisibleForMessageRoute(reloadId, {
                serverId, awaitMessageHydration: true,
            })).toMatchObject({ kind: 'available' });
            expect(sync.getSessionTargetWindowState(reloadId).isWindowMode).toBe(false);
            expect(Object.values(getStorage().getState().sessionMessages[reloadId]!.messagesById)
                .some(message => message.seq === anchorSeq)).toBe(false);
            const savedAnchor = sync.getSessionViewport(reloadId)?.anchor;
            if (savedAnchor?.seq == null) throw new Error('Expected the persisted message anchor');
            expect(savedAnchor).toMatchObject({ messageId, seq: anchorSeq });
            messageRequests.length = 0;
            // Exercise the post-restore window through the same Home-backed materializer as entry restore.
            expect(await sync.loadTargetWindowMessages(reloadId, { kind: 'seq', seq: savedAnchor.seq }, {
                direction: 'initial',
            })).toMatchObject({ status: 'loaded', targetPresent: true, hasMoreOlder, hasMoreNewer: true });
            chatListHarnessState.sessionState = getStorage().getState().sessions[reloadId]!;
            scrollToIndex.mockClear();
            const { PresentedSessionTaskItemsContext } = await import('@/components/sessions/work/sessionWorkTaskItems');
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
            vi.useFakeTimers();
            const rowHeight = 60;
            const layoutHeight = 600;
            const scroller = createChatListHarnessWebScroller({
                clientHeight: layoutHeight, scrollHeight: (hasMoreOlder ? 301 : 152) * rowHeight, scrollTop: hasMoreOlder ? 150 * rowHeight : 0,
                testId: 'history-window-scroller',
            });
            if (!hasMoreOlder) {
                const restoredMessage = Object.values(getStorage().getState().sessionMessages[reloadId]!.messagesById)
                    .find(message => message.seq === anchorSeq);
                if (!restoredMessage) throw new Error('Expected the restored message in the transcript store');
                scroller.setQuerySelectorAll('[data-testid]', [
                    createChatListHarnessWebElement(`transcript-item-msg:${restoredMessage.id}`, { top: 0, bottom: rowHeight }),
                    createChatListHarnessWebElement(`transcript-anchor-message-${restoredMessage.id}`, { top: 0, bottom: rowHeight }),
                ]);
            }
            await withChatListHarnessWebScrollerDom(scroller, async () => {
                const screen = await renderChatList(
                    <PresentedSessionTaskItemsContext.Provider value={{
                        sessionId: reloadId, scope,
                        items: { refs: [], linkedRefs: [], items: new Map(), complete: true, settled: true },
                        links: [{ key: 'task', title: 'Keep every draft', href: '/task', works: true }],
                    }}>
                        <ChatList session={chatListHarnessState.sessionState}
                            sessionSurfaceKey={sessionAddressKey({ serverId, sessionId: reloadId })} />
                    </PresentedSessionTaskItemsContext.Provider>,
                );
                try {
                    const listItems = () => requireCapturedLegendListProps().data as ChatTranscriptListItem[];
                    await triggerLegendChatListInitialFill(screen, { contentHeight: scroller.scrollHeight, layoutHeight,
                        state: { scroll: scroller.scrollTop,
                            positionAtIndex: index => index * rowHeight, sizeAtIndex: () => rowHeight },
                        flushOptions: { advanceTimersMs: 0, cycles: 1, turns: 1 } });
                    await act(async () => { requireCapturedLegendListProps().onLoad?.({ elapsedTimeInMs: 12 }); });
                    await screen.settle({ advanceTimersMs: 16, cycles: 12 });
                    expect(messageRequests.map(url => [url.searchParams.get('beforeSeq'), url.searchParams.get('afterSeq')]))
                        .toEqual([[String(anchorSeq + 1), null], [null, String(anchorSeq)]]);
                    expect(sync.getSessionTargetWindowState(reloadId)).toMatchObject({
                        isWindowMode: true, targetSeq: anchorSeq, hasMoreOlder, hasMoreNewer: true,
                    });
                    expect(sync.getSessionOlderMessagesAvailability(reloadId)).toBe(hasMoreOlder);
                    expect(listItems()[0]).toMatchObject(hasMoreOlder
                        ? { kind: 'transcript-window-gap', direction: 'older' }
                        : { kind: 'message', seq: 1 });
                    if (!hasMoreOlder) expect(scroller.scrollTop).toBe(0);
                    const lines = screen.findAllHostsByTestId('transcript-session-task');
                    expect(lines).toHaveLength(hasMoreOlder ? 0 : 1);
                    if (!hasMoreOlder) {
                        expect(screen.getTextContent()).toMatch(/Keep every draft\W+Message 1\b/);
                        expect(scrollToIndex).not.toHaveBeenCalled();
                    }
                } finally {
                    await screen.unmount();
                }
            });
        } finally {
            deletePersistedSessionViewport(reloadId, scope);
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it('pages and shows inherited context at the top of a retained fork window', async () => {
        const childId = 'retained-transcript-fork';
        const parentId = 'retained-transcript-parent';
        const childPath = `/v1/sessions/${childId}/messages`;
        const parentPath = `/v1/sessions/${parentId}/messages`;
        const cutoff = 507;
        const child = createSessionFixture({
            id: childId, serverId, seq: 268, active: false, metadataLayoutVersion: 1,
            metadata: { path: '/repo', host: 'test', forkVisualsV1: { v: 1, copies: [] } },
            ownerMetadataView: {
                path: '/repo', host: 'test',
                forkV1: { v: 1, parentSessionId: parentId, parentCutoffSeqInclusive: cutoff,
                    createdAtMs: 1, strategy: 'replay', visualCopies: [] },
            },
        });
        const parent = createSessionFixture({ id: parentId, serverId, seq: cutoff + 1, active: false });
        const childRows = Array.from({ length: 268 }, (_, index) => plainMessage(index + 1));
        const parentRows = [cutoff + 1, 501, 1].map(seq => ({ ...plainMessage(seq), id: `parent-${seq}` }));
        home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: homeUrl, serverIdentityId: serverId, accountId, settings: {
                transcriptGroupingMode: 'linear', transcriptMotionPreset: 'off',
            } }],
            route: createSessionReadBatchHttpBoundary(({ path, url }) => {
                if (path === childPath || path === parentPath) {
                    messageRequests.push(url);
                    const before = url.searchParams.get('beforeSeq');
                    if (path === parentPath) return Response.json({
                        messages: parentRows.filter(message => message.seq < Number(before ?? Infinity)), hasMore: false,
                    });
                    if (before === '52') return Response.json({ messages: childRows.slice(0, 51).reverse(), hasMore: false });
                    if (url.searchParams.get('afterSeq') === '51') return Response.json({
                        messages: childRows.slice(51, 201), hasMore: true, nextAfterSeq: 201,
                    });
                    return Response.json({ messages: childRows.slice(201).reverse(), hasMore: true, nextBeforeSeq: 202 });
                }
                if (path === `/v2/sessions/${childId}`) return Response.json(createPlainSessionByIdResponseFixture(child));
                if (path === `/v2/sessions/${parentId}`) return Response.json(createPlainSessionByIdResponseFixture(parent));
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
                if (path === '/v1/artifacts' || path === '/v1/machines') return Response.json([]);
                return undefined;
            }).handle,
        });
        const scope = getActiveServerAccountScope();
        upsertPersistedSessionViewport(childId, {
            isPinned: false, offsetY: 9000, lastUpdatedAt: Date.now(),
            anchor: { kind: 'message', messageId: 'message-51', itemId: 'message-51', seq: 51, itemOffsetPx: 0, capturedAtMs: Date.now() },
        }, scope);
        try {
            expect(await sync.ensureSessionVisibleForMessageRoute(childId, {
                serverId, hydrateMessages: false,
            })).toMatchObject({ kind: 'available' });
            const anchor = sync.getSessionViewport(childId)?.anchor;
            expect(anchor).toMatchObject({ seq: 51 });
            messageRequests.length = 0;
            expect(await sync.loadTargetWindowMessages(childId, { kind: 'seq', seq: anchor!.seq! })).toMatchObject({
                status: 'loaded', hasMoreOlder: false, hasMoreNewer: true, newerCursor: 201,
            });
            expect(messageRequests.map(url => [url.pathname, url.searchParams.get('beforeSeq'), url.searchParams.get('afterSeq')]))
                .toEqual([[childPath, '52', null], [childPath, null, '51']]);
            expect(getStorage().getState().sessions[parentId]).toBeUndefined();
            const childSession = getStorage().getState().sessions[childId]!;
            chatListHarnessState.sessionState = childSession;
            vi.useFakeTimers();
            if (typeof globalThis.requestAnimationFrame !== 'function') {
                vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0));
                vi.stubGlobal('cancelAnimationFrame', (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
            }
            const screen = await renderChatList(<ChatList
                session={childSession}
                sessionSurfaceKey={sessionAddressKey({ serverId, sessionId: childId })}
            />);
            try {
                const listItems = () => requireCapturedLegendListProps().data as ChatTranscriptListItem[];
                const rowHeight = 60;
                const layoutHeight = 600;
                const contentHeight = listItems().length * rowHeight;
                const position = (index: number) => index * rowHeight;
                await triggerLegendChatListInitialFill(screen, { contentHeight, layoutHeight,
                    state: { scroll: position(50), start: 50, end: 59, startBuffered: 48, endBuffered: 61,
                        positionAtIndex: position, sizeAtIndex: () => rowHeight },
                    flushOptions: { advanceTimersMs: 0, cycles: 1, turns: 1 } });
                await act(async () => { requireCapturedLegendListProps().onLoad?.({ elapsedTimeInMs: 12 }); });
                const geometry = { contentSize: { width: 400, height: contentHeight },
                    layoutMeasurement: { width: 400, height: layoutHeight } };
                await triggerLegendChatListScroll(position(50), geometry, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                await screen.settle({ advanceTimersMs: 160, cycles: 1, turns: 1 });
                expect(listItems().slice(0, 2)).toMatchObject([
                    { kind: 'fork-divider', childSessionId: childId },
                    { kind: 'message', seq: 1, originSessionId: childId },
                ]);
                expect(messageRequests).toHaveLength(2);

                chatListHarnessState.legendListState = { ...chatListHarnessState.legendListState,
                    scroll: 0, start: 0, end: 9, startBuffered: 0, endBuffered: 11 };
                await triggerLegendChatListScroll(0, geometry, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                await act(async () => { requireCapturedLegendListProps().onStartReached?.(); });
                await screen.settle({ advanceTimersMs: 0, cycles: 10 });
                expect(messageRequests.slice(2).map(url => [url.pathname, url.searchParams.get('beforeSeq')]))
                    .toEqual([[parentPath, '508']]);
                expect(listItems().slice(0, 4)).toMatchObject([
                    { kind: 'message', seq: 1, originSessionId: parentId },
                    { kind: 'message', seq: 501, originSessionId: parentId },
                    { kind: 'fork-divider', childSessionId: childId },
                    { kind: 'message', seq: 1, originSessionId: childId },
                ]);
                expect(sync.getSessionTargetWindowState(childId)).toMatchObject({ isWindowMode: true, hasMoreNewer: true });

                const { SessionTranscriptNavigationPane } = await import('@/components/sessions/panes/SessionTranscriptNavigationPane');
                const { TranscriptNavigationPanel } = await import('./navigation/TranscriptNavigationPanel');
                const pane = await renderChatList(<SessionTranscriptNavigationPane sessionId={childId} />);
                try {
                    const panel = pane.tree.findByType(TranscriptNavigationPanel).props as React.ComponentProps<typeof TranscriptNavigationPanel>;
                    const inherited = panel.entries.find(entry => entry.seq === 1 && entry.contextSegment?.originSessionId === parentId);
                    if (!inherited) throw new Error('Expected the inherited prompt at seq 1 in Navigate');
                    scrollToIndex.mockClear();
                    await act(async () => { void panel.onEntryPress(inherited); });
                    expect(scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index: 0 }));
                } finally { await pane.unmount(); }
            } finally { await screen.unmount(); }
        } finally { deletePersistedSessionViewport(childId, scope); }
    });

    it.each(['held end', 'reading position'] as const)('keeps the %s detached when wheeling to the end of a history window', async (check) => {
        let finishNewerPage!: () => void;
        const newerPage = new Promise<void>(resolve => { finishNewerPage = resolve; });
        await openTargetWindow({ pagedNewer: true, onNextNewerPageRequested: () => newerPage });
        const window = sync.getSessionTargetWindowState(sessionId);
        const onViewportChange = vi.fn(sync.onSessionViewportChange.bind(sync, sessionId));
        const anchor = { kind: 'message' as const, itemId: 'message-20', itemOffsetPx: 0, messageId: 'message-20', seq: 20, capturedAtMs: Date.now() };
        sync.onSessionViewportChange(sessionId, { isPinned: false, offsetY: 400, shouldRestoreViewport: true, anchor });
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        const layoutHeight = 600;
        const contentHeight = 2520;
        const scroller = createChatListHarnessWebScroller({
            clientHeight: layoutHeight, scrollHeight: contentHeight, scrollTop: 1400,
            testId: 'history-window-scroller',
        });
        try {
            await withChatListHarnessWebScrollerDom(scroller, async () => {
                const screen = await renderChatList(<ChatList
                    session={chatListHarnessState.sessionState}
                    sessionSurfaceKey={sessionAddressKey({ serverId, sessionId })}
                    onViewportChange={onViewportChange}
                />);
                try {
                    const state = { scroll: 1400, start: 23, end: 33, startBuffered: 21, endBuffered: 35,
                        positionAtIndex: (index: number) => index * 60, sizeAtIndex: () => 60 };
                    await triggerLegendChatListInitialFill(screen, { contentHeight, layoutHeight, state,
                        flushOptions: { advanceTimersMs: 0, cycles: 1, turns: 1 } });
                    await act(async () => { requireCapturedLegendListProps().onLoad?.({ elapsedTimeInMs: 12 }); });
                    const geometry = { contentSize: { width: 400, height: contentHeight },
                        layoutMeasurement: { width: 400, height: layoutHeight } };
                    await triggerLegendChatListScroll(scroller.scrollTop, geometry, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                    await screen.settle({ advanceTimersMs: 160, cycles: 1, turns: 1 });
                    sync.onSessionViewportChange(sessionId, { isPinned: false, offsetY: 400, shouldRestoreViewport: true, anchor });
                    expect(sync.getSessionViewport(sessionId)).toMatchObject({ isPinned: false, anchor });
                    expect(readPersistedSessionViewport(sessionId, getActiveServerAccountScope())).toMatchObject({
                        isPinned: false, offsetY: 400, anchor: { messageId: 'message-20', seq: 20 },
                    });
                    expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({ hasMoreNewer: true });

                    await triggerLegendChatListWheel(500, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                    scroller.scrollTop = contentHeight - layoutHeight;
                    chatListHarnessState.legendListState = { ...chatListHarnessState.legendListState,
                        scroll: scroller.scrollTop, start: 31, end: 41, startBuffered: 29, endBuffered: 41 };
                    await triggerLegendChatListScroll(scroller.scrollTop, geometry, { advanceTimersMs: 0, cycles: 1, turns: 1 });

                    if (check === 'held end') {
                        expect(requireCapturedLegendListProps().maintainScrollAtEnd?.isMaintainingScrollAtEnd?.() ?? false).toBe(false);
                    } else {
                        expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({ isWindowMode: true, windowId: window.windowId });
                        expect(sync.getSessionViewport(sessionId)).toMatchObject({ isPinned: false, anchor });
                        expect(screen.findByTestId('transcript-jump-to-bottom')).not.toBeNull();
                        await screen.pressByTestIdAsync('transcript-jump-to-bottom');
                        await screen.settle({ advanceTimersMs: 0, cycles: 10 });
                        expect(sync.getSessionTargetWindowState(sessionId).isWindowMode).toBe(false);
                        expect(sync.getSessionViewport(sessionId)).toMatchObject({ isPinned: true, anchor: null });

                        // The live projection can measure before Legend has finished moving to its end.
                        scroller.scrollHeight = contentHeight + 2 * layoutHeight;
                        chatListHarnessState.legendListState = {
                            ...chatListHarnessState.legendListState,
                            contentLength: scroller.scrollHeight,
                            scroll: scroller.scrollTop,
                        };
                        const liveList = requireCapturedLegendListProps();
                        expect(screen.getTextContent()).toContain(`Message ${newestSeq}`);
                        await act(async () => { liveList.onLoad?.({ elapsedTimeInMs: 12 }); });
                        expect(screen.findByTestId('transcript-jump-to-bottom')).not.toBeNull();

                        onViewportChange.mockClear();
                        scroller.scrollTop = scroller.scrollHeight - layoutHeight;
                        await triggerLegendChatListScroll(scroller.scrollTop, {
                            ...geometry, contentSize: { ...geometry.contentSize, height: scroller.scrollHeight },
                        }, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                        expect(screen.findAllByTestId('transcript-jump-to-bottom')).toHaveLength(0);
                        expect(onViewportChange).not.toHaveBeenCalled();

                        const scope = getActiveServerAccountScope();
                        expect(readPersistedSessionViewport(sessionId, scope)).toBeNull();

                        const distanceFromLiveTail = 420;
                        const expectedSeq = newestSeq - 7;
                        const messages = getStorage().getState().sessionMessages[sessionId]!.messagesById;
                        const row = (liveList.data as readonly ChatTranscriptListItem[]).find(item =>
                            item.kind === 'message' && messages[item.messageId]?.seq === expectedSeq);
                        if (!row || row.kind !== 'message') throw new Error('Expected the older message in the live transcript');
                        const itemElement = createChatListHarnessWebElement(
                            `transcript-item-${row.id}`, { top: -20, bottom: 40 },
                        );
                        const messageElement = createChatListHarnessWebElement(
                            `transcript-anchor-message-${row.messageId}`, { top: -20, bottom: 40 },
                        );
                        scroller.setQuerySelectorAll('[data-testid]', [itemElement, messageElement]);
                        const scroll = scroller.scrollTop - distanceFromLiveTail;
                        await triggerLegendChatListWheel(-distanceFromLiveTail, { advanceTimersMs: 0, cycles: 1, turns: 1 });
                        scroller.scrollTop = scroll;
                        chatListHarnessState.legendListState = { ...chatListHarnessState.legendListState, scroll };
                        await triggerLegendChatListScroll(scroll, {
                            ...geometry,
                            contentSize: { ...geometry.contentSize, height: scroller.scrollHeight },
                            isTrusted: true,
                        }, { advanceTimersMs: 0, cycles: 1, turns: 1 });

                        expect(screen.findByTestId('transcript-jump-to-bottom')).not.toBeNull();
                        expect(readPersistedSessionViewport(sessionId, scope)).toBeNull();
                        await screen.settle({
                            advanceTimersMs: sync.getSyncTuning().transcriptViewportAnchorCaptureDebounceMs,
                            cycles: 1,
                            turns: 1,
                        });
                        const readingPosition = { isPinned: false, offsetY: distanceFromLiveTail, anchor: {
                            messageId: `message-${expectedSeq}`, seq: expectedSeq, itemOffsetPx: -20,
                        } };
                        expect(sync.getSessionViewport(sessionId)).toMatchObject({
                            ...readingPosition,
                            anchor: { ...readingPosition.anchor, messageId: row.messageId },
                        });
                        expect(readPersistedSessionViewport(sessionId, scope)).toMatchObject(readingPosition);
                    }
                } finally {
                    await screen.unmount();
                }
            });
        } finally {
            finishNewerPage();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it.each([
        { label: 'a stopped Session', active: false },
        { label: 'a stopped Session of another Home', active: false, otherHome: true },
        { label: 'a stopped Session on an offline computer', active: false, computerOffline: true },
        { label: 'an active Session', active: true },
        { label: 'a reopened route window of another Home', active: false, otherHome: true, routeTarget: true },
    ])('pages both edges of the target window for $label', async (scenario) => {
        await openTargetWindow({ ...scenario, pagedNewer: true });
        expect(chatListHarnessState.sessionState.active).toBe(scenario.active);
        const { windowId } = sync.getSessionTargetWindowState(sessionId);
        const hook = await renderHook(() => useTranscriptTargetWindowContinuationOwner({
            activeTargetWindowTargetRef: React.useRef(null),
            activeWindowState: sync.getSessionTargetWindowState(sessionId),
            isReadyForLoad: () => true,
            isWarmKeepAliveInstance: false,
            sessionId,
            targetWindowEdgeLoadInFlightRef: React.useRef(null),
        }), { wrapper: AppSource });

        messageRequests.length = 0;
        hook.getCurrent().observeReachedEdge('older');
        await flushHookEffects({ advanceTimersMs: 0, cycles: 10 });

        expect(messageRequests.map(url => ({ origin: url.origin, path: url.pathname, beforeSeq: url.searchParams.get('beforeSeq') }))).toEqual([
            { origin: homeUrl, path: `/v1/sessions/${sessionId}/messages`, beforeSeq: '19' },
        ]);
        expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({
            isWindowMode: true, windowId, targetSeq: 20, olderCursor: 18, hasMoreOlder: false,
        });
        expect(Object.values(getStorage().getState().sessionMessages[sessionId]!.messagesById)
            .some(message => message.seq === 18)).toBe(true);

        messageRequests.length = 0;
        hook.getCurrent().observeReachedEdge('newer');
        await flushHookEffects({ advanceTimersMs: 0, cycles: 10 });

        expect(messageRequests.map(url => ({ origin: url.origin, path: url.pathname, afterSeq: url.searchParams.get('afterSeq') }))).toEqual([
            { origin: homeUrl, path: `/v1/sessions/${sessionId}/messages`, afterSeq: String(newestSeq - 1) },
        ]);
        expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({
            isWindowMode: true, windowId, targetSeq: 20, newerCursor: newestSeq, hasMoreNewer: false,
        });
        expect(Object.values(getStorage().getState().sessionMessages[sessionId]!.messagesById)
            .some(message => message.seq === newestSeq)).toBe(true);
    });

    it('pages an active target window on the older list edge', async () => {
        await openTargetWindow();
        const screen = await renderAtBottom();
        chatListHarnessState.legendListState = { ...chatListHarnessState.legendListState,
            scroll: 0, start: 0, end: 9, startBuffered: 0, endBuffered: 11 };
        await act(async () => { await requireCapturedLegendListProps().onStartReached?.(); });
        await screen.settle({ advanceTimersMs: 0, cycles: 10 });

        expect(messageRequests.map(url => ({ path: url.pathname, beforeSeq: url.searchParams.get('beforeSeq') }))).toEqual([
            { path: `/v1/sessions/${sessionId}/messages`, beforeSeq: '19' },
        ]);
        expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({
            isWindowMode: true, targetSeq: 20, olderCursor: 18, hasMoreOlder: false,
        });
        expect(Object.values(getStorage().getState().sessionMessages[sessionId]!.messagesById)
            .some(message => message.seq === 18)).toBe(true);
    });

    it('exits target-window mode through live-tail intent at the newest edge when no newer pages remain', async () => {
        await openTargetWindow();
        const screen = await renderAtBottom();
        await act(async () => { await requireCapturedLegendListProps().onEndReached?.(); });
        await screen.settle({ advanceTimersMs: 0, cycles: 10 });

        expect(sync.getSessionTargetWindowState(sessionId)).toMatchObject({ isWindowMode: false, targetSeq: null });
        expect(messageRequests.some(url => url.searchParams.get('beforeSeq') === '19')).toBe(false);
    });
});
