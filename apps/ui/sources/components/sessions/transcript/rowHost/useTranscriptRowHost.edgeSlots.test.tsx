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
});
