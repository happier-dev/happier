import * as React from 'react';
import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';
import { Platform } from 'react-native';
import { getStorage } from '@/sync/domains/state/storage';
import type { Message } from '@/sync/domains/messages/messageTypes';
import { sync, type SessionViewportAnchorSnapshot, type SessionViewportSnapshot } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import type {
    TranscriptViewportTelemetryEvent,
    TranscriptViewportTelemetryObservationReason,
    TranscriptViewportTelemetryScrollReason,
} from '@/components/sessions/transcript/scroll/transcriptViewportTelemetry';
import { resolveTranscriptInitialFillTuning } from '@/components/sessions/transcript/scroll/resolveTranscriptInitialFillTuning';
import type { RestoreDecisionTelemetryParams } from '@/components/sessions/transcript/viewport/telemetryHost/viewportEvents';
import { readNativeAbsoluteScrollOffset } from '@/components/sessions/transcript/viewport/driver/readNativeAbsoluteScrollOffset';
import {
    type TranscriptViewportCommand,
    type TranscriptViewportControllerInput,
    type TranscriptViewportMode,
} from '@/components/sessions/transcript/viewport/transcriptViewportTypes';
import type { TranscriptViewportTransactionOutcome } from '@/components/sessions/transcript/viewport/transcriptViewportOwnership';
import type { ScrollableChatListRef } from '@/components/sessions/transcript/viewport/transcriptScrollableListTypes';
import type {
    EntryRestoreOwner,
    EntryRestoreOwnerAnchor,
    EntryRestoreOwnerEffect,
} from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import type { EntryRestoreSliceTarget } from '@/components/sessions/transcript/viewport/entryRestore/resolveEntryRestoreTarget';
import {
    canUseWriteFreeEntrySliceForAnchorOffset,
} from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreAnchorUtilities';
import {
    resolveTranscriptViewportAnchorIndex,
} from '@/components/sessions/transcript/viewport/entryRestore/transcriptViewportAnchorResolution';
import {
    isBottomEntryInitialFillSufficient,
    type SessionOpenLatch,
} from '@/components/sessions/transcript/viewport/sessionOpen/sessionOpenLatch';
import { resolveSessionOpenWebInitialPinRetryPlan } from '@/components/sessions/transcript/viewport/sessionOpen/webInitialPinRetryPlan';
import type {
    SessionOpenArmResetPlan,
    SessionOpenDisposeResetPlan,
    SessionOpenEntryKind,
    SessionOpenInitialBottomPositionOwner,
    SessionOpenLatchEffect,
} from '@/components/sessions/transcript/viewport/sessionOpen/types';
import {
    resolveNativeTranscriptViewportAnchorRestoreObservation,
} from '@/components/sessions/transcript/viewport/driver/transcriptNativeViewportAnchor';
import { resolveNativeSliceEntryObservation } from '@/components/sessions/transcript/viewport/nativeEntryRestoreObservationPolicy';
import {
    didWebViewportAnchorRestoreSucceed,
} from '@/components/sessions/transcript/viewport/prepend/webViewportAnchorRestoreResult';
import {
    resolveWebTranscriptViewportAnchorAlignment,
    type WebTranscriptViewportAnchor,
    type WebTranscriptViewportAnchorRestoreResult,
} from '@/components/sessions/transcript/viewport/prepend/webTranscriptPrependAnchor';
import type { WebTranscriptScrollMetrics } from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import {
    getWebTranscriptDistanceFromBottom,
} from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import type {
    TranscriptPrependOlderLoadOptions,
    TranscriptPrependOlderLoadResult,
} from '@/components/sessions/transcript/viewport/prepend/host/runTranscriptPrependOlderLoad';
import type { TranscriptRenderWindowProjection } from '@/components/sessions/transcript/viewport/window/resolveTranscriptRenderWindowProjection';
import type { TranscriptJumpTarget } from '@/components/sessions/transcript/viewport/jump/transcriptJumpTargetTypes';
import type { TranscriptListRendererKind } from '@/components/sessions/transcript/viewport/shell/renderer/types';
import type { TranscriptUserScrollIntentOwner, TranscriptUserScrollIntentTimestampReader } from '@/components/sessions/transcript/viewport/driver/userScrollIntentOwner';

type MutableRef<T> = { current: T };
type LoadOlderOptions = TranscriptPrependOlderLoadOptions;

function sessionViewportAnchorsMatch(
    currentAnchor: SessionViewportSnapshot['anchor'],
    entryAnchor: SessionViewportAnchorSnapshot | null,
): boolean {
    if (currentAnchor == null || entryAnchor == null) return currentAnchor == null && entryAnchor == null;
    const currentSeq = currentAnchor.seq ?? null;
    const entrySeq = entryAnchor.seq ?? null;
    return (
        currentAnchor.kind === entryAnchor.kind &&
        currentAnchor.itemId === entryAnchor.itemId &&
        (currentAnchor.messageId ?? null) === (entryAnchor.messageId ?? null) &&
        (currentSeq === null || entrySeq === null || currentSeq === entrySeq) &&
        currentAnchor.itemOffsetPx === entryAnchor.itemOffsetPx
    );
}

function isSessionEntryViewportEcho(
    currentViewport: SessionViewportSnapshot,
    entryViewport: SessionEntryViewportRefValue,
): boolean {
    if (!entryViewport) return false;
    if (entryViewport.shouldFollowBottom !== false) return false;
    if (currentViewport.isPinned !== false) return false;
    if (typeof entryViewport.offsetY !== 'number' || !Number.isFinite(entryViewport.offsetY)) return false;
    if (currentViewport.offsetY !== entryViewport.offsetY) return false;
    return sessionViewportAnchorsMatch(currentViewport.anchor, entryViewport.anchor);
}

export type SessionEntryViewportRefValue = {
    sessionId: string;
    entryKind: SessionOpenEntryKind;
    shouldFollowBottom: boolean;
    offsetY: number | null;
    anchor: SessionViewportAnchorSnapshot | null;
    sourceLastUpdatedAt: number | null;
    effects: readonly SessionEntryViewportApplyEffect[];
} | null;

export type ConsumedSessionEntryViewportRefValue = {
    entryKind: SessionOpenEntryKind;
    sessionId: string;
} | null;

export type EntrySliceWindow = {
    sessionId: string;
    anchorRowId: string;
} | null;

type SessionEntryViewportApplyEffect = Readonly<{
    isPinned: boolean;
    jumpButtonDistanceFromLiveTailPx: number;
    sessionId: string;
    shouldEmitViewportChange: boolean;
    shouldRestoreViewport: boolean;
    shouldUseEntryAnchor: boolean;
    type: 'apply-session-entry-viewport';
}>;

type TranscriptEntryHostDeps = Readonly<{
    activeTargetWindowTargetRef: MutableRef<TranscriptJumpTarget | null>;
    anchorLookupExhaustedRef: MutableRef<boolean>;
    anchorLookupInFlightRef: MutableRef<boolean>;
    anchorLookupLoadCountRef: MutableRef<number>;
    applyEntryRestoreOwnerEffectsRef: MutableRef<(effects: readonly EntryRestoreOwnerEffect[]) => void>;
    applySessionOpenArmResetPlan(plan: SessionOpenArmResetPlan): void;
    applySessionOpenDisposeResetPlan(plan: SessionOpenDisposeResetPlan): void;
    applySessionOpenLatchEffectsRef: MutableRef<(effects: readonly SessionOpenLatchEffect[]) => void>;
    attemptEntryRestoreRef: MutableRef<() => void>;
    autoPinDelayMs: number;
    closeEntryViewportOwnership(outcome: TranscriptViewportTransactionOutcome): void;
    committedMessagesCount: number;
    composerInsetHeightRef: MutableRef<number>;
    currentSessionIdRef: MutableRef<string>;
    decomposedItems: readonly ChatTranscriptListItem[];
    displayItemsLength: number;
    disposeEntryRestoreTransactionForExitRef: MutableRef<() => void>;
    entryRestoreDeadlineTimeoutRef: MutableRef<{
        sessionId: string;
        timeoutId: ReturnType<typeof setTimeout>;
    } | null>;
    entryRestoreOwner: EntryRestoreOwner;
    entrySliceWindowRef: MutableRef<EntrySliceWindow>;
    executeViewportCommand(command: TranscriptViewportCommand): boolean;
    hasNativeContentMeasurementForCurrentSession(): boolean;
    initialBottomPositionOwner: SessionOpenInitialBottomPositionOwner;
    initialFillAbortRef: MutableRef<AbortController | null>;
    initialWebPinStabilizingRef: MutableRef<boolean>;
    invalidateViewportAnchorCapture(): void;
    isLoaded: boolean;
    hasMoreOlderRef: Readonly<MutableRef<boolean | null>>;
    isScrollable(): boolean;
    isViewportAnchorSeqLoaded(seq: number, items: readonly ChatTranscriptListItem[]): boolean;
    /** The older pager's own prefetch-threshold answer for the current physical viewport. */
    isViewportNearOlderEdge(): boolean;
    /**
     * The renderer reported its first load: rows laid out and the initial scroll placement finished
     * (Legend `onLoad`). Before it, the DOM viewport is not the reader's settled position.
     */
    firstListPaintObservedRef: Readonly<{ current: boolean }>;
    jumpToSeq: number | null | undefined;
    jumpToSeqActiveRef: MutableRef<boolean>;
    lastScrollOffsetForIntentRef: MutableRef<number | null>;
    lastUserScrollIntentAtMsRef: TranscriptUserScrollIntentTimestampReader;
    userScrollIntent: TranscriptUserScrollIntentOwner;
    latestJumpToSeqRef: MutableRef<number | null>;
    listContentHeight: number;
    listContentHeightRef: MutableRef<number>;
    listDataLength: number;
    listDataRef: MutableRef<readonly ChatTranscriptListItem[]>;
    listLayoutHeight: number;
    listLayoutHeightRef: MutableRef<number>;
    listRef: MutableRef<ScrollableChatListRef | null>;
    loadOlder(options?: LoadOlderOptions): Promise<TranscriptPrependOlderLoadResult | null>;
    markNativeInitialViewportAppliedForCurrentSession(): void;
    nativeMountSettleDeadlineReachedRef: MutableRef<boolean>;
    nativeMountSettleStable: boolean;
    observeMountSettleMetrics(): void;
    pinThresholdPx: number;
    pinToBottom(reason: TranscriptViewportTelemetryScrollReason): boolean;
    pinToBottomRespectingNativeMountSettle(reason: TranscriptViewportTelemetryScrollReason): void;
    recordEntryOwnerOutcome(params: Readonly<{
        outcome: 'confirmed' | 'fallback';
        sessionId: string;
    }>): void;
    recordRestoreDecisionTelemetry(
        reason: TranscriptViewportTelemetryObservationReason,
        params?: RestoreDecisionTelemetryParams,
    ): void;
    recordViewportTelemetryEvent(
        event: Readonly<Record<string, unknown> & {
            mode: TranscriptViewportMode;
            type: TranscriptViewportTelemetryEvent['type'];
        }>,
        options?: Readonly<{ sessionId?: string }>,
    ): void;
    rendererKind: TranscriptListRendererKind;
    renderWindowProjection: TranscriptRenderWindowProjection<ChatTranscriptListItem>;
    requestBottomFollowScheduledWriteRef: MutableRef<(
        previousWebMetrics?: WebTranscriptScrollMetrics | null,
        reason?: TranscriptViewportTelemetryScrollReason,
        nativePrevFollowAtBottom?: boolean,
        writer?: 'settle-reconfirm',
    ) => void>;
    resolveEntryRestoreOwnerAnchor(
        anchor: SessionViewportAnchorSnapshot,
        sourceIndex: number | null,
        items: readonly ChatTranscriptListItem[],
    ): EntryRestoreOwnerAnchor | null;
    resolveNearestSurvivingViewportAnchorIndex(anchor: SessionViewportAnchorSnapshot): number | null;
    resolveNearestSurvivingViewportAnchorIndexFromItems(
        anchor: SessionViewportAnchorSnapshot,
        items: readonly ChatTranscriptListItem[],
    ): number | null;
    resolveSeqForViewportAnchor(anchor: SessionViewportAnchorSnapshot): number | null;
    resolveViewportCommand(input: TranscriptViewportControllerInput): TranscriptViewportCommand;
    resolveWebScrollMetrics(): WebTranscriptScrollMetrics | null;
    restoreWebViewportAnchorThroughViewportCommand(params: Readonly<{
        anchor: WebTranscriptViewportAnchor;
        itemIndex?: number | null;
        reason?: Extract<TranscriptViewportTelemetryScrollReason, 'content-size-change' | 'entry-restore'>;
    }>): WebTranscriptViewportAnchorRestoreResult;
    revealEntrySliceWindow(): number;
    scheduleNativePaintReleaseForEntryRestore(options?: Readonly<{ force?: boolean }>): void;
    scheduleFirstSessionOpenWebInitialPinRetryRef: MutableRef<(() => void) | null>;
    sessionEntryViewportRef: MutableRef<SessionEntryViewportRefValue>;
    sessionId: string;
    sessionOpenLatch: SessionOpenLatch;
    sessionOpenWebInitialPinRetryArmAtMsRef: MutableRef<number>;
    sessionOpenWebInitialPinRetryTimeoutRef: MutableRef<{
        deadlineAtMs: number;
        retryIndex: number;
        sessionId: string;
        timeoutId: ReturnType<typeof setTimeout>;
    } | null>;
    setEntrySliceWindow(value: EntrySliceWindow): void;
    setNativeMountSettleDeadlineReached(value: boolean): void;
    updateNativeInitialViewportPendingObservation(pending: boolean): void;
    updateNativeViewportPaintObserved(observed: boolean): void;
    waitForNextVisualUpdate(): Promise<void>;
    wantsPinnedRef: MutableRef<boolean>;
}>;

export type TranscriptEntryHost = Readonly<{
    applyEntryRestoreOwnerEffects(effects: readonly EntryRestoreOwnerEffect[]): void;
    applySessionOpenLatchEffects(effects: readonly SessionOpenLatchEffect[]): void;
    disposeEntryRestoreTransactionForExit(): void;
    observeNativeEntryRestoreHostFacts(params: Readonly<{
        contentHeight: number;
        distanceFromBottom: number;
        layoutHeight: number;
        mountSettleStable?: boolean;
        nowMs: number;
        offsetY: number;
        rawOffsetY?: number;
        targetKind?: 'slice-anchor';
    }>): readonly EntryRestoreOwnerEffect[];
    runEntryRestoreAttempt(): void;
    verifyNativeSliceEntryRestoreTransaction(): void;
    verifyWebEntryRestoreTransaction(): void;
}>;

/**
 * How long to wait before re-testing a loader that answered `in_flight` or `not_ready`, and
 * how many times. This is a poll cadence for a condition owned elsewhere — the older cursor
 * being materialized, or another owner's load finishing — not a limit on how much history may
 * be loaded. A handful of short waits covers cursor materialization after open; past that the
 * condition is not transient and the fill stops rather than holding the loader hostage.
 */
const POST_SETTLE_FILL_TRANSIENT_RETRY_MS = 25;
const POST_SETTLE_FILL_MAX_TRANSIENT_RETRIES = 6;

export function useTranscriptEntryHost(deps: TranscriptEntryHostDeps): TranscriptEntryHost {
    const requestSessionOpenInitialFillRef = React.useRef<() => void>(() => {});
    const [materializationCommit, requestMaterializationCommit] = React.useReducer((value: number) => value + 1, 0);
    const hasObservedScrollSinceSessionEntry = React.useCallback((): boolean => {
        if (
            deps.lastUserScrollIntentAtMsRef.current !== Number.NEGATIVE_INFINITY ||
            deps.lastScrollOffsetForIntentRef.current !== null
        ) {
            return true;
        }
        const currentViewport = typeof sync.getSessionViewport === 'function'
            ? sync.getSessionViewport(deps.sessionId)
            : null;
        if (currentViewport?.source !== 'observed' || currentViewport.isPinned !== false) return false;
        const entryViewport = deps.sessionEntryViewportRef.current;
        const entrySourceLastUpdatedAt = entryViewport?.sourceLastUpdatedAt;
        const currentViewportIsNewerObservedState =
            typeof currentViewport.lastUpdatedAt === 'number' &&
            currentViewport.lastUpdatedAt !== entrySourceLastUpdatedAt;
        if (!currentViewportIsNewerObservedState) return false;
        return !isSessionEntryViewportEcho(currentViewport, entryViewport);
    }, [
        deps.lastScrollOffsetForIntentRef,
        deps.lastUserScrollIntentAtMsRef,
        deps.sessionEntryViewportRef,
        deps.sessionId,
    ]);

    const resolveEntryRestoreCanonicalMetrics = React.useCallback((): { contentHeight: number; layoutHeight: number } => {
        if (Platform.OS === 'web') {
            const metrics = deps.resolveWebScrollMetrics();
            return {
                contentHeight: metrics ? Math.max(0, Math.trunc(metrics.scrollHeight)) : 0,
                layoutHeight: metrics ? Math.max(0, Math.trunc(metrics.clientHeight)) : 0,
            };
        }
        if (!deps.hasNativeContentMeasurementForCurrentSession()) {
            return { contentHeight: 0, layoutHeight: deps.listLayoutHeightRef.current };
        }
        const contentHeight = Math.max(0, Math.trunc(deps.listContentHeightRef.current - deps.composerInsetHeightRef.current));
        return { contentHeight, layoutHeight: deps.listLayoutHeightRef.current };
    }, [deps.hasNativeContentMeasurementForCurrentSession, deps.resolveWebScrollMetrics]);

    const applyEntryRestoreOwnerEffects = React.useCallback((
        effects: readonly EntryRestoreOwnerEffect[],
    ) => {
        for (const effect of effects) {
            switch (effect.type) {
                case 'execute-command': {
                    let issued = false;
                    let scrollToIndexRequested = false;
                    let usedWebDistanceFallback = false;
                    if (effect.command.type === 'restore-web-anchor-through-command') {
                        const restoreResult = deps.restoreWebViewportAnchorThroughViewportCommand({
                            anchor: {
                                ...effect.command.anchor,
                                messageId: effect.command.anchor.messageId ?? null,
                            },
                            itemIndex: effect.command.itemIndex,
                        });
                        scrollToIndexRequested = restoreResult.status === 'scroll_requested';
                        issued = didWebViewportAnchorRestoreSucceed(restoreResult);
                        if (issued) {
                            const metrics = deps.resolveWebScrollMetrics();
                            if (metrics) {
                                deps.applyEntryRestoreOwnerEffectsRef.current(deps.entryRestoreOwner.observeWeb({
                                    contentHeight: metrics.scrollHeight,
                                    layoutHeight: metrics.clientHeight,
                                    nowMs: Date.now(),
                                    observation: { status: 'aligned' },
                                    sessionId: deps.sessionId,
                                }));
                            }
                        }
                        if (!issued && !scrollToIndexRequested) {
                            const entryViewportForFallback = deps.sessionEntryViewportRef.current;
                            const fallbackOffsetY =
                                entryViewportForFallback?.sessionId === deps.sessionId
                                    ? entryViewportForFallback.offsetY
                                    : null;
                            if (typeof fallbackOffsetY === 'number' && fallbackOffsetY > 0) {
                                const fallbackMetrics = deps.resolveWebScrollMetrics();
                                // Guard: only attempt the distance-from-bottom fallback when the
                                // content is fully rendered at the target depth. On a fresh mount
                                // listDataRef may be empty (listData length=0 triggers the hot-tail
                                // guard prematurely) while scrollHeight is still 0. Writing
                                // scrollTop=0 in that state closes the transaction with
                                // lastClosedSessionId set, permanently blocking future restores.
                                const fallbackDistancePx = Math.max(0, Math.trunc(fallbackOffsetY));
                                const fallbackIsReachable = fallbackMetrics != null &&
                                    Math.max(0, fallbackMetrics.scrollHeight - fallbackMetrics.clientHeight) >= fallbackDistancePx;
                                if (fallbackIsReachable) {
                                    const fallbackCommand = deps.resolveViewportCommand({
                                        contentHeight: fallbackMetrics.scrollHeight,
                                        distanceFromLiveTailPx: Math.max(0, Math.trunc(fallbackOffsetY)),
                                        reason: 'entry-restore',
                                        sessionId: deps.sessionId,
                                        type: 'restore-distance',
                                    });
                                    issued = deps.executeViewportCommand(fallbackCommand);
                                    if (issued) {
                                        usedWebDistanceFallback = true;
                                        deps.applyEntryRestoreOwnerEffectsRef.current(deps.entryRestoreOwner.observeWeb({
                                            contentHeight: fallbackMetrics.scrollHeight,
                                            layoutHeight: fallbackMetrics.clientHeight,
                                            nowMs: Date.now(),
                                            observation: { status: 'aligned' },
                                            sessionId: deps.sessionId,
                                        }));
                                    }
                                }
                            }
                        }
                    } else {
                        const command = deps.resolveViewportCommand(effect.command);
                        const commandWithContentHeight =
                            Platform.OS !== 'web' &&
                            command.kind === 'restore-distance' &&
                            effect.command.type === 'restore-distance' &&
                            typeof effect.command.contentHeight === 'number'
                                ? { ...command, contentHeight: effect.command.contentHeight }
                                : command;
                        issued = deps.executeViewportCommand(commandWithContentHeight);
                    }
                    if (Platform.OS === 'web' && usedWebDistanceFallback) {
                        deps.recordEntryOwnerOutcome({
                            outcome: 'fallback',
                            sessionId: deps.sessionId,
                        });
                    }
                    if (!issued && !scrollToIndexRequested) {
                        deps.applyEntryRestoreOwnerEffectsRef.current(deps.entryRestoreOwner.markInitialCommandFailed({
                            sessionId: deps.sessionId,
                        }));
                    }
                    break;
                }
                case 'schedule-entry-deadline': {
                    const scheduled = deps.entryRestoreDeadlineTimeoutRef.current;
                    if (scheduled) {
                        deps.entryRestoreDeadlineTimeoutRef.current = null;
                        clearTimeout(scheduled.timeoutId);
                    }
                    const handle = {
                        sessionId: effect.sessionId,
                        timeoutId: null as unknown as ReturnType<typeof setTimeout>,
                    };
                    handle.timeoutId = setTimeout(() => {
                        if (deps.entryRestoreDeadlineTimeoutRef.current !== handle) return;
                        deps.entryRestoreDeadlineTimeoutRef.current = null;
                        deps.applyEntryRestoreOwnerEffectsRef.current(deps.entryRestoreOwner.runDeadline({
                            nowMs: Number.MAX_SAFE_INTEGER,
                            sessionId: handle.sessionId,
                        }));
                    }, Math.max(0, Math.trunc(effect.deadlineMs)));
                    deps.entryRestoreDeadlineTimeoutRef.current = handle;
                    break;
                }
                case 'clear-entry-deadline': {
                    const scheduled = deps.entryRestoreDeadlineTimeoutRef.current;
                    if (!scheduled) break;
                    deps.entryRestoreDeadlineTimeoutRef.current = null;
                    clearTimeout(scheduled.timeoutId);
                    break;
                }
                case 'set-native-initial-viewport-pending-observation':
                    deps.updateNativeInitialViewportPendingObservation(effect.pending);
                    break;
                case 'set-entry-slice-window':
                    deps.entrySliceWindowRef.current = {
                        anchorRowId: effect.anchorRowId,
                        sessionId: effect.sessionId,
                    };
                    deps.setEntrySliceWindow(deps.entrySliceWindowRef.current);
                    break;
                case 'clear-entry-slice-window':
                    deps.entrySliceWindowRef.current = null;
                    deps.setEntrySliceWindow(null);
                    break;
                case 'request-bounded-materialization':
                    requestBoundedEntryViewportMaterialization(effect.targetSeq);
                    break;
                case 'request-bottom-follow-write':
                    if (effect.sessionId === deps.sessionId) {
                        deps.requestBottomFollowScheduledWriteRef.current(null, effect.reason, false, effect.writer);
                    }
                    break;
                case 'close-entry-ownership':
                    deps.recordEntryOwnerOutcome({
                        outcome: effect.outcome === 'confirmed' ? 'confirmed' : 'fallback',
                        sessionId: deps.sessionId,
                    });
                    deps.closeEntryViewportOwnership(effect.outcome);
                    break;
                case 'record-restore-decision':
                    deps.recordRestoreDecisionTelemetry(effect.reason, {
                        mode: effect.mode,
                        offsetY: effect.offsetY,
                        contentHeight: effect.contentHeight,
                        layoutHeight: effect.layoutHeight,
                    });
                    break;
                case 'record-restore-decision-for-session':
                    deps.recordViewportTelemetryEvent({
                        type: 'restore-decision',
                        mode: effect.mode,
                        reason: effect.reason,
                        offsetY: effect.offsetY,
                    }, { sessionId: effect.sessionId });
                    break;
                case 'native-initial-viewport-applied':
                    deps.updateNativeInitialViewportPendingObservation(false);
                    deps.invalidateViewportAnchorCapture();
                    deps.markNativeInitialViewportAppliedForCurrentSession();
                    break;
                case 'schedule-native-entry-paint-release':
                    deps.updateNativeInitialViewportPendingObservation(false);
                    deps.scheduleNativePaintReleaseForEntryRestore({ force: effect.force });
                    break;
                case 'reveal-entry-slice-window':
                    deps.revealEntrySliceWindow();
                    break;
            }
        }
    }, [
        deps.closeEntryViewportOwnership,
        deps.entryRestoreOwner,
        deps.executeViewportCommand,
        deps.invalidateViewportAnchorCapture,
        deps.markNativeInitialViewportAppliedForCurrentSession,
        deps.sessionId,
        deps.recordRestoreDecisionTelemetry,
        deps.recordEntryOwnerOutcome,
        deps.recordViewportTelemetryEvent,
        deps.resolveViewportCommand,
        deps.resolveWebScrollMetrics,
        deps.restoreWebViewportAnchorThroughViewportCommand,
        deps.scheduleNativePaintReleaseForEntryRestore,
        deps.updateNativeInitialViewportPendingObservation,
    ]);
    useCommittedTranscriptRef(
        deps.applyEntryRestoreOwnerEffectsRef,
        applyEntryRestoreOwnerEffects,
    );

    const resolveEntryRestoreDeadlineMs = React.useCallback((): number => {
        const tuning = sync.getSyncTuning();
        return resolveTranscriptInitialFillTuning({
            transcriptInitialFillBudgetMs: tuning.transcriptInitialFillBudgetMs,
            transcriptInitialFillMaxNoProgressLoads: tuning.transcriptInitialFillMaxNoProgressLoads,
        }).budgetMs;
    }, []);

    const disposeEntryRestoreTransactionForExit = React.useCallback(() => {
        applyEntryRestoreOwnerEffects(deps.entryRestoreOwner.disposeForExit({
            currentSessionId: deps.currentSessionIdRef.current,
        }));
    }, [
        applyEntryRestoreOwnerEffects,
        deps.entryRestoreOwner,
    ]);
    useCommittedTranscriptRef(
        deps.disposeEntryRestoreTransactionForExitRef,
        disposeEntryRestoreTransactionForExit,
    );

    const canRequestBoundedEntryViewportMaterialization = React.useCallback((): boolean => {
        if (deps.anchorLookupExhaustedRef.current) return false;
        if (deps.anchorLookupInFlightRef.current) return true;
        return deps.anchorLookupLoadCountRef.current < sync.getSyncTuning().transcriptViewportAnchorOlderLookupMaxLoads;
    }, []);

    const requestBoundedEntryViewportMaterialization = React.useCallback((targetSeq?: number | null): boolean => {
        if (deps.anchorLookupInFlightRef.current) return true;
        if (deps.anchorLookupExhaustedRef.current) return false;
        const maxLoads = sync.getSyncTuning().transcriptViewportAnchorOlderLookupMaxLoads;
        if (deps.anchorLookupLoadCountRef.current >= maxLoads) return false;
        deps.anchorLookupInFlightRef.current = true;
        deps.anchorLookupLoadCountRef.current += 1;
        fireAndForget((async () => {
            let shouldRetryRestore = false;
            const requestedSessionId = deps.sessionId;
            const isCurrentSession = () => deps.currentSessionIdRef.current === requestedSessionId;
            try {
                if (typeof targetSeq === 'number' && Number.isFinite(targetSeq) && targetSeq > 0) {
                    const normalizedTargetSeq = Math.trunc(targetSeq);
                    const target = { kind: 'seq' as const, seq: normalizedTargetSeq };
                    const result = await sync.loadTargetWindowMessages(requestedSessionId, target, {
                        direction: 'initial',
                    });
                    if (!isCurrentSession()) return;
                    if (result?.status === 'loaded' && result.targetPresent) {
                        deps.activeTargetWindowTargetRef.current = target;
                        shouldRetryRestore = true;
                    } else if (result?.status === 'not_found') {
                        deps.anchorLookupExhaustedRef.current = true;
                        shouldRetryRestore = true;
                    }
                } else {
                    const result = await deps.loadOlder({ preservePrependViewport: false, showLoadingIndicator: false });
                    if (!isCurrentSession()) return;
                    shouldRetryRestore = true;
                    if (result && (result.status === 'no_more' || result.hasMore === false)) {
                        deps.anchorLookupExhaustedRef.current = true;
                    }
                }
            } finally {
                if (isCurrentSession()) deps.anchorLookupInFlightRef.current = false;
            }
            if (shouldRetryRestore && isCurrentSession()) {
                // Load completion is not a React/DOM commit. Re-drive from the
                // existing layout effect, after pending rows have committed; a
                // direct microtask attempt can finalize the previous empty range.
                requestMaterializationCommit();
            }
        })(), { tag: 'ChatList.restoreEntryAnchorLookup' });
        return true;
    }, [deps.activeTargetWindowTargetRef, deps.currentSessionIdRef, deps.loadOlder, deps.sessionId]);

    const verifyWebEntryRestoreTransaction = React.useCallback(() => {
        if (Platform.OS !== 'web') return;
        if (
            hasObservedScrollSinceSessionEntry()
        ) {
            applyEntryRestoreOwnerEffects(deps.entryRestoreOwner.preempt({
                reason: 'trusted-scroll',
                sessionId: deps.sessionId,
            }));
            return;
        }
        const metrics = deps.resolveWebScrollMetrics();
        if (!metrics) return;
        const tolerancePx = Math.max(deps.pinThresholdPx, 2);
        const effects = deps.entryRestoreOwner.observeWebHostFacts({
            contentHeight: metrics.scrollHeight,
            distanceFromBottom: getWebTranscriptDistanceFromBottom(metrics),
            layoutHeight: metrics.clientHeight,
            nowMs: Date.now(),
            resolveAnchorObservation: (anchor) => {
                const alignment = resolveWebTranscriptViewportAnchorAlignment({
                    container: metrics.element,
                    anchor: { ...anchor, messageId: anchor.messageId ?? null },
                    tolerancePx,
                });
                return alignment.status === 'aligned' || alignment.status === 'misaligned'
                    ? { status: alignment.status }
                    : null;
            },
            sessionId: deps.sessionId,
            tolerancePx,
            wantsPinned: deps.wantsPinnedRef.current,
        });
        applyEntryRestoreOwnerEffects(effects);
    }, [
        applyEntryRestoreOwnerEffects,
        deps.entryRestoreOwner,
        hasObservedScrollSinceSessionEntry,
        deps.pinThresholdPx,
        deps.sessionId,
        deps.resolveWebScrollMetrics,
    ]);

    const observeNativeEntryRestoreHostFacts = React.useCallback((params: Readonly<{
        contentHeight: number;
        distanceFromBottom: number;
        layoutHeight: number;
        mountSettleStable?: boolean;
        nowMs: number;
        offsetY: number;
        rawOffsetY?: number;
        targetKind?: 'slice-anchor';
    }>): readonly EntryRestoreOwnerEffect[] => {
        const tolerancePx = Math.max(deps.pinThresholdPx, 2);
        return deps.entryRestoreOwner.observeNativeHostFacts({
            contentHeight: params.contentHeight,
            distanceFromBottom: params.distanceFromBottom,
            layoutHeight: params.layoutHeight,
            mountSettleStable: params.mountSettleStable,
            nowMs: params.nowMs,
            observedOffsetY: params.offsetY,
            resolveAnchorObservation: (anchor) => {
                const nativeAnchor: SessionViewportAnchorSnapshot = {
                    ...anchor,
                    capturedAtMs: anchor.capturedAtMs ?? Date.now(),
                };
                const anchorIndex = resolveTranscriptViewportAnchorIndex({
                    anchor: nativeAnchor,
                    items: deps.listDataRef.current,
                }) ?? deps.resolveNearestSurvivingViewportAnchorIndex(nativeAnchor);
                if (anchorIndex == null) return null;
                const observation = resolveNativeTranscriptViewportAnchorRestoreObservation({
                    ref: deps.listRef.current,
                    index: anchorIndex,
                    itemOffsetPx: anchor.itemOffsetPx,
                    tolerancePx,
                });
                if (observation.status === 'aligned' || observation.status === 'misaligned') {
                    return { status: observation.status };
                }
                return null;
            },
            resolveSliceObservation: (anchor) => {
                const anchorIndex = resolveTranscriptViewportAnchorIndex({
                    anchor,
                    items: deps.listDataRef.current,
                });
                if (anchorIndex == null) return null;
                const layout = (() => {
                    try {
                        return deps.listRef.current?.getLayout?.(anchorIndex) ?? null;
                    } catch {
                        return null;
                    }
                })();
                const visibleRange = (() => {
                    try {
                        return deps.listRef.current?.computeVisibleIndices?.() ?? null;
                    } catch {
                        return null;
                    }
                })();
                const status = resolveNativeSliceEntryObservation({
                    anchorIndex,
                    anchorLayout: layout,
                    absoluteScrollOffset: params.rawOffsetY ?? params.offsetY,
                    contentHeight: params.contentHeight,
                    itemOffsetPx: anchor.itemOffsetPx,
                    layoutHeight: deps.listLayoutHeightRef.current,
                    tolerancePx,
                    visibleRange,
                });
                return status === 'inconclusive' ? null : { status };
            },
            sessionId: deps.sessionId,
            targetKind: params.targetKind,
            tolerancePx,
        });
    }, [deps.entryRestoreOwner, deps.pinThresholdPx, deps.sessionId, deps.resolveNearestSurvivingViewportAnchorIndex]);

    const verifyNativeSliceEntryRestoreTransaction = React.useCallback(() => {
        if (Platform.OS === 'web') return;
        if (!deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) return;
        const effects = observeNativeEntryRestoreHostFacts({
            contentHeight: deps.listContentHeightRef.current,
            distanceFromBottom: 0,
            layoutHeight: deps.listLayoutHeightRef.current,
            nowMs: Date.now(),
            offsetY: readNativeAbsoluteScrollOffset(deps.listRef.current) ?? Number.NaN,
            targetKind: 'slice-anchor',
        });
        if (effects.length === 0) return;
        applyEntryRestoreOwnerEffects(effects);
        if (effects.some((effect) => effect.type === 'native-initial-viewport-applied')) {
            deps.updateNativeViewportPaintObserved(true);
        }
    }, [applyEntryRestoreOwnerEffects, deps.entryRestoreOwner, observeNativeEntryRestoreHostFacts, deps.sessionId, deps.updateNativeViewportPaintObserved]);

    // Settle-edge re-confirmation: estimate-space distance restores can only be judged
    // against SETTLED geometry, and the clamp that drags a stale offset to the tail
    // produces no scroll events afterwards — without this feed, an open transaction
    // whose content shrank below the issued height would never see an observation
    // again (live clamp-to-tail defect, 2026-07-13).
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        if (!deps.nativeMountSettleStable) return;
        if (!deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) return;
        const contentHeight = deps.listContentHeightRef.current;
        const layoutHeight = deps.listLayoutHeightRef.current;
        const offsetY = readNativeAbsoluteScrollOffset(deps.listRef.current);
        if (offsetY == null || contentHeight <= 0 || layoutHeight <= 0) return;
        const effects = observeNativeEntryRestoreHostFacts({
            contentHeight,
            distanceFromBottom: Math.max(0, Math.trunc(contentHeight - layoutHeight - offsetY)),
            layoutHeight,
            mountSettleStable: true,
            nowMs: Date.now(),
            offsetY,
        });
        if (effects.length === 0) return;
        applyEntryRestoreOwnerEffects(effects);
        if (effects.some((effect) => effect.type === 'native-initial-viewport-applied')) {
            deps.updateNativeViewportPaintObserved(true);
        }
    }, [
        applyEntryRestoreOwnerEffects,
        deps.entryRestoreOwner,
        deps.listContentHeightRef,
        deps.listLayoutHeightRef,
        deps.listRef,
        deps.nativeMountSettleStable,
        deps.sessionId,
        deps.updateNativeViewportPaintObserved,
        observeNativeEntryRestoreHostFacts,
    ]);

    const runEntryRestoreAttempt = React.useCallback((): void => {
        const entryViewport = deps.sessionEntryViewportRef.current;
        if (!entryViewport || entryViewport.sessionId !== deps.sessionId) return;
        const { contentHeight, layoutHeight } = resolveEntryRestoreCanonicalMetrics();
        const renderedItems = deps.listDataRef.current;
        const items = Platform.OS === 'web' ? deps.decomposedItems : renderedItems;
        const anchor = entryViewport.anchor;
        const exactAnchorSourceIndex = anchor
            ? resolveTranscriptViewportAnchorIndex({ anchor, items })
            : null;
        const exactAnchorItem = exactAnchorSourceIndex == null ? null : items[exactAnchorSourceIndex] ?? null;
        const exactAnchorRendererTarget = exactAnchorItem
            ? deps.renderWindowProjection.indexMap.resolveRendererTargetForItemId(exactAnchorItem.id)
            : null;
        let anchorOutsideProjectionSeq: number | null = null;
        if (
            exactAnchorRendererTarget?.kind === 'outside-data'
            && exactAnchorRendererTarget.reason === 'projection-window'
            && exactAnchorRendererTarget.targetSeq != null
        ) {
            const metrics = Platform.OS === 'web' && anchor ? deps.resolveWebScrollMetrics() : null;
            const exactAnchorIsMountedInWebDom = metrics != null && anchor != null
                ? resolveWebTranscriptViewportAnchorAlignment({
                    container: metrics.element,
                    anchor: {
                        itemId: anchor.itemId,
                        itemOffsetPx: anchor.itemOffsetPx,
                        kind: anchor.kind,
                        messageId: anchor.messageId ?? null,
                    },
                }).status !== 'not_found'
                : false;
            if (!exactAnchorIsMountedInWebDom) {
                anchorOutsideProjectionSeq = exactAnchorRendererTarget.targetSeq;
            }
        }
        const nearestAnchorSourceIndex = anchor ? deps.resolveNearestSurvivingViewportAnchorIndexFromItems(anchor, items) : null;
        const toCommandIndex = (sourceIndex: number | null): number | null => {
            if (sourceIndex == null) return null;
            return Platform.OS === 'web'
                ? deps.renderWindowProjection.indexMap.sourceIndexToRenderedIndex(sourceIndex)
                : sourceIndex;
        };
        const exactAnchorCommandIndex = toCommandIndex(exactAnchorSourceIndex);
        const nearestAnchorCommandIndex = toCommandIndex(nearestAnchorSourceIndex);
        const anchorSeq = anchor ? deps.resolveSeqForViewportAnchor(anchor) : null;
        const restoredAnchorForOwner = anchor
            ? deps.resolveEntryRestoreOwnerAnchor(anchor, exactAnchorSourceIndex ?? nearestAnchorSourceIndex, items)
            : null;
        const resolveEntrySliceRenderedAnchor = (sliceTarget: EntryRestoreSliceTarget): EntryRestoreOwnerAnchor | null => {
            const baseAnchor: SessionViewportAnchorSnapshot = {
                kind: anchor?.kind ?? 'message',
                messageId: sliceTarget.anchorMessageId,
                itemId: anchor?.itemId ?? sliceTarget.anchorMessageId,
                itemOffsetPx: sliceTarget.anchorItemOffsetPx,
                capturedAtMs: anchor?.capturedAtMs ?? Date.now(),
            };
            if (resolveTranscriptViewportAnchorIndex({ anchor: baseAnchor, items: deps.listDataRef.current }) != null) {
                return baseAnchor;
            }
            const state = getStorage().getState();
            const session = state?.sessionMessages?.[deps.sessionId];
            const messagesById: Record<string, Message | undefined> =
                session?.messagesById ?? session?.messagesMap ?? {};
            let renderedId: string | null = null;
            for (const message of Object.values(messagesById)) {
                if (message?.realID === sliceTarget.anchorMessageId) {
                    renderedId = message.id;
                    break;
                }
            }
            if (renderedId == null && sliceTarget.anchorSeq != null) {
                for (const message of Object.values(messagesById)) {
                    if (
                        typeof message?.seq === 'number' &&
                        Math.trunc(message.seq) === sliceTarget.anchorSeq
                    ) {
                        renderedId = message.id;
                        break;
                    }
                }
            }
            if (renderedId == null) return null;
            return { ...baseAnchor, messageId: renderedId, itemId: renderedId };
        };
        const sliceTarget: EntryRestoreSliceTarget | null =
            Platform.OS !== 'web' &&
            deps.rendererKind === 'flashList' &&
            !deps.sessionOpenLatch.isEntrySliceDegraded(deps.sessionId) &&
            anchor &&
            typeof anchor.messageId === 'string' &&
            anchor.messageId.trim().length > 0
                ? {
                    kind: 'slice',
                    anchorMessageId: anchor.messageId,
                    anchorSeq,
                    anchorItemOffsetPx: Number.isFinite(anchor.itemOffsetPx) ? anchor.itemOffsetPx : 0,
                }
                : null;
        const renderedSliceAnchor = sliceTarget ? resolveEntrySliceRenderedAnchor(sliceTarget) : null;
        const renderedSliceIndex = renderedSliceAnchor
            ? resolveTranscriptViewportAnchorIndex({ anchor: renderedSliceAnchor, items: deps.listDataRef.current })
            : null;
        const anchorRowId =
            renderedSliceIndex != null && typeof deps.listDataRef.current[renderedSliceIndex]?.id === 'string'
                ? deps.listDataRef.current[renderedSliceIndex].id
                : null;
        const effects = deps.entryRestoreOwner.attempt({
            anchorOutsideProjectionSeq,
            canMaterializeOlder: canRequestBoundedEntryViewportMaterialization(),
            contentHeight,
            currentSessionId: deps.sessionId,
            deadlineMs: resolveEntryRestoreDeadlineMs(),
            exactAnchorCommandIndex,
            exactAnchorIndex: exactAnchorSourceIndex,
            fillSettled: deps.sessionOpenLatch.initialFillStatus() === 'done',
            items,
            jumpToSeqActive: deps.jumpToSeq != null || deps.latestJumpToSeqRef.current != null,
            layoutHeight,
            nearestAnchorCommandIndex,
            nearestAnchorIndex: nearestAnchorSourceIndex,
            nowMs: Date.now(),
            platform: Platform.OS === 'web' ? 'web' : 'native',
            restoredViewport: {
                anchor: restoredAnchorForOwner,
                anchorSeqLoaded: anchorSeq != null ? deps.isViewportAnchorSeqLoaded(anchorSeq, items) : false,
                offsetY: typeof entryViewport.offsetY === 'number' ? entryViewport.offsetY : null,
                sessionId: entryViewport.sessionId,
                shouldFollowBottom: entryViewport.shouldFollowBottom,
            },
            slice: sliceTarget
                ? {
                    anchorRowId,
                    capable: true,
                    renderedAnchor: renderedSliceAnchor,
                    renderedAnchorIndex: renderedSliceIndex,
                    target: sliceTarget,
                    writeFree: canUseWriteFreeEntrySliceForAnchorOffset(sliceTarget.anchorItemOffsetPx),
                }
                : { capable: false },
            userScrollObserved:
                hasObservedScrollSinceSessionEntry(),
        });
        if (
            sliceTarget &&
            effects.length === 0 &&
            deps.entryRestoreOwner.telemetryState(deps.sessionId) === 'none'
        ) {
            deps.sessionOpenLatch.markEntrySliceDegraded(deps.sessionId);
        }
        applyEntryRestoreOwnerEffects(effects);
        if (Platform.OS === 'web' && deps.sessionOpenLatch.initialFillStatus() === 'done') {
            verifyWebEntryRestoreTransaction();
        }
    }, [
        applyEntryRestoreOwnerEffects,
        canRequestBoundedEntryViewportMaterialization,
        deps.decomposedItems,
        deps.entryRestoreOwner,
        deps.isViewportAnchorSeqLoaded,
        deps.jumpToSeq,
        deps.rendererKind,
        deps.renderWindowProjection,
        deps.resolveEntryRestoreOwnerAnchor,
        deps.resolveNearestSurvivingViewportAnchorIndexFromItems,
        deps.resolveSeqForViewportAnchor,
        deps.sessionId,
        deps.sessionOpenLatch,
        resolveEntryRestoreCanonicalMetrics,
        resolveEntryRestoreDeadlineMs,
        verifyWebEntryRestoreTransaction,
    ]);
    useCommittedTranscriptRef(deps.attemptEntryRestoreRef, runEntryRestoreAttempt);

    React.useLayoutEffect(() => {
        runEntryRestoreAttempt();
        if (Platform.OS === 'web') {
            verifyWebEntryRestoreTransaction();
        } else {
            verifyNativeSliceEntryRestoreTransaction();
        }
    }, [
        materializationCommit,
        deps.listContentHeight,
        deps.listDataLength,
        deps.listLayoutHeight,
        deps.sessionId,
        runEntryRestoreAttempt,
        verifyNativeSliceEntryRestoreTransaction,
        verifyWebEntryRestoreTransaction,
    ]);

    const beginSessionOpenWebBottomEntry = React.useCallback((deadlineMs: number): boolean => {
        if (Platform.OS !== 'web' || deps.initialBottomPositionOwner !== 'app') return false;
        if (deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) return true;
        const metrics = deps.resolveWebScrollMetrics();
        if (!metrics) return false;
        deps.pinToBottom('initial-open');
        applyEntryRestoreOwnerEffects(deps.entryRestoreOwner.beginWebBottom({
            contentHeight: Math.max(0, Math.trunc(metrics.scrollHeight)),
            deadlineMs,
            layoutHeight: Math.max(0, Math.trunc(metrics.clientHeight)),
            nowMs: Date.now(),
            sessionId: deps.sessionId,
        }));
        return deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId);
    }, [
        applyEntryRestoreOwnerEffects,
        deps.entryRestoreOwner,
        deps.initialBottomPositionOwner,
        deps.pinToBottom,
        deps.resolveWebScrollMetrics,
        deps.sessionId,
    ]);

    const executeSessionOpenInitialPinAttempt = React.useCallback((): boolean => {
        if (deps.initialBottomPositionOwner !== 'app') return true;
        if (Platform.OS === 'web') {
            if (deps.wantsPinnedRef.current === false) {
                deps.applyEntryRestoreOwnerEffectsRef.current(deps.entryRestoreOwner.preempt({
                    reason: 'trusted-scroll',
                    sessionId: deps.sessionId,
                }));
                deps.initialWebPinStabilizingRef.current = false;
                return true;
            }
            // Parked is STATE: a reader who scrolled away during the open envelope must not be
            // pinned back when their input recency expires mid-retry.
            if (deps.userScrollIntent.isParkedAwayFromLiveTail()) return false;
            if (Date.now() - deps.lastUserScrollIntentAtMsRef.current < deps.autoPinDelayMs) return false;
            let pinApplied = false;
            if (!deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) {
                pinApplied = deps.pinToBottom('initial-open');
            }
            if (deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) {
                verifyWebEntryRestoreTransaction();
            }
            if (!deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) {
                if (!pinApplied) {
                    return false;
                }
                deps.initialWebPinStabilizingRef.current = false;
                return true;
            }
            return false;
        }
        deps.pinToBottomRespectingNativeMountSettle('initial-open');
        return false;
    }, [
        deps.applyEntryRestoreOwnerEffectsRef,
        deps.autoPinDelayMs,
        deps.entryRestoreOwner,
        deps.initialBottomPositionOwner,
        deps.initialWebPinStabilizingRef,
        deps.lastUserScrollIntentAtMsRef,
        deps.pinToBottom,
        deps.pinToBottomRespectingNativeMountSettle,
        deps.sessionId,
        deps.wantsPinnedRef,
        verifyWebEntryRestoreTransaction,
        deps.userScrollIntent,
    ]);

    // The retry chain's whole life is the open stabilize envelope (armAtMs +
    // stabilizeMaxMs — the same bound the web bottom-entry transaction uses).
    // Without this bound the chain restarted forever after the open: any render
    // with an empty retry handle re-armed it against the minutes-old arm
    // timestamp, replaying the whole plan as an immediate initial-open write
    // burst that fed observation -> state churn -> re-render -> restart
    // (self-sustaining ~2Hz storm, live capture 2026-07-20).
    const isSessionOpenWebInitialPinEnvelopeOpen = React.useCallback((): boolean => {
        if (deps.initialBottomPositionOwner !== 'app') return false;
        const { stabilizeMaxMs } = resolveSessionOpenWebInitialPinRetryPlan(sync.getSyncTuning());
        return Date.now() - deps.sessionOpenWebInitialPinRetryArmAtMsRef.current <= stabilizeMaxMs;
    }, [
        deps.initialBottomPositionOwner,
        deps.sessionOpenWebInitialPinRetryArmAtMsRef,
    ]);

    const scheduleSessionOpenWebInitialPinRetry = React.useCallback((deadlineAtMs: number, retryIndex = 0): void => {
        if (Platform.OS !== 'web' || deps.initialBottomPositionOwner !== 'app') return;
        if (deps.jumpToSeqActiveRef.current) return;
        if (!isSessionOpenWebInitialPinEnvelopeOpen()) return;
        const existing = deps.sessionOpenWebInitialPinRetryTimeoutRef.current;
        if (existing) {
            if (existing.sessionId === deps.sessionId && existing.deadlineAtMs <= deadlineAtMs) return;
            clearTimeout(existing.timeoutId);
            deps.sessionOpenWebInitialPinRetryTimeoutRef.current = null;
        }
        deps.initialWebPinStabilizingRef.current = true;
        const timeoutId = setTimeout(() => {
            const handle = deps.sessionOpenWebInitialPinRetryTimeoutRef.current;
            if (!handle || handle.timeoutId !== timeoutId) return;
            deps.sessionOpenWebInitialPinRetryTimeoutRef.current = null;
            if (handle.sessionId !== deps.currentSessionIdRef.current) return;
            if (deps.jumpToSeqActiveRef.current) return;
            if (!isSessionOpenWebInitialPinEnvelopeOpen()) return;
            const completed = executeSessionOpenInitialPinAttempt();
            if (
                !completed &&
                deps.wantsPinnedRef.current !== false &&
                !deps.userScrollIntent.isParkedAwayFromLiveTail() &&
                !deps.entryRestoreOwner.hasOpenTransaction(handle.sessionId) &&
                Date.now() - deps.lastUserScrollIntentAtMsRef.current >= deps.autoPinDelayMs
            ) {
                deps.pinToBottom('initial-open');
            }
            const retryPlan = resolveSessionOpenWebInitialPinRetryPlan(sync.getSyncTuning());
            const nextRetryIndex = handle.retryIndex + 1;
            const nextRetryDelayMs = retryPlan.retryDelaysMs[nextRetryIndex];
            if (
                !deps.jumpToSeqActiveRef.current &&
                deps.wantsPinnedRef.current !== false &&
                !deps.userScrollIntent.isParkedAwayFromLiveTail() &&
                typeof nextRetryDelayMs === 'number' &&
                Number.isFinite(nextRetryDelayMs) &&
                Date.now() - deps.lastUserScrollIntentAtMsRef.current >= deps.autoPinDelayMs
            ) {
                scheduleSessionOpenWebInitialPinRetry(
                    deps.sessionOpenWebInitialPinRetryArmAtMsRef.current + Math.max(0, Math.trunc(nextRetryDelayMs)),
                    nextRetryIndex,
                );
            }
        }, Math.max(0, deadlineAtMs - Date.now()));
        deps.sessionOpenWebInitialPinRetryTimeoutRef.current = {
            deadlineAtMs,
            retryIndex,
            sessionId: deps.sessionId,
            timeoutId,
        };
    }, [
        deps.autoPinDelayMs,
        deps.currentSessionIdRef,
        deps.entryRestoreOwner,
        deps.initialBottomPositionOwner,
        deps.initialWebPinStabilizingRef,
        deps.jumpToSeqActiveRef,
        deps.lastUserScrollIntentAtMsRef,
        deps.pinToBottom,
        deps.sessionId,
        deps.sessionOpenWebInitialPinRetryArmAtMsRef,
        deps.sessionOpenWebInitialPinRetryTimeoutRef,
        deps.wantsPinnedRef,
        executeSessionOpenInitialPinAttempt,
        isSessionOpenWebInitialPinEnvelopeOpen,
        deps.userScrollIntent,
    ]);

    const scheduleFirstSessionOpenWebInitialPinRetry = React.useCallback((): void => {
        if (
            Platform.OS !== 'web' ||
            deps.initialBottomPositionOwner !== 'app' ||
            deps.sessionOpenWebInitialPinRetryTimeoutRef.current
        ) {
            return;
        }
        const [retryDelayMs] = resolveSessionOpenWebInitialPinRetryPlan(sync.getSyncTuning()).retryDelaysMs;
        if (typeof retryDelayMs !== 'number' || !Number.isFinite(retryDelayMs)) return;
        scheduleSessionOpenWebInitialPinRetry(
            deps.sessionOpenWebInitialPinRetryArmAtMsRef.current + Math.max(0, Math.trunc(retryDelayMs)),
            0,
        );
    }, [
        deps.initialBottomPositionOwner,
        deps.sessionOpenWebInitialPinRetryArmAtMsRef,
        deps.sessionOpenWebInitialPinRetryTimeoutRef,
        scheduleSessionOpenWebInitialPinRetry,
    ]);
    useCommittedTranscriptRef(
        deps.scheduleFirstSessionOpenWebInitialPinRetryRef,
        scheduleFirstSessionOpenWebInitialPinRetry,
    );

    const cancelSessionOpenWebInitialPinRetry = React.useCallback((): void => {
        const scheduled = deps.sessionOpenWebInitialPinRetryTimeoutRef.current;
        if (scheduled) {
            deps.sessionOpenWebInitialPinRetryTimeoutRef.current = null;
            clearTimeout(scheduled.timeoutId);
        }
        deps.initialWebPinStabilizingRef.current = false;
    }, [
        deps.initialWebPinStabilizingRef,
        deps.sessionOpenWebInitialPinRetryTimeoutRef,
    ]);
    React.useEffect(() => {
        if (deps.initialBottomPositionOwner !== 'app') {
            cancelSessionOpenWebInitialPinRetry();
        }
        return cancelSessionOpenWebInitialPinRetry;
    }, [
        cancelSessionOpenWebInitialPinRetry,
        deps.initialBottomPositionOwner,
    ]);
    React.useEffect(() => () => {
        if (
            deps.scheduleFirstSessionOpenWebInitialPinRetryRef.current ===
            scheduleFirstSessionOpenWebInitialPinRetry
        ) {
            deps.scheduleFirstSessionOpenWebInitialPinRetryRef.current = null;
        }
    }, [
        deps.scheduleFirstSessionOpenWebInitialPinRetryRef,
        scheduleFirstSessionOpenWebInitialPinRetry,
    ]);

    const applySessionOpenLatchEffects = React.useCallback((effects: readonly SessionOpenLatchEffect[]): void => {
        for (const effect of effects) {
            switch (effect.type) {
                case 'apply-arm-reset-plan':
                    cancelSessionOpenWebInitialPinRetry();
                    deps.applySessionOpenArmResetPlan(effect.plan);
                    continue;
                case 'apply-dispose-reset-plan':
                    cancelSessionOpenWebInitialPinRetry();
                    deps.applySessionOpenDisposeResetPlan(effect.plan);
                    continue;
                case 'hold-native-first-paint-placeholder':
                    continue;
                case 'release-native-first-paint-placeholder':
                    deps.nativeMountSettleDeadlineReachedRef.current = true;
                    deps.setNativeMountSettleDeadlineReached(true);
                    deps.updateNativeInitialViewportPendingObservation(false);
                    break;
                case 'request-initial-pin': {
                    const completed = executeSessionOpenInitialPinAttempt();
                    if (!completed) scheduleFirstSessionOpenWebInitialPinRetry();
                    break;
                }
                case 'begin-web-bottom-entry':
                    if (beginSessionOpenWebBottomEntry(effect.deadlineMs)) {
                        verifyWebEntryRestoreTransaction();
                    }
                    break;
                case 'schedule-web-initial-pin-retry':
                    scheduleSessionOpenWebInitialPinRetry(effect.deadlineAtMs);
                    break;
                case 'request-initial-fill':
                    requestSessionOpenInitialFillRef.current();
                    break;
                case 'request-entry-restore-attempt':
                    runEntryRestoreAttempt();
                    verifyWebEntryRestoreTransaction();
                    break;
            }
        }
    }, [
        beginSessionOpenWebBottomEntry,
        cancelSessionOpenWebInitialPinRetry,
        deps.applySessionOpenArmResetPlan,
        deps.applySessionOpenDisposeResetPlan,
        deps.nativeMountSettleDeadlineReachedRef,
        deps.setNativeMountSettleDeadlineReached,
        deps.updateNativeInitialViewportPendingObservation,
        executeSessionOpenInitialPinAttempt,
        runEntryRestoreAttempt,
        scheduleFirstSessionOpenWebInitialPinRetry,
        scheduleSessionOpenWebInitialPinRetry,
        verifyWebEntryRestoreTransaction,
    ]);
    useCommittedTranscriptRef(
        deps.applySessionOpenLatchEffectsRef,
        applySessionOpenLatchEffects,
    );

    // The latch requests a bottom-entry fill under this same rule, so the loops stop where
    // it would have settled without one. `isNearOlderEdge` is only measured on web.
    const isInitialFillSufficient = React.useCallback(() => isBottomEntryInitialFillSufficient({
        isNearOlderEdge: deps.isViewportNearOlderEdge(),
        isScrollable: deps.isScrollable(),
    }), [deps.isScrollable, deps.isViewportNearOlderEdge]);

    const postSettleFillRef = React.useRef<AbortController | null>(null);
    /**
     * Bounded fill for a session whose open has already settled: older rows land above the
     * reader's view until the transcript can scroll and the older pager can take over.
     */
    const runPostSettleFill = React.useCallback(() => {
        const controller = new AbortController();
        deps.initialFillAbortRef.current?.abort();
        deps.initialFillAbortRef.current = controller;
        postSettleFillRef.current = controller;
        const signal = controller.signal;
        fireAndForget((async () => {
            try {
                // Same bounds as the open-phase loop, from the same owner — this is the same
                // question ("how long may a fill chase sufficiency?"), so it must not grow a
                // second answer. Being off the critical path buys latency, not licence: every
                // page is still a request, a decrypt and a render.
                const { budgetMs, maxNoProgressLoads } = resolveTranscriptInitialFillTuning({
                    transcriptInitialFillBudgetMs: sync.getSyncTuning().transcriptInitialFillBudgetMs,
                    transcriptInitialFillMaxNoProgressLoads: sync.getSyncTuning().transcriptInitialFillMaxNoProgressLoads,
                });
                // Sufficiency is a question about the tail reader at its settled initial end
                // placement. The latch can hand this fill the first page before that exists: the
                // DOM is not laid out yet (renderer content 7,164 px against a 297 / 297 px DOM
                // viewport) or is laid out but still at scrollTop 0. Read there, the reader looks
                // underfilled or at the older edge, and a cold open fetched, decrypted and
                // prepended an older page the reader never asked for (issue #864; 0.3 live
                // 2026-11-03: 300 messages per cold open instead of 150). The renderer's load
                // signal is that settlement: Legend reports it once its containers laid out AND
                // its initial scroll finished. The wait is bounded by one budget window, after
                // which the geometry is read as it is, so a renderer that never reports load
                // still fills. It is not fill progress, so the fill's own bounds start after it.
                const placementWaitDeadlineMs = Date.now() + budgetMs;
                while (
                    !signal.aborted
                    && deps.firstListPaintObservedRef.current !== true
                    && Date.now() < placementWaitDeadlineMs
                ) {
                    await new Promise((resolve) => setTimeout(resolve, POST_SETTLE_FILL_TRANSIENT_RETRY_MS));
                }
                const startedAtMs = Date.now();
                // The no-progress counter alone does NOT bound this: a transcript whose pages
                // each add a couple of px of displayable height resets it every iteration and
                // would page the whole session to cross one viewport. The open-phase loop
                // guards that with an absolute ceiling; so must this one.
                const absoluteFillDeadlineMs = startedAtMs + budgetMs * 5;
                let loadsWithoutProgress = 0;
                let transientRetries = 0;
                let contentHeightBaselinePx = deps.listContentHeightRef.current;
                while (!signal.aborted) {
                    // A jump or target window that took over mid-fill owns its own loading.
                    if (deps.jumpToSeqActiveRef.current || deps.activeTargetWindowTargetRef.current) break;
                    if (isInitialFillSufficient() && deps.committedMessagesCount > 0) break;
                    if (loadsWithoutProgress >= maxNoProgressLoads) break;
                    if (Date.now() >= absoluteFillDeadlineMs) break;
                    const result = await deps.loadOlder({ preservePrependViewport: true, showLoadingIndicator: false });
                    if (!result || result.status === 'no_more') break;
                    // Transient, and NOT this loop's failure. `not_ready` means the older cursor
                    // has not been materialized yet — the common state immediately after open,
                    // which is exactly when this runs — and `in_flight` means another owner holds
                    // the loader. Counting either against the no-progress budget burns it on
                    // someone else's work; giving up permanently leaves the underfilled transcript
                    // this fill exists to prevent. So wait for the condition to clear and re-test.
                    //
                    // Bounded by an explicit count rather than the deadline alone: the deadline is
                    // wall-clock, and a transient that never clears would otherwise spin against a
                    // clock this loop does not advance.
                    if (result.status === 'in_flight' || result.status === 'not_ready') {
                        if (transientRetries >= POST_SETTLE_FILL_MAX_TRANSIENT_RETRIES) break;
                        transientRetries += 1;
                        await new Promise((resolve) => setTimeout(resolve, POST_SETTLE_FILL_TRANSIENT_RETRY_MS));
                        continue;
                    }
                    transientRetries = 0;
                    await Promise.resolve();
                    await Promise.resolve();
                    // Native reports new rows by estimate first. Judge the page by its laid-out height,
                    // or an overestimate ends this fill and the measured shrink starts another.
                    if (Platform.OS !== 'web') await deps.waitForNextVisualUpdate();
                    const contentHeightPx = deps.listContentHeightRef.current;
                    const madeProgress = contentHeightPx > contentHeightBaselinePx + 1;
                    contentHeightBaselinePx = madeProgress ? contentHeightPx : contentHeightBaselinePx;
                    loadsWithoutProgress = madeProgress ? 0 : loadsWithoutProgress + 1;
                }
            } finally {
                if (postSettleFillRef.current === controller) postSettleFillRef.current = null;
            }
        })(), { tag: 'ChatList.postSettleFillToScrollable' });
    }, [
        deps.activeTargetWindowTargetRef,
        deps.committedMessagesCount,
        deps.firstListPaintObservedRef,
        deps.initialFillAbortRef,
        deps.jumpToSeqActiveRef,
        deps.listContentHeightRef,
        deps.loadOlder,
        deps.waitForNextVisualUpdate,
        isInitialFillSufficient,
    ]);

    const requestSessionOpenInitialFill = React.useCallback(() => {
        if (!deps.isLoaded) return;
        if (deps.jumpToSeq != null) return;
        if (!deps.sessionId) return;
        if (deps.sessionOpenLatch.initialFillStatus() !== 'idle') return;
        if (deps.listLayoutHeight <= 0) return;
        if (!deps.sessionOpenLatch.markInitialFillInProgress(deps.sessionId)) return;
        const entersAtBottom = deps.sessionEntryViewportRef.current?.shouldFollowBottom !== false;
        if (Platform.OS === 'web') {
            // Web can paint the newest transcript immediately: keeping historical loads
            // inside the session-open latch serialized network, decrypt, and render work
            // before the session became interactive. So settle FIRST — nothing below this
            // line is on the open critical path.
            applySessionOpenLatchEffects(deps.sessionOpenLatch.onInitialFillSettled({
                nowMs: Date.now(),
                sessionId: deps.sessionId,
            }).effects);

            // Settling is not sufficient on its own. The older pager cannot arm on a
            // NON-SCROLLABLE viewport — every threshold-validity path in
            // `olderPaginationMachine` requires `scrollable === true`, so `inside` stays
            // false and the arming branch is unreachable under `scroll`, `edge-reached`
            // AND `layout-committed` alike (proved by execution in
            // `olderPaginationMachine.underfilledWeb.test.ts`). A transcript whose newest
            // page is short — a tail of collapsed tool calls, or a page of sidechain-routed
            // raw events that add zero main-lane height — would therefore paint underfilled
            // and never backfill, because there is nothing to scroll.
            //
            // So keep filling, but do it AFTER settlement and with the prepend viewport
            // preserved: the reader already has an interactive session and older rows land
            // above their view instead of moving it.
            //
            // Scrollability alone is not sufficiency. The pager arms only on a live threshold
            // ENTER, and a reader who opens already inside its prefetch threshold never
            // enters it: their first upward gesture clamps at the loaded top before any older
            // page exists, and the late prepend then keeps them near the tail (live
            // 2026-10-31: a 12-message first page painted 911px in a 671px viewport). So the
            // fill runs until the pager's own threshold predicate says the reader is clear of
            // the older edge.
            // Bottom entries only. An ANCHORED entry is owned by entry restore, which
            // materializes its anchor with its own `loadOlder({ preservePrependViewport: false })`
            // behind `anchorLookupInFlightRef`. Running this fill alongside it put two
            // viewport policies on one loader with no shared ownership, and — because a
            // concurrent load answers `in_flight` — this loop counted those answers as
            // no-progress and could exhaust `maxNoProgressLoads` without ever loading a page.
            // Filling to bottom-scrollability is not the contract for an anchored entry anyway.
            if (!entersAtBottom) return;
            runPostSettleFill();
            return;
        }
        deps.initialFillAbortRef.current?.abort();
        const controller = new AbortController();
        deps.initialFillAbortRef.current = controller;
        const signal = controller.signal;
        const shouldFollowBottomDuringInitialFill =
            deps.sessionEntryViewportRef.current?.shouldFollowBottom !== false;
        const shouldPinDuringInitialFill =
            deps.initialBottomPositionOwner === 'app' &&
            shouldFollowBottomDuringInitialFill;
        fireAndForget((async () => {
            if (shouldPinDuringInitialFill) {
                deps.pinToBottomRespectingNativeMountSettle('initial-open');
            }
            const tuning = sync.getSyncTuning();
            const startedAtMs = Date.now();
            const { budgetMs, maxNoProgressLoads } = resolveTranscriptInitialFillTuning({
                transcriptInitialFillBudgetMs: tuning.transcriptInitialFillBudgetMs,
                transcriptInitialFillMaxNoProgressLoads: tuning.transcriptInitialFillMaxNoProgressLoads,
            });
            let consecutiveNoProgressLoads = 0;
            // ONE fill-sufficiency contract, displayable-content based (S-L/S-M 2026-07-11):
            // sufficiency is scrollability of the DISPLAYED main lane (the break below), so the
            // bound must be displayable too. Older pages can legitimately apply only
            // sidechain-routed raw events that never render in the main transcript, and a
            // wall-clock budget anchored at the fill start starved exactly those sessions into
            // an underfilled, unscrollable (= stuck, no older-load trigger) transcript. The
            // budget now bounds time WITHOUT displayable progress (main-lane content height
            // growth); raw page progress keeps the stuck-server guard, and an absolute ceiling
            // bounds pathological fills. Removal condition: DR-029 readiness redesign
            // (POST-BURN) owning a first-class fill/readiness pipeline.
            const absoluteFillDeadlineMs = startedAtMs + budgetMs * 5;
            let lastDisplayableProgressAtMs = startedAtMs;
            let displayableContentHeightBaselinePx = deps.listContentHeightRef.current;
            // Settlement is load-bearing: the latch keeps the whole open phase (and
            // with it the web initial-open pin authority) alive until it settles. An
            // abort or a failed/rejected load must therefore STILL settle — an
            // unsettled exit left 'positioning' live forever and the host re-executed
            // the open pin against user scrolling (live capture 2026-07-20). Settling
            // a superseded session is safe: the latch ignores mismatched sessions.
            try {
                while (true) {
                    if (signal.aborted) return;
                    if (isInitialFillSufficient() && deps.committedMessagesCount > 0) break;
                    if (deps.entrySliceWindowRef.current?.sessionId === deps.sessionId) break;
                    if (Date.now() - lastDisplayableProgressAtMs >= budgetMs) break;
                    if (Date.now() >= absoluteFillDeadlineMs) break;
                    const result = await deps.loadOlder({ preservePrependViewport: false, showLoadingIndicator: false });
                    if (!result) break;
                    if (result.status === 'no_more') break;
                    const madeProgress = result.status === 'loaded' && result.loaded > 0;
                    consecutiveNoProgressLoads = madeProgress ? 0 : consecutiveNoProgressLoads + 1;
                    await Promise.resolve();
                    await Promise.resolve();
                    const displayableContentHeightPx = deps.listContentHeightRef.current;
                    if (displayableContentHeightPx > displayableContentHeightBaselinePx + 1) {
                        displayableContentHeightBaselinePx = displayableContentHeightPx;
                        lastDisplayableProgressAtMs = Date.now();
                    }
                    if (shouldPinDuringInitialFill && deps.wantsPinnedRef.current) {
                        deps.pinToBottomRespectingNativeMountSettle('initial-open');
                    }
                    if (consecutiveNoProgressLoads >= maxNoProgressLoads) break;
                }
            } finally {
                applySessionOpenLatchEffects(deps.sessionOpenLatch.onInitialFillSettled({
                    nowMs: Date.now(),
                    sessionId: deps.sessionId,
                }).effects);
            }
            if (signal.aborted) return;
            deps.observeMountSettleMetrics();
            if (!shouldFollowBottomDuringInitialFill) {
                runEntryRestoreAttempt();
                verifyWebEntryRestoreTransaction();
            }
        })(), { tag: 'ChatList.initialFillOlderMessages' });
    }, [
        applySessionOpenLatchEffects,
        deps.committedMessagesCount,
        deps.entrySliceWindowRef,
        deps.initialFillAbortRef,
        deps.initialBottomPositionOwner,
        deps.isLoaded,
        deps.jumpToSeq,
        deps.listContentHeight,
        deps.listContentHeightRef,
        deps.listLayoutHeight,
        deps.loadOlder,
        deps.observeMountSettleMetrics,
        deps.pinToBottomRespectingNativeMountSettle,
        deps.sessionEntryViewportRef,
        deps.sessionId,
        deps.sessionOpenLatch,
        deps.waitForNextVisualUpdate,
        deps.wantsPinnedRef,
        isInitialFillSufficient,
        runEntryRestoreAttempt,
        runPostSettleFill,
        verifyWebEntryRestoreTransaction,
    ]);
    useCommittedTranscriptRef(
        requestSessionOpenInitialFillRef,
        requestSessionOpenInitialFill,
    );

    React.useEffect(() => {
        if (!deps.sessionId) return;
        const decision = deps.sessionOpenLatch.onHostFacts({
            contentHeight: deps.listContentHeight,
            hasEntrySliceWindow: deps.entrySliceWindowRef.current?.sessionId === deps.sessionId,
            isLoaded: deps.isLoaded,
            isNearOlderEdge: deps.isViewportNearOlderEdge(),
            isScrollable: deps.isScrollable(),
            itemCount: deps.displayItemsLength,
            layoutHeight: deps.listLayoutHeight,
            nowMs: Date.now(),
            sessionId: deps.sessionId,
            userWantsPinned: deps.wantsPinnedRef.current,
        });
        applySessionOpenLatchEffects(decision.effects);
    }, [
        applySessionOpenLatchEffects,
        deps.displayItemsLength,
        deps.entrySliceWindowRef,
        deps.isLoaded,
        deps.isScrollable,
        deps.listContentHeight,
        deps.listLayoutHeight,
        deps.sessionId,
        deps.sessionOpenLatch,
        deps.wantsPinnedRef,
    ]);

    // Session open settles against the first native height, which is built from row estimates, and
    // open rows can collapse later (a finished tool group). Either can leave a transcript that no
    // longer fills the viewport after its fill has settled. Nothing scrolls there, so the older
    // pager cannot arm. Fill again on that transition only: a fill that ends short of the viewport
    // leaves the explicit "Earlier messages" action rather than retrying on its own.
    const nativeScrollableSessionIdRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        if (!deps.sessionId || !deps.isLoaded) return;
        // A hidden list measures zero, and a new session entry resets the content height.
        if (deps.listLayoutHeight <= 0) return;
        const isOpenSettled = deps.sessionOpenLatch.initialFillStatus() === 'done';
        if (deps.listContentHeight > 0 && deps.isScrollable()) {
            nativeScrollableSessionIdRef.current = deps.sessionId;
            // Auto-expansion only helps an open fill the viewport. Afterwards a collapsed group is
            // the reader's choice and must not spring open when it shortens the transcript.
            if (isOpenSettled) deps.sessionOpenLatch.markAutoExpandedToolCallsGroups(deps.sessionId);
            return;
        }
        if (deps.listContentHeight <= 0 || !isOpenSettled) {
            nativeScrollableSessionIdRef.current = null;
            return;
        }
        if (nativeScrollableSessionIdRef.current !== deps.sessionId) return;
        // Jumps, target windows, restored slices and an open entry restore own their own loading.
        if (deps.jumpToSeq != null || deps.activeTargetWindowTargetRef.current) return;
        if (deps.entrySliceWindowRef.current?.sessionId === deps.sessionId) return;
        if (deps.anchorLookupInFlightRef.current || deps.entryRestoreOwner.hasOpenTransaction(deps.sessionId)) return;
        nativeScrollableSessionIdRef.current = null;
        if (deps.hasMoreOlderRef.current === false) return;
        const runningFill = postSettleFillRef.current;
        if (runningFill && !runningFill.signal.aborted) return;
        runPostSettleFill();
    }, [
        deps.activeTargetWindowTargetRef,
        deps.anchorLookupInFlightRef,
        deps.entryRestoreOwner,
        deps.hasMoreOlderRef,
        deps.entrySliceWindowRef,
        deps.isLoaded,
        deps.isScrollable,
        deps.jumpToSeq,
        deps.listContentHeight,
        deps.listLayoutHeight,
        deps.sessionId,
        deps.sessionOpenLatch,
        runPostSettleFill,
    ]);

    return {
        applyEntryRestoreOwnerEffects,
        applySessionOpenLatchEffects,
        disposeEntryRestoreTransactionForExit,
        observeNativeEntryRestoreHostFacts,
        runEntryRestoreAttempt,
        verifyNativeSliceEntryRestoreTransaction,
        verifyWebEntryRestoreTransaction,
    };
}
