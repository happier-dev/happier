/**
 * Native transcript whose first height is an estimate that later shrinks below one viewport.
 *
 * Legend publishes `contentLength` from row estimates before rows are measured. When that estimate
 * exceeds the viewport, session open settles its fill as already sufficient. The rows can then
 * measure (or collapse) to less than a viewport, where nothing can scroll and the older pager
 * cannot arm. The reader must still get older history, or at least the explicit action for it.
 */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    buildFlashListChatListItems,
    flashListChatListHarnessState,
    renderChatList,
    requireCapturedLegendListProps,
    resetLegendChatListHarness,
} from '@/dev/testkit/harness/chatListHarness';
import { installFlashListChatListCommonModuleMocks } from '@/dev/testkit/harness/chatListHarnessModuleMocks';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWPORT_HEIGHT_PX = 640;
const loadOlderMessagesSpy = vi.hoisted(() => vi.fn(async () => (
    { loaded: 0, hasMore: true, status: 'loaded' as 'loaded' | 'no_more' }
)));

installFlashListChatListCommonModuleMocks();

vi.mock('@/components/sessions/chatListItems', () => ({
    buildChatListItems: buildFlashListChatListItems,
    buildChatListItemsCached: (options: Parameters<typeof buildFlashListChatListItems>[0]) => ({
        cache: null,
        items: buildFlashListChatListItems(options),
    }),
}));

vi.mock('@/sync/sync', async () => (
    (await import('@/dev/testkit/harness/chatListHarness')).createFlashListChatListSyncModuleMock({
        getSessionViewport: () => null,
        loadOlderMessages: loadOlderMessagesSpy,
    })
));

vi.mock('./ChatFooter', () => ({
    ChatFooter: () => React.createElement('ChatFooter'),
}));

vi.mock('./MessageView', () => ({
    MessageView: () => React.createElement('MessageView'),
    MessageViewWithSessionCommon: () => React.createElement('MessageViewWithSessionCommon'),
}));

vi.mock('@/components/sessions/transcript/turns/TurnView', () => ({
    TurnView: () => React.createElement('TurnView'),
    TurnViewWithSessionCommon: () => React.createElement('TurnViewWithSessionCommon'),
}));

vi.mock('@/components/sessions/pending/PendingMessagesTranscriptBlock', () => ({
    PendingMessagesTranscriptBlock: () => React.createElement('PendingMessagesTranscriptBlock'),
}));

vi.mock('@/components/sessions/actions/SessionActionDraftCard', () => ({
    SessionActionDraftCard: () => React.createElement('SessionActionDraftCard'),
}));

vi.mock('@/sync/domains/state/agentStateCapabilities', () => ({
    getPermissionsInUiWhileLocal: () => ({}),
}));

vi.mock('@/components/markdown/enriched/preloadEnrichedMarkdownRuntime', () => ({
    isEnrichedMarkdownRuntimePreloaded: () => true,
    preloadEnrichedMarkdownRuntime: () => Promise.resolve(),
    useEnrichedMarkdownRuntimeStatus: () => 'ready',
}));

const { ChatList } = await import('./ChatList');

describe('ChatList native transcript that shrinks below one viewport after opening', () => {
    beforeEach(() => {
        resetLegendChatListHarness({ platformOs: 'ios' });
        loadOlderMessagesSpy.mockClear();
        flashListChatListHarnessState.sessionMessagesState = {
            isLoaded: true,
            messages: [
                { kind: 'user-text', id: 'oldest', localId: null, createdAt: 1, text: 'first' },
                { kind: 'agent-text', id: 'newest', localId: null, createdAt: 2, text: 'second', isThinking: false },
            ],
        };
    });

    afterEach(() => {
        standardCleanup();
    });

    async function openNativeChatList(initialContentHeightPx: number) {
        const screen = await renderChatList(React.createElement(ChatList, {
            session: { ...flashListChatListHarnessState.sessionState },
        }), { flushOptions: { cycles: 0 } });
        const legendRef = flashListChatListHarnessState.legendListRefHandle as {
            getState: () => Record<string, unknown>;
        };
        const readBaseState = legendRef.getState;
        let contentLength = initialContentHeightPx;
        legendRef.getState = () => ({ ...readBaseState(), contentLength, scrollLength: VIEWPORT_HEIGHT_PX });

        const publishContentHeight = async (heightPx: number) => {
            contentLength = heightPx;
            await act(async () => {
                requireCapturedLegendListProps().onItemSizeChanged({ index: 0, previous: 0, size: 100 });
            });
            await screen.settle();
        };
        const publishViewportHeight = async (heightPx: number) => {
            const identityHost = screen.findAllByTestId('transcript-chat-list')
                .find((node) => typeof node.props.onLayout === 'function');
            await act(async () => {
                identityHost?.props.onLayout({
                    nativeEvent: { layout: { height: heightPx, width: 400, x: 0, y: 0 } },
                });
            });
            await screen.settle();
        };
        await publishViewportHeight(VIEWPORT_HEIGHT_PX);
        await act(async () => {
            requireCapturedLegendListProps().onLoad?.({ elapsedTimeInMs: 5 });
        });
        await publishContentHeight(initialContentHeightPx);
        const hasEarlierMessagesAction = () => (
            screen.findAllByTestId('transcript-older-load-continue').length > 0
        );
        return { hasEarlierMessagesAction, publishContentHeight, publishViewportHeight };
    }

    it('loads older history and offers it explicitly once the measured rows no longer fill the viewport', async () => {
        const list = await openNativeChatList(1_200);
        expect(loadOlderMessagesSpy).not.toHaveBeenCalled();
        expect(list.hasEarlierMessagesAction()).toBe(false);

        await list.publishContentHeight(500);

        await vi.waitFor(() => {
            expect(loadOlderMessagesSpy).toHaveBeenCalled();
            expect(list.hasEarlierMessagesAction()).toBe(true);
        });
    });

    it('withdraws the explicit action once the transcript fills the viewport again', async () => {
        const list = await openNativeChatList(1_200);
        await list.publishContentHeight(500);
        await vi.waitFor(() => {
            expect(list.hasEarlierMessagesAction()).toBe(true);
        });

        await list.publishContentHeight(900);

        expect(list.hasEarlierMessagesAction()).toBe(false);
    });

    it('uses the current content height when the viewport grows past it', async () => {
        const list = await openNativeChatList(1_200);
        // Still taller than the viewport: scrollability is unchanged.
        await list.publishContentHeight(700);
        expect(loadOlderMessagesSpy).not.toHaveBeenCalled();

        // e.g. the keyboard closes.
        await list.publishViewportHeight(800);

        await vi.waitFor(() => {
            expect(loadOlderMessagesSpy).toHaveBeenCalled();
            expect(list.hasEarlierMessagesAction()).toBe(true);
        });
    });
});
