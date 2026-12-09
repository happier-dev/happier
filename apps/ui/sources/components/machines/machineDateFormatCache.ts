const MAX_CACHED_FORMATTERS = 32;
let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

function localeCacheKey(locales?: Intl.LocalesArgument): string {
    if (locales === undefined) return '__default__';
    if (typeof locales === 'string') return locales;
    if (Array.isArray(locales)) return locales.map(String).join(',');
    return String(locales);
}

function optionsCacheKey(options?: Intl.DateTimeFormatOptions): string {
    if (!options) return '';
    return Object.entries(options)
        .filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${String(value)}`)
        .join('&');
}

/**
 * Hermes-safe cached Intl.DateTimeFormat accessor: validates constructor identity and
 * `typeof Ctor === 'function'` before reading/populating the cache so Hermes builds
 * without Intl or tests replacing Intl.DateTimeFormat never serve stale formatters.
 */
export function getCachedMachineDateTimeFormat(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedDateTimeFormatCtor !== Ctor) {
        dateTimeFormatCache.clear();
        cachedDateTimeFormatCtor = Ctor;
    }
    const key = `${localeCacheKey(locales)}|${optionsCacheKey(options)}`;
    const cached = dateTimeFormatCache.get(key);
    if (cached) return cached;
    const formatter = new Ctor(locales, options);
    if (dateTimeFormatCache.size >= MAX_CACHED_FORMATTERS) {
        const oldestKey = dateTimeFormatCache.keys().next().value;
        if (oldestKey !== undefined) dateTimeFormatCache.delete(oldestKey);
    }
    dateTimeFormatCache.set(key, formatter);
    return formatter;
}

export function formatCachedMachineDateTime(
    value: Date | number,
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
): string {
    const formatter = getCachedMachineDateTimeFormat(locales, options);
    if (formatter) return formatter.format(value);
    const date = value instanceof Date ? value : new Date(value);
    return locales !== undefined || options !== undefined
        ? date.toLocaleString(locales, options)
        : date.toLocaleString();
}
