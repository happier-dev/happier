import { LruMap } from '@/utils/cache/lruMap';

const INTL_FORMATTER_CACHE_ENTRIES = 64;
const dateTimeFormatterCache = new LruMap<string, Intl.DateTimeFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const numberFormatterCache = new LruMap<string, Intl.NumberFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });

function normalizeLocales(locales: Intl.LocalesArgument): string {
    if (Array.isArray(locales)) return locales.join('\u0001');
    return typeof locales === 'string' ? locales : '';
}

function buildFormatterCacheKey(
    locales: Intl.LocalesArgument,
    options: Intl.DateTimeFormatOptions | Intl.NumberFormatOptions | undefined,
): string {
    const entries = Object.entries(options ?? {})
        .filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
    return `${normalizeLocales(locales)}\u0000${JSON.stringify(entries)}`;
}

export function getCachedDateTimeFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
    const key = buildFormatterCacheKey(locales, options);
    const cached = dateTimeFormatterCache.get(key);
    if (cached) return cached;
    const formatter = new Intl.DateTimeFormat(locales, options);
    dateTimeFormatterCache.set(key, formatter);
    return formatter;
}

export function formatWithCachedDateTimeFormatter(
    date: Date | number,
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): string {
    return getCachedDateTimeFormatter(locales, options).format(date);
}

export function getCachedNumberFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
    const key = buildFormatterCacheKey(locales, options);
    const cached = numberFormatterCache.get(key);
    if (cached) return cached;
    const formatter = new Intl.NumberFormat(locales, options);
    numberFormatterCache.set(key, formatter);
    return formatter;
}

export function formatWithCachedNumberFormatter(
    value: number,
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): string {
    return getCachedNumberFormatter(locales, options).format(value);
}

/** A calendar day as "Oct 18"; the year appears only when it is not the current one ("Jan 3, 2027"). */
export function formatCalendarDate(
    date: Date | number,
    locales?: Intl.LocalesArgument,
    now: Date | number = Date.now(),
): string {
    const sameYear = new Date(date).getFullYear() === new Date(now).getFullYear();
    return formatWithCachedDateTimeFormatter(date, locales, {
        day: 'numeric',
        month: 'short',
        ...(sameYear ? {} : { year: 'numeric' }),
    });
}
