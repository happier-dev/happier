import { LruMap } from '@/utils/cache/lruMap';

const INTL_FORMATTER_CACHE_ENTRIES = 64;
const dateTimeFormatterCache = new LruMap<string, Intl.DateTimeFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const numberFormatterCache = new LruMap<string, Intl.NumberFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const optionsKeyCache = new WeakMap<object, string>();

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
let cachedNumberFormatCtor: typeof Intl.NumberFormat | undefined;
let lastDateTimeKey: string | undefined;
let lastDateTimeFormatter: Intl.DateTimeFormat | undefined;
let lastNumberKey: string | undefined;
let lastNumberFormatter: Intl.NumberFormat | undefined;

function clearDateTimeCache(): void {
    dateTimeFormatterCache.clear();
    lastDateTimeKey = undefined;
    lastDateTimeFormatter = undefined;
}

function clearNumberCache(): void {
    numberFormatterCache.clear();
    lastNumberKey = undefined;
    lastNumberFormatter = undefined;
}

function readDateTimeFormatCtor(): typeof Intl.DateTimeFormat | null {
    const ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
    if (typeof ctor !== 'function') {
        if (cachedDateTimeFormatCtor !== undefined) {
            cachedDateTimeFormatCtor = undefined;
            clearDateTimeCache();
        }
        return null;
    }
    if (cachedDateTimeFormatCtor !== ctor) {
        cachedDateTimeFormatCtor = ctor;
        clearDateTimeCache();
    }
    return ctor;
}

function readNumberFormatCtor(): typeof Intl.NumberFormat | null {
    const ctor = typeof Intl !== 'undefined' ? Intl.NumberFormat : undefined;
    if (typeof ctor !== 'function') {
        if (cachedNumberFormatCtor !== undefined) {
            cachedNumberFormatCtor = undefined;
            clearNumberCache();
        }
        return null;
    }
    if (cachedNumberFormatCtor !== ctor) {
        cachedNumberFormatCtor = ctor;
        clearNumberCache();
    }
    return ctor;
}

function normalizeLocales(locales: Intl.LocalesArgument): string {
    if (locales === undefined) return '';
    if (typeof locales === 'string') return locales;
    if (Array.isArray(locales)) return locales.join('\u0001');
    return String(locales);
}

function serializeOptionPair(key: string, value: unknown): string {
    return `${key}=${typeof value}:${String(value)}`;
}

function serializeOptionsKey(
    options: Intl.DateTimeFormatOptions | Intl.NumberFormatOptions | undefined,
): string {
    if (options === undefined) return '';
    const cached = optionsKeyCache.get(options);
    if (cached !== undefined) return cached;

    const record = options as Record<string, unknown>;
    let k0: string | undefined;
    let v0: unknown;
    let k1: string | undefined;
    let v1: unknown;
    let k2: string | undefined;
    let v2: unknown;
    let keys: string[] | null = null;
    let count = 0;

    for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const value = record[key];
        if (value === undefined) continue;
        if (count === 0) {
            k0 = key;
            v0 = value;
        } else if (count === 1) {
            k1 = key;
            v1 = value;
        } else if (count === 2) {
            k2 = key;
            v2 = value;
        } else {
            if (keys === null) keys = [k0!, k1!, k2!];
            keys.push(key);
        }
        count += 1;
    }

    let serialized: string;
    if (count === 0) {
        serialized = '';
    } else if (count === 1) {
        serialized = serializeOptionPair(k0!, v0);
    } else if (count === 2) {
        if (k0! > k1!) {
            const tk = k0; k0 = k1; k1 = tk;
            const tv = v0; v0 = v1; v1 = tv;
        }
        serialized = `${serializeOptionPair(k0!, v0)}\u0002${serializeOptionPair(k1!, v1)}`;
    } else if (count === 3) {
        if (k0! > k1!) {
            const tk = k0; k0 = k1; k1 = tk;
            const tv = v0; v0 = v1; v1 = tv;
        }
        if (k1! > k2!) {
            const tk = k1; k1 = k2; k2 = tk;
            const tv = v1; v1 = v2; v2 = tv;
            if (k0! > k1!) {
                const tk2 = k0; k0 = k1; k1 = tk2;
                const tv2 = v0; v0 = v1; v1 = tv2;
            }
        }
        serialized = `${serializeOptionPair(k0!, v0)}\u0002${serializeOptionPair(k1!, v1)}\u0002${serializeOptionPair(k2!, v2)}`;
    } else {
        keys!.sort();
        serialized = serializeOptionPair(keys![0]!, record[keys![0]!]);
        for (let i = 1; i < keys!.length; i += 1) {
            const k = keys![i]!;
            serialized += `\u0002${serializeOptionPair(k, record[k])}`;
        }
    }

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

function resolveDateTimeFormatter(
    DateTimeFormatCtor: typeof Intl.DateTimeFormat,
    locales: Intl.LocalesArgument | undefined,
    options: Intl.DateTimeFormatOptions | undefined,
): Intl.DateTimeFormat {
    const key = buildFormatterCacheKey(locales, options);
    if (lastDateTimeFormatter !== undefined && lastDateTimeKey === key) {
        return lastDateTimeFormatter;
    }
    let formatter = dateTimeFormatterCache.get(key);
    if (!formatter) {
        formatter = new DateTimeFormatCtor(locales, options);
        dateTimeFormatterCache.set(key, formatter);
    }
    lastDateTimeKey = key;
    lastDateTimeFormatter = formatter;
    return formatter;
}

function resolveNumberFormatter(
    NumberFormatCtor: typeof Intl.NumberFormat,
    locales: Intl.LocalesArgument | undefined,
    options: Intl.NumberFormatOptions | undefined,
): Intl.NumberFormat {
    const key = buildFormatterCacheKey(locales, options);
    if (lastNumberFormatter !== undefined && lastNumberKey === key) {
        return lastNumberFormatter;
    }
    let formatter = numberFormatterCache.get(key);
    if (!formatter) {
        formatter = new NumberFormatCtor(locales, options);
        numberFormatterCache.set(key, formatter);
    }
    lastNumberKey = key;
    lastNumberFormatter = formatter;
    return formatter;
}

export function getCachedDateTimeFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
    const DateTimeFormatCtor = readDateTimeFormatCtor();
    if (!DateTimeFormatCtor) {
        throw new TypeError('Intl.DateTimeFormat is unavailable');
    }
    return resolveDateTimeFormatter(DateTimeFormatCtor, locales, options);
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
    return resolveDateTimeFormatter(DateTimeFormatCtor, locales, options).format(date);
}

export function getCachedNumberFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
    const NumberFormatCtor = readNumberFormatCtor();
    if (!NumberFormatCtor) {
        throw new TypeError('Intl.NumberFormat is unavailable');
    }
    return resolveNumberFormatter(NumberFormatCtor, locales, options);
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
    return resolveNumberFormatter(NumberFormatCtor, locales, options).format(value);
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
