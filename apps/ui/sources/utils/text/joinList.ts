import { getPreferredLanguage } from '@/text';

const MAX_CACHED_LIST_FORMATS = 32;
let cachedListFormatCtor: typeof Intl.ListFormat | undefined;
const listFormatCache = new Map<string, Intl.ListFormat>();

/** Canonical cached long `Intl.ListFormat` owner keyed by locale and kind of list. */
function getListFormat(locale: string, type: 'conjunction' | 'disjunction'): Intl.ListFormat {
    const Ctor = Intl.ListFormat;
    if (cachedListFormatCtor !== Ctor) {
        listFormatCache.clear();
        cachedListFormatCtor = Ctor;
    }
    const key = `${type}:${locale}`;
    let formatter = listFormatCache.get(key);
    if (!formatter) {
        formatter = new Ctor(locale, { type, style: 'long' });
        if (listFormatCache.size >= MAX_CACHED_LIST_FORMATS) listFormatCache.clear();
        listFormatCache.set(key, formatter);
    }
    return formatter;
}

export function getConjunctionListFormat(locale: string = getPreferredLanguage()): Intl.ListFormat {
    return getListFormat(locale, 'conjunction');
}

/** "a, b and c" in the reader's language. */
export function joinList(parts: readonly string[], locale: string = getPreferredLanguage()): string {
    try {
        return getConjunctionListFormat(locale).format(parts);
    } catch {
        return parts.join(', ');
    }
}

/** "a, b or c" in the reader's language. */
export function joinChoices(parts: readonly string[], locale: string = getPreferredLanguage()): string {
    try {
        return getListFormat(locale, 'disjunction').format(parts);
    } catch {
        return parts.join(', ');
    }
}
