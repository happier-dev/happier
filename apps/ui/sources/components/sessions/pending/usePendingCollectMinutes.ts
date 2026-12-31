import * as React from 'react';

import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';

const MINUTE_MS = 60_000;

function readMinutesLeft(untilMs: number, nowMs: number): number {
    return Math.max(1, Math.round((untilMs - nowMs) / MINUTE_MS));
}

/** Whole minutes until a resting Session gets its collected messages; null without a deadline or once it is over. */
export function usePendingCollectMinutes(untilMs: number | null): number | null {
    const readNextChangeAtMs = React.useCallback((nowMs: number) => {
        if (untilMs === null || nowMs >= untilMs) return null;
        const minutes = readMinutesLeft(untilMs, nowMs);
        // The rounded number changes just after the half minute; the last one ends with the deadline.
        return minutes === 1 ? untilMs : untilMs - (minutes - 0.5) * MINUTE_MS + 1;
    }, [untilMs]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextChangeAtMs, untilMs !== null);
    return untilMs === null || nowMs >= untilMs ? null : readMinutesLeft(untilMs, nowMs);
}
