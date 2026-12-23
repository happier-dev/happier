import { t } from '@/text';

const MAX_CACHED_FORMATTERS = 32;
let cachedRelativeTimeFormatCtor: typeof Intl.RelativeTimeFormat | undefined;
const relativeTimeFormatCache = new Map<string, Intl.RelativeTimeFormat>();
let cachedMediumDateFormatCtor: typeof Intl.DateTimeFormat | undefined;
const mediumDateFormatCache = new Map<string, Intl.DateTimeFormat>();

function localeCacheKey(locales?: Intl.LocalesArgument): string {
    if (locales === undefined) return '__default__';
    if (typeof locales === 'string') return locales;
    if (Array.isArray(locales)) return locales.map(String).join(',');
    return String(locales);
}

function getCachedRelativeTimeFormat(
    locales: Intl.LocalesArgument | undefined,
    numeric: 'auto' | 'always',
): Intl.RelativeTimeFormat {
    const Ctor = Intl.RelativeTimeFormat;
    if (typeof Ctor !== 'function') {
        throw new TypeError('Intl.RelativeTimeFormat is unavailable');
    }
    if (cachedRelativeTimeFormatCtor !== Ctor) {
        relativeTimeFormatCache.clear();
        cachedRelativeTimeFormatCtor = Ctor;
    }
    const key = `${localeCacheKey(locales)}|${numeric}`;
    const cached = relativeTimeFormatCache.get(key);
    if (cached) return cached;
    const formatter = new Ctor(locales, { numeric });
    if (relativeTimeFormatCache.size >= MAX_CACHED_FORMATTERS) {
        const oldestKey = relativeTimeFormatCache.keys().next().value;
        if (oldestKey !== undefined) relativeTimeFormatCache.delete(oldestKey);
    }
    relativeTimeFormatCache.set(key, formatter);
    return formatter;
}

function getCachedMediumDateFormat(locales: Intl.LocalesArgument | undefined): Intl.DateTimeFormat {
    const Ctor = Intl.DateTimeFormat;
    if (cachedMediumDateFormatCtor !== Ctor) {
        mediumDateFormatCache.clear();
        cachedMediumDateFormatCtor = Ctor;
    }
    const key = localeCacheKey(locales);
    const cached = mediumDateFormatCache.get(key);
    if (cached) return cached;
    const formatter = new Ctor(locales, { dateStyle: 'medium' });
    if (mediumDateFormatCache.size >= MAX_CACHED_FORMATTERS) {
        const oldestKey = mediumDateFormatCache.keys().next().value;
        if (oldestKey !== undefined) mediumDateFormatCache.delete(oldestKey);
    }
    mediumDateFormatCache.set(key, formatter);
    return formatter;
}

/** Locale-aware relative label with an absolute-date fallback for Hermes builds without RelativeTimeFormat. */
export function formatRelativeTimeOrAbsolute(
    atMs: number,
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
    locales?: Intl.LocalesArgument,
): string {
    try {
        const numeric = value === 1 || value === -1 ? 'auto' : 'always';
        return getCachedRelativeTimeFormat(locales, numeric).format(value, unit);
    } catch {
        return getCachedMediumDateFormat(locales).format(new Date(atMs));
    }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * Minute and hour labels change on the shared wall-clock minute, not on each timestamp's own offset, so every label due
 * on a tick changes at the same instant (one shared-clock wake, one commit) instead of one commit per row spread across
 * the minute, and no label is more than 59 s late. Each row still wakes only for its own boundary, so a label that does
 * not change on a tick does not render. Day and longer labels keep their exact boundary.
 */
function alignedBoundaryMs(exactAtMs: number, granularityMs: number): number {
    return Math.ceil(exactAtMs / granularityMs) * granularityMs;
}

function relativeTimeUnits(timestamp: number, nowMs: number) {
    const deltaMs = nowMs - timestamp;
    return {
        deltaMs,
        minutes: Math.floor(deltaMs / 60_000),
        hours: Math.floor(deltaMs / 3_600_000),
        days: Math.floor(deltaMs / 86_400_000),
    };
}

/** Localized compact age; future timestamps read as now and old ages stay in days. */
export function formatRelativeTimeShort(atMs: number, nowMs: number): string {
    const { deltaMs, minutes, hours, days } = relativeTimeUnits(atMs, nowMs);
    if (deltaMs < 60_000) return t('time.nowShort');
    if (minutes < 60) return t('time.minutesAgoShort', { count: minutes });
    if (hours < 24) return t('time.hoursAgoShort', { count: hours });
    return t('time.daysAgoShort', { count: days });
}

/** The next change of the compact localized age, including future timestamps reading as now. */
export function readRelativeTimeShortRefreshAtMs(atMs: number, nowMs: number): number | null {
    if (!Number.isFinite(atMs) || !Number.isFinite(nowMs)) return null;
    const { minutes, hours, days } = relativeTimeUnits(atMs, nowMs);
    if (minutes < 1) return alignedBoundaryMs(atMs + MINUTE_MS, MINUTE_MS);
    if (minutes < 60) return alignedBoundaryMs(atMs + (minutes + 1) * MINUTE_MS, MINUTE_MS);
    if (hours < 24) return alignedBoundaryMs(atMs + (hours + 1) * HOUR_MS, MINUTE_MS);
    return atMs + (days + 1) * 86_400_000;
}

/** Full localized feed age, sharing the same minute/hour/day boundaries. */
export function formatRelativeTime(timestamp: number, nowMs = Date.now()): string {
    const { minutes, hours, days } = relativeTimeUnits(timestamp, nowMs);
    if (minutes < 1) return t('time.justNow');
    if (minutes < 60) return t('time.minutesAgo', { count: minutes });
    if (hours < 24) return t('time.hoursAgo', { count: hours });
    return t('sessionHistory.daysAgo', { count: days });
}

/**
 * Formats a timestamp as a short relative time string (e.g. "1m", "2h", "3d", "1w").
 * Returns an empty string for invalid or future timestamps.
 */
export function formatShortRelativeTime(timestamp: number): string {
    return formatShortRelativeTimeAt(timestamp, Date.now());
}

/** The long form expands the same age band into spoken words. */
export function formatShortRelativeTimeAt(timestamp: number, nowMs: number, style: 'compact' | 'long' = 'compact'): string {
    return shortRelativeTimeDisplay(timestamp, nowMs, style).label;
}

/** Next change of the same label (on the wall-clock minute for minute and hour labels), so an old row does not tick every minute. */
export function readShortRelativeTimeRefreshAtMs(timestamp: number, nowMs: number): number | null {
    return shortRelativeTimeDisplay(timestamp, nowMs).nextAtMs;
}

function shortRelativeTimeDisplay(timestamp: number, nowMs: number, style: 'compact' | 'long' = 'compact'): Readonly<{ label: string; nextAtMs: number | null }> {
    const { deltaMs: diff, minutes, hours, days } = relativeTimeUnits(timestamp, nowMs);
    if (!Number.isFinite(diff)) return { label: '', nextAtMs: null };
    if (diff < 0) return { label: '', nextAtMs: timestamp };

    const long = style === 'long';
    if (minutes < 1) return { label: t(long ? 'time.justNow' : 'time.nowShort'), nextAtMs: alignedBoundaryMs(timestamp + MINUTE_MS, MINUTE_MS) };

    if (minutes < 60) {
        return { label: t(long ? 'time.minutesAgo' : 'time.compactAge.minutes', { count: minutes }), nextAtMs: alignedBoundaryMs(timestamp + (minutes + 1) * MINUTE_MS, MINUTE_MS) };
    }

    if (hours < 24) return { label: t(long ? 'time.hoursAgo' : 'time.compactAge.hours', { count: hours }), nextAtMs: alignedBoundaryMs(timestamp + (hours + 1) * HOUR_MS, MINUTE_MS) };

    if (days < 7) return { label: t(long ? 'sessionHistory.daysAgo' : 'time.compactAge.days', { count: days }), nextAtMs: timestamp + (days + 1) * 86_400_000 };

    const weeks = Math.floor(days / 7);
    if (weeks < 5) return { label: t(long ? 'time.weeksAgo' : 'time.compactAge.weeks', { count: weeks }), nextAtMs: timestamp + (weeks + 1) * 7 * 86_400_000 };

    const months = Math.floor(days / 30);
    if (months < 12) return { label: t(long ? 'time.monthsAgo' : 'time.compactAge.months', { count: months }), nextAtMs: timestamp + (months + 1) * 30 * 86_400_000 };

    // Twelve 30-day months end at 360 days, before the first 365-day year.
    const years = Math.max(1, Math.floor(days / 365));
    return { label: t(long ? 'time.yearsAgo' : 'time.compactAge.years', { count: years }), nextAtMs: timestamp + (years + 1) * 365 * 86_400_000 };
}
