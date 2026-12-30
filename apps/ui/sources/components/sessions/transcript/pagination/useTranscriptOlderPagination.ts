import * as React from 'react';

import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';
import type {
    TranscriptOlderPageLoadResult,
    TranscriptOlderPageLoadStatus,
} from "@happier-dev/session-core/messages";

import {
    createInitialOlderPaginationState,
    isOlderPaginationBusyNearEdge,
    isOlderPaginationObservationInsideThreshold,
    reduceOlderPagination,
    shouldLoadNow,
    type OlderPaginationEvent,
    type OlderPaginationScrollObservation,
    type OlderPaginationState,
    type OlderPaginationSuspendReason,
} from './olderPaginationMachine';

export type TranscriptOlderPaginationLoadStatus = TranscriptOlderPageLoadStatus;

export type TranscriptOlderPaginationLoadResult = TranscriptOlderPageLoadResult;

export type TranscriptOlderPaginationLoadTrigger =
    | 'threshold-enter'
    | 'post-cooldown'
    | 'readiness-open'
    | 'explicit-continuation';

export type TranscriptOlderPaginationLoadOptions = Readonly<{
    trigger: TranscriptOlderPaginationLoadTrigger;
}>;

export type TranscriptOlderPaginationScrollMetrics = Omit<
    OlderPaginationScrollObservation,
    'thresholdPx' | 'thresholdItems'
>;

export type TranscriptOlderPaginationSnapshot = Readonly<{
    phase: OlderPaginationState['phase'];
    suspendedReasons: readonly OlderPaginationSuspendReason[];
    hasMore: boolean;
    insideThreshold: boolean;
    loadFailed: boolean;
}>;

export type UseTranscriptOlderPaginationInput = Readonly<{
    enabled: boolean;
    loadOlder: (options: TranscriptOlderPaginationLoadOptions) => Promise<TranscriptOlderPaginationLoadResult | null>;
    thresholdPx: number;
    /** Item-space arm threshold paired with `metrics.itemsToOlderEdge` (native lists). */
    thresholdItems?: number | null;
    cooldownMs: number;
    spinnerDelayMs: number;
    isFillDone: () => boolean;
    isTransactionOpen: () => boolean;
    /** Retained source availability survives list remounts; null means not yet known. */
    readHasMore?: () => boolean | null;
    /** An identified target window or null for main history. */
    sourceWindowId?: string | null;
}>;

export type UseTranscriptOlderPaginationResult = Readonly<{
    onScrollObservation: (metrics: TranscriptOlderPaginationScrollMetrics) => void;
    isReadyForLoad: () => boolean;
    isNearOlderEdge: (metrics: TranscriptOlderPaginationScrollMetrics) => boolean;
    isLoadingOlder: boolean;
    hasMore: boolean;
    /** The last attempted older read failed; rows and the cursor are retained. */
    loadFailed: boolean;
    /** Re-issue the failed older read from the retained cursor. No-op unless `loadFailed`. */
    retryLoad: () => void;
    /**
     * Read one more retained older page when bounded initial fill leaves the transcript too
     * short to create a scroll threshold observation. The same pager still owns currentness,
     * single-flight admission, cooldown, and the canonical cursor.
     */
    continueOlderLoad: () => void;
    /** Feed completed reads from initial fill or navigation into the same availability owner. */
    observeLoadResult: (result: TranscriptOlderPaginationLoadResult | null) => void;
    getSnapshot: () => TranscriptOlderPaginationSnapshot;
    reset: () => void;
}>;

type LoadFinishedEvent = Extract<OlderPaginationEvent, { type: 'loadFinished' }>;

function mapLoadResultToFinishedEvent(result: TranscriptOlderPaginationLoadResult | null): LoadFinishedEvent {
    if (!result) {
        return { type: 'loadFinished', loaded: 0, hasMore: true, error: true, failed: true };
    }
    if (result.status === 'no_more') {
        return { type: 'loadFinished', loaded: Math.max(0, Math.trunc(result.loaded)), hasMore: false };
    }
    if (result.status === 'loaded') {
        return {
            type: 'loadFinished',
            loaded: Math.max(0, Math.trunc(result.loaded)),
            hasMore: result.hasMore !== false,
        };
    }
    // 'retryable_error' | 'not_ready' | 'in_flight': nothing was loaded; back off through
    // the cooldown. Only an ATTEMPTED-and-FAILED read latches the user-actionable failure —
    // an unmet precondition or a concurrent read is not something the reader can retry.
    return {
        type: 'loadFinished',
        loaded: 0,
        hasMore: true,
        error: true,
        ...(result.status === 'retryable_error' ? { failed: true } : {}),
    };
}

function normalizeDelayMs(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function createSourceAwareOlderPaginationState(input: UseTranscriptOlderPaginationInput): OlderPaginationState {
    const initial = createInitialOlderPaginationState();
    return input.readHasMore?.() === false
        ? reduceOlderPagination(initial, { type: 'sourceExhausted' })
        : initial;
}

/**
 * Single owner of user-triggered older-page (top) pagination for transcript
 * lists. Owns the pure {@link reduceOlderPagination} machine plus the only two
 * timers involved (cooldown and spinner delay). Generic over ChatList and
 * ChainTranscriptList: all dependencies are injected callbacks; the scroll
 * path stays ref-based (no per-frame setState).
 */
export function useTranscriptOlderPagination(input: UseTranscriptOlderPaginationInput): UseTranscriptOlderPaginationResult {
    const inputRef = React.useRef(input);
    useCommittedTranscriptRef(inputRef, input);

    const stateRef = React.useRef<OlderPaginationState>(createSourceAwareOlderPaginationState(input));
    const cooldownTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const spinnerTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const mountedRef = React.useRef(true);
    const operationGenerationRef = React.useRef(0);

    const [isLoadingOlder, setIsLoadingOlder] = React.useState(false);
    const [hasMore, setHasMore] = React.useState(stateRef.current.hasMore);
    const [loadFailed, setLoadFailed] = React.useState(stateRef.current.loadFailed);
    const settleSpinnerRef = React.useRef<() => void>(() => {});

    const dispatch = React.useCallback((event: OlderPaginationEvent) => {
        const previous = stateRef.current;
        const next = reduceOlderPagination(previous, event);
        stateRef.current = next;
        if (next.hasMore !== previous.hasMore && mountedRef.current) {
            setHasMore(next.hasMore);
        }
        if (next.loadFailed !== previous.loadFailed && mountedRef.current) {
            setLoadFailed(next.loadFailed);
        }
        // Single spinner SETTLE owner: the indicator settles only when the machine's
        // continuous busy-near-edge signal drops (load chain over, threshold exited, or
        // no more pages) — never between chained pages, so it does not flicker off
        // while a follow-up load is coming. The indicator START stays owned by
        // `loadStarted` (below) so single-load delay timing is unchanged.
        if (isOlderPaginationBusyNearEdge(previous) && !isOlderPaginationBusyNearEdge(next)) {
            settleSpinnerRef.current();
        }
    }, []);

    const clearCooldownTimeout = React.useCallback(() => {
        if (cooldownTimeoutRef.current == null) return;
        clearTimeout(cooldownTimeoutRef.current);
        cooldownTimeoutRef.current = null;
    }, []);

    const clearSpinnerTimeout = React.useCallback(() => {
        if (spinnerTimeoutRef.current == null) return;
        clearTimeout(spinnerTimeoutRef.current);
        spinnerTimeoutRef.current = null;
    }, []);

    const isOperationCurrent = React.useCallback((operationGeneration: number): boolean => (
        mountedRef.current && operationGenerationRef.current === operationGeneration
    ), []);

    const beginSpinnerDelay = React.useCallback((operationGeneration: number) => {
        clearSpinnerTimeout();
        const delayMs = normalizeDelayMs(inputRef.current.spinnerDelayMs);
        if (delayMs <= 0) {
            if (isOperationCurrent(operationGeneration)) setIsLoadingOlder(true);
            return;
        }
        spinnerTimeoutRef.current = setTimeout(() => {
            spinnerTimeoutRef.current = null;
            if (!isOperationCurrent(operationGeneration)) return;
            if (!isOlderPaginationBusyNearEdge(stateRef.current)) return;
            setIsLoadingOlder(true);
        }, delayMs);
    }, [clearSpinnerTimeout, isOperationCurrent]);

    const settleSpinner = React.useCallback(() => {
        clearSpinnerTimeout();
        if (mountedRef.current) setIsLoadingOlder(false);
    }, [clearSpinnerTimeout]);
    useCommittedTranscriptRef(settleSpinnerRef, settleSpinner);

    const reset = React.useCallback(() => {
        operationGenerationRef.current += 1;
        clearCooldownTimeout();
        clearSpinnerTimeout();
        dispatch({ type: 'reset' });
        if (inputRef.current.readHasMore?.() === false) dispatch({ type: 'sourceExhausted' });
        if (mountedRef.current) setIsLoadingOlder(false);
    }, [clearCooldownTimeout, clearSpinnerTimeout, dispatch]);

    const { sourceWindowId } = input;
    React.useLayoutEffect(() => {
        // Each window has its own cursor. Reinitialize from the current source
        // before reconciling so an unknown main cursor can be tried after exit.
        if (sourceWindowId !== undefined) reset();
    }, [reset, sourceWindowId]);

    const reconcileSourceAvailability = React.useCallback(() => {
        const available = inputRef.current.readHasMore?.();
        if (available === false) {
            dispatch({ type: 'sourceExhausted' });
        } else if (!stateRef.current.hasMore && available === true) {
            // Reuse the pager's lifecycle reset; a new interval is not a retry of
            // the exhausted one. Loading still requires a live edge observation.
            reset();
        }
    }, [dispatch, reset]);

    React.useEffect(() => {
        reconcileSourceAvailability();
    });

    const syncDerivedSuspensions = React.useCallback(() => {
        const fillDone = inputRef.current.isFillDone() === true;
        const transactionOpen = inputRef.current.isTransactionOpen() === true;
        dispatch({ type: fillDone ? 'resume' : 'suspend', reason: 'fill-not-done' });
        dispatch({ type: transactionOpen ? 'suspend' : 'resume', reason: 'transaction-open' });
    }, [dispatch]);

    const maybeStartLoadRef = React.useRef<(trigger: TranscriptOlderPaginationLoadTrigger) => void>(() => {});

    const startCooldown = React.useCallback((operationGeneration: number) => {
        if (!isOperationCurrent(operationGeneration)) return;
        clearCooldownTimeout();
        if (stateRef.current.phase !== 'cooldown') return;
        const cooldownMs = normalizeDelayMs(inputRef.current.cooldownMs);
        cooldownTimeoutRef.current = setTimeout(() => {
            cooldownTimeoutRef.current = null;
            if (!isOperationCurrent(operationGeneration)) return;
            dispatch({ type: 'cooldownElapsed' });
            maybeStartLoadRef.current('post-cooldown');
        }, cooldownMs);
    }, [clearCooldownTimeout, dispatch, isOperationCurrent]);

    const maybeStartLoad = React.useCallback((trigger: TranscriptOlderPaginationLoadTrigger) => {
        if (inputRef.current.enabled !== true) return;
        syncDerivedSuspensions();
        if (!shouldLoadNow(stateRef.current)) return;
        dispatch({ type: 'loadStarted' });
        if (stateRef.current.phase !== 'loading') return;
        const operationGeneration = operationGenerationRef.current;
        beginSpinnerDelay(operationGeneration);
        void (async () => {
            let finished: LoadFinishedEvent;
            try {
                finished = mapLoadResultToFinishedEvent(await inputRef.current.loadOlder({ trigger }));
            } catch {
                finished = { type: 'loadFinished', loaded: 0, hasMore: true, error: true, failed: true };
            }
            if (!isOperationCurrent(operationGeneration)) return;
            dispatch(finished);
            startCooldown(operationGeneration);
        })();
    }, [beginSpinnerDelay, dispatch, isOperationCurrent, startCooldown, syncDerivedSuspensions]);
    useCommittedTranscriptRef(maybeStartLoadRef, maybeStartLoad);

    // Readiness drain: the machine's own arm decision is executed on the next commit.
    // Arming is independent of readiness, so a threshold ENTER observed while the initial
    // fill is unfinished, a viewport transaction is open, or the pager is disabled leaves
    // the machine `armed` with nothing owed to it — the reader parks at the top and no
    // load starts until an unrelated scroll/layout/edge observation or a cooldown that is
    // not pending re-enters `maybeStartLoad`. This is the missing edge, not a retry: it
    // adds no timer and no second decision owner, `maybeStartLoad` re-reads the same
    // readiness inputs it always has, and `shouldLoadNow` (phase `armed`, single-entry
    // `loading`) still gates the start, so a commit can never burst or double-fire.
    React.useEffect(() => {
        if (stateRef.current.phase !== 'armed') return;
        maybeStartLoadRef.current('readiness-open');
    });

    const onScrollObservation = React.useCallback((metrics: TranscriptOlderPaginationScrollMetrics) => {
        if (inputRef.current.enabled !== true) return;
        reconcileSourceAvailability();
        dispatch({
            type: 'scrollObserved',
            ...metrics,
            thresholdPx: inputRef.current.thresholdPx,
            thresholdItems: inputRef.current.thresholdItems,
        });
        maybeStartLoad('threshold-enter');
    }, [dispatch, maybeStartLoad, reconcileSourceAvailability]);

    const isNearOlderEdge = React.useCallback((metrics: TranscriptOlderPaginationScrollMetrics): boolean => {
        return isOlderPaginationObservationInsideThreshold({
            ...metrics,
            thresholdPx: inputRef.current.thresholdPx,
            thresholdItems: inputRef.current.thresholdItems,
        });
    }, []);

    const isReadyForLoad = React.useCallback((): boolean => (
        inputRef.current.enabled === true &&
        inputRef.current.isFillDone() === true &&
        inputRef.current.isTransactionOpen() !== true
    ), []);

    const getSnapshot = React.useCallback((): TranscriptOlderPaginationSnapshot => {
        const state = stateRef.current;
        return {
            phase: state.phase,
            suspendedReasons: Array.from(state.suspendedReasons),
            hasMore: state.hasMore,
            insideThreshold: state.insideThreshold,
            loadFailed: state.loadFailed,
        };
    }, []);

    const observeLoadResult = React.useCallback((result: TranscriptOlderPaginationLoadResult | null) => {
        if (!mountedRef.current) return;
        const finished = mapLoadResultToFinishedEvent(result);
        if (finished.error || finished.hasMore) return;
        clearCooldownTimeout();
        dispatch({ type: 'sourceExhausted' });
    }, [clearCooldownTimeout, dispatch]);

    // Explicit reader-driven recovery for a failed older read. The machine still owns the
    // decision (`retryRequested` arms only a failed, non-terminal, non-loading pager) and
    // `maybeStartLoad` still owns the readiness gate, so this adds no second decision-maker.
    const retryLoad = React.useCallback(() => {
        if (!stateRef.current.loadFailed) return;
        clearCooldownTimeout();
        dispatch({ type: 'retryRequested' });
        maybeStartLoadRef.current('readiness-open');
    }, [clearCooldownTimeout, dispatch]);

    const continueOlderLoad = React.useCallback(() => {
        clearCooldownTimeout();
        dispatch({ type: 'continuationRequested' });
        maybeStartLoadRef.current('explicit-continuation');
    }, [clearCooldownTimeout, dispatch]);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            operationGenerationRef.current += 1;
            clearCooldownTimeout();
            clearSpinnerTimeout();
        };
    }, [clearCooldownTimeout, clearSpinnerTimeout]);

    return {
        onScrollObservation,
        isReadyForLoad,
        isNearOlderEdge,
        isLoadingOlder,
        hasMore,
        loadFailed,
        retryLoad,
        continueOlderLoad,
        observeLoadResult,
        getSnapshot,
        reset,
    };
}
