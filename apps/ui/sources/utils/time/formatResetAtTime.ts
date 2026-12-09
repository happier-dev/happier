import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

const RESET_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    hour: '2-digit',
    minute: '2-digit',
});
const RESET_WEEKDAY_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    weekday: 'short',
});
const RESET_MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    day: 'numeric',
    month: 'short',
});

/**
 * When a usage limit comes back, as a person reads it at a glance: the time when it is within the
 * next day ("14:20"), the weekday within the week ("Mon"), else the date ("20 Oct"). The future
 * counterpart of `formatAsOfTime`; the countdown ("in 2 h 15 min") is `formatResetCountdown`.
 */
export function formatResetAtTime(at: number, now: number = Date.now()): string {
    const delta = at - now;
    if (delta < 24 * HOUR_MS) return formatWithCachedDateTimeFormatter(at, undefined, RESET_TIME_OPTIONS);
    if (delta < WEEK_MS - HOUR_MS * 24) return formatWithCachedDateTimeFormatter(at, undefined, RESET_WEEKDAY_OPTIONS);
    return formatWithCachedDateTimeFormatter(at, undefined, RESET_MONTH_DAY_OPTIONS);
}
