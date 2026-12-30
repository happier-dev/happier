import type { SupportedLanguage } from '@/text/_all';
import { getDeviceLocales } from '@/text/deviceLocales';
import { getPreferredLanguage, resolveSupportedLanguageFromTag } from '@/text/preferredLanguage';
import { LruMap } from '@/utils/cache/lruMap';

export type FormatNumber = (value: number) => string;

let deviceFormattingLocale: { tag: string; language: SupportedLanguage } | null | undefined;

/** The app language uses the device's regional conventions when the language and Chinese script match. */
export function getAppFormattingLocale(): string {
    if (deviceFormattingLocale === undefined) {
        const [primary] = getDeviceLocales();
        const tag = primary?.languageTag;
        const language = tag ? resolveSupportedLanguageFromTag(tag) : null;
        deviceFormattingLocale = tag && language ? { tag, language } : null;
    }
    const language = getPreferredLanguage();
    return deviceFormattingLocale?.language === language ? deviceFormattingLocale.tag : language;
}

const INTL_FORMATTER_CACHE_ENTRIES = 64;
const dateTimeFormatterCache = new LruMap<string, Intl.DateTimeFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });
const numberFormatterCache = new LruMap<string, Intl.NumberFormat>({ maxEntries: INTL_FORMATTER_CACHE_ENTRIES });

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
let cachedNumberFormatCtor: typeof Intl.NumberFormat | undefined;
let frozenDateTimeByOptions = new WeakMap<object, Map<string, Intl.DateTimeFormat>>();
let frozenNumberByOptions = new WeakMap<object, Map<string, Intl.NumberFormat>>();
let cachedDefaultTimeZoneFormatter: Intl.DateTimeFormat | undefined;

function clearDateTimeCache(): void {
    dateTimeFormatterCache.clear();
    frozenDateTimeByOptions = new WeakMap();
    cachedDefaultTimeZoneFormatter = undefined;
}

function clearNumberCache(): void {
    numberFormatterCache.clear();
    frozenNumberByOptions = new WeakMap();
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

    const record = options as Record<string, unknown>;
    let k0: string | undefined;
    let v0: unknown;
    let k1: string | undefined;
    let v1: unknown;
    let k2: string | undefined;
    let v2: unknown;
    let k3: string | undefined;
    let v3: unknown;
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
        } else if (count === 3) {
            k3 = key;
            v3 = value;
        } else {
            if (keys === null) keys = [k0!, k1!, k2!, k3!];
            keys.push(key);
        }
        count += 1;
    }

    if (count === 0) return '';
    if (count === 1) return serializeOptionPair(k0!, v0);
    if (count === 2) {
        if (k0! > k1!) {
            const tk = k0; k0 = k1; k1 = tk;
            const tv = v0; v0 = v1; v1 = tv;
        }
        return `${serializeOptionPair(k0!, v0)}\u0002${serializeOptionPair(k1!, v1)}`;
    }
    if (count === 3) {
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
        return `${serializeOptionPair(k0!, v0)}\u0002${serializeOptionPair(k1!, v1)}\u0002${serializeOptionPair(k2!, v2)}`;
    }
    if (count === 4) {
        if (k0! > k1!) { const tk = k0; k0 = k1; k1 = tk; const tv = v0; v0 = v1; v1 = tv; }
        if (k2! > k3!) { const tk = k2; k2 = k3; k3 = tk; const tv = v2; v2 = v3; v3 = tv; }
        if (k0! > k2!) { const tk = k0; k0 = k2; k2 = tk; const tv = v0; v0 = v2; v2 = tv; }
        if (k1! > k3!) { const tk = k1; k1 = k3; k3 = tk; const tv = v1; v1 = v3; v3 = tv; }
        if (k1! > k2!) { const tk = k1; k1 = k2; k2 = tk; const tv = v1; v1 = v2; v2 = tv; }
        return `${serializeOptionPair(k0!, v0)}\u0002${serializeOptionPair(k1!, v1)}\u0002${serializeOptionPair(k2!, v2)}\u0002${serializeOptionPair(k3!, v3)}`;
    }

    keys!.sort();
    let serialized = serializeOptionPair(keys![0]!, record[keys![0]!]);
    for (let i = 1; i < keys!.length; i += 1) {
        const k = keys![i]!;
        serialized += `\u0002${serializeOptionPair(k, record[k])}`;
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
    const isSimpleLocale = locales === undefined || typeof locales === 'string';
    if (isSimpleLocale && options !== undefined) {
        const byLocale = frozenDateTimeByOptions.get(options);
        if (byLocale !== undefined) {
            const cachedFrozen = byLocale.get(locales ?? '');
            if (cachedFrozen !== undefined) return cachedFrozen;
        }
    }

    const key = buildFormatterCacheKey(locales, options);
    let formatter = dateTimeFormatterCache.get(key);
    if (!formatter) {
        formatter = new DateTimeFormatCtor(locales, options);
        dateTimeFormatterCache.set(key, formatter);
        if (isSimpleLocale && options !== undefined && Object.isFrozen(options)) {
            let byLocale = frozenDateTimeByOptions.get(options);
            if (!byLocale) {
                byLocale = new Map();
                frozenDateTimeByOptions.set(options, byLocale);
            }
            byLocale.set(locales ?? '', formatter);
        }
    }
    return formatter;
}

function resolveNumberFormatter(
    NumberFormatCtor: typeof Intl.NumberFormat,
    locales: Intl.LocalesArgument | undefined,
    options: Intl.NumberFormatOptions | undefined,
): Intl.NumberFormat {
    const isSimpleLocale = locales === undefined || typeof locales === 'string';
    if (isSimpleLocale && options !== undefined) {
        const byLocale = frozenNumberByOptions.get(options);
        if (byLocale !== undefined) {
            const cachedFrozen = byLocale.get(locales ?? '');
            if (cachedFrozen !== undefined) return cachedFrozen;
        }
    }

    const key = buildFormatterCacheKey(locales, options);
    let formatter = numberFormatterCache.get(key);
    if (!formatter) {
        formatter = new NumberFormatCtor(locales, options);
        numberFormatterCache.set(key, formatter);
        if (isSimpleLocale && options !== undefined && Object.isFrozen(options)) {
            let byLocale = frozenNumberByOptions.get(options);
            if (!byLocale) {
                byLocale = new Map();
                frozenNumberByOptions.set(options, byLocale);
            }
            byLocale.set(locales ?? '', formatter);
        }
    }
    return formatter;
}

/** A cached formatter when Intl.DateTimeFormat is available on this runtime. */
export function findCachedDateTimeFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
    const DateTimeFormatCtor = readDateTimeFormatCtor();
    return DateTimeFormatCtor ? resolveDateTimeFormatter(DateTimeFormatCtor, locales ?? getAppFormattingLocale(), options) : null;
}

export function getCachedDateTimeFormatter(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
    const formatter = findCachedDateTimeFormatter(locales, options);
    if (formatter) return formatter;
    throw new TypeError('Intl.DateTimeFormat is unavailable');
}

export function formatWithCachedDateTimeFormatter(
    date: Date | number,
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): string {
    locales ??= getAppFormattingLocale();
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
    return resolveNumberFormatter(NumberFormatCtor, locales ?? getAppFormattingLocale(), options);
}

export function formatWithCachedNumberFormatter(
    value: number,
    locales?: Intl.LocalesArgument,
    options?: Intl.NumberFormatOptions,
): string {
    locales ??= getAppFormattingLocale();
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

/** The date and time fields used by Date.toLocaleString() with no options. */
export const LOCAL_DATE_TIME_FIELDS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
});

const OTHER_YEAR_CALENDAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    day: 'numeric',
    month: 'short',
    year: 'numeric',
});

function readDefaultDeviceTimeZone(reuseFormatter: boolean): string | null {
    const DateTimeFormatCtor = readDateTimeFormatCtor();
    if (!DateTimeFormatCtor) return null;
    try {
        const formatter = reuseFormatter
            ? (cachedDefaultTimeZoneFormatter ??= new DateTimeFormatCtor())
            : new DateTimeFormatCtor();
        const zone = formatter.resolvedOptions().timeZone;
        return typeof zone === 'string' && zone.trim().length > 0 ? zone : null;
    } catch {
        return null;
    }
}

/** Read the device zone at the time of the request, such as when creating a schedule. */
export function readDeviceTimeZone(): string | null {
    return readDefaultDeviceTimeZone(false);
}

/** Reuse the default-zone formatter for display paths that read it repeatedly. */
export function readCachedDeviceTimeZone(): string | null {
    return readDefaultDeviceTimeZone(true);
}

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
