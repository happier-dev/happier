import { getPreferredLanguage } from '@/text';

const MAX_CACHED_LIST_FORMATS = 32;
let cachedListFormatCtor: typeof Intl.ListFormat | undefined;
const conjunctionListFormatCache = new Map<string, Intl.ListFormat>();

/** Canonical cached long-conjunction `Intl.ListFormat` owner keyed by locale. */
export function getConjunctionListFormat(locale: string = getPreferredLanguage()): Intl.ListFormat {
    const Ctor = Intl.ListFormat;
    if (cachedListFormatCtor !== Ctor) {
        conjunctionListFormatCache.clear();
        cachedListFormatCtor = Ctor;
    }
    let formatter = conjunctionListFormatCache.get(locale);
    if (!formatter) {
        formatter = new Ctor(locale, { type: 'conjunction', style: 'long' });
        if (conjunctionListFormatCache.size >= MAX_CACHED_LIST_FORMATS) conjunctionListFormatCache.clear();
        conjunctionListFormatCache.set(locale, formatter);
    }
    return formatter;
}

/** "a, b and c" in the reader's language. */
export function joinList(parts: readonly string[], locale: string = getPreferredLanguage()): string {
    try {
        return getConjunctionListFormat(locale).format(parts);
    } catch {
        return parts.join(', ');
    }
}
