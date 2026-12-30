import { useCallback } from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER } from '@/components/settings/connectedServices/account/accountBlockFormatters';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatResetCountdown, readResetCountdownWakeAtMs } from '@/sync/domains/connectedServices/formatResetCountdown';
import { nowServerMs } from '@/sync/runtime/time';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

export function RetryStatusText({ nextRetryAtMs, fallback, suffix = '', timeOnly = false }: Readonly<{
    nextRetryAtMs: number;
    fallback: string;
    suffix?: string;
    /** Only the remaining time ("42 s"), for a list row whose title needs the room. */
    timeOnly?: boolean;
}>) {
    const viewed = useHostActivelyViewed();
    const presented = useLayoutPresentationActive();
    const serverOffsetMs = nowServerMs() - Date.now();
    const readNextWake = useCallback((localNowMs: number) => {
        const nowMs = localNowMs + serverOffsetMs;
        if (nextRetryAtMs <= nowMs) return null;
        const wake = readResetCountdownWakeAtMs(nowMs, nextRetryAtMs);
        return Math.min(wake ?? nextRetryAtMs, nextRetryAtMs) - serverOffsetMs;
    }, [nextRetryAtMs, serverOffsetMs]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextWake,
        viewed && presented && readNextWake(Date.now()) !== null) + serverOffsetMs;
    const time = nowMs < nextRetryAtMs ? formatResetCountdown(nowMs, nextRetryAtMs, ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER) : null;
    return time === null ? fallback : timeOnly ? time : t('status.tryingAgainIn', { time }) + suffix;
}
