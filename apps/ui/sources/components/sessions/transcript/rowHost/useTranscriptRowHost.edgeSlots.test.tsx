import { describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import {
    resolveMainTranscriptListShellFrame,
} from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';

import { useTranscriptItemsEdgeSlots } from './useTranscriptRowHost';

describe('useTranscriptItemsEdgeSlots', () => {
    it('keeps retained underfilled history reachable through the canonical older pager', async () => {
        // A sidechain-only initial-fill page can leave a short transcript with a live older
        // cursor. There is no scroll threshold to re-arm, so the mounted UI must expose the
        // pager-owned continuation instead of rendering an empty, inert root.
        const onContinueOlderPagination = vi.fn();
        const hook = await renderHook(() => useTranscriptItemsEdgeSlots({
            composerInsetHeight: 0,
            handleComposerInsetHeightChange: vi.fn(),
            isLoadingOlder: false,
            mainTranscriptListShellFrame: resolveMainTranscriptListShellFrame({
                platformOS: 'web',
            }),
            olderPaginationIsLoadingOlder: false,
            olderPaginationLoadFailed: false,
            olderPaginationCanContinue: true,
            historyStartReached: false,
            onRetryOlderPagination: vi.fn(),
            onContinueOlderPagination,
            renderTranscriptItemAtIndex: () => null,
            sessionId: 'session-underfilled',
            showCatchUpOverlay: false,
            showFirstPaintPlaceholder: false,
            transcriptOlderLoadSpinnerDelayMs: 0,
        }));

        const { edgeSlots, olderLoadOverlay } = hook.getCurrent();
        const screen = await renderScreen(edgeSlots.listHeaderNode);
        expect(screen.findByTestId('transcript.olderLoad.continue.action')).not.toBeNull();
        expect(olderLoadOverlay).toBeNull();
        await screen.pressByTestId('transcript.olderLoad.continue.action');
        expect(onContinueOlderPagination).toHaveBeenCalledTimes(1);
        await screen.unmount();
        await hook.unmount();
    });

    it('names the start of the conversation only when nothing older can come', async () => {
        const readStart = async (historyStartReached: boolean, showFirstPaintPlaceholder = false) => {
            const hook = await renderHook(() => useTranscriptItemsEdgeSlots({
                composerInsetHeight: 0,
                handleComposerInsetHeightChange: vi.fn(),
                isLoadingOlder: false,
                mainTranscriptListShellFrame: resolveMainTranscriptListShellFrame({ platformOS: 'web' }),
                olderPaginationIsLoadingOlder: false,
                olderPaginationLoadFailed: false,
                olderPaginationCanContinue: false,
                historyStartReached,
                onRetryOlderPagination: vi.fn(),
                onContinueOlderPagination: vi.fn(),
                renderTranscriptItemAtIndex: () => null,
                serverId: 'home',
                sessionId: 'session-start',
                showCatchUpOverlay: false,
                showFirstPaintPlaceholder,
                transcriptOlderLoadSpinnerDelayMs: 0,
            }));
            const screen = await renderScreen(hook.getCurrent().edgeSlots.listHeaderNode);
            const start = screen.root.find(node => 'startOf' in node.props).props.startOf;
            await screen.unmount();
            await hook.unmount();
            return start;
        };
        expect(await readStart(false)).toBeNull();
        expect(await readStart(true)).toEqual({ sessionId: 'session-start', serverId: 'home' });
        // There before the first paint, so the list opens at its end with the beginning already measured.
        expect(await readStart(true, true)).toEqual({ sessionId: 'session-start', serverId: 'home' });
    });
});
