import { LruMap } from '@/utils/cache/lruMap';

const INTL_FORMATTER_CACHE_ENTRIES = 64;
const dateTimeFormatterCache = new LruMap<string, Intl.DateTimeFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const numberFormatterCache = new LruMap<string, Intl.NumberFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const optionsKeyCache = new WeakMap<object, string>();

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
let cachedNumberFormatCtor: typeof Intl.NumberFormat | undefined;

function readDateTimeFormatCtor(): typeof Intl.DateTimeFormat | null {
    const ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
    if (typeof ctor !== 'function') {
        if (cachedDateTimeFormatCtor !== undefined) {
            cachedDateTimeFormatCtor = undefined;
            dateTimeFormatterCache.clear();
        }
        return null;
    }
    if (cachedDateTimeFormatCtor !== ctor) {
        cachedDateTimeFormatCtor = ctor;
        dateTimeFormatterCache.clear();
    }
    return ctor;
}

function readNumberFormatCtor(): typeof Intl.NumberFormat | null {
    const ctor = typeof Intl !== 'undefined' ? Intl.NumberFormat : undefined;
    if (typeof ctor !== 'function') {
        if (cachedNumberFormatCtor !== undefined) {
            cachedNumberFormatCtor = undefined;
            numberFormatterCache.clear();
        }
        return null;
    }
    if (cachedNumberFormatCtor !== ctor) {
        cachedNumberFormatCtor = ctor;
        numberFormatterCache.clear();
    }
    return ctor;
}

function normalizeLocales(locales: Intl.LocalesArgument): string {
    if (locales === undefined) return '';
    if (typeof locales === 'string') return locales;
    if (Array.isArray(locales)) return locales.join('\u0001');
    return String(locales);
}

function serializeOptionsKey(
    options: Intl.DateTimeFormatOptions | Intl.NumberFormatOptions | undefined,
): string {
    if (options === undefined) return '';
    const cached = optionsKeyCache.get(options);
    if (cached !== undefined) return cached;
    const entries = Object.entries(options)
        .filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
    const serialized = entries.length === 0 ? '' : JSON.stringify(entries);
    if (Object.isFrozen(options)) {
        optionsKeyCache.set(options, serialized);
    }
    return serialized;
}

function buildFormatterCacheKey(
    locales: Intl.LocalesArgument,
    options: Intl.DateTimeFormatOptions | Intl.NumberFormatOptions | undefined,
): string {
    const localeKey = normalizeLocales(locales);
    const optionsKey = serializeOptionsKey(options);
    return optionsKey ? `${localeKey}\u0000${optionsKey}` : localeKey;
}

export function getCachedDateTimeFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
    const DateTimeFormatCtor = readDateTimeFormatCtor();
    if (!DateTimeFormatCtor) {
        throw new TypeError('Intl.DateTimeFormat is unavailable');
    }
    const key = buildFormatterCacheKey(locales, options);
    const cached = dateTimeFormatterCache.get(key);
    if (cached) return cached;
    const formatter = new DateTimeFormatCtor(locales, options);
    dateTimeFormatterCache.set(key, formatter);
    return formatter;
}

export function formatWithCachedDateTimeFormatter(
    date: Date | number,
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): string {
    const DateTimeFormatCtor = readDateTimeFormatCtor();
    if (!DateTimeFormatCtor) {
        const value = date instanceof Date ? date : new Date(date);
        return typeof value.toLocaleString === 'function'
            ? value.toLocaleString(locales as string | string[] | undefined, options)
            : value.toISOString();
    }
    const key = buildFormatterCacheKey(locales, options);
    let formatter = dateTimeFormatterCache.get(key);
    if (!formatter) {
        formatter = new DateTimeFormatCtor(locales, options);
        dateTimeFormatterCache.set(key, formatter);
    }
    return formatter.format(date);
}

export function getCachedNumberFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
    const NumberFormatCtor = readNumberFormatCtor();
    if (!NumberFormatCtor) {
        throw new TypeError('Intl.NumberFormat is unavailable');
    }
    const key = buildFormatterCacheKey(locales, options);
    const cached = numberFormatterCache.get(key);
    if (cached) return cached;
    const formatter = new NumberFormatCtor(locales, options);
    numberFormatterCache.set(key, formatter);
    return formatter;
}

export function formatWithCachedNumberFormatter(
    value: number,
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): string {
    const NumberFormatCtor = readNumberFormatCtor();
    if (!NumberFormatCtor) {
        return typeof value.toLocaleString === 'function'
            ? value.toLocaleString(locales as string | string[] | undefined, options)
            : String(value);
    }
    const key = buildFormatterCacheKey(locales, options);
    let formatter = numberFormatterCache.get(key);
    if (!formatter) {
        formatter = new NumberFormatCtor(locales, options);
        numberFormatterCache.set(key, formatter);
    }
    return formatter.format(value);
}

const SAME_YEAR_CALENDAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    day: 'numeric',
    month: 'short',
});

const OTHER_YEAR_CALENDAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    day: 'numeric',
    month: 'short',
    year: 'numeric',
});

/** A calendar day as "Oct 18"; the year appears only when it is not the current one ("Jan 3, 2027"). */
export function formatCalendarDate(
    date: Date | number,
    locales?: Intl.LocalesArgument,
    now: Date | number = Date.now(),
): string {
    const sameYear = new Date(date).getFullYear() === new Date(now).getFullYear();
    return formatWithCachedDateTimeFormatter(
        date,
        locales,
        sameYear ? SAME_YEAR_CALENDAR_DATE_OPTIONS : OTHER_YEAR_CALENDAR_DATE_OPTIONS,
    );
}
