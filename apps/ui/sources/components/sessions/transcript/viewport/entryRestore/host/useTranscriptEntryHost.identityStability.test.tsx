/**
 * Identity-stability contract for the extracted entry host (M4 extraction regression guard).
 *
 * ChatList rebuilds the deps object literal passed to `useTranscriptEntryHost` on EVERY render.
 * The hook's internal callbacks must therefore depend on individual `deps.*` fields — never on
 * the whole `deps` object — or `runEntryRestoreAttempt` (and the layout effect keyed on it)
 * re-fires on every render. That instability was introduced by the M4 extraction (`deps` in
 * useCallback dependency arrays) and is what this test pins: with unchanged field values but a
 * fresh deps object identity per render, every returned host function must stay referentially
 * stable.
 */
import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

import { createEntryRestoreOwner } from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import { createSessionOpenLatch } from '@/components/sessions/transcript/viewport/sessionOpen/sessionOpenLatch';
import { resolveTranscriptRenderWindowProjection } from '@/components/sessions/transcript/viewport/window/resolveTranscriptRenderWindowProjection';
import { createTranscriptWindowGapItem } from '@/components/sessions/transcript/viewport/window/transcriptWindowGapItem';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import { useTranscriptEntryHost } from './useTranscriptEntryHost';
import { createTranscriptUserScrollIntentOwner } from '@/components/sessions/transcript/viewport/driver/userScrollIntentOwner';

vi.mock('@/sync/sync', () => ({
    sync: {
        getSyncTuning: () => ({
            transcriptInitialFillBudgetMs: 2000,
            transcriptInitialFillMaxNoProgressLoads: 3,
            transcriptViewportAnchorOlderLookupMaxLoads: 6,
            transcriptWebInitialPinStabilizeMs: 3000,
            transcriptWebInitialPinRetryIntervalMs: 250,
            transcriptWebInitialPinRetryMilestonesMs: [16, 50, 100, 200, 400, 800],
        }),
    },
}));
vi.mock('@/sync/domains/state/storage', () => ({
    getStorage: () => ({ getState: () => ({}) }),
}));

type EntryHostDeps = Parameters<typeof useTranscriptEntryHost>[0];

function createStableMembers() {
    const items: readonly ChatTranscriptListItem[] = [];
    const renderWindowProjection = resolveTranscriptRenderWindowProjection<ChatTranscriptListItem>({
        activeThinkingMessageId: null,
        createWindowGapItem: createTranscriptWindowGapItem,
        entrySliceWindow: null,
        expandedToolCallsAnchorMessageIds: new Set<string>(),
        items,
        listOrientation: 'standard',
        platformOS: 'ios',
        rendererKind: 'legendList',
        sessionId: 's1',
        targetWindowState: {
            isWindowMode: false,
            windowId: null,
            targetSeq: null,
            windowMinSeq: null,
            windowMaxSeq: null,
            olderCursor: null,
            newerCursor: null,
            hasMoreOlder: null,
            hasMoreNewer: null,
            activatedAtMs: null,
        },
        transcriptNativeHotTailItemCount: 0,
        transcriptWebHotTailItemCount: 0,
    });
    return {
        activeTargetWindowTargetRef: { current: null },
        anchorLookupExhaustedRef: { current: false },
        anchorLookupInFlightRef: { current: false },
        anchorLookupLoadCountRef: { current: 0 },
        applyEntryRestoreOwnerEffectsRef: { current: () => {} },
        applySessionOpenArmResetPlan: vi.fn(),
        applySessionOpenDisposeResetPlan: vi.fn(),
        applySessionOpenLatchEffectsRef: { current: () => {} },
        attemptEntryRestoreRef: { current: () => {} },
        closeEntryViewportOwnership: vi.fn(),
        composerInsetHeightRef: { current: 0 },
        currentSessionIdRef: { current: 's1' },
        decomposedItems: items,
        disposeEntryRestoreTransactionForExitRef: { current: () => {} },
        entryRestoreDeadlineTimeoutRef: { current: null },
        entryRestoreOwner: createEntryRestoreOwner(),
        entrySliceWindowRef: { current: null },
        executeViewportCommand: vi.fn(() => true),
        firstListPaintObservedRef: { current: true },
        hasNativeContentMeasurementForCurrentSession: vi.fn(() => false),
        initialBottomPositionOwner: 'app' as const,
        hasMoreOlderRef: { current: true },
        initialFillAbortRef: { current: null },
        initialWebPinStabilizingRef: { current: false },
        invalidateViewportAnchorCapture: vi.fn(),
        isScrollable: vi.fn(() => false),
        isViewportAnchorSeqLoaded: vi.fn(() => false),
        isViewportNearOlderEdge: vi.fn(() => false),
        jumpToSeqActiveRef: { current: false },
        lastScrollOffsetForIntentRef: { current: null },
        lastUserScrollIntentAtMsRef: { current: Number.NEGATIVE_INFINITY },
        userScrollIntent: createTranscriptUserScrollIntentOwner(),
        latestJumpToSeqRef: { current: null },
        listContentHeightRef: { current: 0 },
        listDataRef: { current: items },
        listLayoutHeightRef: { current: 0 },
        listRef: { current: null },
        loadOlder: vi.fn(async () => null),
        markNativeInitialViewportAppliedForCurrentSession: vi.fn(),
        nativeMountSettleDeadlineReachedRef: { current: false },
        nativeMountSettleStable: false,
        observeMountSettleMetrics: vi.fn(),
        pinToBottom: vi.fn(() => true),
        pinToBottomRespectingNativeMountSettle: vi.fn(),
        recordRestoreDecisionTelemetry: vi.fn(),
        recordEntryOwnerOutcome: vi.fn(),
        recordViewportTelemetryEvent: vi.fn(),
        rendererKind: 'flashList' as const,
        renderWindowProjection,
        requestBottomFollowScheduledWriteRef: { current: () => {} },
        resolveEntryRestoreOwnerAnchor: vi.fn(() => null),
        resolveNearestSurvivingViewportAnchorIndex: vi.fn(() => null),
        resolveNearestSurvivingViewportAnchorIndexFromItems: vi.fn(() => null),
        resolveSeqForViewportAnchor: vi.fn(() => null),
        resolveViewportCommand: vi.fn(() => ({
            kind: 'none' as const,
            sessionId: 's1',
            reason: 'test',
            mode: 'hydrating' as const,
        })),
        resolveWebScrollMetrics: vi.fn(() => null),
        restoreWebViewportAnchorThroughViewportCommand: vi.fn(() => ({
            didAdjustScroll: false,
            status: 'not_found' as const,
        })),
        revealEntrySliceWindow: vi.fn(() => 0),
        scheduleNativePaintReleaseForEntryRestore: vi.fn(),
        scheduleFirstSessionOpenWebInitialPinRetryRef: { current: null },
        sessionEntryViewportRef: { current: null },
        sessionOpenLatch: createSessionOpenLatch(),
        sessionOpenWebInitialPinRetryArmAtMsRef: { current: 0 },
        sessionOpenWebInitialPinRetryTimeoutRef: { current: null },
        setEntrySliceWindow: vi.fn(),
        setNativeMountSettleDeadlineReached: vi.fn(),
        updateNativeInitialViewportPendingObservation: vi.fn(),
        updateNativeViewportPaintObserved: vi.fn(),
        waitForNextVisualUpdate: vi.fn(async () => {}),
        wantsPinnedRef: { current: true },
    };
}

/** Fresh object identity per call — exactly how ChatList passes the deps literal. */
function buildDeps(members: ReturnType<typeof createStableMembers>): EntryHostDeps {
    return {
        ...members,
        autoPinDelayMs: 1000,
        committedMessagesCount: 0,
        displayItemsLength: 0,
        isLoaded: false,
        jumpToSeq: null,
        listContentHeight: 0,
        listDataLength: 0,
        listLayoutHeight: 0,
        pinThresholdPx: 32,
        sessionId: 's1',
    };
}

describe('useTranscriptEntryHost identity stability', () => {
    it('keeps host callbacks referentially stable across re-renders with fresh deps object identities', async () => {
        const members = createStableMembers();
        const hook = await renderHook(
            (deps: EntryHostDeps) => useTranscriptEntryHost(deps),
            { initialProps: buildDeps(members) },
        );

        const first = hook.getCurrent();
        const firstAttempt = members.attemptEntryRestoreRef.current;

        // Two consecutive re-renders, each with a brand-new deps object built from the
        // same underlying members — mirrors ChatList re-rendering without input changes.
        await hook.rerender(buildDeps(members));
        await hook.rerender(buildDeps(members));

        const second = hook.getCurrent();
        expect(second.runEntryRestoreAttempt).toBe(first.runEntryRestoreAttempt);
        expect(second.applyEntryRestoreOwnerEffects).toBe(first.applyEntryRestoreOwnerEffects);
        expect(second.verifyWebEntryRestoreTransaction).toBe(first.verifyWebEntryRestoreTransaction);
        expect(second.verifyNativeSliceEntryRestoreTransaction).toBe(first.verifyNativeSliceEntryRestoreTransaction);
        expect(second.observeNativeEntryRestoreHostFacts).toBe(first.observeNativeEntryRestoreHostFacts);
        expect(second.disposeEntryRestoreTransactionForExit).toBe(first.disposeEntryRestoreTransactionForExit);
        // The ref the prepend/materialization paths call back into must also stay pinned
        // to the same stable callback.
        expect(members.attemptEntryRestoreRef.current).toBe(firstAttempt);

        await hook.unmount();
    });
});
