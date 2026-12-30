import * as React from 'react';
import { sync } from '@/sync/sync';
import type { TranscriptLifecycleHost } from '@/components/sessions/transcript/viewport/lifecycle/lifecycleHost';
import type { SessionOpenLatch } from '@/components/sessions/transcript/viewport/sessionOpen/sessionOpenLatch';
import type { EntryRestoreOwner } from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import { resolveTranscriptPaneFit } from '@/components/sessions/transcript/viewport/lifecycle/transcriptPaneFit';
import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';

type MutableRef<T> = { current: T };

export function useTranscriptNativeMountSettleLifecycle(params: Readonly<{
    /** The content height render currently holds (the last committed value). */
    committedListContentHeight: number;
    continuationHeight: number;
    composerInsetHeightRef: MutableRef<number>;
    entryRestoreOwner: Pick<EntryRestoreOwner, 'hasOpenTransaction'>;
    jumpToSeqActive: boolean;
    lastPinOffsetForIntentRef: MutableRef<number | null>;
    lifecycleHost: TranscriptLifecycleHost;
    listContentHeightRef: MutableRef<number>;
    listLayoutHeightRef: MutableRef<number>;
    nativeMountSettleDeadlineReachedRef: MutableRef<boolean>;
    platformOS: string;
    scheduleNativePaintReleaseForEntryRestore: () => void;
    sessionId: string;
    sessionOpenLatch: SessionOpenLatch;
    setNativeMountSettleDeadlineReached: (value: boolean) => void;
    setNativeMountSettleStable: (value: boolean) => void;
    transcriptFindOpenRef: Readonly<MutableRef<boolean>>;
}>) {
    const {
        committedListContentHeight,
        continuationHeight,
        composerInsetHeightRef,
        entryRestoreOwner,
        jumpToSeqActive,
        lastPinOffsetForIntentRef,
        lifecycleHost,
        listContentHeightRef,
        listLayoutHeightRef,
        nativeMountSettleDeadlineReachedRef,
        platformOS,
        scheduleNativePaintReleaseForEntryRestore,
        sessionId,
        sessionOpenLatch,
        setNativeMountSettleDeadlineReached,
        setNativeMountSettleStable,
        transcriptFindOpenRef,
    } = params;

    const observeMountSettleMetrics = React.useCallback((options: Readonly<{
        distanceFromBottom?: number;
        nowMs?: number;
    }> = {}) => {
        lifecycleHost.observeMountSettleMetrics({
            sessionId,
            nowMs: options.nowMs ?? Date.now(),
            initialFillStatus: sessionOpenLatch.initialFillStatus(),
            listContentHeight: listContentHeightRef.current,
            listLayoutHeight: listLayoutHeightRef.current,
            composerInsetHeight: composerInsetHeightRef.current,
            distanceFromBottom: options.distanceFromBottom ?? lastPinOffsetForIntentRef.current ?? 0,
        });
    }, [
        composerInsetHeightRef,
        lastPinOffsetForIntentRef,
        lifecycleHost,
        listContentHeightRef,
        listLayoutHeightRef,
        sessionId,
        sessionOpenLatch,
    ]);

    // Mount settle is a native placement fact: its inputs are the list layout commit and composer
    // inset observations this host produces, whichever list renderer is mounted. Nothing else in
    // the package publishes `nativeMountSettleStable`, and the native reveal gate
    // (`resolveNativeFollowBottomObservationCanReleasePaint`) plus
    // `sessionOpenLatch.shouldShowNativeFirstPaintPlaceholder` both read it, so without this
    // producer the gate has no positive fact at all.
    //
    // The deadline below is the sole bound on that gate and must remain unconditional on native: it
    // fires as soon as `nowMs` passes `transcriptInitialFillBudgetMs +
    // transcriptMountSettleQuiescentWindowMs`, whatever the settle state, so a transcript can never
    // be withheld waiting for a signal that will not arrive.
    React.useEffect(() => {
        if (platformOS === 'web') return undefined;
        const tuning = sync.getSyncTuning();
        const intervalMs = tuning.transcriptMountSettleQuiescentWindowMs;
        const deadlineMs = Date.now() + tuning.transcriptInitialFillBudgetMs + intervalMs;
        // The check FOLLOWS the geometry instead of running on a fixed phase.
        //
        // Settle is "no meaningful change for `quiescentWindowMs`", and the scroll-ingress
        // path already samples on every real geometry observation — so a repeating interval
        // was a second sampler for one signal, ticking on a phase unrelated to when geometry
        // last moved. Detection therefore landed at the first tick at or after quiescence
        // completed, up to a full window late, and the thread was woken throughout the churn
        // for samples that could not possibly settle yet.
        //
        // Two invariants are preserved deliberately:
        //  - The DEADLINE still bounds every wait, so the reveal gate this feeds can never
        //    hang on a signal that will not arrive.
        //  - While a precondition is unmet (`null`), it falls back to the previous cadence,
        //    because a precondition can be satisfied by something that does not sample.
        let timeoutId: ReturnType<typeof setTimeout> | null = null;
        const clearPending = () => {
            if (timeoutId === null) return;
            clearTimeout(timeoutId);
            timeoutId = null;
        };
        const scheduleNext = () => {
            const nowMs = Date.now();
            const settleDelayMs = lifecycleHost.nextMountSettleCheckDelayMs(nowMs);
            const deadlineDelayMs = Math.max(0, deadlineMs - nowMs);
            const delayMs = Math.min(settleDelayMs ?? intervalMs, deadlineDelayMs);
            timeoutId = setTimeout(runCheck, Math.max(1, delayMs));
        };
        const runCheck = () => {
            timeoutId = null;
            const nowMs = Date.now();
            lifecycleHost.sampleMountSettle({ sessionId, nowMs });
            if (lifecycleHost.getMountSettleSnapshot().stableSettle) {
                setNativeMountSettleStable(true);
                nativeMountSettleDeadlineReachedRef.current = false;
                return;
            }
            if (nowMs < deadlineMs) {
                scheduleNext();
                return;
            }
            nativeMountSettleDeadlineReachedRef.current = true;
            setNativeMountSettleDeadlineReached(true);
        };
        scheduleNext();
        return clearPending;
    }, [
        lifecycleHost,
        nativeMountSettleDeadlineReachedRef,
        platformOS,
        sessionId,
        setNativeMountSettleDeadlineReached,
        setNativeMountSettleStable,
    ]);

    const recordLayoutCommitObserved = React.useCallback(() => {
        const nowMs = Date.now();
        lifecycleHost.recordMountSettleLayoutCommitObserved({
            sessionId,
            nowMs,
        });
        observeMountSettleMetrics({ nowMs });
        scheduleNativePaintReleaseForEntryRestore();
    }, [lifecycleHost, observeMountSettleMetrics, scheduleNativePaintReleaseForEntryRestore, sessionId]);

    // The measured height always lands in `listContentHeightRef`; this decides whether it is also
    // committed as render state, which re-renders the whole transcript host. Open placement and a
    // route jump read every height. Settled native history needs only scrollability changes.
    // Web also needs the pane fit, an open entry restore and the Find ruler.
    // The jump-to-bottom and visible-range effects of an uncommitted height are applied without a
    // render by the caller (`observeUncommittedContentHeight`).
    const committedListContentHeightRef = React.useRef(committedListContentHeight);
    useCommittedTranscriptRef(committedListContentHeightRef, committedListContentHeight);
    const shouldCommitContentHeightState = React.useCallback((height: number) => {
        if (sessionOpenLatch.initialFillStatus() !== 'done') return true;
        if (jumpToSeqActive) return true;
        if (platformOS !== 'web') {
            const scrollable = (px: number) =>
                resolveTranscriptPaneFit(px - continuationHeight, listLayoutHeightRef.current) === 'scrollable';
            return scrollable(committedListContentHeightRef.current) !== scrollable(height);
        }
        const phase = sessionOpenLatch.phase();
        if (phase !== 'done' && phase !== 'disarmed') return true;
        if (entryRestoreOwner.hasOpenTransaction(sessionId)) return true;
        if (transcriptFindOpenRef.current) return true;
        const layoutHeight = listLayoutHeightRef.current;
        return resolveTranscriptPaneFit(committedListContentHeightRef.current, layoutHeight)
            !== resolveTranscriptPaneFit(height, layoutHeight);
    }, [
        continuationHeight,
        entryRestoreOwner,
        jumpToSeqActive,
        listLayoutHeightRef,
        platformOS,
        sessionId,
        sessionOpenLatch,
        transcriptFindOpenRef,
    ]);

    return {
        observeMountSettleMetrics,
        recordLayoutCommitObserved,
        shouldCommitContentHeightState,
    };
}
