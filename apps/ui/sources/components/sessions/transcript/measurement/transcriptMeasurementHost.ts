import {
    getDefaultTranscriptItemHeightCache,
    type TranscriptItemHeightCache,
} from './transcriptItemHeightCache';
import {
    createTranscriptMeasurementReconciler,
    type TranscriptMeasurementReconciler,
} from './transcriptMeasurementReconciler';

export type TranscriptMeasurementHostPlatform = 'web' | 'native';

export type TranscriptMeasurementContentSizeReason =
    | 'content-size-change'
    | 'stream-append';

export type TranscriptMeasurementHostContentSizeObservation =
    | Readonly<{ status: 'ignored' }>
    | Readonly<{
        status: 'measured';
        measuredContentHeight: number;
        previousMeasuredContentHeight: number;
        contentHeightChanged: boolean;
        contentHeightGrew: boolean;
        reason: TranscriptMeasurementContentSizeReason;
    }>;

export type TranscriptMeasurementHost = Readonly<{
    reconciler: TranscriptMeasurementReconciler;
    resetForSession(input: Readonly<{ sessionId: string }>): void;
    observeContentSizeChange(input: Readonly<{
        platform: TranscriptMeasurementHostPlatform;
        sessionId: string;
        rawContentHeight: number;
        previousMeasuredContentHeight: number;
        sessionActive: boolean;
        latestCommittedActivityKey: string | null;
    }>): TranscriptMeasurementHostContentSizeObservation;
    hasNativeContentMeasurementForSession(input: Readonly<{
        platform: TranscriptMeasurementHostPlatform;
        sessionId: string;
    }>): boolean;
}>;

export type TranscriptMeasurementHostOptions = Readonly<{
    cache?: TranscriptItemHeightCache;
    reconciler?: TranscriptMeasurementReconciler;
}>;

function normalizeNonNegativeHeight(value: number): number | null {
    if (!Number.isFinite(value)) return null;
    return Math.max(0, Math.trunc(value));
}

export function createTranscriptMeasurementHost(
    options: TranscriptMeasurementHostOptions = {},
): TranscriptMeasurementHost {
    const reconciler = options.reconciler ?? createTranscriptMeasurementReconciler({
        cache: options.cache ?? getDefaultTranscriptItemHeightCache(),
    });

    let nativeContentMeasurementSession: { sessionId: string; measured: boolean } | null = null;
    let lastMeasuredContentActivityKey: string | null = null;

    return {
        reconciler,

        resetForSession(input) {
            reconciler.resetForSession(input.sessionId);
            nativeContentMeasurementSession = { sessionId: input.sessionId, measured: false };
            lastMeasuredContentActivityKey = null;
        },

        observeContentSizeChange(input) {
            // The list includes the composer in its content size. Keep the same height for
            // scroll events, history fill and distance restoration, including bottom-aligned lists.
            const measuredContentHeight = normalizeNonNegativeHeight(input.rawContentHeight);
            if (measuredContentHeight === null) return { status: 'ignored' };

            const previousMeasuredContentHeight = input.previousMeasuredContentHeight;
            const contentHeightChanged = previousMeasuredContentHeight !== measuredContentHeight;
            const contentHeightGrew = measuredContentHeight > previousMeasuredContentHeight;
            const previousMeasuredActivityKey = lastMeasuredContentActivityKey;
            const latestActivityKey = input.latestCommittedActivityKey;
            const hasMaterializedPreviousContent = previousMeasuredContentHeight > 0;
            const reason: TranscriptMeasurementContentSizeReason =
                input.sessionActive &&
                hasMaterializedPreviousContent &&
                previousMeasuredActivityKey != null &&
                latestActivityKey != null &&
                previousMeasuredActivityKey !== latestActivityKey
                    ? 'stream-append'
                    : 'content-size-change';

            if (input.platform === 'native') {
                nativeContentMeasurementSession = { sessionId: input.sessionId, measured: true };
            }
            lastMeasuredContentActivityKey = latestActivityKey;

            return {
                status: 'measured',
                measuredContentHeight,
                previousMeasuredContentHeight,
                contentHeightChanged,
                contentHeightGrew,
                reason,
            };
        },

        hasNativeContentMeasurementForSession(input) {
            if (input.platform === 'web') return true;
            return nativeContentMeasurementSession?.sessionId === input.sessionId &&
                nativeContentMeasurementSession.measured === true;
        },
    };
}
