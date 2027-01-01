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

vi.mock('@/sync/sync', async () => (
    (await import('@/dev/testkit/harness/chatListHarness')).createFlashListChatListSyncModuleMock({
        getSessionViewport: () => null,
        loadOlderMessages: loadOlderMessagesSpy,
    })
));

vi.mock('@/components/markdown/enriched/preloadEnrichedMarkdownRuntime', () => ({
    isEnrichedMarkdownRuntimePreloaded: () => true,
    preloadEnrichedMarkdownRuntime: () => Promise.resolve(),
    useEnrichedMarkdownRuntimeStatus: () => 'ready',
}));

const { ChatList } = await import('./ChatList');

/** A run of tool calls, which the real transcript builder collapses into one short group. */
function createTerminalToolMessage(index: number) {
    return {
        kind: 'tool-call',
        id: `tool-${index}`,
        localId: null,
        createdAt: index + 1,
        seq: index + 1,
        children: [],
        tool: {
            name: 'Bash',
            state: 'completed',
            input: { command: 'pwd' },
            createdAt: index + 1,
            startedAt: index + 1,
            completedAt: index + 1,
            description: null,
        },
    };
}

describe('ChatList native transcript that shrinks below one viewport after opening', () => {
    beforeEach(() => {
        resetLegendChatListHarness({ platformOs: 'ios' });
        loadOlderMessagesSpy.mockClear();
        flashListChatListHarnessState.sessionMessagesState = {
            isLoaded: true,
            messages: Array.from({ length: 9 }, (_, index) => createTerminalToolMessage(index)),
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
        return { screen, hasEarlierMessagesAction, publishContentHeight, publishViewportHeight };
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

    it('counts the composer only once when Legend pads a collapsed group to the viewport', async () => {
        const list = await openNativeChatList(1_200);
        const inset = list.screen.findByTestId('transcript-composer-keyboard-inset');
        if (!inset) throw new Error('Expected the transcript composer inset to render.');
        await act(async () => {
            inset.props.onHeightChange(181);
        });
        await list.publishContentHeight(VIEWPORT_HEIGHT_PX);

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

    it('does not fetch exhausted history again when the viewport shrinks and grows', async () => {
        const list = await openNativeChatList(1_200);
        loadOlderMessagesSpy.mockResolvedValueOnce({ loaded: 0, hasMore: false, status: 'no_more' });
        await list.publishContentHeight(500);
        await vi.waitFor(() => {
            expect(loadOlderMessagesSpy).toHaveBeenCalledTimes(1);
            expect(list.hasEarlierMessagesAction()).toBe(false);
        });

        await list.publishViewportHeight(400);
        await list.publishViewportHeight(640);

        expect(loadOlderMessagesSpy).toHaveBeenCalledTimes(1);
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
