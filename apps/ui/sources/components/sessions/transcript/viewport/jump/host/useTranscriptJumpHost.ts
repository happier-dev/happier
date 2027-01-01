import { registerWaitingPlanViewport, type WaitingPlanViewport } from '@/activity/source/pendingNavigationRuntime';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';
import type { TranscriptExitSnapshotSelection } from '@/components/sessions/transcript/viewport/lifecycle/transcriptSameSessionHandoff';

import { sync, type SessionViewportAnchorSnapshot } from '@/sync/sync';
import {
    getStorage,
    useSetting,
} from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { Message } from "@happier-dev/session-core/messages";
import { buildSessionMessageRouteId } from "@happier-dev/session-core/messages";
import { resolveJumpToBottomAffordanceState } from '@/components/sessions/transcript/scroll/jumpToBottomAffordanceState';
import { resolveNextJumpToBottomDistanceVisibilityState } from '@/components/sessions/transcript/scroll/jumpToBottomVisibilityDistanceState';
import {
    getWebTranscriptDistanceFromBottom,
    type WebTranscriptScrollMetrics,
} from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import type { TranscriptViewportTelemetryScrollReason } from '@/components/sessions/transcript/scroll/transcriptViewportTelemetry';
import type {
    PendingJumpSeqViewportPromotion,
    PromotedJumpSeqViewportProtection,
    ChatTranscriptListItem,
    TranscriptForkMessageMetadataById,
    TranscriptViewportChangeState,
} from '@/components/sessions/transcript/chatListTypes';
import {
    resolveJumpSeqViewportPromotion,
} from '@/components/sessions/transcript/viewport/entryRestore/jumpSeqViewportPromotion';
import { normalizeDurableViewportSeq } from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreAnchorUtilities';
import { resolveTranscriptViewportAnchorDescriptor } from '@/components/sessions/transcript/viewport/entryRestore/transcriptViewportAnchorResolution';
import type {
    TranscriptBottomFollowModeState,
    TranscriptScrollPinState,
} from '@/components/sessions/transcript/scroll/transcriptBottomFollowMode';
import type {
    TranscriptViewportCommand,
    TranscriptViewportControllerInput,
    TranscriptViewportJumpAlignment,
} from '@/components/sessions/transcript/viewport/transcriptViewportTypes';
import type { TranscriptLifecycleHost } from '@/components/sessions/transcript/viewport/lifecycle/lifecycleHost';
import type { ScrollableChatListRef } from '@/components/sessions/transcript/viewport/transcriptScrollableListTypes';
import type { LastNativeRestoreIndexCommand } from '@/components/sessions/transcript/viewport/transcriptScrollableListTypes';
import type { TranscriptPrependOlderLoadSyncOptions } from '@/components/sessions/transcript/viewport/prepend/host/runTranscriptPrependOlderLoad';
import type { TranscriptOlderPageLoadResult } from "@happier-dev/session-core/messages";
import {
    executeTranscriptTargetWindowJump,
    isTranscriptTargetObservedAtAlignment,
    resolveTranscriptJumpTargetRequest,
    resolveTranscriptNavigationJumpPlan,
    resolveTranscriptNavigationPaneJumpRequest,
    resolveTranscriptNavigationTargetInRenderedWindow,
    resolveTranscriptRouteJumpSeqPlan,
    resolveTranscriptTargetWindowLoadTarget,
} from '@/components/sessions/transcript/viewport/window/useTranscriptTargetWindowHostAdapter';
import { queryExactWebTranscriptDataTestId } from '@/components/sessions/transcript/webTranscriptDomTestId';
import type {
    TranscriptExplicitJumpOperationId,
    TranscriptJumpResult,
    TranscriptJumpTarget,
    TranscriptJumpTargetIndexResult,
    TranscriptJumpTargetRole,
} from '@/components/sessions/transcript/viewport/jump/transcriptJumpTargetTypes';
import {
    resolveTranscriptJumpRouteMessageId,
    resolveTranscriptJumpSeqIndex,
    resolveTranscriptJumpTargetIndex,
} from '@/components/sessions/transcript/viewport/jump/resolveTranscriptJumpTargetIndex';
import {
    type TranscriptNavigationEntry,
    type TranscriptNavigationJumpRequest,
} from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';
import {
    transcriptNavigationPaneStore,
} from '@/components/sessions/transcript/navigation/transcriptNavigationPaneStore';
import { transcriptNavigationReturnStore } from '@/components/sessions/transcript/navigation/transcriptNavigationReturnStore';
import {
    deriveTranscriptNavigationRuntimeAnchors,
    resolveTranscriptNavigationAnchorIdForJumpTarget,
    type TranscriptNavigationRuntimeAnchor,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationRuntimeAnchors';
import {
    resolveRetainedTranscriptNavigationLandedAnchor,
    type TranscriptNavigationLandedAnchor,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationLandedAnchor';
import {
    collectTranscriptNavigationMessageIdsForItem,
    transcriptNavigationRoleForMessage,
} from '@/components/sessions/transcript/viewport/lifecycle/transcriptRowClassification';
import {
    getTranscriptNavigationVisibilityStore,
    useTranscriptNavigationVisibilityHasSubscribers,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore';
import {
    getTranscriptLeadingRowStore,
    publishTranscriptLeadingRow,
} from '@/components/sessions/transcript/viewport/visibility/transcriptLeadingRowStore';
import {
    publishTranscriptNavigationVisibility,
    readRendererVisibleSourceIndexRange,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityPublish';
import {
    TRANSCRIPT_WEB_PREPEND_ANCHOR_TEST_ID_PREFIX,
    TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX,
} from '@/components/sessions/transcript/viewport/prepend/webTranscriptPrependAnchor';
import { TRANSCRIPT_VISUAL_UPDATE_FALLBACK_TIMEOUT_MS } from '@/components/sessions/transcript/_constants';
import { waitForVisualUpdateWithTimeout } from '@/components/sessions/transcript/pagination/waitForVisualUpdateWithTimeout';

type MutableRef<T> = { current: T };
type PlatformOS = 'web' | 'ios' | 'android' | 'windows' | 'macos' | 'native';
type ExplicitJumpTakeoverEffects = ReturnType<TranscriptLifecycleHost['planExplicitJumpTakeover']>['explicitJumpTakeoverEffects'];
type ActiveExplicitJumpOperation = Readonly<{
    releaseTakeover(): void;
    signal?: AbortSignal;
    /** False for a Find reveal: the landed match's own fill is the cue, so the row attention ring stays off. */
    landingCue: boolean;
}>;
type PendingJumpLandingNotification = Readonly<{
    operation: ActiveExplicitJumpOperation | null;
    result: Extract<TranscriptJumpResult, { status: 'scrolled' | 'window-rendered' }>;
    serverId: string | null | undefined;
    sessionId: string;
}>;
type PendingTargetRenderWait = Readonly<{
    operation: ActiveExplicitJumpOperation;
    target: TranscriptJumpTarget;
    revealTarget(): void;
    resolve(rendered: boolean): void;
}>;

function settlePendingTargetRenderForOperation(
    pendingRef: MutableRef<PendingTargetRenderWait | null>,
    operation: ActiveExplicitJumpOperation,
): void {
    // The awaited controller can populate this ref from its render-wait callback.
    const pending = pendingRef.current;
    if (pending?.operation !== operation) return;
    pendingRef.current = null;
    pending.resolve(false);
}

type RouteJumpOperation = Readonly<{
    seq: number;
    atOrBefore: boolean;
    sessionId: string;
    routeMessageId: string | null;
}>;
const TRANSCRIPT_SCROLL_JUMP_TO_BOTTOM_REVEAL_VIEWPORT_RATIO = 0.4;

function resolveMessageStorageSessionId(
    messageId: string,
    sessionId: string,
    forkMessageMetadataById: TranscriptForkMessageMetadataById | null | undefined,
): string {
    return forkMessageMetadataById?.[messageId]?.originSessionId ?? sessionId;
}

/**
 * `seq` numbers a position within ONE session. A forked transcript renders a concatenation of
 * segments — read-only ancestor context above this session's own rows — and each segment counts
 * from its own origin, so two rows in the same list can carry the same seq while sitting hours
 * apart, and an ancestor's numbering can run far above or below this one (observed live:
 * ancestor max seq 417_565 against a fork's 15_038).
 *
 * The target window is a seq RANGE over this session's history, so membership of that range is
 * only meaningful for rows this session numbered. Rows carried in from an ancestor are simply
 * not on this axis, and saying so here is what lets every other consumer — window slicing, gap
 * detection, loaded-range checks — treat a fork exactly like an ordinary transcript.
 */
export function isMessageOnSessionSeqAxis(
    messageId: string,
    sessionId: string,
    forkMessageMetadataById: TranscriptForkMessageMetadataById | null | undefined,
): boolean {
    return resolveMessageStorageSessionId(messageId, sessionId, forkMessageMetadataById) === sessionId;
}

export function useTranscriptJumpWindowFacts(params: Readonly<{
    forkMessageMetadataById?: TranscriptForkMessageMetadataById | null;
    getMessageById(messageId: string): Message | null | undefined;
    messagesById: Readonly<Record<string, Message>>;
    sessionId: string;
}>): Readonly<{
    isSeqLoaded(seq: number): boolean;
    isSeqRangeLoaded(fromInclusive: number, toInclusive: number): boolean;
    resolveTargetWindowItemSeq(item: ChatTranscriptListItem): number | null;
    sessionTargetWindowState: ReturnType<typeof sync.getSessionTargetWindowState>;
}> {
    const forkMessageMetadataById = params.forkMessageMetadataById ?? null;
    const sessionId = params.sessionId;
    const resolveTargetWindowItemSeq = React.useCallback((item: ChatTranscriptListItem): number | null => {
        const descriptor = forkMessageMetadataById ? resolveTranscriptViewportAnchorDescriptor(item) : null;
        if (descriptor?.messageId && !isMessageOnSessionSeqAxis(descriptor.messageId, sessionId, forkMessageMetadataById)) {
            return null;
        }
        const directSeq = (item as { seq?: unknown }).seq;
        if (typeof directSeq === 'number' && Number.isFinite(directSeq)) return Math.trunc(directSeq);
        const messageId = (descriptor ?? resolveTranscriptViewportAnchorDescriptor(item))?.messageId;
        if (!messageId) return null;
        const seq = params.getMessageById(messageId)?.seq;
        return typeof seq === 'number' && Number.isFinite(seq) ? Math.trunc(seq) : null;
    }, [forkMessageMetadataById, params.getMessageById, sessionId]);
    const subscribeSessionTargetWindowState = React.useCallback(
        (listener: () => void) => sync.subscribeSessionTargetWindowState(params.sessionId, listener),
        [params.sessionId],
    );
    const readSessionTargetWindowState = React.useCallback(
        () => sync.getSessionTargetWindowState(params.sessionId),
        [params.sessionId],
    );
    const sessionTargetWindowState = React.useSyncExternalStore(
        subscribeSessionTargetWindowState,
        readSessionTargetWindowState,
        readSessionTargetWindowState,
    );
    const loadedTranscriptSeqSet = React.useMemo(() => {
        const seqs = new Set<number>();
        for (const [messageId, message] of Object.entries(params.messagesById)) {
            // An ancestor row's seq is a position in the ancestor's history. Admitting it here
            // would claim this session has loaded a seq it may never own, which is exactly the
            // claim gap detection and range checks act on.
            if (!isMessageOnSessionSeqAxis(messageId, sessionId, forkMessageMetadataById)) continue;
            const seq = (message as { seq?: unknown } | undefined)?.seq;
            if (typeof seq === 'number' && Number.isFinite(seq)) seqs.add(Math.trunc(seq));
        }
        return seqs;
    }, [forkMessageMetadataById, params.messagesById, sessionId]);
    const isSeqLoaded = React.useCallback((seq: number): boolean => {
        if (loadedTranscriptSeqSet.has(seq)) return true;
        return sessionTargetWindowState.isWindowMode
            && typeof sessionTargetWindowState.windowMinSeq === 'number'
            && typeof sessionTargetWindowState.windowMaxSeq === 'number'
            && seq >= sessionTargetWindowState.windowMinSeq
            && seq <= sessionTargetWindowState.windowMaxSeq;
    }, [loadedTranscriptSeqSet, sessionTargetWindowState]);
    const isSeqRangeLoaded = React.useCallback((fromInclusive: number, toInclusive: number): boolean => {
        if (
            !sessionTargetWindowState.isWindowMode ||
            typeof sessionTargetWindowState.windowMinSeq !== 'number' ||
            typeof sessionTargetWindowState.windowMaxSeq !== 'number'
        ) return false;
        const minSeq = Math.min(sessionTargetWindowState.windowMinSeq, sessionTargetWindowState.windowMaxSeq);
        const maxSeq = Math.max(sessionTargetWindowState.windowMinSeq, sessionTargetWindowState.windowMaxSeq);
        return fromInclusive >= minSeq && toInclusive <= maxSeq;
    }, [sessionTargetWindowState]);

    return React.useMemo(() => ({
        isSeqLoaded,
        isSeqRangeLoaded,
        resolveTargetWindowItemSeq,
        sessionTargetWindowState,
    }), [
        isSeqLoaded,
        isSeqRangeLoaded,
        resolveTargetWindowItemSeq,
        sessionTargetWindowState,
    ]);
}

export function useTranscriptJumpTargetWindowActiveBridge(params: Readonly<{
    activeTargetWindowTargetRef: MutableRef<TranscriptJumpTarget | null>;
    targetWindowActive: boolean;
    targetWindowActiveRef: MutableRef<boolean>;
}>): void {
    useCommittedTranscriptRef(
        params.targetWindowActiveRef,
        params.targetWindowActive,
    );
    React.useEffect(() => {
        if (!params.targetWindowActive) {
            params.activeTargetWindowTargetRef.current = null;
        }
    }, [
        params.activeTargetWindowTargetRef,
        params.targetWindowActive,
    ]);
}

export type TranscriptJumpHostDeps = Readonly<{
    activeTargetWindowTargetRef: MutableRef<TranscriptJumpTarget | null>;
    applyExplicitJumpTakeoverApplyEffects(effects: ExplicitJumpTakeoverEffects): void;
    beginExplicitJumpWriteBarrier(): void;
    canonicalWindowedItemsRef: MutableRef<readonly { id: string }[]>;
    committedMessagesCount: number;
    commitBottomFollowModeState(next: TranscriptBottomFollowModeState): void;
    commitExplicitReturnToLiveTailState(reason: 'jump-to-bottom'): void;
    commitScrollPinState(next: TranscriptScrollPinState): void;
    currentSessionIdRef: MutableRef<string>;
    emitViewportChange(state: TranscriptViewportChangeState): boolean;
    endExplicitJumpWriteBarrier(): void;
    executeViewportCommand(command: TranscriptViewportCommand): boolean;
    executeViewportCommandWithAnimation(command: TranscriptViewportCommand, animated: boolean): boolean;
    forkMessageMetadataById?: TranscriptForkMessageMetadataById | null;
    forkedTranscriptEnabled: boolean;
    hasMoreOlderRef: MutableRef<boolean | null>;
    observeOlderLoadResult(result: TranscriptOlderPageLoadResult): void;
    invalidateViewportAnchorCapture(): void;
    isLoaded: boolean;
    /** Existing first-paint owner has uncovered the transcript, not merely mounted its rows. */
    isTranscriptPresented: boolean;
    livePreview?: boolean;
    isPinnedRef: MutableRef<boolean>;
    isJumpSeqLoaded(seq: number): boolean;
    jumpToSeq: number | null | undefined;
    jumpToSeqAtOrBefore?: boolean;
    jumpToMessageId?: string | null;
    lastPinOffsetForIntentRef: MutableRef<number | null>;
    lastRouteJumpProtectionClearingWebMovementAtMsRef: MutableRef<number>;
    lastScrollOffsetForIntentRef: MutableRef<number | null>;
    lastNativeRestoreIndexCommandRef: MutableRef<LastNativeRestoreIndexCommand | null>;
    lifecycleHost: Pick<
        TranscriptLifecycleHost,
        | 'armNativeExplicitJumpConfirmation'
        | 'clearNativeExplicitJumpConfirmation'
        | 'planExplicitJumpTakeover'
    >;
    listContentHeight: number;
    listContentHeightRef: MutableRef<number>;
    listData: readonly ChatTranscriptListItem[];
    listLayoutHeight: number;
    listRef: MutableRef<ScrollableChatListRef | null>;
    itemsRef: MutableRef<readonly ChatTranscriptListItem[]>;
    getTranscriptDisclosureItems?(): readonly ChatTranscriptListItem[];
    revealTranscriptMessage?(messageId: string): void;
    messagesById: Readonly<Record<string, Message>>;
    onJumpLanded?: (result: Extract<TranscriptJumpResult, { status: 'scrolled' | 'window-rendered' }>) => void;
    onRouteJumpSettled(sessionId: string): void;
    onViewportChangeRef: MutableRef<((state: TranscriptViewportChangeState) => void) | undefined>;
    pendingJumpSeqViewportPromotionRef: MutableRef<PendingJumpSeqViewportPromotion | null>;
    pinThresholdPx: number;
    pinThresholdPxRef: MutableRef<number>;
    pinToBottom(): boolean;
    platformOS: PlatformOS;
    promotedJumpSeqViewportProtectionRef: MutableRef<PromotedJumpSeqViewportProtection | null>;
    readCurrentNativeDistanceFromBottom(): number | null;
    resolveJumpToSeqIndexForCommandRef: MutableRef<(
        seq: number | null,
        routeMessageId?: string | null,
        transcriptBlockIndex?: number | null,
        role?: TranscriptJumpTargetRole | null,
    ) => number | null>;
    resolveSeqForMessageId(messageId: string): number | null;
    resolveSyncLoadOlderOptions(): TranscriptPrependOlderLoadSyncOptions | undefined;
    resolveTargetWindowItemSeq(item: { id: string }): number | null | undefined;
    resolveViewportCommand(input: TranscriptViewportControllerInput): TranscriptViewportCommand;
    resolveWebScrollMetrics(): WebTranscriptScrollMetrics | null;
    scrollPin: TranscriptScrollPinState;
    scrollPinRef: MutableRef<TranscriptScrollPinState>;
    sessionId: string;
    stampViewportAnchorForEmit(anchor: SessionViewportAnchorSnapshot | null | undefined): SessionViewportAnchorSnapshot | null | undefined;
    targetWindowHasMoreNewer: boolean;
    /**
     * Whether the session's live tail sits BELOW the rendered window — the target-window
     * adapter's own newer-gap answer (`gaps.newer !== null`), i.e. an unexhausted newer cursor
     * OR loaded rows the window range leaves out. Window PRESENCE is not that fact: a window
     * that has caught up renders the live tail at its bottom edge.
     */
    targetWindowHasNewerBeyondRenderedWindow: boolean;
    transcriptNavigationEntries: readonly TranscriptNavigationEntry[];
    transcriptNavigationRuntimeAnchorsRef: MutableRef<readonly TranscriptNavigationRuntimeAnchor[]>;
    waitForNextVisualUpdate(): Promise<void>;
    waitingPlan?: Omit<WaitingPlanViewport, 'inView'> & Readonly<{ messageId: string | null }> | null;
    wantsPinnedRef: MutableRef<boolean>;
}>;

export type TranscriptJumpHost = Readonly<{
    commitJumpToBottomDistanceForVisibility(distanceFromBottom: number): void;
    flushPendingJumpSeqViewportPromotionForExit(): TranscriptExitSnapshotSelection | null;
    handleTranscriptNavigationPaneEntryPress(entry: TranscriptNavigationEntry): Promise<TranscriptJumpResult> | undefined;
    handleTranscriptNavigationRailJump(
        entry: TranscriptNavigationEntry,
        request: TranscriptNavigationJumpRequest,
    ): Promise<TranscriptJumpResult> | undefined;
    jumpToBottom(): void;
    jumpToBottomAffordance: ReturnType<typeof resolveJumpToBottomAffordanceState>;
    jumpToTranscriptTarget(
        target: TranscriptJumpTarget,
        options?: Readonly<{ align?: TranscriptViewportJumpAlignment; preferTargetWindow?: boolean; signal?: AbortSignal; landingCue?: boolean }>,
    ): Promise<TranscriptJumpResult>;
    preemptExplicitJumpForUserTakeover(): void;
    /**
     * The session's ONE navigation-visibility publication point. `input` carries
     * this frame's user-authority classification, which releases a jump landing's
     * claim on the current anchor. Called without it (layout change, consumer
     * arrival, viewability) the claim is preserved.
     */
    observeTranscriptNavigationVisibilityForSession(
        input?: Readonly<{ genuineUserMovement?: boolean }>,
    ): void;
    observeUncommittedContentHeight(): void;
    onScrollToIndexFailed(info: Readonly<{ index: number; averageItemLength: number }>): void;
    promotePendingJumpSeqViewportSnapshot(params: Readonly<{
        distanceFromBottom: number;
        metrics: WebTranscriptScrollMetrics;
        phase?: 'interim' | 'settled';
        requireRestorableAnchor?: boolean;
        scrollOffsetPx: number;
    }>): boolean;
    shouldSuppressGenericViewportStateForProtectedJumpSeq(): boolean;
}>;

function recordTranscriptNavigationReturnTarget(
    sessionId: string,
    landing: TranscriptNavigationEntry,
    entries: readonly TranscriptNavigationEntry[],
) {
    const currentAnchorId = getTranscriptNavigationVisibilityStore(sessionId).get().currentAnchorId;
    const from = currentAnchorId ? entries.find((candidate) => candidate.id === currentAnchorId) ?? null : null;
    return transcriptNavigationReturnStore.record(sessionId, {
        returnTo: from ? { entryId: from.id, atMs: from.createdAtMs } : null,
        landingEntryId: landing.id,
        newestEntryId: entries[entries.length - 1]?.id ?? null,
    });
}

export function useTranscriptJumpHost(deps: TranscriptJumpHostDeps): TranscriptJumpHost {
    const transcriptSource = useSessionTranscriptSource();
    const livePreview = deps.livePreview === true;
    const {
        activeTargetWindowTargetRef,
        applyExplicitJumpTakeoverApplyEffects,
        beginExplicitJumpWriteBarrier,
        canonicalWindowedItemsRef,
        committedMessagesCount,
        commitBottomFollowModeState,
        commitExplicitReturnToLiveTailState,
        commitScrollPinState,
        currentSessionIdRef,
        emitViewportChange,
        endExplicitJumpWriteBarrier,
        executeViewportCommand,
        executeViewportCommandWithAnimation,
        forkMessageMetadataById,
        forkedTranscriptEnabled,
        hasMoreOlderRef,
        observeOlderLoadResult,
        invalidateViewportAnchorCapture,
        isLoaded,
        isTranscriptPresented,
        isPinnedRef,
        isJumpSeqLoaded,
        jumpToSeq,
        jumpToSeqAtOrBefore,
        jumpToMessageId,
        lastPinOffsetForIntentRef,
        lastNativeRestoreIndexCommandRef,
        lastRouteJumpProtectionClearingWebMovementAtMsRef,
        lastScrollOffsetForIntentRef,
        lifecycleHost,
        listContentHeight,
        listContentHeightRef,
        listData,
        listLayoutHeight,
        listRef,
        itemsRef,
        messagesById,
        onJumpLanded,
        onRouteJumpSettled,
        onViewportChangeRef,
        pendingJumpSeqViewportPromotionRef,
        pinThresholdPx,
        pinThresholdPxRef,
        pinToBottom,
        platformOS,
        promotedJumpSeqViewportProtectionRef,
        readCurrentNativeDistanceFromBottom,
        resolveJumpToSeqIndexForCommandRef,
        resolveSeqForMessageId,
        resolveSyncLoadOlderOptions,
        resolveTargetWindowItemSeq,
        resolveViewportCommand,
        resolveWebScrollMetrics,
        scrollPin,
        scrollPinRef,
        sessionId,
        stampViewportAnchorForEmit,
        targetWindowHasMoreNewer,
        targetWindowHasNewerBeyondRenderedWindow,
        transcriptNavigationEntries,
        transcriptNavigationRuntimeAnchorsRef,
        waitForNextVisualUpdate,
        waitingPlan,
        wantsPinnedRef,
    } = deps;

    const [jumpToBottomGeometry, setJumpToBottomGeometry] = React.useState({
        distanceFromBottom: 0,
        viewportHeightPx: listLayoutHeight,
    });
    const jumpToBottomDistanceFromBottomRef = React.useRef(0);
    const consumedRouteJumpRef = React.useRef<RouteJumpOperation | null>(null);
    const inFlightRouteJumpRef = React.useRef<RouteJumpOperation | null>(null);
    const currentExplicitJumpOperationRef = React.useRef<ActiveExplicitJumpOperation | null>(null);
    const pendingJumpLandingNotificationRef = React.useRef<PendingJumpLandingNotification | null>(null);
    const isTranscriptPresentedRef = React.useRef(isTranscriptPresented);
    useCommittedTranscriptRef(isTranscriptPresentedRef, isTranscriptPresented);
    const transcriptNavigationEntriesRef = React.useRef(transcriptNavigationEntries);
    useCommittedTranscriptRef(transcriptNavigationEntriesRef, transcriptNavigationEntries);
    const newerGapRef = React.useRef(targetWindowHasNewerBeyondRenderedWindow);
    useCommittedTranscriptRef(newerGapRef, targetWindowHasNewerBeyondRenderedWindow);
    const pendingTargetRenderRef = React.useRef<PendingTargetRenderWait | null>(null);
    const revealTranscriptMessageRef = React.useRef(deps.revealTranscriptMessage);
    useCommittedTranscriptRef(revealTranscriptMessageRef, deps.revealTranscriptMessage);
    const getTranscriptDisclosureItemsRef = React.useRef(deps.getTranscriptDisclosureItems);
    useCommittedTranscriptRef(getTranscriptDisclosureItemsRef, deps.getTranscriptDisclosureItems);
    const resolveSeqForMessageIdRef = React.useRef(resolveSeqForMessageId);
    useCommittedTranscriptRef(
        resolveSeqForMessageIdRef,
        resolveSeqForMessageId,
    );
    const transcriptScrollJumpToBottomEnabled = useSetting('transcriptScrollJumpToBottomEnabled');
    const transcriptScrollJumpToBottomMinNewCount = useSetting('transcriptScrollJumpToBottomMinNewCount');
    const transcriptScrollJumpToBottomAnimateScroll = useSetting('transcriptScrollJumpToBottomAnimateScroll');
    const jumpEnabled = transcriptScrollJumpToBottomEnabled !== false;
    const jumpMinNewCount =
        typeof transcriptScrollJumpToBottomMinNewCount === 'number' && Number.isFinite(transcriptScrollJumpToBottomMinNewCount)
            ? Math.max(1, Math.trunc(transcriptScrollJumpToBottomMinNewCount))
            : 1;
    const jumpRevealOffsetThresholdPx = Math.max(pinThresholdPx, Math.trunc(jumpToBottomGeometry.viewportHeightPx * TRANSCRIPT_SCROLL_JUMP_TO_BOTTOM_REVEAL_VIEWPORT_RATIO));
    const jumpAnimateScroll = transcriptScrollJumpToBottomAnimateScroll !== false;

    const readMessageSession = React.useCallback((
        messageId: string,
        sessionMessages: StorageState['sessionMessages'] | undefined,
    ) => {
        const storageSessionId = resolveMessageStorageSessionId(messageId, sessionId, forkMessageMetadataById);
        return sessionMessages?.[storageSessionId];
    }, [forkMessageMetadataById, sessionId]);

    const resolveRouteMessageIdForMessageId = React.useCallback((messageId: string): string | null => {
        const session = readMessageSession(messageId, getStorage().getState()?.sessionMessages);
        const stateMessagesById = (session?.messagesById ?? session?.messagesMap ?? {}) as Readonly<Record<string, Message>>;
        return buildSessionMessageRouteId({
            messageId,
            messagesById: stateMessagesById,
            reducerState: session?.reducerState ?? null,
        });
    }, [readMessageSession]);

    const resolveTranscriptBlockIndexForMessageId = React.useCallback((messageId: string): number | null => {
        const session = readMessageSession(messageId, getStorage().getState()?.sessionMessages);
        const message = session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId] ?? null;
        const index = message?.transcriptBlockIndex;
        return typeof index === 'number' && Number.isFinite(index) ? Math.trunc(index) : null;
    }, [readMessageSession]);

    const resolveRoleForMessageId = React.useCallback((messageId: string): TranscriptJumpTargetRole | null => {
        const session = readMessageSession(messageId, getStorage().getState()?.sessionMessages);
        const message = session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId];
        return message ? transcriptNavigationRoleForMessage(message) : null;
    }, [readMessageSession]);

    const isOnSessionSeqAxis = React.useMemo(() => forkMessageMetadataById
        ? (messageId: string) => isMessageOnSessionSeqAxis(messageId, sessionId, forkMessageMetadataById)
        : undefined, [forkMessageMetadataById, sessionId]);

    const resolveJumpToSeqIndexFromLoadedItems = React.useCallback((
        targetSeq: number | null,
        routeMessageId?: string | null,
        transcriptBlockIndex?: number | null,
        role?: TranscriptJumpTargetRole | null,
    ): number | null => {
        const normalizedSeq = typeof targetSeq === 'number' && Number.isFinite(targetSeq) && targetSeq >= 0 ? Math.trunc(targetSeq) : null;
        const normalizedRouteMessageId = typeof routeMessageId === 'string' && routeMessageId.trim().length > 0
            ? routeMessageId.trim()
            : null;
        if (normalizedRouteMessageId) {
            const result = resolveTranscriptJumpTargetIndex({
                target: {
                    kind: 'route-message-id',
                    routeMessageId: normalizedRouteMessageId,
                    seqHint: normalizedSeq,
                    transcriptBlockIndex,
                    role,
                },
                items: itemsRef.current as readonly Record<string, unknown>[],
                isOnSessionSeqAxis,
                resolveSeqForMessageId: resolveSeqForMessageIdRef.current,
                resolveRouteMessageIdForMessageId,
                resolveTranscriptBlockIndexForMessageId,
                resolveRoleForMessageId,
                hasMoreOlder: hasMoreOlderRef.current !== false,
                hasMoreNewer: targetWindowHasMoreNewer,
            });
            return result.status === 'found' ? result.index : null;
        }
        if (normalizedSeq === null) return null;
        return resolveTranscriptJumpSeqIndex({
            targetSeq: normalizedSeq,
            isOnSessionSeqAxis,
            items: itemsRef.current,
            resolveSeqForMessageId: resolveSeqForMessageIdRef.current,
            hasMoreOlder: hasMoreOlderRef.current !== false,
        });
    }, [
        hasMoreOlderRef,
        isOnSessionSeqAxis,
        itemsRef,
        resolveRoleForMessageId,
        resolveRouteMessageIdForMessageId,
        resolveSeqForMessageIdRef,
        resolveTranscriptBlockIndexForMessageId,
        targetWindowHasMoreNewer,
    ]);
    useCommittedTranscriptRef(
        resolveJumpToSeqIndexForCommandRef,
        resolveJumpToSeqIndexFromLoadedItems,
    );

    const isJumpSeqLoadedRef = React.useRef(isJumpSeqLoaded);
    useCommittedTranscriptRef(isJumpSeqLoadedRef, isJumpSeqLoaded);
    const isCutoffSeqLoaded = React.useCallback((seq: number): boolean =>
        isJumpSeqLoadedRef.current(seq)
        || getStorage().getState().sessionMessages[sessionId]?.latestNonRenderableMessageSeq === seq,
    [sessionId]);

    const resolveJumpTargetIndexFromRenderedWindow = React.useCallback((target: TranscriptJumpTarget): TranscriptJumpTargetIndexResult => {
        return resolveTranscriptJumpTargetIndex({
            target,
            isOnSessionSeqAxis,
            isSeqLoaded: isCutoffSeqLoaded,
            items: canonicalWindowedItemsRef.current as readonly Record<string, unknown>[],
            resolveSeqForMessageId: resolveSeqForMessageIdRef.current,
            resolveRouteMessageIdForMessageId,
            resolveTranscriptBlockIndexForMessageId,
            resolveRoleForMessageId,
            hasMoreOlder: hasMoreOlderRef.current !== false,
            hasMoreNewer: targetWindowHasMoreNewer,
        });
    }, [
        canonicalWindowedItemsRef,
        hasMoreOlderRef,
        isCutoffSeqLoaded,
        isOnSessionSeqAxis,
        resolveRoleForMessageId,
        resolveRouteMessageIdForMessageId,
        resolveSeqForMessageIdRef,
        resolveTranscriptBlockIndexForMessageId,
        targetWindowHasMoreNewer,
    ]);

    const isTranscriptJumpTargetInRenderedWindow = React.useCallback((target: TranscriptJumpTarget): boolean => {
        return resolveJumpTargetIndexFromRenderedWindow(target).status === 'found';
    }, [resolveJumpTargetIndexFromRenderedWindow]);

    // Target-window loading updates the store before React commits its projected rows.
    // Resolve the jump's render handshake from the host's layout effect, after its
    // committed item ref has advanced, rather than guessing how many frames that takes.
    React.useLayoutEffect(() => {
        const pending = pendingTargetRenderRef.current;
        if (!pending) return;
        if (!isTranscriptJumpTargetInRenderedWindow(pending.target)) {
            pending.revealTarget();
            return;
        }
        pendingTargetRenderRef.current = null;
        pending.resolve(true);
    });
    React.useEffect(() => () => {
        const pending = pendingTargetRenderRef.current;
        pendingTargetRenderRef.current = null;
        pending?.resolve(false);
    }, []);

    const transcriptNavigationRenderedSources = React.useMemo(() => {
        const sessionMessages = getStorage().getState()?.sessionMessages;
        return listData.flatMap((item, sourceIndex) => {
            const messageIds = collectTranscriptNavigationMessageIdsForItem(item);
            const messages = messageIds.flatMap((messageId) => {
                const session = readMessageSession(messageId, sessionMessages);
                const stateMessagesById = session?.messagesById ?? session?.messagesMap;
                const message = messagesById[messageId] ?? stateMessagesById?.[messageId] ?? null;
                if (!message) return [];
                return [{
                    messageId,
                    routeMessageId: buildSessionMessageRouteId({
                        messageId,
                        messagesById: { [messageId]: message },
                        reducerState: session?.reducerState ?? null,
                    }),
                    seq: typeof message.seq === 'number' && Number.isFinite(message.seq)
                        ? Math.trunc(message.seq)
                        : null,
                    transcriptBlockIndex:
                        typeof message.transcriptBlockIndex === 'number' && Number.isFinite(message.transcriptBlockIndex)
                            ? Math.trunc(message.transcriptBlockIndex)
                            : null,
                    role: transcriptNavigationRoleForMessage(message),
                }];
            });
            if (messages.length === 0) return [];
            return [{
                sourceIndex,
                messageIds,
                messages,
            }];
        });
    }, [listData, messagesById, readMessageSession]);

    const commitJumpToBottomDistanceForVisibility = React.useCallback((distanceFromBottom: number, viewportHeightPx = listLayoutHeight) => {
        jumpToBottomDistanceFromBottomRef.current = distanceFromBottom;
        setJumpToBottomGeometry((previous) => {
            const viewportHeight = viewportHeightPx || previous.viewportHeightPx;
            const distance = resolveNextJumpToBottomDistanceVisibilityState({
                previousCommittedDistance: previous.distanceFromBottom,
                nextDistance: distanceFromBottom,
                revealThresholdPx: Math.max(pinThresholdPx, Math.trunc(viewportHeight * TRANSCRIPT_SCROLL_JUMP_TO_BOTTOM_REVEAL_VIEWPORT_RATIO)),
                viewportHeightPx: viewportHeight,
            });
            return distance === previous.distanceFromBottom && viewportHeight === previous.viewportHeightPx
                ? previous
                : { distanceFromBottom: distance, viewportHeightPx: viewportHeight };
        });
    }, [listLayoutHeight, pinThresholdPx]);

    const promotePendingJumpSeqViewportSnapshot = React.useCallback((params: Readonly<{
        distanceFromBottom: number;
        metrics: WebTranscriptScrollMetrics;
        phase?: 'interim' | 'settled';
        requireRestorableAnchor?: boolean;
        scrollOffsetPx: number;
    }>): boolean => {
        const pending = pendingJumpSeqViewportPromotionRef.current;
        if (!pending) return false;
        const promotion = resolveJumpSeqViewportPromotion({
            currentSessionId: sessionId,
            distanceFromBottom: params.distanceFromBottom,
            metrics: params.metrics,
            pendingSeq: pending.seq,
            pendingSessionId: pending.sessionId,
            pinThresholdPx: pinThresholdPxRef.current,
            hasNewerBeyondRenderedWindow: newerGapRef.current,
            requireRestorableAnchor: params.requireRestorableAnchor,
            resolveAnchorSeq: (anchor) => normalizeDurableViewportSeq(anchor?.seq),
            scrollOffsetPx: params.scrollOffsetPx,
            stampAnchor: (anchor) => stampViewportAnchorForEmit(anchor) ?? null,
        });
        if (promotion.status === 'wrong-session') {
            pendingJumpSeqViewportPromotionRef.current = null;
            return false;
        }
        if (promotion.status === 'wrong-space-anchor') {
            return false;
        }
        const { state: viewportState } = promotion;
        if (promotion.status === 'needs-restorable-anchor' || params.phase === 'interim') {
            const distanceFromBottom = viewportState.offsetY;
            const interimIsPinned = params.phase === 'interim' && viewportState.isPinned;
            wantsPinnedRef.current = interimIsPinned;
            isPinnedRef.current = interimIsPinned;
            lastPinOffsetForIntentRef.current = distanceFromBottom;
            lastScrollOffsetForIntentRef.current = promotion.scrollOffsetPx;
            commitBottomFollowModeState({ dragSession: null, mode: interimIsPinned ? 'following' : 'released' });
            commitJumpToBottomDistanceForVisibility(distanceFromBottom);
            commitScrollPinState({ ...scrollPinRef.current, isPinned: interimIsPinned });
            return false;
        }
        pendingJumpSeqViewportPromotionRef.current = null;
        const distanceFromBottom = viewportState.offsetY;
        const isPinned = viewportState.isPinned;
        invalidateViewportAnchorCapture();
        promotedJumpSeqViewportProtectionRef.current = isPinned
            ? null
            : {
                promotedAtMs: Date.now(),
                seq: pending.seq,
                sessionId,
        };
        wantsPinnedRef.current = isPinned;
        isPinnedRef.current = isPinned;
        lastPinOffsetForIntentRef.current = distanceFromBottom;
        lastScrollOffsetForIntentRef.current = promotion.scrollOffsetPx;
        commitBottomFollowModeState({ dragSession: null, mode: isPinned ? 'following' : 'released' });
        commitJumpToBottomDistanceForVisibility(distanceFromBottom);
        commitScrollPinState({
            ...scrollPinRef.current,
            isPinned,
            newActivityCount: isPinned ? 0 : scrollPinRef.current.newActivityCount,
        });
        pending.emitViewportChange?.(viewportState);
        return true;
    }, [
        commitBottomFollowModeState,
        commitJumpToBottomDistanceForVisibility,
        commitScrollPinState,
        invalidateViewportAnchorCapture,
        isPinnedRef,
        lastPinOffsetForIntentRef,
        lastScrollOffsetForIntentRef,
        pendingJumpSeqViewportPromotionRef,
        pinThresholdPxRef,
        promotedJumpSeqViewportProtectionRef,
        scrollPinRef,
        sessionId,
        stampViewportAnchorForEmit,
        wantsPinnedRef,
    ]);

    const flushPendingJumpSeqViewportPromotionForExit = React.useCallback((): TranscriptExitSnapshotSelection | null => {
        const pending = pendingJumpSeqViewportPromotionRef.current;
        if (!pending) return null;
        if (platformOS !== 'web') return null;
        const metrics = resolveWebScrollMetrics();
        if (!metrics) return null;
        const promotion = resolveJumpSeqViewportPromotion({
            currentSessionId: currentSessionIdRef.current,
            distanceFromBottom: getWebTranscriptDistanceFromBottom(metrics),
            metrics,
            pendingSessionId: pending.sessionId,
            pendingSeq: pending.seq,
            pinThresholdPx: pinThresholdPxRef.current,
            hasNewerBeyondRenderedWindow: newerGapRef.current,
            requireRestorableAnchor: true,
            resolveAnchorSeq: (anchor) => normalizeDurableViewportSeq(anchor?.seq),
            scrollOffsetPx: metrics.scrollTop,
            stampAnchor: (anchor) => stampViewportAnchorForEmit(anchor) ?? null,
        });
        if (promotion.status !== 'promote') return null;
        const { state: viewportState } = promotion;
        pendingJumpSeqViewportPromotionRef.current = null;
        invalidateViewportAnchorCapture();
        promotedJumpSeqViewportProtectionRef.current = viewportState.isPinned
            ? null
            : {
                promotedAtMs: Date.now(),
                seq: pending.seq,
                sessionId: pending.sessionId,
            };
        const emit = pending.emitViewportChange;
        queueMicrotask(() => {
            emit?.(viewportState);
        });
        if (viewportState.isPinned) {
            return {
                source: 'jump-promotion',
                viewport: {
                    anchor: null,
                    capturedAtMs: Date.now(),
                    isPinned: true,
                    offsetY: 0,
                    shouldRestoreViewport: false,
                },
            };
        }
        if (!viewportState.anchor) return null;
        return {
            source: 'jump-promotion',
            viewport: {
                anchor: viewportState.anchor,
                capturedAtMs: viewportState.anchor.capturedAtMs,
                isPinned: false,
                offsetY: viewportState.offsetY,
                shouldRestoreViewport: true,
            },
        };
    }, [
        currentSessionIdRef,
        invalidateViewportAnchorCapture,
        pendingJumpSeqViewportPromotionRef,
        pinThresholdPxRef,
        platformOS,
        promotedJumpSeqViewportProtectionRef,
        resolveWebScrollMetrics,
        stampViewportAnchorForEmit,
    ]);

    const shouldSuppressGenericViewportStateForProtectedJumpSeq = React.useCallback((): boolean => {
        if (platformOS !== 'web') return false;
        const protection = promotedJumpSeqViewportProtectionRef.current;
        const routeJumpSeq = typeof jumpToSeq === 'number' && Number.isFinite(jumpToSeq)
            ? Math.trunc(jumpToSeq)
            : null;
        if (
            routeJumpSeq != null &&
            pendingJumpSeqViewportPromotionRef.current === null &&
            lastRouteJumpProtectionClearingWebMovementAtMsRef.current === Number.NEGATIVE_INFINITY
        ) {
            return true;
        }
        if (!protection) return false;
        if (protection.sessionId !== sessionId) {
            promotedJumpSeqViewportProtectionRef.current = null;
            return false;
        }
        if (
            routeJumpSeq != null &&
            routeJumpSeq !== protection.seq
        ) {
            promotedJumpSeqViewportProtectionRef.current = null;
            return false;
        }
        if (lastRouteJumpProtectionClearingWebMovementAtMsRef.current > protection.promotedAtMs) {
            promotedJumpSeqViewportProtectionRef.current = null;
            return false;
        }
        return true;
    }, [
        jumpToSeq,
        lastRouteJumpProtectionClearingWebMovementAtMsRef,
        pendingJumpSeqViewportPromotionRef,
        platformOS,
        promotedJumpSeqViewportProtectionRef,
        sessionId,
    ]);

    // An existing streamed row can grow without a new activity id or scroll
    // event. Web's scroll node also owns the viewport when host onLayout is 0.
    const refreshJumpToBottomVisibility = React.useCallback(() => {
        const metrics = platformOS === 'web' ? resolveWebScrollMetrics() : null;
        commitJumpToBottomDistanceForVisibility(
            metrics ? getWebTranscriptDistanceFromBottom(metrics) : jumpToBottomDistanceFromBottomRef.current,
            metrics?.clientHeight ?? listLayoutHeight,
        );
    }, [commitJumpToBottomDistanceForVisibility, listLayoutHeight, platformOS, resolveWebScrollMetrics]);
    React.useEffect(() => {
        refreshJumpToBottomVisibility();
    }, [listContentHeight, refreshJumpToBottomVisibility]);

    const waitingPlanMessageId = waitingPlan?.messageId ?? null;
    const waitingPlanSourceIndex = React.useMemo(() =>
        platformOS !== 'web' && waitingPlanMessageId !== null
            ? listData.findIndex(row => (
                row.kind === 'message' || row.kind === 'tool-group-tool' || row.kind === 'tool-calls-group' || row.kind === 'turn'
            ) && collectTranscriptNavigationMessageIdsForItem(row).includes(waitingPlanMessageId))
            : -1,
    [listData, platformOS, waitingPlanMessageId]);
    type WaitingPlanObservation = Readonly<{ plan: NonNullable<typeof waitingPlan>; inView: boolean }>;
    const [waitingPlanObservation, setWaitingPlanObservation] = React.useState<WaitingPlanObservation | null>(null);
    const lastWaitingPlanObservation = React.useRef<WaitingPlanObservation | null>(null);
    const planInView = waitingPlanObservation && waitingPlanObservation.plan === waitingPlan
        ? waitingPlanObservation.inView : null;
    React.useLayoutEffect(() => {
        if (!waitingPlan || planInView === null) return;
        return registerWaitingPlanViewport({ occurrence: waitingPlan.occurrence, source: waitingPlan.source, inView: planInView });
    }, [planInView, waitingPlan]);

    const jumpToBottomAffordance = resolveJumpToBottomAffordanceState({
        distanceFromBottom: jumpToBottomGeometry.distanceFromBottom,
        enabled: !livePreview && jumpEnabled && !(platformOS === 'web' && planInView === true),
        hasMoreNewerBeyondRenderedWindow: targetWindowHasNewerBeyondRenderedWindow,
        isPinned: scrollPin.isPinned,
        minNewActivityCount: jumpMinNewCount,
        newActivityCount: scrollPin.newActivityCount,
        revealThresholdPx: jumpRevealOffsetThresholdPx,
        viewportHeightPx: jumpToBottomGeometry.viewportHeightPx,
    });

    const transcriptNavigationRuntimeAnchors = React.useMemo(
        () => deriveTranscriptNavigationRuntimeAnchors({
            entries: transcriptNavigationEntries,
            renderedSources: transcriptNavigationRenderedSources,
        }),
        [transcriptNavigationEntries, transcriptNavigationRenderedSources],
    );
    useCommittedTranscriptRef(
        transcriptNavigationRuntimeAnchorsRef,
        transcriptNavigationRuntimeAnchors,
    );

    // Consumer PRESENCE only — never the anchor itself. Presence changes at
    // mount/unmount rate and gates publication below.
    const hasTranscriptNavigationVisibilityConsumers = useTranscriptNavigationVisibilityHasSubscribers(sessionId);

    const listDataRef = React.useRef(listData);
    useCommittedTranscriptRef(listDataRef, listData);

    // Jump-landing intent, held only until the reader takes the viewport back.
    // A ref, not a store: the single publication point below is still the only
    // thing that writes navigation visibility, and the host must not re-render
    // when this changes.
    const landedNavigationAnchorRef = React.useRef<TranscriptNavigationLandedAnchor | null>(null);

    /**
     * Navigation shares the renderer's visible range. The web plan can share
     * an item with other tools, so read that tool's bounds here while it waits.
     */
    const observeTranscriptNavigationVisibilityForSession = React.useCallback((
        input?: Readonly<{ genuineUserMovement?: boolean }>,
    ) => {
        if (livePreview) return;
        const anchors = transcriptNavigationRuntimeAnchorsRef.current;
        // Retention is resolved HERE, immediately before the write, so the frame
        // that carries the reader's own movement already publishes containment.
        const landedNavigationAnchor = resolveRetainedTranscriptNavigationLandedAnchor({
            anchors,
            genuineUserMovement: input?.genuineUserMovement === true,
            landed: landedNavigationAnchorRef.current,
            sessionId,
        });
        landedNavigationAnchorRef.current = landedNavigationAnchor;
        let visibleRange: ReturnType<typeof readRendererVisibleSourceIndexRange> | undefined;
        const readVisibleSourceRange = () => {
            if (visibleRange === undefined) visibleRange = readRendererVisibleSourceIndexRange(listRef.current);
            return visibleRange;
        };
        if (waitingPlan) {
            let inView: boolean | undefined;
            if (platformOS === 'web') {
                const metrics = resolveWebScrollMetrics();
                if (metrics && metrics.clientHeight > 0) {
                    const element = waitingPlan.messageId == null ? null : queryExactWebTranscriptDataTestId(
                        metrics.element, `${TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX}${waitingPlan.messageId}`,
                    ).element ?? queryExactWebTranscriptDataTestId(metrics.element, `transcript-message-${waitingPlan.messageId}`).element;
                    if (!element) inView = false;
                    else {
                        const viewport = metrics.element.getBoundingClientRect();
                        const plan = element.getBoundingClientRect();
                        inView = plan.top < viewport.bottom && plan.bottom > viewport.top;
                    }
                }
            } else {
                const range = readVisibleSourceRange();
                if (range) inView = waitingPlanSourceIndex >= Math.min(range.startIndex, range.endIndex)
                    && waitingPlanSourceIndex <= Math.max(range.startIndex, range.endIndex);
            }
            const previous = lastWaitingPlanObservation.current;
            if (inView !== undefined && (previous?.plan !== waitingPlan || previous.inView !== inView)) {
                const observation = { plan: waitingPlan, inView };
                lastWaitingPlanObservation.current = observation;
                setWaitingPlanObservation(observation);
            }
        }
        publishTranscriptNavigationVisibility({
            anchors,
            itemCount: listDataRef.current.length,
            landedAnchorId: landedNavigationAnchor?.anchorId ?? null,
            // "Am I measured yet" is the RENDERER's fact, and its reader already
            // answers null while it cannot place a window. Gating on the host's
            // own layout height as well is wrong: on web that state stays 0 for
            // this shell, so a renderer reporting a perfectly good window would
            // be discarded as `unmeasured-viewport` and the rail never lights up.
            readVisibleSourceRange,
            store: getTranscriptNavigationVisibilityStore(sessionId),
        });
        // The same frame's leading row, for the pinned plan-step title.
        publishTranscriptLeadingRow({
            readVisibleSourceRange,
            store: getTranscriptLeadingRowStore(sessionId),
        });
    }, [
        listRef,
        platformOS,
        resolveWebScrollMetrics,
        sessionId,
        livePreview,
        transcriptNavigationRuntimeAnchorsRef,
        waitingPlan,
        waitingPlanSourceIndex,
    ]);

    // Re-derive without a scroll: a consumer ARRIVING (rail mounted, pane opened)
    // is itself a trigger — publication is subscriber-gated, so without this the
    // store stays empty until the reader scrolls. Anchor/entry changes (pin
    // toggle, prepend, a new turn) and layout/content-size changes all move the
    // visible range too.
    React.useEffect(() => {
        observeTranscriptNavigationVisibilityForSession();
    }, [
        hasTranscriptNavigationVisibilityConsumers,
        listContentHeight,
        listLayoutHeight,
        observeTranscriptNavigationVisibilityForSession,
        transcriptNavigationRuntimeAnchors,
    ]);

    /**
     * The landing seam that already drives the jump highlight also records where
     * the reader was put, and publishes it. A target-window landing produces no
     * scroll frame of its own, so without publishing here the rail keeps showing
     * the pre-jump anchor indefinitely.
     */
    const handleJumpLanded = React.useCallback((
        result: Extract<TranscriptJumpResult, { status: 'scrolled' | 'window-rendered' }>,
    ) => {
        const anchorId = resolveTranscriptNavigationAnchorIdForJumpTarget({
            anchors: transcriptNavigationRuntimeAnchorsRef.current,
            target: result.target,
        });
        landedNavigationAnchorRef.current = anchorId ? { anchorId, sessionId } : null;
        observeTranscriptNavigationVisibilityForSession();
        // Scroll/route settlement must release its own entry gate immediately.
        // The landing feedback waits for that gate's real presentation release,
        // otherwise its highlight can expire beneath the first-paint cover.
        const operation = currentExplicitJumpOperationRef.current;
        if (operation?.landingCue === false) return;
        if (isTranscriptPresentedRef.current) {
            onJumpLanded?.(result);
        } else {
            pendingJumpLandingNotificationRef.current = {
                operation,
                result,
                serverId: transcriptSource.serverId,
                sessionId,
            };
        }
    }, [
        observeTranscriptNavigationVisibilityForSession,
        onJumpLanded,
        sessionId,
        transcriptNavigationRuntimeAnchorsRef,
        transcriptSource.serverId,
    ]);

    const resolveWebTranscriptTargetObservation = React.useCallback((
        target: TranscriptJumpTarget,
    ): Readonly<{ item: Element; metrics: WebTranscriptScrollMetrics }> | null => {
        const targetIndex = resolveJumpTargetIndexFromRenderedWindow(target);
        if (targetIndex.status !== 'found') return null;
        const targetItem = canonicalWindowedItemsRef.current[targetIndex.index];
        if (!targetItem) return null;
        const metrics = resolveWebScrollMetrics();
        if (!metrics) return null;
        const testId = `${TRANSCRIPT_WEB_PREPEND_ANCHOR_TEST_ID_PREFIX}${targetItem.id}`;
        const lookup = queryExactWebTranscriptDataTestId(metrics.element, testId);
        return lookup.element ? { item: lookup.element, metrics } : null;
    }, [
        canonicalWindowedItemsRef,
        resolveJumpTargetIndexFromRenderedWindow,
        resolveWebScrollMetrics,
    ]);

    const isWebTranscriptTargetMounted = React.useCallback((target: TranscriptJumpTarget): boolean => (
        resolveWebTranscriptTargetObservation(target) !== null
    ), [resolveWebTranscriptTargetObservation]);

    const isWebTranscriptTargetAligned = React.useCallback((
        target: TranscriptJumpTarget,
        align: TranscriptViewportJumpAlignment | undefined,
    ): boolean => {
        const observation = resolveWebTranscriptTargetObservation(target);
        return observation !== null && isTranscriptTargetObservedAtAlignment({
            align,
            item: observation.item,
            metrics: observation.metrics,
        });
    }, [resolveWebTranscriptTargetObservation]);

    const jumpToBottom = React.useCallback(() => {
        pendingJumpLandingNotificationRef.current = null;
        landedNavigationAnchorRef.current = null;
        const plan = lifecycleHost.planExplicitJumpTakeover({
            reason: 'jump-to-bottom',
            sessionId,
        });
        commitBottomFollowModeState(plan.state.bottomFollowState);
        applyExplicitJumpTakeoverApplyEffects(plan.explicitJumpTakeoverEffects);
        const command = resolveViewportCommand({
            type: 'jump-to-bottom',
            sessionId,
        });
        if (!executeViewportCommandWithAnimation(command, jumpAnimateScroll)) {
            pinToBottom();
        }
        commitExplicitReturnToLiveTailState('jump-to-bottom');
        invalidateViewportAnchorCapture();
    }, [
        applyExplicitJumpTakeoverApplyEffects,
        commitBottomFollowModeState,
        commitExplicitReturnToLiveTailState,
        executeViewportCommandWithAnimation,
        invalidateViewportAnchorCapture,
        jumpAnimateScroll,
        lifecycleHost,
        pinToBottom,
        resolveViewportCommand,
        sessionId,
    ]);

    const jumpToTranscriptTarget = React.useCallback(async (
        target: TranscriptJumpTarget,
        options?: Readonly<{ align?: TranscriptViewportJumpAlignment; preferTargetWindow?: boolean; signal?: AbortSignal; landingCue?: boolean }>,
    ): Promise<TranscriptJumpResult> => {
        if (options?.signal?.aborted) return { status: 'aborted' };
        const targetRequest = resolveTranscriptJumpTargetRequest(target);
        if (!targetRequest) return { status: 'not-found', reason: 'invalid-target' };
        const { normalizedTargetSeq, routeMessageId, transcriptBlockIndex, role } = targetRequest;
        const itemId = target.kind === 'seq' ? target.itemId : undefined;
        if (!sessionId) return { status: 'not-found', reason: 'unavailable' };
        // Both viewport drivers center ordinary jumps; alignment observation must use the same default.
        const align: TranscriptViewportJumpAlignment = options?.align ?? { kind: 'center' };
        const operationId: TranscriptExplicitJumpOperationId = Symbol('transcript-explicit-jump');
        let takeoverReleased = false;
        let rendererTakeoverRelease: (() => void) | undefined;
        let writeBarrierStarted = false;
        const releaseTakeover = (): void => {
            if (takeoverReleased) return;
            takeoverReleased = true;
            if (writeBarrierStarted) endExplicitJumpWriteBarrier();
            rendererTakeoverRelease?.();
        };
        const operation: ActiveExplicitJumpOperation = { releaseTakeover, signal: options?.signal, landingCue: options?.landingCue !== false };
        pendingJumpLandingNotificationRef.current = null;
        const previousRenderWait = pendingTargetRenderRef.current;
        pendingTargetRenderRef.current = null;
        previousRenderWait?.resolve(false);
        currentExplicitJumpOperationRef.current = operation;
        const isCurrentOperation = (): boolean => (
            currentExplicitJumpOperationRef.current === operation &&
            currentSessionIdRef.current === sessionId && options?.signal?.aborted !== true
        );
        const abort = () => {
            settlePendingTargetRenderForOperation(pendingTargetRenderRef, operation);
            releaseTakeover();
            if (currentExplicitJumpOperationRef.current === operation) {
                currentExplicitJumpOperationRef.current = null;
                pendingJumpSeqViewportPromotionRef.current = null;
            }
        };
        options?.signal?.addEventListener('abort', abort, { once: true });
        const takeoverPlan = lifecycleHost.planExplicitJumpTakeover({
            reason: 'jump-to-seq',
            sessionId,
        });
        commitBottomFollowModeState(takeoverPlan.state.bottomFollowState);
        applyExplicitJumpTakeoverApplyEffects(takeoverPlan.explicitJumpTakeoverEffects);
        const acquiredRenderer = listRef.current;
        rendererTakeoverRelease = acquiredRenderer?.beginExplicitJumpTakeover?.(operationId);
        beginExplicitJumpWriteBarrier();
        writeBarrierStarted = true;
        const resolvePreciseRowTarget = (): (Extract<TranscriptJumpTarget, { kind: 'seq' }> & { itemId: string }) | null => {
            const match = resolveJumpTargetIndexFromRenderedWindow(target);
            if (match.status !== 'found' || match.seq === null) return null;
            const row = canonicalWindowedItemsRef.current[match.index];
            return row ? { kind: 'seq', itemId: row.id, seq: match.seq } : null;
        };
        const atOrBefore = target.kind === 'seq' && target.atOrBefore === true;
        const requiresResolvedRow = atOrBefore || (target.kind === 'seq' && target.exact === true);
        const scrollToTarget = (): boolean => {
            if (!isCurrentOperation()) return false;
            const preciseRow = requiresResolvedRow ? resolvePreciseRowTarget() : null;
            if (requiresResolvedRow && preciseRow === null) return false;
            const command = resolveViewportCommand({
                type: 'jump-to-seq',
                sessionId,
                seq: preciseRow?.seq ?? normalizedTargetSeq,
                itemId: preciseRow?.itemId ?? itemId,
                routeMessageId,
                transcriptBlockIndex,
                role,
                align,
            });
            const applied = executeViewportCommandWithAnimation(command, true);
            if (!isCurrentOperation()) return false;
            if (applied && platformOS === 'web' && normalizedTargetSeq !== null) {
                pendingJumpSeqViewportPromotionRef.current = {
                    emitViewportChange: onViewportChangeRef.current,
                    seq: normalizedTargetSeq,
                    sessionId,
                };
                const metrics = resolveWebScrollMetrics();
                if (metrics) {
                    promotePendingJumpSeqViewportSnapshot({
                        distanceFromBottom: getWebTranscriptDistanceFromBottom(metrics),
                        metrics,
                        phase: 'interim',
                        requireRestorableAnchor: true,
                        scrollOffsetPx: metrics.scrollTop,
                    });
                }
            }
            return applied;
        };
        const isTargetOwnedByRenderer = (): boolean => {
            const targetIndex = resolveJumpTargetIndexFromRenderedWindow(target);
            if (targetIndex.status !== 'found') return false;
            const targetItem = canonicalWindowedItemsRef.current[targetIndex.index];
            if (!targetItem) return false;
            return listRef.current?.hasLiveWebHold?.({
                kind: 'item',
                itemId: targetItem.id,
            }) === true;
        };
        let revealedTarget = false;
        const revealTarget = (): void => {
            if (revealedTarget || target.kind !== 'route-message-id') return;
            const reveal = revealTranscriptMessageRef.current;
            const items = getTranscriptDisclosureItemsRef.current?.();
            if (!reveal || !items?.length) return;
            const messageId = resolveTranscriptJumpRouteMessageId(target, {
                items,
                resolveSeqForMessageId: resolveSeqForMessageIdRef.current,
                resolveRouteMessageIdForMessageId,
                resolveTranscriptBlockIndexForMessageId,
                resolveRoleForMessageId,
            });
            if (messageId === null) return;
            revealedTarget = true;
            reveal(messageId);
        };
        try {
            // Native History locators have no session seq. Resolve them through the
            // source's older frontier before asking the seq/window strategy to land.
            if (routeMessageId !== null && normalizedTargetSeq === null) {
                while (!isTranscriptJumpTargetInRenderedWindow(target)) {
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    const loadOlder = transcriptSource.history.loadOlder;
                    if (hasMoreOlderRef.current === false || loadOlder === null) {
                        return { status: 'not-found', reason: 'exhausted' };
                    }
                    const page = await loadOlder(resolveSyncLoadOlderOptions() ?? undefined);
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    observeOlderLoadResult(page);
                    await waitForNextVisualUpdate();
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    if (isTranscriptJumpTargetInRenderedWindow(target)) break;
                    if (!page.hasMore || page.status === 'no_more') {
                        return { status: 'not-found', reason: 'exhausted' };
                    }
                    if (page.status !== 'loaded') return { status: 'not-found', reason: 'unavailable' };
                }
            }
            const result = await executeTranscriptTargetWindowJump({
                align,
                // A forked transcript is not a lesser transcript: its own segment is an
                // ordinary session numbered in an ordinary seq range, and the window loader
                // is session-and-seq scoped, so it can serve one exactly as it serves any
                // other. What a fork does change is that the RENDERED item list concatenates
                // segments from several sessions — so the window's seq axis is defined by
                // `resolveTargetWindowItemSeq`, which places only this session's rows on it.
                canRenderTargetWindow: itemId === undefined && options?.preferTargetWindow === true && normalizedTargetSeq !== null,
                forceTargetWindow: itemId === undefined && options?.preferTargetWindow === true && normalizedTargetSeq !== null,
                isCurrentOperation,
                isTargetAligned: platformOS === 'web'
                    ? () => isWebTranscriptTargetAligned(target, align)
                    : undefined,
                isTargetInRenderedWindow: () => isTranscriptJumpTargetInRenderedWindow(target),
                isTargetMounted: () => platformOS === 'web'
                    ? isWebTranscriptTargetMounted(target)
                    : true,
                isTargetOwnedByRenderer: platformOS === 'web'
                    ? isTargetOwnedByRenderer
                    : undefined,
                loadTargetWindow: async ({ target: windowTarget, direction }) => {
                    if (normalizedTargetSeq === null) return null;
                    const loadTarget = resolveTranscriptTargetWindowLoadTarget(windowTarget, normalizedTargetSeq);
                    const result = await transcriptSource.history.loadTargetWindow?.(loadTarget, {
                        direction: direction ?? 'initial',
                    });
                    if (!isCurrentOperation()) return { status: 'stale' as const };
                    if (result?.status === 'stale') return { status: 'stale' as const };
                    if (result?.status === 'loaded' && result.targetPresent) {
                        activeTargetWindowTargetRef.current = windowTarget;
                        return {
                            windowId: result.windowId,
                            targetSeq: result.targetSeq,
                            newerCursor: result.newerCursor,
                            hasMoreNewer: result.hasMoreNewer,
                        };
                    }
                    return null;
                },
                onJumpLanded: (landing) => {
                    const cutoffRow = atOrBefore ? resolvePreciseRowTarget() : null;
                    handleJumpLanded(cutoffRow ? { ...landing, target: cutoffRow } : landing);
                },
                pageTowardTarget: async () => {
                    const syncLoadOlderOptions = resolveSyncLoadOlderOptions();
                    const loadOlder = transcriptSource.history.loadOlder;
                    if (loadOlder === null) return { status: 'not-found', reason: 'exhausted' };
                    const loadOlderResult = await loadOlder(syncLoadOlderOptions ?? undefined);
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    observeOlderLoadResult(loadOlderResult);
                    if (loadOlderResult.status === 'no_more') {
                        return { status: 'not-found', reason: 'exhausted' };
                    }
                    await Promise.resolve();
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    await Promise.resolve();
                    if (!isCurrentOperation()) return { status: 'aborted' };
                    return scrollToTarget()
                        ? { status: 'scrolled', target }
                        : { status: 'not-found', reason: 'unavailable' };
                },
                platformOS,
                readScrollTop: () => resolveWebScrollMetrics()?.scrollTop ?? null,
                resolveTargetIndex: () => resolveJumpTargetIndexFromRenderedWindow(target),
                scrollToTarget,
                target,
                targetSeq: normalizedTargetSeq,
                waitForTargetRender: () => {
                    if (!isCurrentOperation()) return Promise.resolve(false);
                    if (isTranscriptJumpTargetInRenderedWindow(target)) return Promise.resolve(true);
                    return new Promise<boolean>((resolve) => {
                        pendingTargetRenderRef.current = { operation, target, revealTarget, resolve };
                        revealTarget();
                    });
                },
                hasGenuineUserMovementSince: (sinceMs) =>
                    lastRouteJumpProtectionClearingWebMovementAtMsRef.current > sinceMs,
                waitForNextLandingFrame: async () => {
                    await waitForVisualUpdateWithTimeout({
                        waitForNextVisualUpdate,
                        timeoutMs: TRANSCRIPT_VISUAL_UPDATE_FALLBACK_TIMEOUT_MS,
                    });
                },
            });
            if (!isCurrentOperation()) return { status: 'aborted' };
            if (
                platformOS === 'web' &&
                (result.status === 'scrolled' || result.status === 'window-rendered') &&
                pendingJumpSeqViewportPromotionRef.current !== null
            ) {
                const settledMetrics = resolveWebScrollMetrics();
                if (settledMetrics) {
                    promotePendingJumpSeqViewportSnapshot({
                        distanceFromBottom: getWebTranscriptDistanceFromBottom(settledMetrics),
                        metrics: settledMetrics,
                        requireRestorableAnchor: true,
                        scrollOffsetPx: settledMetrics.scrollTop,
                    });
                }
            }
            if (
                platformOS !== 'web' &&
                (result.status === 'scrolled' || result.status === 'window-rendered')
            ) {
                const distanceFromBottom = readCurrentNativeDistanceFromBottom();
                if (
                    distanceFromBottom !== null &&
                    Number.isFinite(distanceFromBottom) &&
                    distanceFromBottom > pinThresholdPxRef.current
                ) {
                    const measuredDistanceFromBottom = Math.max(0, distanceFromBottom);
                    invalidateViewportAnchorCapture();
                    wantsPinnedRef.current = false;
                    isPinnedRef.current = false;
                    lastPinOffsetForIntentRef.current = measuredDistanceFromBottom;
                    commitBottomFollowModeState({ dragSession: null, mode: 'released' });
                    commitJumpToBottomDistanceForVisibility(measuredDistanceFromBottom);
                    commitScrollPinState({
                        ...scrollPinRef.current,
                        isPinned: false,
                    });
                    emitViewportChange({
                        isPinned: false,
                        offsetY: measuredDistanceFromBottom,
                        shouldRestoreViewport: true,
                    });
                }
            }
            return result;
        } finally {
            options?.signal?.removeEventListener('abort', abort);
            settlePendingTargetRenderForOperation(pendingTargetRenderRef, operation);
            releaseTakeover();
            if (currentExplicitJumpOperationRef.current === operation) {
                currentExplicitJumpOperationRef.current = null;
            }
        }
    }, [
        activeTargetWindowTargetRef,
        beginExplicitJumpWriteBarrier,
        canonicalWindowedItemsRef,
        commitJumpToBottomDistanceForVisibility,
        commitScrollPinState,
        emitViewportChange,
        endExplicitJumpWriteBarrier,
        executeViewportCommandWithAnimation,
        forkedTranscriptEnabled,
        hasMoreOlderRef,
        invalidateViewportAnchorCapture,
        isPinnedRef,
        isTranscriptJumpTargetInRenderedWindow,
        isWebTranscriptTargetAligned,
        isWebTranscriptTargetMounted,
        lastPinOffsetForIntentRef,
        lastRouteJumpProtectionClearingWebMovementAtMsRef,
        handleJumpLanded,
        observeOlderLoadResult,
        onViewportChangeRef,
        pendingJumpSeqViewportPromotionRef,
        pinThresholdPxRef,
        platformOS,
        promotePendingJumpSeqViewportSnapshot,
        readCurrentNativeDistanceFromBottom,
        resolveJumpTargetIndexFromRenderedWindow,
        resolveRoleForMessageId,
        resolveRouteMessageIdForMessageId,
        resolveTranscriptBlockIndexForMessageId,
        resolveSyncLoadOlderOptions,
        resolveViewportCommand,
        resolveWebScrollMetrics,
        applyExplicitJumpTakeoverApplyEffects,
        commitBottomFollowModeState,
        lifecycleHost,
        listRef,
        scrollPinRef,
        sessionId,
        transcriptSource,
        waitForNextVisualUpdate,
        wantsPinnedRef,
    ]);

    const completeRouteJumpOperation = React.useCallback((operation: RouteJumpOperation): void => {
        if (inFlightRouteJumpRef.current !== operation) return;
        inFlightRouteJumpRef.current = null;
        consumedRouteJumpRef.current = operation;
        onRouteJumpSettled(operation.sessionId);
    }, [onRouteJumpSettled]);

    const preemptExplicitJumpForUserTakeover = React.useCallback((): void => {
        if (platformOS === 'web') {
            // The input can take over before any scroll frame reaches viewport observation.
            lastRouteJumpProtectionClearingWebMovementAtMsRef.current = Date.now();
        }
        pendingJumpLandingNotificationRef.current = null;
        const activeOperation = currentExplicitJumpOperationRef.current;
        const routeJumpOperation = inFlightRouteJumpRef.current;
        currentExplicitJumpOperationRef.current = null;
        const pending = pendingTargetRenderRef.current;
        pendingTargetRenderRef.current = null;
        pending?.resolve(false);
        pendingJumpSeqViewportPromotionRef.current = null;
        promotedJumpSeqViewportProtectionRef.current = null;
        activeOperation?.releaseTakeover();
        if (routeJumpOperation) completeRouteJumpOperation(routeJumpOperation);
    }, [
        completeRouteJumpOperation,
        lastRouteJumpProtectionClearingWebMovementAtMsRef,
        pendingJumpSeqViewportPromotionRef,
        platformOS,
        promotedJumpSeqViewportProtectionRef,
    ]);

    const isTranscriptNavigationTargetInRenderedWindow = React.useCallback((target: TranscriptJumpTarget): boolean => {
        return resolveTranscriptNavigationTargetInRenderedWindow({
            platformOS,
            isTargetInItemSpace: isTranscriptJumpTargetInRenderedWindow(target),
            isTargetMountedInDom: () => isWebTranscriptTargetMounted(target),
        });
    }, [
        isTranscriptJumpTargetInRenderedWindow,
        isWebTranscriptTargetMounted,
        platformOS,
    ]);

    const handleTranscriptNavigationRailJump = React.useCallback((
        entry: TranscriptNavigationEntry,
        request: TranscriptNavigationJumpRequest,
    ): Promise<TranscriptJumpResult> | undefined => {
        const plan = resolveTranscriptNavigationJumpPlan({
            entry,
            isTargetInRenderedWindow: isTranscriptNavigationTargetInRenderedWindow,
            request,
            sessionId,
        });
        if (!plan) return;
        // "Back to <time>": the one place the reader was before this jump. The return jump
        // itself records nothing, so it never ping-pongs.
        const returnTarget = request.source === 'return'
            ? transcriptNavigationReturnStore.get(sessionId)
            : recordTranscriptNavigationReturnTarget(sessionId, entry, transcriptNavigationEntriesRef.current);
        const result = jumpToTranscriptTarget(plan.target, {
            align: plan.align,
            preferTargetWindow: plan.preferTargetWindow,
        });
        if (returnTarget) {
            void result.then((outcome) => {
                const returned = request.source === 'return';
                if (
                    (returned && (
                        outcome.status === 'scrolled'
                        || outcome.status === 'window-rendered'
                        || outcome.status === 'resolved-only'
                    ))
                    || (!returned && (outcome.status === 'not-found' || outcome.status === 'aborted'))
                ) {
                    transcriptNavigationReturnStore.clear(sessionId, returnTarget);
                }
            }, () => {
                if (request.source !== 'return') {
                    transcriptNavigationReturnStore.clear(sessionId, returnTarget);
                }
            });
        }
        fireAndForget(result, { tag: 'ChatList.transcriptNavigationRailJump' });
        return result;
    }, [
        isTranscriptNavigationTargetInRenderedWindow,
        jumpToTranscriptTarget,
        sessionId,
    ]);

    const handleTranscriptNavigationPaneEntryPress = React.useCallback((entry: TranscriptNavigationEntry): Promise<TranscriptJumpResult> | undefined => {
        const request = resolveTranscriptNavigationPaneJumpRequest(entry, sessionId);
        return request ? handleTranscriptNavigationRailJump(entry, request) : undefined;
    }, [handleTranscriptNavigationRailJump, sessionId]);

    React.useLayoutEffect(() => {
        transcriptNavigationPaneStore.set(sessionId, {
            onEntryPress: handleTranscriptNavigationPaneEntryPress,
        });
        return () => {
            transcriptNavigationPaneStore.set(sessionId, null);
        };
    }, [
        handleTranscriptNavigationPaneEntryPress,
        sessionId,
    ]);

    React.useEffect(() => {
        const consumedRouteJump = consumedRouteJumpRef.current;
        const inFlightRouteJump = inFlightRouteJumpRef.current;
        const routeMessageId = jumpToMessageId?.trim() || null;
        const atOrBefore = routeMessageId === null && jumpToSeqAtOrBefore === true;
        const normalizedTarget = resolveTranscriptRouteJumpSeqPlan({
            committedMessagesCount,
            consumedJumpSeq: consumedRouteJump?.sessionId === sessionId
                && consumedRouteJump.routeMessageId === routeMessageId && consumedRouteJump.atOrBefore === atOrBefore
                ? consumedRouteJump.seq
                : null,
            hasUsableWebMetrics: () => {
                const metrics = resolveWebScrollMetrics();
                return !!metrics && metrics.clientHeight > 0 && metrics.scrollHeight > 0;
            },
            inFlightJumpSeq: inFlightRouteJump?.sessionId === sessionId
                && inFlightRouteJump.routeMessageId === routeMessageId && inFlightRouteJump.atOrBefore === atOrBefore
                ? inFlightRouteJump.seq
                : null,
            isLoaded,
            jumpToSeq,
            listContentHeight,
            listLayoutHeight,
            platformOS,
            sessionId,
        });
        if (normalizedTarget == null) return;
        const routeJumpOperation: RouteJumpOperation = {
            seq: normalizedTarget,
            atOrBefore,
            sessionId,
            routeMessageId,
        };
        inFlightRouteJumpRef.current = routeJumpOperation;
        fireAndForget((async () => {
            try {
                const result = await jumpToTranscriptTarget(
                    routeMessageId
                        ? { kind: 'route-message-id', routeMessageId, seqHint: normalizedTarget }
                        : { kind: 'seq', seq: normalizedTarget, ...(atOrBefore ? { atOrBefore } : {}) },
                    { preferTargetWindow: true },
                );
                if (
                    result.status !== 'aborted' &&
                    !(result.status === 'not-found' && result.reason === 'unavailable')
                ) {
                    completeRouteJumpOperation(routeJumpOperation);
                }
            } finally {
                if (inFlightRouteJumpRef.current === routeJumpOperation) {
                    inFlightRouteJumpRef.current = null;
                }
            }
        })(), { tag: 'ChatList.jumpToTranscriptSeq' });
    }, [
        committedMessagesCount,
        isLoaded,
        jumpToSeq,
        jumpToSeqAtOrBefore,
        jumpToMessageId,
        jumpToTranscriptTarget,
        listContentHeight,
        listLayoutHeight,
        completeRouteJumpOperation,
        platformOS,
        resolveWebScrollMetrics,
        sessionId,
    ]);

    // After the route effect: a new target must retire a covered landing before
    // the same commit can present its feedback. This owns no new paint policy.
    React.useEffect(() => {
        const pending = pendingJumpLandingNotificationRef.current;
        if (!pending) return;
        if (pending.sessionId !== sessionId || currentSessionIdRef.current !== sessionId
            || pending.serverId !== transcriptSource.serverId || pending.operation?.signal?.aborted) {
            pendingJumpLandingNotificationRef.current = null;
            return;
        }
        if (!isTranscriptPresented) return;
        pendingJumpLandingNotificationRef.current = null;
        onJumpLanded?.(pending.result);
    }, [currentSessionIdRef, isTranscriptPresented, onJumpLanded, sessionId, transcriptSource.serverId]);

    const onScrollToIndexFailed = React.useCallback((info: Readonly<{ index: number; averageItemLength: number }>) => {
        if (platformOS !== 'web') {
            const lastCommand = lastNativeRestoreIndexCommandRef.current;
            if (
                lastCommand &&
                lastCommand.sessionId === sessionId &&
                lastCommand.index === info.index &&
                lastCommand.reason === 'entry-restore'
            ) {
                return;
            }
        }
        if (jumpToSeq == null) return;
        executeViewportCommand(resolveViewportCommand({
            type: 'recover-jump-to-seq',
            sessionId,
            failedRenderedIndex: info.index,
            averageItemLengthPx: info.averageItemLength,
            animated: true,
        }));
    }, [
        executeViewportCommand,
        jumpToSeq,
        lastNativeRestoreIndexCommandRef,
        platformOS,
        resolveViewportCommand,
        sessionId,
    ]);

    // A content height the host measured but did not commit as render state still moves the
    // distance from the bottom and the visible range: apply the two effects that height would
    // otherwise have triggered, without rendering the host.
    const observeUncommittedContentHeight = React.useCallback(() => {
        refreshJumpToBottomVisibility();
        observeTranscriptNavigationVisibilityForSession();
    }, [observeTranscriptNavigationVisibilityForSession, refreshJumpToBottomVisibility]);

    return React.useMemo(() => ({
        commitJumpToBottomDistanceForVisibility,
        flushPendingJumpSeqViewportPromotionForExit,
        handleTranscriptNavigationPaneEntryPress,
        handleTranscriptNavigationRailJump,
        jumpToBottom,
        jumpToBottomAffordance,
        jumpToTranscriptTarget,
        observeTranscriptNavigationVisibilityForSession,
        observeUncommittedContentHeight,
        onScrollToIndexFailed,
        preemptExplicitJumpForUserTakeover,
        promotePendingJumpSeqViewportSnapshot,
        shouldSuppressGenericViewportStateForProtectedJumpSeq,
    }), [
        commitJumpToBottomDistanceForVisibility,
        flushPendingJumpSeqViewportPromotionForExit,
        handleTranscriptNavigationPaneEntryPress,
        handleTranscriptNavigationRailJump,
        jumpToBottom,
        jumpToBottomAffordance,
        jumpToTranscriptTarget,
        observeTranscriptNavigationVisibilityForSession,
        observeUncommittedContentHeight,
        onScrollToIndexFailed,
        preemptExplicitJumpForUserTakeover,
        promotePendingJumpSeqViewportSnapshot,
        shouldSuppressGenericViewportStateForProtectedJumpSeq,
    ]);
}
