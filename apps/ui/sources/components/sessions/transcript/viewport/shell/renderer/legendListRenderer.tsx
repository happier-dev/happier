import {
    disposeTranscriptViewportElementObservers,
    ensureTranscriptViewportElementObservers,
    isTranscriptViewportDiagnosticsEnabled,
    recordTranscriptScrollSample,
} from '@/components/sessions/transcript/viewport/driver/transcriptViewportWriteDiagnostics';
import * as React from 'react';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';
import { View, type LayoutChangeEvent, type NativeSyntheticEvent, type NativeScrollEvent } from 'react-native';
import {
    LegendList,
    type LegendListProps,
    type LegendListRef,
} from '@legendapp/list/react-native';

import { closeTranscriptRowTouchActions } from '@/components/sessions/transcript/messageActions/transcriptRowTouchReveal';

import { TranscriptLayoutCommitObserver } from './TranscriptLayoutCommitObserver';
import { TranscriptNativeItemRevealProvider } from './TranscriptNativeItemReveal';
import { readNativeFindMarkPlace, type NativeFindMark } from '@/components/ui/text/nativeFindMark';
import { useTranscriptFindClearance } from '@/components/sessions/transcript/find/TranscriptFindContext';
import {
    createTranscriptRendererContentDemand,
    TranscriptRendererContentDemandProvider,
    TranscriptRendererRowContentDemandProvider,
} from '../../visibility/TranscriptRowContentDemand';
import {
    invalidateScopedWebTranscriptScrollMetrics,
    preserveWebParkedScrollRangeForElement,
    resetWebParkedScrollRangeForElement,
    resolveWebTranscriptScrollElement,
    resolveWebTranscriptScrollMetrics,
    retainWebTranscriptScrollMetricsForFrame,
    withScopedWebTranscriptScrollMetrics,
    withWebTranscriptScrollElementOnly,
    withWebTranscriptScrollMetricsScope,
    type WebTranscriptScrollMetrics,
} from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';
import type { WebScrollMovementFact } from '@/components/sessions/transcript/scroll/resolveWebGenuineScrollMovement';

import type {
    TranscriptRendererAtEndState,
    TranscriptRendererEntryAnchorHold,
    TranscriptRendererNativePhysicalViewportCapture,
    TranscriptRendererNativePhysicalViewportObservationRequest,
    TranscriptRendererNativePhysicalViewportObservationResult,
    TranscriptRendererVisibleSourceIndexRange,
    TranscriptViewportInputEvidence,
    TranscriptViewportMutationCause,
    TranscriptListRenderer,
    TranscriptListRendererProps,
    TranscriptListShellRef,
} from './types';
import {
    readLegendAtEndState,
    resolveLegendNativeAtEndPublicationCause,
    resolveLegendRendererAtEndStateFromWebMetrics,
} from './legend/atEnd';
import {
    readDataVersion,
    readTouchVerticalCoordinate,
    readWheelDeltaY,
    shouldProjectChronologicalIndex,
    toLegendData,
    toLegendIndex,
    toLegendSlot,
    toSourceIndex,
    toSourceViewabilityTokens,
} from './legend/dataProjection';
import type { TouchVerticalCoordinate } from './legend/dataProjection';
import {
    isPlacementHeldIntent,
    LEGEND_HELD_TARGET_IDENTITY_MS,
    LEGEND_USER_INPUT_DETACH_WINDOW_MS,
    LEGEND_USER_MOMENTUM_CHAIN_WINDOW_MS,
    LEGEND_USER_SCROLL_INERTIA_CONTINUATION_MS,
    LEGEND_USER_SCROLL_WRITE_SUPPRESSION_MS,
    settleLegendScroll,
} from './legend/heldIntent';
import { useLegendHeldIntent } from './legend/useLegendHeldIntent';
import { useLegendRevealRevalidation } from './legend/useLegendRevealRevalidation';
import { usePaneHeaderScrollSink } from '@/components/appShell/panes/paneHeaderScroll';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createTranscriptCellStore, TranscriptLegendCell, type TranscriptCellSource, type TranscriptCellStore } from './legend/cellStore';

export { resolveLegendRendererAtEndStateFromWebMetrics } from './legend/atEnd';

// The host owns the cross axis. A list that first lays out under 10px wide (a Session remounted
// into a collapsing pane) makes Legend pin its scroller to the measured item width, and that pinned
// width then keeps re-measuring as "too narrow": a permanently 1px-wide, blank transcript. Our style
// is applied after Legend's auto width, so the next layout reads the real pane width and clears it.
const LEGEND_LIST_STYLE = { flex: 1, minHeight: 0, width: '100%' } as const;
// Compile-time constant: only its identity churned, and it is read on every Legend render.
const LEGEND_MAINTAIN_VISIBLE_CONTENT_POSITION = { data: true, size: true } as const;

function preserveWebParkedScrollRange(metrics: WebTranscriptScrollMetrics, heldAtEnd: boolean) {
    preserveWebParkedScrollRangeForElement(metrics.element, metrics.scrollTop, heldAtEnd);
}
// The measurement runtime models ordinary transcript rows around 168-240px and
// handles giant markdown rows with per-row measured floors, so this is only a
// first-render hint. It intentionally stays below the giant-row outliers.
const LEGEND_TRANSCRIPT_ESTIMATED_ITEM_SIZE_PX = 240;
// Identity host wrapper: @legendapp/list does not forward nativeID/testID to any
// rendered node (verified against the 3.3.0 dist). The web viewport ownership stack
// resolves its scroll container via document.getElementById(nativeID) and then
// descends to the scrollable, so the adapter must own the identity on a wrapper
// View that is an ancestor of the Legend scroller.
const LEGEND_IDENTITY_HOST_STYLE = { flex: 1, minHeight: 0 } as const;
const RETAINED_ENTRY_PLACING_STYLE = { ...LEGEND_IDENTITY_HOST_STYLE, opacity: 0 } as const;

/** Keep the mounted list while hidden and present pending rows and their cell source in the reveal commit. */
function PresentedLegendList<TItem>({ cellSource, cellStore, legendProps, listRef, onCommit }: Readonly<{
    cellSource: TranscriptCellSource<TItem>;
    cellStore: TranscriptCellStore<TItem>;
    legendProps: LegendListProps<TItem>;
    listRef: React.Ref<LegendListRef>;
    onCommit: () => void;
}>): React.ReactElement {
    // Only this leaf follows layout presentation. With no pending rows the Legend element is reused.
    const presented = useLayoutPresentationActive();
    const pending = React.useMemo(() => ({
        cellSource,
        element: <TranscriptLayoutCommitObserver onCommitLayoutEffect={onCommit}>
            <LegendList ref={listRef} {...legendProps} />
        </TranscriptLayoutCommitObserver>,
    }), [cellSource, legendProps, listRef, onCommit]);
    const lastPresented = React.useRef(pending);
    const current = presented ? pending : lastPresented.current;
    cellStore.update(current.cellSource);
    React.useLayoutEffect(() => {
        lastPresented.current = current;
        cellStore.publish();
    }, [cellStore, current]);
    return current.element;
}
const TRANSCRIPT_ROW_SEPARATORS = {
    highlight: () => undefined,
    unhighlight: () => undefined,
    updateProps: () => undefined,
} as const;

type RetainedViewport = Readonly<
    | { isPinned: true; anchor: null }
    | { isPinned: false; anchor: TranscriptRendererEntryAnchorHold }
>;
// Navigation retains only row identity/placement, never message content. The resource's existing
// lifetime (for Discussions, the scoped repository) owns reclamation; no immortal dataset cache.
const retainedViewports = new WeakMap<object, Map<string, RetainedViewport>>();

type LegendNativePhysicalMeasureNode = Readonly<{
    measure: (
        onSuccess: (
            x: number,
            y: number,
            width: number,
            height: number,
            pageX: number,
            pageY: number,
        ) => void,
    ) => void;
}>;

function LegendListTranscriptRendererInner<TItem>(
    props: TranscriptListRendererProps<TItem>,
    ref: React.ForwardedRef<TranscriptListShellRef<TItem>>,
): React.ReactElement {
    const legendListRef = React.useRef<LegendListRef | null>(null);
    // Nested page Collections follow this physical list; they never create another scroller.
    const scrollActivity = React.useMemo(() => createScrollViewNearViewportTracker({ current: {
        getInnerViewRef: () => {
            if (props.frame.platform === 'web') {
                return (legendListRef.current?.getScrollableNode?.() as { lastElementChild?: unknown } | null)?.lastElementChild ?? null;
            }
            const scroller = legendListRef.current?.getNativeScrollRef?.() as unknown as { getInnerViewRef?: () => unknown } | null;
            return scroller?.getInnerViewRef?.() ?? null;
        },
        scrollTo: ({ y }: Readonly<{ y: number }>) => {
            void legendListRef.current?.scrollToOffset({ offset: y, animated: false });
        },
    } }, false), [props.frame.platform]);
    const retainedEntry = React.useMemo(() => props.viewportRetention
        ? retainedViewports.get(props.viewportRetention)?.get(props.dataKey) ?? null
        : null, [props.dataKey, props.viewportRetention]);
    const initialPlacementAtEnd = !props.targetWindowHasMoreNewer
        && retainedEntry?.isPinned !== false
        && props.frame.rendererOptions.initialPlacement.atEnd;
    const captureRetainedViewportRef = React.useRef<() => void>(() => undefined);
    const webRetainedViewportCaptureTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const cancelWebRetainedViewportCapture = React.useCallback(() => {
        const timer = webRetainedViewportCaptureTimerRef.current;
        if (timer !== null) {
            clearTimeout(timer);
            webRetainedViewportCaptureTimerRef.current = null;
        }
    }, []);
    const scheduleWebRetainedViewportCapture = React.useCallback(() => {
        cancelWebRetainedViewportCapture();
        webRetainedViewportCaptureTimerRef.current = setTimeout(() => {
            webRetainedViewportCaptureTimerRef.current = null;
            captureRetainedViewportRef.current();
        }, LEGEND_USER_SCROLL_WRITE_SUPPRESSION_MS);
    }, [cancelWebRetainedViewportCapture]);
    const restoreRetainedViewportRef = React.useRef<(snapshot: RetainedViewport, options?: Readonly<{ shownAgain?: boolean }>) => void>(() => undefined);
    const hiddenRetainedViewportRef = React.useRef<Readonly<{
        dataKey: string;
        lifetime: object;
        viewport: RetainedViewport;
    }> | null>(null);
    const restoredEntryRef = React.useRef<RetainedViewport | null>(null);
    const contentDemand = React.useMemo(createTranscriptRendererContentDemand, [props.dataKey]);
    const identityHostRef = React.useRef<React.ElementRef<typeof View> | null>(null);
    const visualBottomSlotHostRef = React.useRef<React.ElementRef<typeof View> | null>(null);
    const latestNativePhysicalViewportCaptureRef =
        React.useRef<TranscriptRendererNativePhysicalViewportCapture | null>(null);
    const nativePhysicalViewportObservationRef = React.useRef<object | null>(null);
    const pendingViewportCauseRef = React.useRef<TranscriptViewportMutationCause>('layout');
    const webScrollbarDragCleanupRef = React.useRef<(() => void) | null>(null);
    const lastUserInteractionAtMsRef = React.useRef(Number.NEGATIVE_INFINITY);
    // SCROLL-INTENT evidence only (wheel/drag/keyboard/momentum) — a bare tap records general
    // interaction (write suppression, hold release at touch) but must NOT classify later
    // offset movement as a user detach: an expansion commit keeps moving the offset for
    // seconds after the toggling tap, and detach-releasing there strands the armed hold
    // (live native S-C re-run 2026-07-11 09:03).
    //
    // The scroll-intent timestamp AND the S-D drag/momentum liveness bits both live in the ONE
    // owner the host also reads (`viewport/driver/userScrollIntentOwner`). They used to be a
    // renderer-private ref with the same name as the host's plus two private booleans, so the
    // host's auto-pin guard could not see a web scrollbar drag at all and the renderer could not
    // see host-side keyboard/pointer intent. While live, verifyLanding never writes residuals.
    const userScrollIntent = props.webDomObservation.userScrollIntent;
    const lastDragEndAtMsRef = React.useRef(Number.NEGATIVE_INFINITY);
    const lastUserMomentumEndAtMsRef = React.useRef(Number.NEGATIVE_INFINITY);
    const webTouchVerticalCoordinateRef = React.useRef<TouchVerticalCoordinate | null>(null);
    const lastViewportHeightRef = React.useRef<number | null>(null);
    const lastVisualBottomSlotHeightRef = React.useRef<number | null>(null);
    const hasCommittedVisualBottomSlotRef = React.useRef(false);
    const previousVisualBottomSlotRef = React.useRef<React.ReactNode>(null);
    const hasCommittedHeldTailDataRevisionRef = React.useRef(false);
    const lastObservedScrollOffsetRef = React.useRef<number | null>(null);
    // Native keeps its renderer-local drag/momentum continuation because it has no DOM
    // observation owner. Web continuation belongs to the mounted WebDom observation below.
    // Last CLASSIFIED native user scroll movement (time + direction): a trackpad-inertia tail
    // continues emitting genuine scroll events after per-event classification lapses, and
    // the detached reading-anchor re-arm must keep re-capturing through that tail or the
    // hold's baseline goes stale by the inertia distance and the quiet-resume correction
    // yanks the viewport back 50-200px (live report 2026-07-23).
    const nativeMovementEpochRef = React.useRef(0);
    const lastClassifiedNativeUserScrollRef = React.useRef<Readonly<{
        atMs: number;
        direction: 1 | -1;
        epoch: number;
    }> | null>(null);
    const advanceMovementEpoch = React.useCallback(() => {
        nativeMovementEpochRef.current += 1;
        lastClassifiedNativeUserScrollRef.current = null;
        props.webDomObservation.invalidateUserMovementAuthority();
    }, [props.webDomObservation]);
    const invalidateUserInertiaContinuation = React.useCallback(() => {
        advanceMovementEpoch();
        userScrollIntent.revokeInputEvidence();
    }, [advanceMovementEpoch, userScrollIntent]);
    const webScrollableElementRef = React.useRef<HTMLElement | null>(null);
    const lastPublishedAtEndStateRef = React.useRef<TranscriptRendererAtEndState | null>(null);
    const lastPublishedAtEndCauseRef = React.useRef<TranscriptViewportMutationCause | null>(null);
    const lastEmittedContentHeightRef = React.useRef<number | null>(null);
    // While true, physically-at-end observations must NOT auto-latch a held-'end' intent:
    // a detached-anchor entry mounts over the previous session's still-at-end geometry, and an
    // auto-latch there drags the entry-anchor restore back to the tail. Cleared by real scroll
    // movement or an explicit renderer command.
    const suppressAutoEndLatchRef = React.useRef(
        !initialPlacementAtEnd,
    );
    const isWebFrame = props.frame.platform === 'web';
    // The pane header's shade follows this list's physical distance from its top (no React state).
    const paneHeaderScrollSink = usePaneHeaderScrollSink();
    const findClearancePx = useTranscriptFindClearance();
    const nativeItemRevealRef = React.useRef({ onReveal: props.onRevealNativeItem, clearancePx: findClearancePx });
    const nativeFindMarkRef = React.useRef<Readonly<{ index: number; mark: NativeFindMark }> | null>(null);
    useCommittedTranscriptRef(nativeItemRevealRef, { onReveal: props.onRevealNativeItem, clearancePx: findClearancePx });

    const data = React.useMemo(() => toLegendData(props.data, props.frame.dataOrder), [props.data, props.frame.dataOrder]);
    const dataLength = data.length;
    const projectChronologicalIndex = shouldProjectChronologicalIndex(props);
    const legendDataVersion = readDataVersion(props.extraData);
    const nativePhysicalViewportIdentity = React.useMemo(() => ({
        data,
        dataKey: props.dataKey,
        dataLength,
        keyExtractor: props.keyExtractor,
        projectChronologicalIndex,
        sourceData: props.data,
    }), [
        data,
        dataLength,
        projectChronologicalIndex,
        props.dataKey,
        props.data,
        props.keyExtractor,
    ]);
    const nativePhysicalViewportIdentityRef = React.useRef(nativePhysicalViewportIdentity);
    nativePhysicalViewportIdentityRef.current = nativePhysicalViewportIdentity;
    const invalidateNativePhysicalViewportCapture = React.useCallback(() => {
        latestNativePhysicalViewportCaptureRef.current = null;
        nativePhysicalViewportObservationRef.current = null;
    }, []);
    const observeNativePhysicalViewport = React.useCallback((
        request: TranscriptRendererNativePhysicalViewportObservationRequest,
    ): TranscriptRendererNativePhysicalViewportObservationResult => {
        if (isWebFrame) return { status: 'unavailable' };

        const identity = nativePhysicalViewportIdentityRef.current;
        const latest = latestNativePhysicalViewportCaptureRef.current;
        if (latest) {
            const currentItem = identity.sourceData[latest.itemIndex];
            if (
                latest.dataKey === identity.dataKey
                && currentItem !== undefined
                && identity.keyExtractor(currentItem, latest.itemIndex) === latest.itemKey
            ) {
                return { capture: latest, status: 'captured' };
            }
            invalidateNativePhysicalViewportCapture();
        }
        if (!request.onComplete) return { status: 'unavailable' };

        const legendRef = legendListRef.current;
        const state = legendRef?.getState();
        const scroller = legendRef?.getNativeScrollRef?.() as unknown as Readonly<{
            getInnerViewRef?: () => unknown;
            getNativeScrollRef?: () => unknown;
        }> | null | undefined;
        const contentHost = scroller?.getInnerViewRef?.() as
            | LegendNativePhysicalMeasureNode
            | null
            | undefined;
        const scrollHost = scroller?.getNativeScrollRef?.() as
            | LegendNativePhysicalMeasureNode
            | null
            | undefined;
        const startBuffered = state?.startBuffered ?? state?.start;
        const endBuffered = state?.endBuffered ?? state?.end;
        if (
            !legendRef
            || !state
            || typeof state.elementAtIndex !== 'function'
            || typeof contentHost?.measure !== 'function'
            || typeof scrollHost?.measure !== 'function'
            || !Number.isFinite(startBuffered)
            || !Number.isFinite(endBuffered)
        ) {
            return { status: 'unavailable' };
        }

        const firstLegendIndex = Math.max(
            0,
            Math.min(identity.dataLength - 1, Math.trunc(startBuffered as number)),
        );
        const lastLegendIndex = Math.max(
            firstLegendIndex,
            Math.min(identity.dataLength - 1, Math.trunc(endBuffered as number)),
        );
        const candidates: Array<Readonly<{
            element: LegendNativePhysicalMeasureNode;
            item: TItem;
            itemKey: string;
            legendIndex: number;
            sourceIndex: number;
        }>> = [];
        for (let legendIndex = firstLegendIndex; legendIndex <= lastLegendIndex; legendIndex += 1) {
            const item = identity.data[legendIndex];
            const sourceIndex = toSourceIndex(
                legendIndex,
                identity.dataLength,
                identity.projectChronologicalIndex,
            );
            const element = state.elementAtIndex(legendIndex) as unknown as
                | LegendNativePhysicalMeasureNode
                | null
                | undefined;
            if (
                item === undefined
                || typeof element?.measure !== 'function'
                || sourceIndex < 0
                || sourceIndex >= identity.sourceData.length
            ) {
                continue;
            }
            candidates.push({
                element,
                item,
                itemKey: identity.keyExtractor(item, sourceIndex),
                legendIndex,
                sourceIndex,
            });
        }
        if (candidates.length === 0) return { status: 'unavailable' };

        const observation = {};
        nativePhysicalViewportObservationRef.current = observation;
        latestNativePhysicalViewportCaptureRef.current = null;
        let remainingMeasurements = candidates.length + 2;
        let contentMeasurement: Readonly<{ height: number; pageY: number }> | null = null;
        let hostMeasurement: Readonly<{ height: number; pageY: number }> | null = null;
        const measuredRows: Array<Readonly<{
            candidate: (typeof candidates)[number];
            height: number;
            pageY: number;
        }>> = [];
        const finishMeasurement = (): void => {
            remainingMeasurements -= 1;
            if (remainingMeasurements > 0) return;
            if (
                nativePhysicalViewportObservationRef.current !== observation
                || nativePhysicalViewportIdentityRef.current !== identity
                || legendListRef.current !== legendRef
                || contentMeasurement == null
                || hostMeasurement == null
            ) {
                return;
            }
            const currentScroller = legendRef.getNativeScrollRef?.() as unknown as Readonly<{
                getInnerViewRef?: () => unknown;
                getNativeScrollRef?: () => unknown;
            }> | null | undefined;
            if (
                currentScroller?.getInnerViewRef?.() !== contentHost
                || currentScroller?.getNativeScrollRef?.() !== scrollHost
                || !Number.isFinite(contentMeasurement.height)
                || !Number.isFinite(contentMeasurement.pageY)
                || !Number.isFinite(hostMeasurement.height)
                || !Number.isFinite(hostMeasurement.pageY)
                || hostMeasurement.height < 0
            ) {
                nativePhysicalViewportObservationRef.current = null;
                request.onComplete?.(null);
                return;
            }
            const currentState = legendRef.getState();
            const currentRows = measuredRows.filter(({ candidate, height, pageY }) => (
                currentState.elementAtIndex?.(candidate.legendIndex) === candidate.element
                && identity.data[candidate.legendIndex] === candidate.item
                && identity.sourceData[candidate.sourceIndex] === candidate.item
                && identity.keyExtractor(candidate.item, candidate.sourceIndex) === candidate.itemKey
                && Number.isFinite(height)
                && height >= 0
                && Number.isFinite(pageY)
            ));
            const focusPageY = hostMeasurement.pageY + Math.max(
                0,
                Math.min(request.focusOffsetPx, hostMeasurement.height),
            );
            let selected = currentRows.find(({ height, pageY }) => (
                pageY <= focusPageY && pageY + height >= focusPageY
            ));
            if (!selected) {
                selected = currentRows.reduce<(typeof currentRows)[number] | undefined>((nearest, row) => {
                    const distance = focusPageY < row.pageY
                        ? row.pageY - focusPageY
                        : focusPageY - (row.pageY + row.height);
                    if (!nearest) return row;
                    const nearestDistance = focusPageY < nearest.pageY
                        ? nearest.pageY - focusPageY
                        : focusPageY - (nearest.pageY + nearest.height);
                    return distance < nearestDistance ? row : nearest;
                }, undefined);
            }
            if (!selected) {
                nativePhysicalViewportObservationRef.current = null;
                request.onComplete?.(null);
                return;
            }
            const displayedOffset = hostMeasurement.pageY - contentMeasurement.pageY;
            const capture: TranscriptRendererNativePhysicalViewportCapture = {
                capturedAtMs: Date.now(),
                dataKey: identity.dataKey,
                itemIndex: selected.candidate.sourceIndex,
                itemKey: selected.candidate.itemKey,
                itemOffsetPx: selected.pageY - hostMeasurement.pageY,
                offsetY: Math.max(
                    0,
                    Math.round(
                        contentMeasurement.height
                        - hostMeasurement.height
                        - displayedOffset,
                    ),
                ),
            };
            nativePhysicalViewportObservationRef.current = null;
            latestNativePhysicalViewportCaptureRef.current = capture;
            request.onComplete?.(capture);
        };
        contentHost.measure((_x, _y, _width, height, _pageX, pageY) => {
            contentMeasurement = { height, pageY };
            finishMeasurement();
        });
        scrollHost.measure((_x, _y, _width, height, _pageX, pageY) => {
            hostMeasurement = { height, pageY };
            finishMeasurement();
        });
        for (const candidate of candidates) {
            candidate.element.measure((_x, _y, _width, height, _pageX, pageY) => {
                measuredRows.push({ candidate, height, pageY });
                finishMeasurement();
            });
        }
        return { status: 'pending' };
    }, [invalidateNativePhysicalViewportCapture, isWebFrame]);
    React.useEffect(() => () => {
        invalidateNativePhysicalViewportCapture();
    }, [invalidateNativePhysicalViewportCapture]);
    const heldTailDataRevision = dataLength === 0
        ? `0:${String(legendDataVersion ?? '')}`
        : [
            dataLength,
            props.keyExtractor(data[0], toSourceIndex(0, dataLength, projectChronologicalIndex)),
            props.keyExtractor(data[dataLength - 1], toSourceIndex(dataLength - 1, dataLength, projectChronologicalIndex)),
            legendDataVersion ?? '',
        ].join(':');

    // @legendapp/list has NO onContentSizeChange support (zero occurrences in the 3.x dist) —
    // forwarding the shell prop is a silent no-op. The session-open chain depends on the signal
    // (onContentSizeChange -> setListContentHeight -> sessionOpenLatch leaves 'awaiting-layout'
    // -> initial fill settles -> older pagination's 'fill-not-done' suspension clears), so the
    // adapter synthesizes it from Legend's own measured state: on every adapter layout commit
    // (data/extraData changes incl. prepends) and on Legend-internal item remeasures
    // (onItemSizeChanged), deduped by the last emitted size.
    const onContentSizeChangeRef = React.useRef(props.onContentSizeChange);
    // Publish before child layout callbacks, but never from an abandoned same-session render.
    useCommittedTranscriptRef(onContentSizeChangeRef, props.onContentSizeChange);
    const onCommitLayoutEffectRef = React.useRef(props.onCommitLayoutEffect);
    useCommittedTranscriptRef(onCommitLayoutEffectRef, props.onCommitLayoutEffect);
    const paneHeaderScrollSinkRef = React.useRef(paneHeaderScrollSink);
    useCommittedTranscriptRef(paneHeaderScrollSinkRef, paneHeaderScrollSink);
    const webSettledOffsetRafRef = React.useRef<number | null>(null);
    const cancelWebSettledOffsetReport = React.useCallback(() => {
        const frame = webSettledOffsetRafRef.current;
        if (frame === null) return;
        webSettledOffsetRafRef.current = null;
        if (typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(frame);
        }
    }, []);
    React.useEffect(() => cancelWebSettledOffsetReport, [cancelWebSettledOffsetReport]);
    const reportSettledOffset = React.useCallback((settledOffset: number | undefined) => {
        if (typeof settledOffset !== 'number' || !Number.isFinite(settledOffset)) return;
        paneHeaderScrollSinkRef.current?.reportTopDistance(settledOffset);
        scrollActivity.onScroll({ nativeEvent: { contentOffset: { x: 0, y: settledOffset } } });
    }, [scrollActivity]);
    const scheduleWebSettledOffsetReport = React.useCallback(() => {
        if (webSettledOffsetRafRef.current !== null) return;
        if (typeof globalThis.requestAnimationFrame !== 'function') {
            reportSettledOffset(legendListRef.current?.getState()?.scroll);
            return;
        }
        webSettledOffsetRafRef.current = globalThis.requestAnimationFrame(() => {
            webSettledOffsetRafRef.current = null;
            const element = webScrollableElementRef.current;
            const settledOffset = (element && element.isConnected ? element.scrollTop : undefined)
                ?? legendListRef.current?.getState()?.scroll;
            reportSettledOffset(settledOffset);
        });
    }, [reportSettledOffset]);
    const hasReportedInitialWebSettledOffsetRef = React.useRef(false);
    const emitSynthesizedContentSize = React.useCallback((options?: Readonly<{ forceOffsetSync?: boolean }>) => {
        // A landing, restore or prepend moves the list without a scroll event of its own: the header's
        // shade reads the settled offset. Never read DOM `element.scrollTop` synchronously inside
        // React layout commits or per-item measurement loops — doing so forces a full synchronous
        // browser layout recalculation on dirty DOM across O(N) items. Coalesce the physical web
        // read to one animation frame on real geometry/load transitions while publishing Legend's
        // pure-JS `contentLength` immediately.
        const state = legendListRef.current?.getState();
        const height = state?.contentLength;
        const heightChanged =
            typeof height === 'number'
            && Number.isFinite(height)
            && height > 0
            && lastEmittedContentHeightRef.current !== height;
        const shouldSyncOffset =
            options?.forceOffsetSync === true
            || heightChanged
            || !hasReportedInitialWebSettledOffsetRef.current;
        if (shouldSyncOffset) {
            if (isWebFrame && webScrollableElementRef.current !== null) {
                hasReportedInitialWebSettledOffsetRef.current = true;
                scheduleWebSettledOffsetReport();
            } else {
                const stateScroll = state?.scroll;
                if (typeof stateScroll === 'number' && Number.isFinite(stateScroll)) {
                    hasReportedInitialWebSettledOffsetRef.current = true;
                }
                reportSettledOffset(stateScroll);
            }
        }
        if (!heightChanged) return;
        lastEmittedContentHeightRef.current = height;
        // Width is not part of Legend's public state surface and no transcript consumer reads
        // it (the shell handler is `(_, h) => ...`), so the synthesized signal reports 0.
        if (isWebFrame) {
            withWebTranscriptScrollMetricsScope(() => {
                scrollActivity.onContentSizeChange?.(0, height);
                onContentSizeChangeRef.current?.(0, height);
            });
        } else {
            scrollActivity.onContentSizeChange?.(0, height);
            onContentSizeChangeRef.current?.(0, height);
        }
    }, [isWebFrame, reportSettledOffset, scheduleWebSettledOffsetReport, scrollActivity]);

    const readWebScrollMetrics = React.useCallback((): WebTranscriptScrollMetrics | null => {
        if (!isWebFrame || typeof document === 'undefined' || typeof window === 'undefined') return null;
        const nativeID = props.frame.rendererOptions.identity.nativeID;
        const legendScrollNode = legendListRef.current?.getScrollableNode?.();
        const hasConnectedLegendNode = typeof HTMLElement !== 'undefined'
            && legendScrollNode instanceof HTMLElement
            && legendScrollNode.isConnected;
        const diagnosticsEnabled = isTranscriptViewportDiagnosticsEnabled();
        const root = hasConnectedLegendNode && !diagnosticsEnabled
            ? null
            : nativeID
                ? document.getElementById(nativeID)
                : hasConnectedLegendNode
                    ? legendScrollNode
                    : null;
        const metrics = resolveWebTranscriptScrollMetrics({
            root,
            scrollElement: legendScrollNode,
            cachedElement: webScrollableElementRef.current,
            win: window,
            minOverflowPx: 0,
            allowRootFallback: true,
        });
        if (metrics) webScrollableElementRef.current = metrics.element;
        // Opt-in rare-defect probe (no-op unless happier.debug.viewportWrites=1). Armed HERE,
        // at the canonical scroller resolution, because a mount-time effect could not re-arm:
        // the transcript does not overflow yet at mount, so the resolver falls back past the
        // transcript root onto an ancestor (live: the 384px left rail) or onto the root itself,
        // and the ring then certified an unrelated element's silence as the transcript's.
        // Legend's own scrollable node is the earliest TRUE identity of the transcript scroller
        // — it is the element Legend writes to and it does not wait for transient overflow — so
        // the resolver reads it first, and the containment check keeps that preference honest.
        if (diagnosticsEnabled) {
            ensureTranscriptViewportElementObservers({
                element: metrics?.element ?? null,
                transcriptRoot: root,
            });
        }
        return metrics;
    }, [isWebFrame, props.frame.rendererOptions.identity.nativeID]);

    const isUserScrollInputLive = React.useCallback((): boolean => {
        if (userScrollIntent.isGestureActive()) return true;
        return Date.now() - lastUserInteractionAtMsRef.current <= LEGEND_USER_SCROLL_WRITE_SUPPRESSION_MS;
    }, [userScrollIntent]);

    const resolveSourceIndex = React.useCallback((legendIndex: number): number => (
        toSourceIndex(legendIndex, dataLength, projectChronologicalIndex)
    ), [dataLength, projectChronologicalIndex]);

    const {
        armVisibleAnchorHold,
        beginExplicitJumpTakeover,
        cancelLegendScroll,
        hasActiveEntryPlacement,
        hasHeldEndPositioningOwnership,
        hasLiveKeyedHeldIntent,
        hasLiveWebHold,
        hasPendingHeldIntentCorrection,
        heldIntentSettleUntilRef,
        heldScrollIntentRef,
        holdIndexTarget,
        holdWebEntryAnchor,
        latchHeldEndIntent,
        observeInitialPresentationSettlement,
        releaseHeldScrollIntent,
        requestHeldIntentSettle,
        scrollRendererToEnd,
        tryAcknowledgeInitialPresentationSettlement,
    } = useLegendHeldIntent({
        autoFollowWhenPinned: props.autoFollowWhenPinned ?? true,
        data,
        dataKey: props.dataKey,
        dataLength,
        initialPlacementAtEnd,
        invalidateUserInertiaContinuation,
        isUserScrollInputLive,
        isWebFrame,
        keyExtractor: props.keyExtractor,
        legendListRef,
        onEntryPlacementEvent: props.onEntryPlacementEvent,
        pendingViewportCauseRef,
        readWebScrollMetrics,
        suppressAutoEndLatchRef,
        targetWindowHasMoreNewer: props.targetWindowHasMoreNewer,
        toSourceIndex: resolveSourceIndex,
        webScrollableElementRef,
        webDomObservation: props.webDomObservation,
    });

    const readRendererAtEndObservation = React.useCallback((
        preReadWebMetrics?: WebTranscriptScrollMetrics | null,
    ): Readonly<{
        state: TranscriptRendererAtEndState;
        contentScrollable: boolean;
    }> | null => {
        const metrics = preReadWebMetrics !== undefined ? preReadWebMetrics : readWebScrollMetrics();
        if (metrics) {
            return {
                state: resolveLegendRendererAtEndStateFromWebMetrics({
                    metrics,
                    maintainScrollAtEndThreshold: props.frame.rendererOptions.continuousFollow.endThresholdRatio,
                }),
                contentScrollable: metrics.scrollHeight > metrics.clientHeight + 1,
            };
        }
        const legendState = legendListRef.current?.getState();
        const state = readLegendAtEndState(legendState);
        if (!state) return null;
        const contentLength = legendState?.contentLength;
        const scrollLength = legendState?.scrollLength;
        return {
            state,
            contentScrollable:
                typeof contentLength === 'number' && Number.isFinite(contentLength)
                && typeof scrollLength === 'number' && Number.isFinite(scrollLength)
                    ? contentLength > scrollLength + 1
                    : true,
        };
    }, [
        props.frame.rendererOptions.continuousFollow.endThresholdRatio,
        readWebScrollMetrics,
    ]);

    const readRendererAtEndState = React.useCallback((): TranscriptRendererAtEndState | null => {
        return readRendererAtEndObservation()?.state ?? null;
    }, [readRendererAtEndObservation]);

    const affirmWebHeldEndFromTowardEndInput = React.useCallback((): boolean => {
        if (!isWebFrame) return false;
        const heldIntent = heldScrollIntentRef.current;
        // A keyed hold remains the explicit owner and keeps its existing takeover behavior.
        if (heldIntent !== null && heldIntent.kind !== 'end') return false;
        const metrics = readWebScrollMetrics();
        if (
            !metrics
            || resolveLegendRendererAtEndStateFromWebMetrics({
                metrics,
                maintainScrollAtEndThreshold:
                    props.frame.rendererOptions.continuousFollow.endThresholdRatio,
            }).isAtEnd !== true
        ) {
            return false;
        }
        if (heldIntent?.kind === 'end') return true;
        // At the bottom clamp no scroll event can carry a movement fact. Direct toward-end
        // input plus current exact DOM geometry is the canonical acquisition boundary for
        // this otherwise unobservable case. Cached Legend state is not authority here.
        return latchHeldEndIntent();
    }, [
        heldScrollIntentRef,
        isWebFrame,
        latchHeldEndIntent,
        props.frame.rendererOptions.continuousFollow.endThresholdRatio,
        readWebScrollMetrics,
    ]);

    const emitRendererAtEndState = React.useCallback((
        context?: Readonly<{
            offsetMoved?: boolean;
            pendingCause?: TranscriptViewportMutationCause;
            webMetrics?: WebTranscriptScrollMetrics | null;
            webMovementFact?: WebScrollMovementFact;
        }>,
    ) => {
        const emit = props.onRendererAtEndChange;
        if (isWebFrame && !emit) return;
        const observation = readRendererAtEndObservation(context?.webMetrics);
        if (!observation) return;
        const state = observation.state;
        // Native may latch held-'end' from a quiet SCROLLABLE at-end observation.
        // Web passive layout/state-listener observations never carry user authority:
        // web acquisition comes from an explicit toward-end clamp input or the canonical
        // downward movement fact in handleLegendScroll.
        // Underfilled mount
        // geometry (fresh session entry before the initial fill) is physically "at end" but
        // carries no tail intent; latching there re-created the re-entry scroll war against
        // detached entry-anchor restores (USER-REALITY-DIVERGENCE RC-4).
        // And only from QUIET input (same S-D principle the settle corrector enforces):
        // user viewport input (keyboard/wheel/drag) releases the held target BEFORE the
        // browser applies its default movement, and a still-at-end observation landing in
        // that window re-acquired the tail and snapped the viewport back over the user's
        // takeover (live AUD-002, 2026-07-12: trusted PageUp detached 277px, the settle
        // returned it to the tail ~118ms later). Explicit command latches are unaffected.
        if (
            !isWebFrame
            && state.isAtEnd
            && observation.contentScrollable
            && !suppressAutoEndLatchRef.current
            && !isUserScrollInputLive()
        ) {
            if (!hasLiveKeyedHeldIntent() && heldScrollIntentRef.current?.kind !== 'end') {
                latchHeldEndIntent();
            }
        }
        // A keyed anchor/index hold remains the semantic viewport truth until the
        // canonical scroll callback classifies a genuine bottomward arrival and
        // atomically replaces it with held-'end'. Legend invokes threshold listeners
        // before that public callback, so withhold following without updating either
        // baseline; the callback must still classify and publish the same arrival.
        if (state.isFollowing && hasLiveKeyedHeldIntent()) return;
        let offsetMoved = context?.offsetMoved;
        if (!isWebFrame) {
            const currentOffset = legendListRef.current?.getState().scroll;
            if (offsetMoved === undefined) {
                offsetMoved =
                    lastObservedScrollOffsetRef.current !== null
                    && typeof currentOffset === 'number'
                    && Number.isFinite(currentOffset)
                    && Math.abs(currentOffset - lastObservedScrollOffsetRef.current) >= 1;
            }
            if (
                lastObservedScrollOffsetRef.current === null
                && typeof currentOffset === 'number'
                && Number.isFinite(currentOffset)
            ) {
                lastObservedScrollOffsetRef.current = currentOffset;
            }
        }
        const pendingCause = context?.pendingCause ?? 'layout';
        const cause = isWebFrame
            ? context?.webMovementFact?.atEndPublicationCause
                ?? (pendingCause === 'command' ? 'command' : 'layout')
            : resolveLegendNativeAtEndPublicationCause({
                dragOrMomentumLive: userScrollIntent.isGestureActive(),
                isFollowing: state.isFollowing,
                offsetMoved: offsetMoved ?? false,
                pendingCause,
                scrollIntentAgeMs: Date.now() - userScrollIntent.lastInputAtMs(),
            });
        if (!emit) return;
        // Publish CHANGES only: geometry ticks (ResizeObserver, layout commits, state
        // listeners) re-observe identical facts at high frequency during streaming, and each
        // redundant publication cascaded into app/sync work (RC-1 storm).
        const lastPublished = lastPublishedAtEndStateRef.current;
        if (
            lastPublished
            && lastPublished.isAtEnd === state.isAtEnd
            && lastPublished.isNearEnd === state.isNearEnd
            && lastPublished.isWithinMaintainScrollAtEndThreshold === state.isWithinMaintainScrollAtEndThreshold
            && lastPublishedAtEndCauseRef.current === cause
        ) {
            return;
        }
        lastPublishedAtEndStateRef.current = state;
        lastPublishedAtEndCauseRef.current = cause;
        emit(state, { cause });
    }, [hasLiveKeyedHeldIntent, heldScrollIntentRef, isWebFrame, latchHeldEndIntent, props.onRendererAtEndChange, readRendererAtEndObservation]);

    const revalidateViewportAfterReveal = useLegendRevealRevalidation({
        isWebFrame,
        legendListRef,
        pendingViewportCauseRef,
        requestHeldIntentSettle,
    });

    const recordViewportHeight = React.useCallback((nextHeight: number) => {
        const previousHeight = lastViewportHeightRef.current;
        lastViewportHeightRef.current = nextHeight;
        if (isWebFrame && props.viewportRetention) {
            if (nextHeight === 0 && previousHeight !== null && previousHeight > 0) {
                cancelWebRetainedViewportCapture();
                // A retained route or phone panel hides this mounted list with display:none.
                // Its zero-size DOM cannot replace the last physically captured reading row.
                const viewport = retainedViewports.get(props.viewportRetention)?.get(props.dataKey);
                hiddenRetainedViewportRef.current = viewport
                    ? { dataKey: props.dataKey, lifetime: props.viewportRetention, viewport }
                    : null;
            } else if (nextHeight > 0 && previousHeight === 0) {
                const hidden = hiddenRetainedViewportRef.current;
                hiddenRetainedViewportRef.current = null;
                if (hidden?.dataKey === props.dataKey && hidden.lifetime === props.viewportRetention) {
                    restoreRetainedViewportRef.current(hidden.viewport, { shownAgain: true });
                }
            }
        }
        if (previousHeight === null || Math.abs(previousHeight - nextHeight) < 1) return;
        advanceMovementEpoch();
        requestHeldIntentSettle();
    }, [advanceMovementEpoch, cancelWebRetainedViewportCapture, isWebFrame, props.dataKey, props.viewportRetention, requestHeldIntentSettle]);

    const recordVisualBottomSlotHeight = React.useCallback((nextHeight: number) => {
        const previousHeight = lastVisualBottomSlotHeightRef.current;
        lastVisualBottomSlotHeightRef.current = nextHeight;
        if (previousHeight === null || Math.abs(previousHeight - nextHeight) < 1) return;
        advanceMovementEpoch();
        requestHeldIntentSettle();
    }, [advanceMovementEpoch, requestHeldIntentSettle]);

    const handleLegendLayout = React.useCallback((event: LayoutChangeEvent) => {
        invalidateNativePhysicalViewportCapture();
        const run = () => {
            scrollActivity.onLayout(event);
            props.onLayout?.(event);
            recordViewportHeight(event.nativeEvent.layout.height);
        };
        if (isWebFrame) withWebTranscriptScrollMetricsScope(run);
        else run();
    }, [invalidateNativePhysicalViewportCapture, isWebFrame, props.onLayout, recordViewportHeight, scrollActivity]);

    const handleVisualBottomSlotLayout = React.useCallback((event: LayoutChangeEvent) => {
        recordVisualBottomSlotHeight(event.nativeEvent.layout.height);
    }, [recordVisualBottomSlotHeight]);

    React.useEffect(() => {
        if (!isWebFrame) return;
        // Arming follows `readWebScrollMetrics` (see there); skip the forced layout read
        // completely when opt-in viewport diagnostics are inactive.
        if (isTranscriptViewportDiagnosticsEnabled()) {
            readWebScrollMetrics();
        }
        return () => disposeTranscriptViewportElementObservers();
    }, [isWebFrame, readWebScrollMetrics]);

    React.useEffect(() => {
        if (!isWebFrame) return undefined;
        const ResizeObserverCtor = globalThis.ResizeObserver;
        if (typeof ResizeObserverCtor !== 'function') return undefined;
        const nativeID = props.frame.rendererOptions.identity.nativeID;
        const identityHost = (
            typeof document !== 'undefined' && nativeID
                ? document.getElementById(nativeID)
                : null
        ) ?? identityHostRef.current as unknown as Element | null;
        const visualBottomSlotHost = visualBottomSlotHostRef.current as unknown as Element | null;
        if (!identityHost && !visualBottomSlotHost) return undefined;
        const observer = new ResizeObserverCtor((entries) => {
            withWebTranscriptScrollMetricsScope(() => {
            let identityHidden = false;
            for (const entry of entries) {
                if (entry.target === identityHost) {
                    const nextHeight = entry.contentRect.height;
                    if (nextHeight === 0) identityHidden = true;
                    recordViewportHeight(nextHeight);
                }
                if (entry.target === visualBottomSlotHost) {
                    recordVisualBottomSlotHeight(entry.contentRect.height);
                }
            }
            if (!identityHidden && lastViewportHeightRef.current !== 0) {
                emitRendererAtEndState();
            }
            });
        });
        if (identityHost) observer.observe(identityHost);
        if (visualBottomSlotHost) observer.observe(visualBottomSlotHost);
        return () => observer.disconnect();
    }, [emitRendererAtEndState, isWebFrame, props.frame.rendererOptions.identity.nativeID, recordViewportHeight, recordVisualBottomSlotHeight]);

    const handleLegendScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        invalidateNativePhysicalViewportCapture();
        cancelWebSettledOffsetReport();
        const cause = pendingViewportCauseRef.current;
        if (isWebFrame) invalidateScopedWebTranscriptScrollMetrics(webScrollableElementRef.current ?? undefined);
        const webMetrics = isWebFrame ? readWebScrollMetrics() : null;
        if (webMetrics) retainWebTranscriptScrollMetricsForFrame(webMetrics);
        withScopedWebTranscriptScrollMetrics(isWebFrame ? webMetrics : null, () => {
        const state = readRendererAtEndObservation(isWebFrame ? webMetrics : undefined)?.state ?? null;
        const webScroll = webMetrics?.scrollTop;
        const nextScrollOffset = isWebFrame && typeof webScroll === 'number' && Number.isFinite(webScroll)
            ? webScroll
            : event.nativeEvent.contentOffset.y;
        scrollActivity.onScroll(nextScrollOffset === event.nativeEvent.contentOffset.y ? event : {
            ...event, nativeEvent: { ...event.nativeEvent, contentOffset: { ...event.nativeEvent.contentOffset, y: nextScrollOffset } },
        });
        // Opt-in diagnostics sample (no-op unless the operator opened the channel). Native
        // has no DOM scroller to intercept, so this observed offset is its only record of
        // viewport movement.
        recordTranscriptScrollSample({
            cause: cause ?? null,
            offset: nextScrollOffset,
            platform: isWebFrame ? 'web' : 'native',
        });
        // Every observed offset, programmatic and restored included; the list is laid out top-down.
        paneHeaderScrollSink?.reportTopDistance(nextScrollOffset);
        const webMovementFact: WebScrollMovementFact | undefined = (() => {
            if (!isWebFrame) return undefined;
            if (!webMetrics) {
                return {
                    atEndPublicationCause: cause === 'command' ? 'command' : 'layout',
                    direction: null,
                    downwardIntent: false,
                    isGenuineUserMovement: false,
                    movedSinceLastObservation: false,
                    upwardIntent: false,
                };
            }
            return props.webDomObservation.observeGenuineScrollMovement({
                distanceFromBottom: Math.max(0, webMetrics.scrollHeight - webMetrics.clientHeight - webMetrics.scrollTop),
                fallbackObservedScrollTop: heldScrollIntentRef.current?.kind === 'end'
                    ? Math.max(0, webMetrics.scrollHeight - webMetrics.clientHeight)
                    : null,
                isTrusted: (event.nativeEvent as NativeScrollEvent & { isTrusted?: boolean }).isTrusted === true,
                metrics: webMetrics,
                pinThresholdPx:
                    webMetrics.clientHeight * props.frame.rendererOptions.continuousFollow.endThresholdRatio,
                semanticContext: {
                    atEndNonUserCause: cause === 'command' ? 'command' : 'layout',
                    // Per-frame ATTRIBUTION takes the unrevocable physical fact only (an open
                    // drag/momentum phase). The bounded post-input continuation is owned by
                    // `pendingUserInput`, which a committed geometry/command boundary revokes —
                    // attribution must stay revocable, liveness must not.
                    isUserInputActive: userScrollIntent.isGestureActive(),
                    nowMs: Date.now(),
                },
                sustainFrames: 2,
            });
        })();
        const previousNativeScrollOffset = isWebFrame ? null : lastObservedScrollOffsetRef.current;
        if (!isWebFrame) lastObservedScrollOffsetRef.current = nextScrollOffset;
        const nativeMovementDirection: 1 | -1 | null =
            previousNativeScrollOffset === null || nextScrollOffset === previousNativeScrollOffset
                ? null
                : nextScrollOffset > previousNativeScrollOffset ? 1 : -1;
        const lastClassifiedNative = lastClassifiedNativeUserScrollRef.current;
        const isNativeUserInertiaContinuation = !isWebFrame
            && cause !== 'user'
            && cause !== 'command'
            && nativeMovementDirection !== null
            && lastClassifiedNative !== null
            && lastClassifiedNative.epoch === nativeMovementEpochRef.current
            && lastClassifiedNative.direction === nativeMovementDirection
            && Date.now() - lastClassifiedNative.atMs <= LEGEND_USER_SCROLL_INERTIA_CONTINUATION_MS
            && !hasPendingHeldIntentCorrection();
        const isNativeClassifiedUserMovement = !isWebFrame
            && (
                (cause === 'user' && nativeMovementDirection !== null)
                || isNativeUserInertiaContinuation
            );
        if (isNativeClassifiedUserMovement && nativeMovementDirection !== null) {
            lastClassifiedNativeUserScrollRef.current = {
                atMs: Date.now(),
                direction: nativeMovementDirection,
                epoch: nativeMovementEpochRef.current,
            };
        }
        const movementDirection = webMovementFact?.direction ?? nativeMovementDirection;
        const isClassifiedUserMovement =
            webMovementFact?.isGenuineUserMovement ?? isNativeClassifiedUserMovement;
        const offsetMoved =
            webMovementFact?.movedSinceLastObservation
            ?? (
                previousNativeScrollOffset !== null
                && Math.abs(previousNativeScrollOffset - nextScrollOffset) >= 1
            );
        if (offsetMoved && isClassifiedUserMovement) {
            // Only genuine USER movement clears the inherited auto-latch suppression
            // guard. Passive web acquisition is independently excluded above; keeping
            // this transition user-owned preserves the remaining native quiet-end latch
            // without granting programmatic jump/prepend/restore movement user authority.
            suppressAutoEndLatchRef.current = false;
        }
        // The settle window covers programmatic held-tail writes on BOTH platforms: their own
        // scroll events must not be classified as user detachment while the transaction runs.
        const heldIntentSettleInFlight = Date.now() <= heldIntentSettleUntilRef.current;
        const movedAwayFromTail = offsetMoved
            && state
            && !state.isAtEnd
            && !state.isNearEnd
            && !state.isWithinMaintainScrollAtEndThreshold;
        const webUserMovedAwayFromTail =
            movedAwayFromTail
            && isWebFrame
            && isClassifiedUserMovement;
        // Does live user input EXPLAIN this movement? Liveness alone is not enough: at the top
        // clamp an upward wheel produces no movement while estimate churn pushes the offset DOWN,
        // and treating that as the reader's abandons the anchor they are reading (live S-D). So it
        // takes an open drag/momentum phase (a thumb drag has no direction until it moves) or raw
        // input asking for THIS direction. When it does hold, it outranks classification for the
        // release decision on every platform: a frame the movement classifier could not attribute
        // is still the reader's while their gesture is live, and re-asserting a hold there is the
        // corrector fighting live input — the mechanism behind the late (>1s post-gesture)
        // unbounded-magnitude write measured on 2026-07-30.
        const userScrollInputExplainsMovement =
            userScrollIntent.isLive(Date.now())
            && (
                userScrollIntent.isGestureActive()
                || (movementDirection !== null && userScrollIntent.lastInputDirection() === movementDirection)
            );
        // READER TAKEOVER ENDS A PLACEMENT MANDATE — and it is a lifecycle fact of the hold,
        // not a side effect of the wheel/keyboard/touch handlers. A driver-armed placement hold
        // (jump landing, `restore-anchor`, entry restore) writes an ABSOLUTE target for its
        // full 10s identity window, and `finishHeldIntentSettle` clears only `entry-restore`
        // (`readEntryPlacementItemId`), so a jump hold is released today purely as a byproduct
        // of an input handler firing — or of `movedAwayFromTail`, which is false for a jump
        // that landed inside the tail thresholds. A web scrollbar-band drag records intent and
        // never calls a release handler at all, so it fell through both (A1 §2, 2026-08-06).
        // The driver named where the row must sit for as long as the READER had not moved it;
        // once they have, the mandate is void and Legend's `maintainVisibleContentPosition`
        // keeps them where they stopped.
        const readerTookOverPlacementHold =
            isWebFrame
            && offsetMoved
            && (isClassifiedUserMovement || userScrollInputExplainsMovement)
            && hasLiveKeyedHeldIntent()
            && isPlacementHeldIntent(heldScrollIntentRef.current);
        if (webUserMovedAwayFromTail || readerTookOverPlacementHold) {
            releaseHeldScrollIntent();
        }
        const keyedLandingDisplacedByRenderer = isWebFrame
            && offsetMoved
            && !isClassifiedUserMovement
            && !userScrollInputExplainsMovement
            && hasLiveKeyedHeldIntent();
        let didRequestSettle = false;
        if (movedAwayFromTail && !webUserMovedAwayFromTail && userScrollInputExplainsMovement) {
            // Web could NEVER reach a release branch before this (`!isWebFrame &&` guarded the
            // only one), so every unattributed frame re-asserted the hold and re-opened the
            // 1500ms settle window. Web now has a better liveness fact than native had when that
            // fork was written, so both platforms release from the same fact.
            releaseHeldScrollIntent();
        } else if (keyedLandingDisplacedByRenderer) {
            // A keyed target can be displaced to the physical end of a target-window slice
            // after its active settle cadence goes quiet. In that state the tail-derived facts
            // below are all true, so "moved away from tail" cannot wake the still-live keyed
            // owner even though DOM truth reports a residual. Legend's own non-user scroll is
            // fresh displacement evidence: resume the existing bounded transaction from it.
            didRequestSettle = true;
            requestHeldIntentSettle();
        } else if (!webUserMovedAwayFromTail && movedAwayFromTail && heldIntentSettleInFlight) {
            // Chromium can emit one final scroll-anchor correction after both the layout
            // notification and the scheduled frame retry. That correction is not a user
            // detach: the interaction wrappers below cancel the held intent first for a
            // real wheel/drag. Reassert from the same renderer-owned tail target.
            didRequestSettle = true;
            requestHeldIntentSettle();
        } else if (
            !webUserMovedAwayFromTail
            && movedAwayFromTail
            && !heldIntentSettleInFlight
        ) {
            // Live input already released above. What remains is STALE evidence, and only native
            // keeps a loose window for it: it has no per-frame movement fact, so a fling whose
            // momentum phase RN never reported still has to count as the reader's. Web has the
            // movement fact plus the liveness fact and needs no stale fallback.
            if (
                !isWebFrame
                && Date.now() - userScrollIntent.lastInputAtMs() <= LEGEND_USER_INPUT_DETACH_WINDOW_MS
            ) {
                releaseHeldScrollIntent();
            } else {
                // This is an external offset rollback (Legend's internal maintain/adjust
                // path replaying a stale basis), not a user detach. Releasing here is
                // symptom 3's terminal mechanism - the held tail must be re-asserted.
                didRequestSettle = true;
                requestHeldIntentSettle();
            }
        } else if (
            offsetMoved
            && isClassifiedUserMovement
            && movementDirection === 1
            && state?.isWithinMaintainScrollAtEndThreshold === true
            && heldScrollIntentRef.current?.kind !== 'end'
        ) {
            // A classified USER movement landing bottomward inside the maintain threshold
            // is a genuine return to the live tail and must re-latch the durable held
            // 'end' intent HERE, REPLACING any keyed reading-anchor hold (the detached
            // branch above re-arms one on this very event, so a keyed-hold guard would
            // make this unreachable — live report 2026-07-22: the surviving anchor hold
            // restored the old position while growth pinned the tail, a two-owner fight
            // that dropped follow a few lines after re-pinning and jiggled the viewport).
            // Passive web at-end observations cannot own this arrival. This canonical
            // downward fact does; upward movement inside the threshold stays a detach
            // start and never latches. Mirrors the jump-to-bottom replacement (scrollToEnd).
            latchHeldEndIntent();
        }
        emitRendererAtEndState({
            offsetMoved,
            pendingCause: cause,
            webMetrics: isWebFrame && !didRequestSettle ? webMetrics : undefined,
            webMovementFact,
        });
        tryAcknowledgeInitialPresentationSettlement();
        // Web capture checks the physical row against the viewport; coalesce detached scroll
        // ticks to scroll-idle settlement (and capture synchronously on unmount/drag-end) so
        // active scrolling never forces synchronous getBoundingClientRect layout reflows.
        if (isWebFrame && props.viewportRetention) {
            if (heldScrollIntentRef.current?.kind === 'end') {
                cancelWebRetainedViewportCapture();
                captureRetainedViewportRef.current();
            } else {
                scheduleWebRetainedViewportCapture();
            }
        }
        if (webMovementFact) {
            props.onScroll?.(event, webMovementFact);
        } else {
            props.onScroll?.(event);
        }
        });
        // Apply the DOM style write AFTER all synchronous scroll observers read geometry so
        // downstream handlers never hit a Read -> Write -> Read forced layout thrash.
        if (webMetrics) preserveWebParkedScrollRange(webMetrics, heldScrollIntentRef.current?.kind === 'end');
        if (pendingViewportCauseRef.current === cause) pendingViewportCauseRef.current = 'layout';
    }, [cancelWebRetainedViewportCapture, cancelWebSettledOffsetReport, emitRendererAtEndState, hasLiveKeyedHeldIntent, hasPendingHeldIntentCorrection, heldIntentSettleUntilRef, heldScrollIntentRef, invalidateNativePhysicalViewportCapture, isWebFrame, latchHeldEndIntent, paneHeaderScrollSink, props.frame.rendererOptions.continuousFollow.endThresholdRatio, props.onScroll, props.onStartReachedThreshold, props.viewportRetention, props.webDomObservation, readRendererAtEndObservation, readWebScrollMetrics, releaseHeldScrollIntent, requestHeldIntentSettle, scheduleWebRetainedViewportCapture, scrollActivity, tryAcknowledgeInitialPresentationSettlement, userScrollIntent]);

    const handleLegendWheel = React.useCallback((event: unknown) => {
        invalidateNativePhysicalViewportCapture();
        lastUserInteractionAtMsRef.current = Date.now();
        if (!isWebFrame) userScrollIntent.recordInput({ atMs: Date.now() });
        if (isWebFrame) {
            withWebTranscriptScrollMetricsScope(() => {
                pendingViewportCauseRef.current = 'user';
                const deltaY = readWheelDeltaY(event);
                const wheelDirection: -1 | 1 | null =
                    typeof deltaY !== 'number' || deltaY === 0 ? null : deltaY > 0 ? 1 : -1;
                userScrollIntent.recordInput({ atMs: Date.now(), direction: wheelDirection });
                props.webDomObservation.recordUserScrollInput({
                    direction: wheelDirection,
                    nowMs: Date.now(),
                });
                const followAffirming =
                    typeof deltaY === 'number'
                    && deltaY > 0
                    && affirmWebHeldEndFromTowardEndInput();
                if (!followAffirming) {
                    releaseHeldScrollIntent();
                }
            });
        }
        props.platformInteractionProps?.onWheel?.(event);
    }, [affirmWebHeldEndFromTowardEndInput, invalidateNativePhysicalViewportCapture, isWebFrame, props.platformInteractionProps, props.webDomObservation, releaseHeldScrollIntent, userScrollIntent]);

    const handleLegendScrollBeginDrag = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        invalidateNativePhysicalViewportCapture();
        lastUserInteractionAtMsRef.current = Date.now();
        pendingViewportCauseRef.current = 'user';
        userScrollIntent.setGestureActive({ active: true, atMs: Date.now(), gesture: 'drag' });
        if (isWebFrame) {
            props.webDomObservation.recordUserScrollInput({
                direction: null,
                nowMs: Date.now(),
            });
        }
        if (!isWebFrame) {
            closeTranscriptRowTouchActions();
            // A genuine native drag is the analog of the web wheel release: it overrides
            // any held-tail intent and cancels the in-flight settle window so the user's drag
            // detaches normally. Ending the drag at the tail re-latches through the next
            // at-end observation.
            releaseHeldScrollIntent();
        }
        props.onScrollBeginDrag?.(event);
    }, [invalidateNativePhysicalViewportCapture, isWebFrame, props.onScrollBeginDrag, props.webDomObservation, releaseHeldScrollIntent, userScrollIntent]);

    const handleLegendScrollEndDrag = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        if (userScrollIntent.isGestureActive()) {
            lastDragEndAtMsRef.current = Date.now();
            lastUserInteractionAtMsRef.current = Date.now();
            userScrollIntent.setGestureActive({ active: false, atMs: Date.now(), gesture: 'drag' });
        }
        if (!isWebFrame) captureRetainedViewportRef.current();
        props.onScrollEndDrag?.(event);
    }, [isWebFrame, props.onScrollEndDrag, userScrollIntent]);

    const handleLegendMomentumScrollBegin = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const nowMs = Date.now();
        if (
            nowMs - lastDragEndAtMsRef.current <= LEGEND_USER_MOMENTUM_CHAIN_WINDOW_MS
            || nowMs - lastUserMomentumEndAtMsRef.current <= LEGEND_USER_MOMENTUM_CHAIN_WINDOW_MS
        ) {
            userScrollIntent.setGestureActive({ active: true, atMs: nowMs, gesture: 'momentum' });
        }
        props.onMomentumScrollBegin?.(event);
    }, [props.onMomentumScrollBegin, userScrollIntent]);

    const handleLegendMomentumScrollEnd = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        if (userScrollIntent.isGestureActive()) {
            lastUserMomentumEndAtMsRef.current = Date.now();
            lastUserInteractionAtMsRef.current = Date.now();
            userScrollIntent.setGestureActive({ active: false, atMs: Date.now(), gesture: 'momentum' });
        }
        if (!isWebFrame) captureRetainedViewportRef.current();
        props.onMomentumScrollEnd?.(event);
    }, [isWebFrame, props.onMomentumScrollEnd, userScrollIntent]);

    const handleLegendTouchStart = React.useCallback((event: unknown) => {
        if (isWebFrame) {
            webTouchVerticalCoordinateRef.current = readTouchVerticalCoordinate(event);
        } else {
            lastUserInteractionAtMsRef.current = Date.now();
        }
        props.platformInteractionProps?.onTouchStart?.(event);
    }, [isWebFrame, props.platformInteractionProps]);

    React.useLayoutEffect(() => {
        emitRendererAtEndState();
        const state = legendListRef.current?.getState();
        if (!state || typeof state.listen !== 'function') return undefined;
        const unlisten = [
            state.listen('isAtEnd', () => emitRendererAtEndState({ pendingCause: pendingViewportCauseRef.current })),
            state.listen('isNearEnd', () => emitRendererAtEndState({ pendingCause: pendingViewportCauseRef.current })),
            state.listen('isWithinMaintainScrollAtEndThreshold', () => emitRendererAtEndState({ pendingCause: pendingViewportCauseRef.current })),
        ];
        return () => {
            for (const dispose of unlisten) dispose();
        };
    }, [
        emitRendererAtEndState,
        props.onRendererAtEndChange,
    ]);

    const notifyViewportInput = React.useCallback((input: TranscriptViewportInputEvidence) => {
        invalidateNativePhysicalViewportCapture();
        lastUserInteractionAtMsRef.current = Date.now();
        pendingViewportCauseRef.current = 'user';
        const verticalDirection =
            input.kind === 'keyboard' || input.kind === 'touch'
                ? input.verticalDirection
                : undefined;
        const inputDirection: -1 | 1 | null =
            verticalDirection === 'toward-end'
                ? 1
                : verticalDirection === 'toward-start' ? -1 : null;
        userScrollIntent.recordInput({ atMs: Date.now(), direction: inputDirection });
        if (isWebFrame) {
            props.webDomObservation.recordUserScrollInput({
                direction: inputDirection,
                nowMs: Date.now(),
            });
        }
        const isTowardEndInput =
            (input.kind === 'keyboard' || input.kind === 'touch')
            && input.verticalDirection === 'toward-end';
        const followAffirmingHeldEndInput =
            isTowardEndInput
            && (
                isWebFrame
                    ? affirmWebHeldEndFromTowardEndInput()
                    : heldScrollIntentRef.current?.kind === 'end'
            );
        if (!followAffirmingHeldEndInput) {
            releaseHeldScrollIntent();
        }
    }, [affirmWebHeldEndFromTowardEndInput, invalidateNativePhysicalViewportCapture, isWebFrame, props.webDomObservation, releaseHeldScrollIntent, userScrollIntent]);
    const handleLegendTouchMove = React.useCallback((event: unknown) => {
        const previousCoordinate = webTouchVerticalCoordinateRef.current;
        const currentCoordinate = readTouchVerticalCoordinate(event);
        if (currentCoordinate) {
            webTouchVerticalCoordinateRef.current = currentCoordinate;
        }
        const verticalDirection = previousCoordinate
            && currentCoordinate
            && previousCoordinate.axis === currentCoordinate.axis
            && previousCoordinate.value !== currentCoordinate.value
            ? currentCoordinate.value < previousCoordinate.value
                ? 'toward-end'
                : 'toward-start'
            : undefined;
        notifyViewportInput({ kind: 'touch', verticalDirection });
        props.platformInteractionProps?.onTouchMove?.(event);
    }, [notifyViewportInput, props.platformInteractionProps]);

    /**
     * Legend answers its mounted window from list state. Before that state exists
     * there is NO measurement — reporting `{0, 0}` here would be indistinguishable
     * from the reader genuinely sitting on the first row, which drags the
     * navigation anchor to the top of the transcript for a frame.
     */
    const readVisibleSourceIndexRange = React.useCallback((): TranscriptRendererVisibleSourceIndexRange | null => {
        const state = legendListRef.current?.getState();
        if (!state) return null;
        // `start`/`end` are Legend's NO-BUFFER window, and it sets them to null
        // whenever its last calculation found no row intersecting the viewport —
        // the viewport parked in an allocation gap or past the measured content
        // end, which is what a target-window replace can leave behind. That is a
        // measured answer, not an unmeasured frame, and nothing recomputes it
        // without a further scroll/data/size event: treating it as "no
        // measurement" freezes navigation on the pre-jump anchor with rows still
        // mounted. The buffered band comes from the same calculation and is the
        // nearest rendered content, so it answers for those frames.
        //
        // Bound: this covers Legend's cached-range recalculation, which rewrites
        // only the no-buffer window and leaves the band intact. Its FULL
        // recalculation rewrites both, and only assigns `endBuffered` once it has
        // found a no-buffer start — so a viewport intersecting no row there leaves
        // no band either and this still reports unmeasured. Verified against the
        // installed @legendapp/list 3.3.3.
        const start = Number.isFinite(state.start) ? state.start : state.startBuffered;
        const end = Number.isFinite(state.end) ? state.end : state.endBuffered;
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
        const startIndex = toSourceIndex(start, dataLength, projectChronologicalIndex);
        const endIndex = toSourceIndex(end, dataLength, projectChronologicalIndex);
        return {
            startIndex: Math.min(startIndex, endIndex),
            endIndex: Math.max(startIndex, endIndex),
            newestFirst: projectChronologicalIndex,
        };
    }, [dataLength, projectChronologicalIndex]);

    const retainedEntryIndex = retainedEntry?.anchor
        ? data.findIndex((item, index) => props.keyExtractor(item, resolveSourceIndex(index)) === retainedEntry.anchor?.itemId)
        : -1;
    const restoreRetainedViewport = React.useCallback((snapshot: RetainedViewport, options?: Readonly<{ shownAgain?: boolean }>) => {
        if (snapshot.isPinned) {
            scrollRendererToEnd({ animated: false });
            return;
        }
        const index = data.findIndex((item, index) => props.keyExtractor(item, resolveSourceIndex(index)) === snapshot.anchor.itemId);
        if (index < 0) return;
        // Restore against the same Legend container used to capture the reading row.
        // Discussion rows do not carry the Session transcript's DOM anchor marker.
        holdIndexTarget(index, snapshot.anchor.itemOffsetPx, 0, {
            ...snapshot.anchor,
            reason: 'entry-restore',
        });
        if (options?.shownAgain) {
            // While hidden, Legend read offset 0 and drew the first rows. A mount brings the reading row through
            // its initial index; a list shown again has to ask for it, or the hold waits for a row nobody draws.
            pendingViewportCauseRef.current = 'command';
            settleLegendScroll(legendListRef.current?.scrollToIndex({
                animated: false, index, viewOffset: snapshot.anchor.itemOffsetPx, viewPosition: 0,
            }), requestHeldIntentSettle);
            return;
        }
        requestHeldIntentSettle({ deferFirstVerification: true });
    }, [data, holdIndexTarget, props.keyExtractor, requestHeldIntentSettle, resolveSourceIndex, scrollRendererToEnd]);
    useCommittedTranscriptRef(restoreRetainedViewportRef, restoreRetainedViewport);
    const observeRetainedEntrySettlementRef = React.useRef(observeInitialPresentationSettlement);
    useCommittedTranscriptRef(observeRetainedEntrySettlementRef, observeInitialPresentationSettlement);
    const [retainedWebPlacement, setRetainedWebPlacement] = React.useState(() => (
        isWebFrame && retainedEntry?.anchor && retainedEntryIndex >= 0
            ? { entry: retainedEntry, seed: { index: retainedEntryIndex, viewOffset: retainedEntry.anchor.itemOffsetPx }, pending: true }
            : null
    ));
    const retainedWebMount = retainedWebPlacement?.entry === retainedEntry ? retainedWebPlacement : null;
    const placingRetainedWebEntry = retainedWebMount?.pending === true;
    const canConsumeRetainedEntry = isWebFrame || retainedEntryIndex >= 0;
    React.useLayoutEffect(() => {
        if (!retainedEntry?.anchor || !canConsumeRetainedEntry) return;
        if (restoredEntryRef.current !== retainedEntry) {
            // A web remount gets one initial placement. A row arriving after first paint
            // belongs to the live list and cannot open another presentation hold.
            restoredEntryRef.current = retainedEntry;
            if (!isWebFrame || placingRetainedWebEntry) restoreRetainedViewportRef.current(retainedEntry);
        }
        // Observe again whenever this effect is set up again, so a placing list is always shown.
        if (!isWebFrame || !placingRetainedWebEntry) return;
        return observeRetainedEntrySettlementRef.current({
            dataKey: props.dataKey,
            revision: 0,
            onSettled: () => setRetainedWebPlacement(current => current?.pending ? { ...current, pending: false } : current),
        });
    }, [canConsumeRetainedEntry, isWebFrame, placingRetainedWebEntry, props.dataKey, retainedEntry]);

    const captureRetainedViewport = React.useCallback(() => {
        const lifetime = props.viewportRetention;
        if (!lifetime || hasActiveEntryPlacement()
            || (retainedEntry?.anchor && restoredEntryRef.current !== retainedEntry)) return;
        const save = (snapshot: RetainedViewport) => {
            let entries = retainedViewports.get(lifetime);
            if (!entries) {
                entries = new Map();
                retainedViewports.set(lifetime, entries);
            }
            entries.set(props.dataKey, snapshot);
        };
        if (heldScrollIntentRef.current?.kind === 'end') {
            save({ isPinned: true, anchor: null });
            return;
        }
        if (!isWebFrame) {
            const savePhysical = (capture: TranscriptRendererNativePhysicalViewportCapture | null) => {
                if (capture) save({ isPinned: false, anchor: {
                    kind: 'item', itemId: capture.itemKey, messageId: null, itemOffsetPx: capture.itemOffsetPx,
                } });
            };
            const observed = observeNativePhysicalViewport({ focusOffsetPx: 0, onComplete: savePhysical });
            if (observed.status === 'captured') savePhysical(observed.capture);
            return;
        }
        const state = legendListRef.current?.getState();
        const metrics = withWebTranscriptScrollElementOnly(readWebScrollMetrics);
        if (!state || !metrics || !Number.isFinite(state.start)) return;
        const viewport = metrics.element.getBoundingClientRect();
        if (viewport.height <= 0) return;
        const captureVisibleRow = (index: number): boolean => {
            const item = data[index];
            const element = state.elementAtIndex?.(index) as unknown as HTMLElement | null;
            if (item === undefined || typeof element?.getBoundingClientRect !== 'function') return false;
            const row = element.getBoundingClientRect();
            const itemOffsetPx = row.top - viewport.top;
            if (!Number.isFinite(itemOffsetPx) || row.bottom <= viewport.top || row.top >= viewport.bottom) return false;
            save({ isPinned: false, anchor: {
                kind: 'item', itemId: props.keyExtractor(item, resolveSourceIndex(index)), messageId: null,
                itemOffsetPx,
            } });
            return true;
        };
        if (captureVisibleRow(state.start)) return;
        // The browser moves before its scroll event updates Legend's window. A non-visible
        // state.start preserves pixels against the wrong message when intervening rows grow.
        // Read only mounted rows in the existing virtual buffer, never the full history.
        if (!Number.isFinite(state.startBuffered) || !Number.isFinite(state.endBuffered)) return;
        for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
            if (index !== state.start && captureVisibleRow(index)) return;
        }
    }, [data, hasActiveEntryPlacement, heldScrollIntentRef, isWebFrame, observeNativePhysicalViewport, props.dataKey, props.keyExtractor, props.viewportRetention, readWebScrollMetrics, resolveSourceIndex, retainedEntry]);
    useCommittedTranscriptRef(captureRetainedViewportRef, captureRetainedViewport);
    React.useLayoutEffect(() => () => {
        cancelWebRetainedViewportCapture();
        captureRetainedViewportRef.current();
    }, [cancelWebRetainedViewportCapture, props.dataKey, props.viewportRetention]);

    React.useImperativeHandle(ref, (): TranscriptListShellRef<TItem> => ({
        armVisibleAnchorHold,
        beginExplicitJumpTakeover,
        hasActiveEntryPlacement,
        hasLiveWebHold,
        observeInitialPresentationSettlement,
        releaseWebHeldIntent: () => {
            invalidateUserInertiaContinuation();
            // Mark the explicit navigation takeover before releasing the tail owner.
            // Passive web observations are independently barred from reacquiring end;
            // genuine user movement or an explicit tail command clears this shared
            // lifecycle guard.
            suppressAutoEndLatchRef.current = true;
            releaseHeldScrollIntent();
        },
        notifyViewportGeometryChanged: () => {
            advanceMovementEpoch();
            requestHeldIntentSettle();
        },
        observeNativePhysicalViewport,
        revalidateViewportAfterReveal,
        notifyViewportInput,
        computeVisibleIndices: () => {
            const state = legendListRef.current?.getState();
            if (!state) return { startIndex: 0, endIndex: 0 };
            const startIndex = toSourceIndex(state.start, dataLength, projectChronologicalIndex);
            const endIndex = toSourceIndex(state.end, dataLength, projectChronologicalIndex);
            return {
                startIndex: Math.min(startIndex, endIndex),
                endIndex: Math.max(startIndex, endIndex),
            };
        },
        readVisibleSourceIndexRange,
        getAbsoluteLastScrollOffset: () => {
            return legendListRef.current?.getState().scroll ?? 0;
        },
        getFirstVisibleIndex: () => {
            const start = legendListRef.current?.getState().start ?? 0;
            return toSourceIndex(start, dataLength, projectChronologicalIndex);
        },
        getScrollableNode: () => {
            const direct = legendListRef.current?.getScrollableNode?.();
            if (direct) return direct;
            if (!isWebFrame || typeof document === 'undefined' || typeof window === 'undefined') return null;
            const nativeID = props.frame.rendererOptions.identity.nativeID;
            const root = nativeID ? document.getElementById(nativeID) : null;
            const element = resolveWebTranscriptScrollElement({
                root,
                scrollElement: null,
                cachedElement: webScrollableElementRef.current,
                win: window,
                minOverflowPx: 0,
                allowRootFallback: true,
            });
            if (element) webScrollableElementRef.current = element;
            return element;
        },
        getLayout: (index) => {
            const state = legendListRef.current?.getState();
            const legendIndex = toLegendIndex(index, dataLength, projectChronologicalIndex);
            const y = state?.positionAtIndex?.(legendIndex);
            const height = state?.sizeAtIndex?.(legendIndex);
            if (typeof y !== 'number' || typeof height !== 'number') return undefined;
            if (!Number.isFinite(y) || !Number.isFinite(height)) return undefined;
            return { x: 0, y, width: 0, height };
        },
        readNativeFindMarkTop: (index) => {
            const current = nativeFindMarkRef.current;
            if (current?.index !== index) return null;
            const legendIndex = toLegendIndex(index, dataLength, projectChronologicalIndex);
            const rowHost = legendListRef.current?.getState().elementAtIndex?.(legendIndex) as View | null | undefined;
            return rowHost ? readNativeFindMarkPlace(current.mark, rowHost)?.y ?? null : null;
        },
        holdWebEntryAnchor,
        scrollToEnd: (params) => {
            invalidateNativePhysicalViewportCapture();
            scrollRendererToEnd(params);
        },
        scrollToIndex: (params) => {
            invalidateNativePhysicalViewportCapture();
            const { context, ...legendParams } = params;
            const entryAnchor = context?.kind === 'entry-placement' ? context.anchor : undefined;
            if (isWebFrame && entryAnchor) {
                // The keyed hold materializes the row once the DOM can reach it.
                holdWebEntryAnchor(entryAnchor);
                return;
            }
            invalidateUserInertiaContinuation();
            const legendIndex = toLegendIndex(params.index, dataLength, projectChronologicalIndex);
            holdIndexTarget(legendIndex, params.viewOffset ?? 0, params.viewPosition ?? 0, entryAnchor);
            pendingViewportCauseRef.current = 'command';
            settleLegendScroll(legendListRef.current?.scrollToIndex({
                ...legendParams,
                index: legendIndex,
            }), requestHeldIntentSettle);
        },
        scrollToOffset: (params) => {
            invalidateNativePhysicalViewportCapture();
            invalidateUserInertiaContinuation();
            pendingViewportCauseRef.current = 'command';
            settleLegendScroll(legendListRef.current?.scrollToOffset(params));
        },
    }), [advanceMovementEpoch, armVisibleAnchorHold, beginExplicitJumpTakeover, dataLength, hasActiveEntryPlacement, hasLiveWebHold, holdIndexTarget, holdWebEntryAnchor, invalidateNativePhysicalViewportCapture, invalidateUserInertiaContinuation, isWebFrame, notifyViewportInput, observeInitialPresentationSettlement, observeNativePhysicalViewport, projectChronologicalIndex, readVisibleSourceIndexRange, readWebScrollMetrics, requestHeldIntentSettle, revalidateViewportAfterReveal, scrollRendererToEnd]);

    const revealNativeItem = React.useCallback((index: number, node: View) => {
        if (isWebFrame || !nativeItemRevealRef.current.onReveal) return;
        const identity = nativePhysicalViewportIdentityRef.current;
        const item = identity.sourceData[index];
        if (item === undefined) return;
        const itemKey = identity.keyExtractor(item, index);
        const legendIndex = toLegendIndex(index, identity.dataLength, identity.projectChronologicalIndex);
        const rowHost = legendListRef.current?.getState().elementAtIndex?.(legendIndex) as View | null | undefined;
        if (!rowHost) return;
        let cancelled = false;
        // Fabric accepts the native row ref, not a numeric scrollable handle. Measuring within
        // that row keeps the result in the existing jump owner's item-offset coordinate space.
        node.measureLayout(rowHost, (_x, top) => {
            const current = nativePhysicalViewportIdentityRef.current;
            const currentItem = current.sourceData[index];
            if (cancelled || !Number.isFinite(top) || current.dataKey !== identity.dataKey
                || currentItem === undefined || current.keyExtractor(currentItem, index) !== itemKey
                || legendListRef.current?.getState().elementAtIndex?.(legendIndex) !== rowHost) return;
            const { onReveal, clearancePx } = nativeItemRevealRef.current;
            onReveal?.({ index, itemOffsetPx: clearancePx - top });
        });
        return () => { cancelled = true; };
    }, [isWebFrame]);

    const onNativeFindMark = React.useCallback((index: number, mark: NativeFindMark) => {
        const current = { index, mark };
        nativeFindMarkRef.current = current;
        return () => { if (nativeFindMarkRef.current === current) nativeFindMarkRef.current = null; };
    }, []);

    // Each mounted cell subscribes to its own element (legend/cellStore): a new row renderer or new data
    // redraws only the cells whose element changed, never Legend's Container/PositionView of the rest.
    const [cellStore] = React.useState(() => createTranscriptCellStore<TItem>());
    const cellSource = React.useMemo<TranscriptCellSource<TItem>>(() => ({
        data: props.data,
        keyExtractor: props.keyExtractor,
        renderCell: (item, sourceIndex, itemKey) => (
            <TranscriptRendererRowContentDemandProvider itemKey={itemKey}>
              <TranscriptNativeItemRevealProvider index={sourceIndex} reveal={revealNativeItem} onFindMark={onNativeFindMark}>
                {props.renderItem({
                    item,
                    index: sourceIndex,
                    separators: TRANSCRIPT_ROW_SEPARATORS,
                })}
              </TranscriptNativeItemRevealProvider>
            </TranscriptRendererRowContentDemandProvider>
        ),
        inputs: [props.renderItem, revealNativeItem],
    }), [onNativeFindMark, props.data, props.keyExtractor, props.renderItem, revealNativeItem]);
    const renderItem = React.useCallback<NonNullable<LegendListProps<TItem>['renderItem']>>((info) => {
        const sourceIndex = toSourceIndex(info.index, dataLength, projectChronologicalIndex);
        const itemKey = props.keyExtractor(info.item, sourceIndex);
        cellStore.noteIndex(itemKey, sourceIndex);
        return <TranscriptLegendCell store={cellStore} itemKey={itemKey} />;
    }, [cellStore, dataLength, projectChronologicalIndex, props.keyExtractor]);
    const handleLegendViewableItemsChanged = React.useCallback<NonNullable<LegendListProps<TItem>['onViewableItemsChanged']>>((info) => {
        contentDemand.publish(info.viewableItems.filter((token) => token.isViewable).map((token) => token.key));
        props.onViewableItemsChanged?.({
            viewableItems: toSourceViewabilityTokens(
                info.viewableItems,
                props.data,
                projectChronologicalIndex,
            ),
            changed: toSourceViewabilityTokens(
                info.changed,
                props.data,
                projectChronologicalIndex,
            ),
        });
    }, [contentDemand, props.data, props.onViewableItemsChanged, projectChronologicalIndex]);

    const handleLegendStartReached = React.useCallback(() => {
        // A live PLACEMENT hold keeps its identity through the prepend this trigger loads: a
        // reader dwelling at the top outlives the 10s identity window, and the prepend would
        // then land against an expired, unenforceable landing mandate (live report
        // 2026-07-23). Refreshing expiry adopts no geometry.
        //
        // The refresh REPLACES the intent object, and every corrector baseline keys on it by
        // reference, so it must never carry a stabilization hold: doing so turned the
        // misalignment the hold had already adopted back into a fresh residual and wrote the
        // reader backwards. There is no stabilization hold to carry any more — Legend's MVCP
        // owns the prepend (measured: a 600px prepend holds a detached reader's anchor within
        // 1px, `legendListRenderer.real.integration.test.tsx`).
        const held = heldScrollIntentRef.current;
        if (held !== null && held.kind !== 'end') {
            heldScrollIntentRef.current = { ...held, identityExpiresAtMs: Date.now() + LEGEND_HELD_TARGET_IDENTITY_MS };
            if (isWebFrame && hasActiveEntryPlacement()) requestHeldIntentSettle({ deferFirstVerification: true });
        }
        props.onStartReached?.();
    }, [hasActiveEntryPlacement, heldScrollIntentRef, isWebFrame, props.onStartReached, requestHeldIntentSettle]);

    const handleLegendItemSizeChanged = React.useCallback(() => {
        invalidateNativePhysicalViewportCapture();
        advanceMovementEpoch();
        emitSynthesizedContentSize({ forceOffsetSync: true });
        requestHeldIntentSettle({ deferFirstVerification: true });
    }, [advanceMovementEpoch, emitSynthesizedContentSize, invalidateNativePhysicalViewportCapture, requestHeldIntentSettle]);
    React.useLayoutEffect(() => {
        if (!hasCommittedHeldTailDataRevisionRef.current) {
            hasCommittedHeldTailDataRevisionRef.current = true;
            // The WebDom observation is mounted above keyed renderer/session shells on some
            // surfaces. A new renderer mount is therefore itself a logical movement epoch even
            // though there is no initial held target to settle.
            advanceMovementEpoch();
            return;
        }
        advanceMovementEpoch();
        requestHeldIntentSettle();
    }, [advanceMovementEpoch, heldTailDataRevision, props.data, props.dataKey, props.extraData, requestHeldIntentSettle]);
    const visualBottomSlot = toLegendSlot(projectChronologicalIndex ? props.header : props.footer);
    React.useLayoutEffect(() => {
        if (!hasCommittedVisualBottomSlotRef.current) {
            hasCommittedVisualBottomSlotRef.current = true;
            previousVisualBottomSlotRef.current = visualBottomSlot;
            return;
        }
        const changed = previousVisualBottomSlotRef.current !== visualBottomSlot;
        previousVisualBottomSlotRef.current = visualBottomSlot;
        if (changed) {
            advanceMovementEpoch();
            requestHeldIntentSettle();
        }
    }, [advanceMovementEpoch, requestHeldIntentSettle, visualBottomSlot]);
    // The end room (`endRoomPx`): on web the content container's bottom margin, which the browser adds to the
    // scroller's extent but no size Legend counts includes (Legend reads padding, not margin, and measures its viewport
    // and rows), so tail alignment and end maintenance keep every row where it was (owner 12-02, "Nothing moves").
    // Native scrollers measure their content, so there the room stays a spacer after the visual bottom slot.
    const endRoomPx = props.endRoomPx !== undefined && props.endRoomPx > 0 ? props.endRoomPx : 0;
    // Room already there when the list mounts (a phone's companion pet) is layout: as padding Legend counts it, so the
    // list opens, and follows, with its last row clear of what floats there. It stays for this list, whatever leaves
    // later; only room that comes later is the margin.
    const [openingEndRoomPx] = React.useState(endRoomPx);
    const legendContentContainerStyle = React.useMemo(() => {
        if (!isWebFrame) return undefined;
        const laterEndRoomPx = Math.max(0, endRoomPx - openingEndRoomPx);
        if (openingEndRoomPx === 0 && laterEndRoomPx === 0) return undefined;
        return {
            ...(openingEndRoomPx > 0 ? { paddingBottom: openingEndRoomPx } : {}),
            ...(laterEndRoomPx > 0 ? { marginBottom: laterEndRoomPx } : {}),
        };
    }, [endRoomPx, isWebFrame, openingEndRoomPx]);
    const nativeEndRoomPx = isWebFrame ? 0 : endRoomPx;
    const legendVisualBottomSlot = React.useMemo<LegendListProps<TItem>['ListFooterComponent']>(() => (
        visualBottomSlot || nativeEndRoomPx > 0 ? (
            isWebFrame ? (
                <View ref={visualBottomSlotHostRef} onLayout={handleVisualBottomSlotLayout}>
                    {visualBottomSlot}
                </View>
            ) : (
                // The spacer stays mounted (zero tall without end room), so the slot never remounts as room comes and goes.
                <View ref={visualBottomSlotHostRef} onLayout={handleVisualBottomSlotLayout}>
                    {visualBottomSlot}
                    <View style={{ height: nativeEndRoomPx }} />
                </View>
            )
        ) : null
    ), [handleVisualBottomSlotLayout, isWebFrame, nativeEndRoomPx, visualBottomSlot]);

    const recordUserInteraction = React.useCallback(() => {
        lastUserInteractionAtMsRef.current = Date.now();
    }, []);
    // A web scrollbar drag carries no wheel/keyboard/touch evidence — only a pointer
    // press on the scroller itself (content presses target a descendant) with its
    // offset inside the scrollbar band beyond the client box. Without classifying it,
    // the drag's scroll movement reads as an external rollback and the held tail
    // drags the user back to the bottom (live capture 2026-07-20).
    const isWebScrollbarBandPress = React.useCallback((event: unknown): boolean => {
        if (!isWebFrame) return false;
        const element = webScrollableElementRef.current;
        if (!element) return false;
        const candidate = (event as { nativeEvent?: unknown } | null)?.nativeEvent ?? event;
        const press = candidate as { offsetX?: unknown; offsetY?: unknown; target?: unknown } | null;
        if (!press || press.target !== element) return false;
        // "Beyond the client box" is only meaningful against a box that was MEASURED. An
        // unmeasured axis reads 0 (collapsed/hidden pane, pre-layout frame), and `offset >= 0`
        // is true for every press — which turned an ordinary press on the scroller into a
        // scrollbar drag: gesture active, user scroll input recorded, initial-scroll
        // preservation cancelled, and the corrector suppressed until pointerup.
        const isBeyondMeasuredExtent = (offset: unknown, contentExtent: number): boolean => (
            typeof offset === 'number'
            && Number.isFinite(contentExtent)
            && contentExtent > 0
            && offset >= contentExtent
        );
        return isBeyondMeasuredExtent(press.offsetX, element.clientWidth)
            || isBeyondMeasuredExtent(press.offsetY, element.clientHeight);
    }, [isWebFrame]);
    const endWebScrollbarDrag = React.useCallback(() => {
        const cleanup = webScrollbarDragCleanupRef.current;
        webScrollbarDragCleanupRef.current = null;
        cleanup?.();
        if (!userScrollIntent.isGestureActive()) return;
        lastDragEndAtMsRef.current = Date.now();
        lastUserInteractionAtMsRef.current = Date.now();
        userScrollIntent.setGestureActive({ active: false, atMs: Date.now(), gesture: 'drag' });
        if (isWebFrame && props.viewportRetention) {
            cancelWebRetainedViewportCapture();
            captureRetainedViewportRef.current();
        }
    }, [cancelWebRetainedViewportCapture, isWebFrame, props.viewportRetention, userScrollIntent]);
    const beginWebScrollbarDrag = React.useCallback(() => {
        lastUserInteractionAtMsRef.current = Date.now();
        pendingViewportCauseRef.current = 'user';
        props.webDomObservation.recordUserScrollInput({
            direction: null,
            nowMs: Date.now(),
        });
        userScrollIntent.setGestureActive({ active: true, atMs: Date.now(), gesture: 'drag' });
        cancelLegendScroll();
        if (webScrollbarDragCleanupRef.current) return;
        const listenerHost = globalThis.window ?? globalThis;
        if (typeof listenerHost.addEventListener !== 'function') return;
        const onRelease = () => endWebScrollbarDrag();
        listenerHost.addEventListener('pointerup', onRelease);
        listenerHost.addEventListener('pointercancel', onRelease);
        listenerHost.addEventListener('mouseup', onRelease);
        webScrollbarDragCleanupRef.current = () => {
            listenerHost.removeEventListener('pointerup', onRelease);
            listenerHost.removeEventListener('pointercancel', onRelease);
            listenerHost.removeEventListener('mouseup', onRelease);
        };
    }, [cancelLegendScroll, endWebScrollbarDrag, props.webDomObservation, userScrollIntent]);
    React.useEffect(() => () => {
        webScrollbarDragCleanupRef.current?.();
        webScrollbarDragCleanupRef.current = null;
    }, []);
    const handleLegendMouseDown = React.useCallback((event: unknown) => {
        recordUserInteraction();
        if (isWebScrollbarBandPress(event)) beginWebScrollbarDrag();
        props.platformInteractionProps?.onMouseDown?.(event);
    }, [beginWebScrollbarDrag, isWebScrollbarBandPress, props.platformInteractionProps, recordUserInteraction]);
    const handleLegendPointerDown = React.useCallback((event: unknown) => {
        recordUserInteraction();
        if (isWebScrollbarBandPress(event)) beginWebScrollbarDrag();
        props.platformInteractionProps?.onPointerDown?.(event);
    }, [beginWebScrollbarDrag, isWebScrollbarBandPress, props.platformInteractionProps, recordUserInteraction]);
    // Only newest-first chronological projection depends on `dataLength`; on standard-order frames
    // (web), keeping this constant preserves all four Legend callback identities across tail appends.
    const indexProjectionDataLength = projectChronologicalIndex ? dataLength : 0;
    const legendKeyExtractor = React.useCallback(
        (item: TItem, index: number) => props.keyExtractor(
            item,
            toSourceIndex(index, indexProjectionDataLength, projectChronologicalIndex),
        ),
        [indexProjectionDataLength, projectChronologicalIndex, props.keyExtractor],
    );
    const legendGetItemType = React.useMemo<LegendListProps<TItem>['getItemType']>(() => (
        props.getItemType
            ? (item, index) => {
                const type = props.getItemType?.(
                    item,
                    toSourceIndex(index, indexProjectionDataLength, projectChronologicalIndex),
                    props.extraData,
                );
                return typeof type === 'number' ? String(type) : type;
            }
            : undefined
    ), [indexProjectionDataLength, projectChronologicalIndex, props.extraData, props.getItemType]);
    const legendGetEstimatedItemSize = React.useMemo<LegendListProps<TItem>['getEstimatedItemSize']>(() => (
        props.getEstimatedItemSize
            ? (item, index) => props.getEstimatedItemSize?.(
                item,
                toSourceIndex(index, indexProjectionDataLength, projectChronologicalIndex),
                props.extraData,
            )
            : undefined
    ), [indexProjectionDataLength, projectChronologicalIndex, props.extraData, props.getEstimatedItemSize]);
    const legendGetItemSizeVersion = React.useMemo<LegendListProps<TItem>['getItemSizeVersion']>(() => (
        props.getItemSizeVersion
            ? (item, index) => props.getItemSizeVersion?.(
                item,
                toSourceIndex(index, indexProjectionDataLength, projectChronologicalIndex),
                props.extraData,
            )
            : undefined
    ), [indexProjectionDataLength, projectChronologicalIndex, props.extraData, props.getItemSizeVersion]);
    const propsOnLoadRef = React.useRef(props.onLoad);
    propsOnLoadRef.current = props.onLoad;
    const legendOnLoad = React.useCallback<NonNullable<LegendListProps<TItem>['onLoad']>>((info) => {
        emitSynthesizedContentSize({ forceOffsetSync: true });
        requestHeldIntentSettle();
        propsOnLoadRef.current?.(info);
    }, [emitSynthesizedContentSize, requestHeldIntentSettle]);
    const heldEndOwnership = hasHeldEndPositioningOwnership();
    React.useLayoutEffect(() => {
        if (!isWebFrame || typeof document === 'undefined' || typeof window === 'undefined') return;
        let element: HTMLElement | null;
        if (heldEndOwnership) {
            // While bottom-following, minHeight resets to '100%' without reading scrollTop/scrollHeight/clientHeight.
            const nativeID = props.frame.rendererOptions.identity.nativeID;
            const legendScrollNode = legendListRef.current?.getScrollableNode?.();
            const root = nativeID
                ? document.getElementById(nativeID)
                : typeof HTMLElement !== 'undefined' && legendScrollNode instanceof HTMLElement
                    ? legendScrollNode
                    : null;
            element = resolveWebTranscriptScrollElement({
                root,
                scrollElement: legendScrollNode,
                cachedElement: webScrollableElementRef.current,
                win: window,
                minOverflowPx: 0,
                allowRootFallback: true,
            });
            if (!element) return;
            webScrollableElementRef.current = element;
            preserveWebParkedScrollRangeForElement(element, 0, true);
        } else {
            const metrics = readWebScrollMetrics();
            if (!metrics) return;
            element = metrics.element;
            preserveWebParkedScrollRange(metrics, false);
        }
        return () => {
            resetWebParkedScrollRangeForElement(element);
        };
    }, [heldEndOwnership, isWebFrame, props.dataKey, props.frame.rendererOptions.identity.nativeID, readWebScrollMetrics]);
    const legendMaintainScrollAtEnd = React.useMemo<LegendListProps<TItem>['maintainScrollAtEnd']>(() => (
        heldEndOwnership
            ? {
                animated: false,
                isMaintainingScrollAtEnd: () => heldScrollIntentRef.current?.kind === 'end',
            }
            : false
    ), [heldEndOwnership, heldScrollIntentRef]);
    const retainedAnchorOffsetPx = retainedEntry?.anchor?.itemOffsetPx;
    const startedAtEnd = React.useRef(initialPlacementAtEnd).current;
    const legendInitialScrollIndex = React.useMemo(() => {
        // Clearing Legend's last startup input replays its saved web contentOffset.
        // An end mount has precedence over the index. Keep a start seed when its
        // live window switches to an older target so the old offset cannot replay.
        if (isWebFrame) return retainedWebMount?.seed ?? (startedAtEnd ? 0 : undefined);
        return retainedEntryIndex >= 0 && retainedAnchorOffsetPx !== undefined
            ? { index: retainedEntryIndex, viewOffset: retainedAnchorOffsetPx }
            : undefined;
    }, [isWebFrame, retainedWebMount?.seed, retainedEntryIndex, retainedAnchorOffsetPx, startedAtEnd]);
    const legendListHeaderSlot = toLegendSlot(projectChronologicalIndex ? props.footer : props.header);
    const isSidechain = props.frame.capability.kind === 'sidechain';
    const shortContentAt = props.frame.rendererOptions.shortContentAt;
    const keyboardDismissMode = props.frame.rendererOptions.interaction.keyboardDismissMode;
    const keyboardShouldPersistTaps = props.frame.rendererOptions.interaction.keyboardShouldPersistTaps;
    const maintainScrollAtEndThreshold = props.frame.rendererOptions.continuousFollow.endThresholdRatio;
    const scrollEventThrottle = props.frame.rendererOptions.interaction.scrollEventThrottle;

    const legendProps = React.useMemo<LegendListProps<TItem>>(() => {
        const legendPlatformInteractionProps = {
            ...props.platformInteractionProps,
            onMouseDown: isWebFrame ? handleLegendMouseDown : props.platformInteractionProps?.onMouseDown,
            onPointerDown: isWebFrame ? handleLegendPointerDown : props.platformInteractionProps?.onPointerDown,
            onTouchMove: isWebFrame ? handleLegendTouchMove : props.platformInteractionProps?.onTouchMove,
            onTouchStart: handleLegendTouchStart,
            onWheel: isWebFrame ? handleLegendWheel : props.platformInteractionProps?.onWheel,
        };
        // Legend forwards React Native interaction and lifecycle props to its web
        // scroll div, where React rejects them as unknown DOM props. Web interaction
        // is owned by the DOM handlers above; preserve these contracts only on native.
        const nativeScrollInteractionAndLifecycleProps = isWebFrame
            ? {}
            : {
                keyboardDismissMode,
                keyboardShouldPersistTaps,
                onMomentumScrollBegin: handleLegendMomentumScrollBegin,
                onMomentumScrollEnd: handleLegendMomentumScrollEnd,
                onScrollBeginDrag: handleLegendScrollBeginDrag,
                onScrollEndDrag: handleLegendScrollEndDrag,
            };
        return {
            ...legendPlatformInteractionProps,
            ...nativeScrollInteractionAndLifecycleProps,
            style: LEGEND_LIST_STYLE,
            contentContainerStyle: legendContentContainerStyle,
            // Tail alignment only pads content shorter than the page; once it fills, both read the same.
            alignItemsAtEnd: shortContentAt === 'end',
            ...(isWebFrame && isSidechain ? { showsHorizontalScrollIndicator: false } : {}),
            data,
            dataKey: props.dataKey,
            dataVersion: legendDataVersion,
            estimatedItemSize: LEGEND_TRANSCRIPT_ESTIMATED_ITEM_SIZE_PX,
            extraData: props.extraData,
            getItemType: legendGetItemType,
            getEstimatedItemSize: legendGetEstimatedItemSize,
            getItemSizeVersion: legendGetItemSizeVersion,
            // Continuous tail maintenance belongs to Legend, but initial placement must respect the
            // app-owned discrete entry intent. A released/anchored entry starts away from the tail so
            // entry restore can consume its saved anchor before any at-end observation clears it.
            initialScrollAtEnd: initialPlacementAtEnd,
            initialScrollIndex: legendInitialScrollIndex,
            keyExtractor: legendKeyExtractor,
            // Shell header/footer are FRAME LIST-SPACE slots. On
            // newest-first frames the shell `header` slot (data-start) appears at the VISUAL
            // BOTTOM — that is where callers put the composer keyboard-inset spacer. This adapter
            // re-projects data to chronological standard space, so the slots must be re-projected
            // with it: header -> visual bottom (ListFooterComponent), footer -> visual top
            // (ListHeaderComponent). Without this, the inset spacer renders at the top and the
            // last row lays out under the floating composer (native occlusion, live-measured
            // ~130pt on 2026-07-08). Oldest-first frames already are standard space: no swap.
            ListFooterComponent: legendVisualBottomSlot,
            ListHeaderComponent: legendListHeaderSlot,
            // Legend evaluates `withinPhysicalThreshold || isMaintainingScrollAtEnd()` — an OR, so
            // a false predicate cannot veto maintenance while the viewport is still near the tail.
            // The outer gate is therefore the only thing that can withhold maintenance from a
            // detached reader, a keyed restore or a post-jump landing: omit maintenance entirely
            // until held-end is the live positioning owner. Inside that gate the predicate is what
            // keeps follow library-owned on BOTH platforms after a late measurement pushes the
            // viewport past the threshold; without it native silently dropped follow and the app
            // had to reposition a frame later (the visible send jiggle).
            maintainScrollAtEnd: legendMaintainScrollAtEnd,
            maintainScrollAtEndThreshold,
            maintainVisibleContentPosition: LEGEND_MAINTAIN_VISIBLE_CONTENT_POSITION,
            onEndReached: props.onEndReached,
            onEndReachedThreshold: props.onEndReachedThreshold,
            onItemSizeChanged: handleLegendItemSizeChanged,
            onLoad: legendOnLoad,
            onScroll: handleLegendScroll,
            onStartReached: handleLegendStartReached,
            onStartReachedThreshold: props.onStartReachedThreshold,
            onViewableItemsChanged: handleLegendViewableItemsChanged,
            // Transcript rows still carry row-local transient UI state (hover/copy/fork affordances)
            // in addition to keyed host expansion state. Keep remount-on-reuse semantics until a
            // recycling-specific row-state audit proves every transient is key-safe.
            recycleItems: false,
            renderItem,
            scrollEventThrottle,
            viewabilityConfig: props.viewabilityConfig,
        };
    }, [
        data,
        handleLegendItemSizeChanged,
        handleLegendMomentumScrollBegin,
        handleLegendMomentumScrollEnd,
        handleLegendMouseDown,
        handleLegendPointerDown,
        handleLegendScroll,
        handleLegendScrollBeginDrag,
        handleLegendScrollEndDrag,
        handleLegendStartReached,
        handleLegendTouchMove,
        handleLegendTouchStart,
        handleLegendViewableItemsChanged,
        handleLegendWheel,
        initialPlacementAtEnd,
        isSidechain,
        isWebFrame,
        keyboardDismissMode,
        keyboardShouldPersistTaps,
        legendContentContainerStyle,
        legendDataVersion,
        legendGetEstimatedItemSize,
        legendGetItemSizeVersion,
        legendGetItemType,
        legendInitialScrollIndex,
        legendKeyExtractor,
        legendListHeaderSlot,
        legendMaintainScrollAtEnd,
        legendOnLoad,
        legendVisualBottomSlot,
        maintainScrollAtEndThreshold,
        props.dataKey,
        props.extraData,
        props.onEndReached,
        props.onEndReachedThreshold,
        props.onStartReachedThreshold,
        props.platformInteractionProps,
        props.viewabilityConfig,
        renderItem,
        scrollEventThrottle,
        shortContentAt,
    ]);
    const handleLayoutCommit = React.useCallback(() => {
        invalidateNativePhysicalViewportCapture();
        emitSynthesizedContentSize();
        onCommitLayoutEffectRef.current?.(lastEmittedContentHeightRef.current, lastViewportHeightRef.current);
    }, [emitSynthesizedContentSize, invalidateNativePhysicalViewportCapture]);
    return (
        <TranscriptRendererContentDemandProvider demand={contentDemand}>
            <PluginUiScrollActivityProvider tracker={scrollActivity}>
            <View
                ref={identityHostRef}
                nativeID={props.frame.rendererOptions.identity.nativeID}
                onLayout={handleLegendLayout}
                testID={props.frame.rendererOptions.identity.testID}
                style={placingRetainedWebEntry ? RETAINED_ENTRY_PLACING_STYLE : LEGEND_IDENTITY_HOST_STYLE}
            >
                {/* Layout-commit signalling for the viewport ownership stack. The same commit signal
                    drives synthesized content size and finally the shell callback, after the child
                    layout effects for this commit have run. Held-intent settlement is requested only
                    by the renderer's data/measurement/viewport signals, never by a content-free
                    React commit. */}
                <PresentedLegendList
                    cellSource={cellSource}
                    cellStore={cellStore}
                    legendProps={legendProps}
                    listRef={legendListRef}
                    onCommit={handleLayoutCommit}
                />
            </View>
            </PluginUiScrollActivityProvider>
        </TranscriptRendererContentDemandProvider>
    );
}

const LegendListTranscriptRenderer = React.forwardRef(LegendListTranscriptRendererInner) as TranscriptListRenderer['Component'];

export const legendListRenderer: TranscriptListRenderer = {
    kind: 'legendList',
    orientation: 'standard',
    Component: LegendListTranscriptRenderer,
};
