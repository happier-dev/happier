import * as React from 'react';
import { Platform } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import {
    createTestSessionTranscriptSource as createHostTestSource,
    renderHook,
    wrapWithSessionTranscriptSource as wrapHostTestSource,
} from '@/dev/testkit';
import { sync as transcriptHistorySync } from '@/sync/sync';
import { createEntryRestoreOwner } from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import { createSessionOpenLatch } from '@/components/sessions/transcript/viewport/sessionOpen/sessionOpenLatch';
import { resolveTranscriptRenderWindowProjection } from '@/components/sessions/transcript/viewport/window/resolveTranscriptRenderWindowProjection';
import { createTranscriptWindowGapItem } from '@/components/sessions/transcript/viewport/window/transcriptWindowGapItem';
import { createTranscriptUserScrollIntentOwner } from '@/components/sessions/transcript/viewport/driver/userScrollIntentOwner';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import type { WebTranscriptScrollMetrics } from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import { useTranscriptEntryHost, type SessionEntryViewportRefValue } from './useTranscriptEntryHost';

const transcriptHostTestSource = createHostTestSource({
    sessionId: 's1',
    history: {
        loadOlder: (options) => transcriptHistorySync.loadOlderMessages('s1', options),
        loadTargetWindow: (target, options) => transcriptHistorySync.loadTargetWindowMessages('s1', target, options),
    },
});
function TranscriptHostTestProvider(props: React.PropsWithChildren) {
    return wrapHostTestSource(props.children as React.ReactElement, transcriptHostTestSource);
}

vi.mock('@/sync/sync', () => ({
    sync: {
        getSessionViewport: () => null,
        loadTargetWindowMessages: vi.fn(),
        getSyncTuning: () => ({
            transcriptInitialFillBudgetMs: 2000,
            transcriptInitialFillMaxNoProgressLoads: 3,
            transcriptViewportAnchorOlderLookupMaxLoads: 6,
        }),
    },
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    getStorage: () => ({ getState: () => ({}) }),
});
});

type EntryHostDeps = Parameters<typeof useTranscriptEntryHost>[0];

function createHarness(params: Readonly<{
    entryViewport: SessionEntryViewportRefValue;
    items?: readonly ChatTranscriptListItem[];
    resolveWebScrollMetrics?: () => WebTranscriptScrollMetrics | null;
}>) {
    const items = params.items ?? Array.from({ length: 400 }, (_, i) => ({
        kind: 'message' as const,
        id: `msg-${i + 1}`,
        messageId: `msg-${i + 1}`,
        createdAt: i + 1,
        seq: i + 1,
    }));
    const renderWindowProjection = resolveTranscriptRenderWindowProjection<ChatTranscriptListItem>({
        createWindowGapItem: createTranscriptWindowGapItem,
        items,
        listOrientation: 'standard',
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
    });
    const sessionOpenLatch = createSessionOpenLatch();
    sessionOpenLatch.arm({
        entryKind: params.entryViewport?.entryKind ?? 'bottom',
        nativeFirstPaintFallbackDelayMs: 450,
        nowMs: Date.now(),
        platform: 'web',
        sessionId: 's1',
        shouldFollowBottom: params.entryViewport?.shouldFollowBottom !== false,
        webOpenPhaseDeadlineDelayMs: 30_000,
    });
    sessionOpenLatch.onInitialFillSettled({ sessionId: 's1', nowMs: Date.now() });

    const resolveWebScrollMetrics = vi.fn(
        params.resolveWebScrollMetrics ?? (() => ({
            element: {} as HTMLElement,
            scrollTop: 45_532,
            scrollHeight: 46_080,
            clientHeight: 548,
        })),
    );
    const resolveNearestSurvivingViewportAnchorIndexFromItems = vi.fn(() => null);
    const members = {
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
        executeViewportCommand: vi.fn(() => true),
        firstListPaintObservedRef: { current: true },
        hasNativeContentMeasurementForCurrentSession: vi.fn(() => false),
        initialFillAbortRef: { current: null },
        invalidateViewportAnchorCapture: vi.fn(),
        isScrollable: vi.fn(() => true),
        isViewportAnchorSeqLoaded: vi.fn(() => true),
        isViewportNearOlderEdge: vi.fn(() => false),
        lastScrollOffsetForIntentRef: { current: null },
        lastUserScrollIntentAtMsRef: { current: Number.NEGATIVE_INFINITY },
        userScrollIntent: createTranscriptUserScrollIntentOwner(),
        latestJumpToSeqRef: { current: null },
        listContentHeightRef: { current: 46_080 },
        listDataRef: { current: items },
        listLayoutHeightRef: { current: 548 },
        listRef: { current: null },
        loadOlder: vi.fn(async () => null),
        markNativeInitialViewportAppliedForCurrentSession: vi.fn(),
        nativeMountSettleDeadlineReachedRef: { current: false },
        nativeMountSettleStable: false,
        observeMountSettleMetrics: vi.fn(),
        recordRestoreDecisionTelemetry: vi.fn(),
        recordEntryOwnerOutcome: vi.fn(),
        recordViewportTelemetryEvent: vi.fn(),
        renderWindowProjection,
        resolveEntryRestoreOwnerAnchor: vi.fn<EntryHostDeps['resolveEntryRestoreOwnerAnchor']>((anchor) => ({
            kind: anchor.kind,
            itemId: anchor.itemId,
            messageId: anchor.messageId,
            itemOffsetPx: anchor.itemOffsetPx,
            seq: anchor.seq,
        })),
        resolveNearestSurvivingViewportAnchorIndex: vi.fn(() => null),
        resolveNearestSurvivingViewportAnchorIndexFromItems,
        resolveSeqForViewportAnchor: vi.fn<EntryHostDeps['resolveSeqForViewportAnchor']>((anchor) => anchor.seq ?? null),
        resolveViewportCommand: vi.fn(() => ({
            kind: 'none' as const,
            sessionId: 's1',
            reason: 'test',
            mode: 'hydrating' as const,
        })),
        resolveWebScrollMetrics,
        restoreWebViewportAnchorThroughViewportCommand: vi.fn(() => ({
            didAdjustScroll: false,
            status: 'scroll_requested' as const,
        })),
        scheduleNativePaintReleaseForEntryRestore: vi.fn(),
        sessionEntryViewportRef: { current: params.entryViewport },
        sessionOpenLatch,
        setNativeMountSettleDeadlineReached: vi.fn(),
        updateNativeInitialViewportPendingObservation: vi.fn(),
        updateNativeViewportPaintObserved: vi.fn(),
        wantsPinnedRef: { current: true },
    };

    const buildDeps = (overrides?: Partial<EntryHostDeps>): EntryHostDeps => ({
        ...members,
        committedMessagesCount: items.length,
        displayItemsLength: items.length,
        isLoaded: true,
        jumpToSeq: null,
        listContentHeight: 46_080,
        listDataLength: items.length,
        listLayoutHeight: 548,
        pinThresholdPx: 32,
        sessionId: 's1',
        ...overrides,
    });

    return { buildDeps, members, resolveWebScrollMetrics, resolveNearestSurvivingViewportAnchorIndexFromItems };
}

describe('useTranscriptEntryHost web session-switch layout-read cost contract', () => {
    it('performs 0 resolveWebScrollMetrics DOM reads across 10 layout commits on a bottom-following session switch', async () => {
        const originalPlatformOS = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        try {
            const harness = createHarness({
                entryViewport: {
                    sessionId: 's1',
                    entryKind: 'bottom',
                    shouldFollowBottom: true,
                    offsetY: 0,
                    anchor: null,
                    sourceLastUpdatedAt: null,
                    effects: [],
                },
            });
            const hook = await renderHook(
                (deps: EntryHostDeps) => useTranscriptEntryHost(deps),
                { wrapper: TranscriptHostTestProvider, initialProps: harness.buildDeps({ listContentHeight: 1_000 }) },
            );

            for (let step = 2; step <= 10; step += 1) {
                await hook.rerender(harness.buildDeps({ listContentHeight: step * 4_000 }));
            }

            expect(harness.resolveWebScrollMetrics).toHaveBeenCalledTimes(0);
            expect(harness.resolveNearestSurvivingViewportAnchorIndexFromItems).toHaveBeenCalledTimes(0);
            await hook.unmount();
        } finally {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
        }
    });

    it('verifies at most once per layout commit while an anchored restore transaction is open and 0 times after it closes', async () => {
        const originalPlatformOS = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        try {
            let aligned = false;
            class FakeHTMLElement {
                constructor(private readonly rect: { top: number; bottom: number; left: number; right: number; width: number; height: number }) {}
                getBoundingClientRect() { return this.rect; }
                querySelector() {
                    return aligned
                        ? new FakeHTMLElement({ top: 95, bottom: 195, left: 0, right: 800, width: 800, height: 100 })
                        : null;
                }
                querySelectorAll() { return []; }
            }
            vi.stubGlobal('HTMLElement', FakeHTMLElement);
            const fakeElement = new FakeHTMLElement({ top: 0, bottom: 548, left: 0, right: 800, width: 800, height: 548 }) as unknown as HTMLElement;

            const harness = createHarness({
                entryViewport: {
                    sessionId: 's1',
                    entryKind: 'anchored',
                    shouldFollowBottom: false,
                    offsetY: 1_200,
                    anchor: {
                        kind: 'message',
                        itemId: 'msg-200',
                        messageId: 'msg-200',
                        itemOffsetPx: 95,
                        seq: 200,
                        capturedAtMs: 1_000,
                    },
                    sourceLastUpdatedAt: 1_000,
                    effects: [],
                },
                resolveWebScrollMetrics: () => ({
                    element: fakeElement,
                    scrollTop: 22_000,
                    scrollHeight: 46_080,
                    clientHeight: 548,
                }),
            });

            const hook = await renderHook(
                (deps: EntryHostDeps) => useTranscriptEntryHost(deps),
                { wrapper: TranscriptHostTestProvider, initialProps: harness.buildDeps({ listContentHeight: 40_000 }) },
            );

            // Transaction is now open (waiting for scroll_requested anchor to mount in DOM).
            expect(harness.members.entryRestoreOwner.hasOpenTransaction('s1')).toBe(true);
            harness.resolveWebScrollMetrics.mockClear();

            // One layout commit while transaction is open must read web scroll metrics ONCE (not twice!).
            await hook.rerender(harness.buildDeps({ listContentHeight: 42_000 }));
            expect(harness.resolveWebScrollMetrics).toHaveBeenCalledTimes(1);

            // Now anchor mounts aligned -> transaction verifies and closes cleanly.
            aligned = true;
            harness.resolveWebScrollMetrics.mockClear();
            await hook.rerender(harness.buildDeps({ listContentHeight: 44_000 }));
            expect(harness.members.entryRestoreOwner.hasOpenTransaction('s1')).toBe(false);
            expect(harness.members.entryRestoreOwner.telemetryState('s1')).toBe('closed');
            expect(harness.resolveWebScrollMetrics).toHaveBeenCalledTimes(1);

            // After close, 5 more layout commits must do 0 DOM metric reads!
            harness.resolveWebScrollMetrics.mockClear();
            for (let step = 1; step <= 5; step += 1) {
                await hook.rerender(harness.buildDeps({ listContentHeight: 44_000 + step * 500 }));
            }
            expect(harness.resolveWebScrollMetrics).toHaveBeenCalledTimes(0);

            await hook.unmount();
        } finally {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
        }
    });
});
