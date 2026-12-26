import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGE_CODES, SUPPORTED_LANGUAGES, getLanguageEnglishName, getLanguageNativeName, type SupportedLanguage } from './_all';
import type { Translations } from './_types';
import type { TranslationsEn } from './translations/en';
import { commitPreferredLanguage, getPreferredLanguage, normalizePreferredLanguage, resolveLanguageFromDeviceLocales } from './preferredLanguage';
import { getLocaleBundleRevision, hasLocaleBundle, preloadLocaleBundle, readLocaleBundle, type LocaleBundle } from './localeBundlesSync';
import type { BundledPluginTranslationKey } from './bundledPluginTranslationKeys.generated';
import { formatWithCachedNumberFormatter, type FormatNumber } from '@/utils/datetime/cachedIntlFormatters';

export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGE_CODES, SUPPORTED_LANGUAGES, getLanguageEnglishName, getLanguageNativeName, type SupportedLanguage };
export { getPreferredLanguage, resolveSupportedLanguageFromTag, subscribePreferredLanguage } from './preferredLanguage';

type TranslationFunction = (params: never, formatNumber: FormatNumber) => string;
type TranslationLeaf = string | TranslationFunction;
type TranslationNode = Record<string, unknown>;

type JoinPath<Prefix extends string, Key extends string> = Prefix extends '' ? Key : `${Prefix}.${Key}`;

type TranslationKeyFromStructure<T, Prefix extends string = ''> = {
    [K in keyof T & string]:
        NonNullable<T[K]> extends TranslationLeaf
            ? JoinPath<Prefix, K>
            : NonNullable<T[K]> extends TranslationNode
                ? TranslationKeyFromStructure<NonNullable<T[K]>, JoinPath<Prefix, K>>
                : never;
}[keyof T & string];

type TranslationValueAtPath<T, Key extends string> = Key extends `${infer Head}.${infer Tail}`
    ? Head extends keyof T
        ? TranslationValueAtPath<NonNullable<T[Head]>, Tail>
        : never
    : Key extends keyof T
        ? NonNullable<T[Key]>
        : never;

// Keys come from the English source type. Walking the locale shape instead instantiates it for every node,
// which brings the catalog to the compiler's instantiation limit; the key set is the same.
type HostTranslationKey = TranslationKeyFromStructure<TranslationsEn>;
export type TranslationKey = HostTranslationKey | BundledPluginTranslationKey;

type TranslationValueParams<Value> = Value extends (...args: infer Args) => string
    ? Args extends []
        ? never
        : (params: Args[0]) => void
    : never;

/** For a union of keys: the params all of its functions together need. Plain texts need none. */
type HostTranslationParams<K extends HostTranslationKey> =
    [TranslationValueParams<TranslationValueAtPath<Translations, K>>] extends [never]
        ? never
        : TranslationValueParams<TranslationValueAtPath<Translations, K>> extends (params: infer Params) => void
            ? Params
            : never;

export type TranslationParams<K extends TranslationKey> =
    [Extract<K, HostTranslationKey>] extends [never]
        ? never
        : HostTranslationParams<Extract<K, HostTranslationKey>>;

export type TranslationKeyNoParams = {
    [K in TranslationKey]: TranslationParams<K> extends never ? K : never;
}[TranslationKey];

let requestedLanguageOverride: SupportedLanguage | null = null;

const MISSING_TRANSLATION = Symbol('missingTranslation');
const defaultLanguageCacheByBundle = new WeakMap<LocaleBundle, Map<string, unknown>>();
const pairedLanguageCacheByActiveBundle = new WeakMap<LocaleBundle, WeakMap<LocaleBundle, Map<string, unknown>>>();

let cachedActiveLanguage: SupportedLanguage | null = null;
let cachedBundleRevision = -1;
let cachedActiveBundle: LocaleBundle | undefined;
let cachedDefaultBundle: LocaleBundle | undefined;
let cachedResolutionCache: Map<string, unknown> | null = null;
let cachedSentenceNouns: readonly SentenceNoun[] | null = null;

function isTranslationFunction(value: unknown): value is TranslationFunction {
    return typeof value === 'function';
}

function getTranslationTree(language: SupportedLanguage): TranslationNode {
    return readLocaleBundle(language)?.host ?? {};
}

function getValueAtPath(root: TranslationNode, key: string): unknown {
    const len = key.length;
    if (len === 0) return undefined;
    let current: unknown = root;
    let start = 0;
    let matchedAny = false;
    while (start < len) {
        const dot = key.indexOf('.', start);
        const end = dot === -1 ? len : dot;
        if (end > start) {
            matchedAny = true;
            if (!current || typeof current !== 'object') return undefined;
            const segment = start === 0 && end === len ? key : key.slice(start, end);
            current = (current as TranslationNode)[segment];
        }
        if (dot === -1) break;
        start = dot + 1;
    }
    return matchedAny ? current : undefined;
}

function getResolutionCache(
    activeBundle: LocaleBundle | undefined,
    defaultBundle: LocaleBundle | undefined,
): Map<string, unknown> | null {
    if (!activeBundle) {
        if (!defaultBundle) return null;
        let cache = defaultLanguageCacheByBundle.get(defaultBundle);
        if (!cache) {
            cache = new Map();
            defaultLanguageCacheByBundle.set(defaultBundle, cache);
        }
        return cache;
    }
    if (!defaultBundle || activeBundle === defaultBundle) {
        let cache = defaultLanguageCacheByBundle.get(activeBundle);
        if (!cache) {
            cache = new Map();
            defaultLanguageCacheByBundle.set(activeBundle, cache);
        }
        return cache;
    }
    let byDefault = pairedLanguageCacheByActiveBundle.get(activeBundle);
    if (!byDefault) {
        byDefault = new WeakMap();
        pairedLanguageCacheByActiveBundle.set(activeBundle, byDefault);
    }
    let cache = byDefault.get(defaultBundle);
    if (!cache) {
        cache = new Map();
        byDefault.set(defaultBundle, cache);
    }
    return cache;
}

function resolveRawTranslationValue(key: string): unknown {
    const activeLanguage = getPreferredLanguage();
    const bundleRevision = getLocaleBundleRevision();
    let cache = cachedResolutionCache;
    let activeBundle: LocaleBundle | undefined;
    let defaultBundle: LocaleBundle | undefined;
    if (
        activeLanguage === cachedActiveLanguage
        && bundleRevision === cachedBundleRevision
        && cache !== null
    ) {
        const cached = cache.get(key);
        if (cached !== undefined) {
            return cached === MISSING_TRANSLATION ? undefined : cached;
        }
        activeBundle = cachedActiveBundle;
        defaultBundle = cachedDefaultBundle;
    } else {
        activeBundle = readLocaleBundle(activeLanguage);
        defaultBundle = activeLanguage === DEFAULT_LANGUAGE ? activeBundle : readLocaleBundle(DEFAULT_LANGUAGE);
        cache = getResolutionCache(activeBundle, defaultBundle);
        cachedActiveLanguage = activeLanguage;
        cachedBundleRevision = getLocaleBundleRevision();
        cachedActiveBundle = activeBundle;
        cachedDefaultBundle = defaultBundle;
        cachedResolutionCache = cache;
        cachedSentenceNouns = null;
        if (cache) {
            const cached = cache.get(key);
            if (cached !== undefined) {
                return cached === MISSING_TRANSLATION ? undefined : cached;
            }
        }
    }

    let resolved: unknown;
    if (activeBundle) {
        resolved = getValueAtPath(activeBundle.host as TranslationNode, key);
    }
    if (resolved === undefined && defaultBundle && defaultBundle !== activeBundle) {
        resolved = getValueAtPath(defaultBundle.host as TranslationNode, key);
    }
    if (resolved === undefined && activeBundle) {
        resolved = (activeBundle.plugins as Readonly<Record<string, string | undefined>>)[key];
    }
    if (resolved === undefined && defaultBundle && defaultBundle !== activeBundle) {
        resolved = (defaultBundle.plugins as Readonly<Record<string, string | undefined>>)[key];
    }

    if (cache) {
        cache.set(key, resolved === undefined ? MISSING_TRANSLATION : resolved);
    }
    return resolved;
}

function resolveStringValue(key: string): string {
    const value = resolveRawTranslationValue(key);
    if (typeof value === 'string') return value;
    return key;
}

function collectTranslationKeys(node: TranslationNode, prefix = '', out: string[] = []): string[] {
    for (const [key, value] of Object.entries(node)) {
        const nextKey = prefix ? `${prefix}.${key}` : key;
        if (isTranslationFunction(value) || typeof value === 'string') {
            out.push(nextKey);
            continue;
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            collectTranslationKeys(value as TranslationNode, nextKey, out);
        }
    }
    return out;
}

/**
 * Computed on first use, not at module scope: this is a full recursive walk of the entire English
 * tree (and it forces that tree to be evaluated), and its only callers are development/diagnostic
 * surfaces — paying for it on the import that gates first paint bought nothing.
 */
let allTranslationKeysCache: TranslationKey[] | null = null;

function readAllTranslationKeys(): TranslationKey[] {
    if (!allTranslationKeysCache) {
        allTranslationKeysCache = [
            ...collectTranslationKeys(getTranslationTree(DEFAULT_LANGUAGE)),
            ...Object.keys(readLocaleBundle(DEFAULT_LANGUAGE)?.plugins ?? {}),
        ] as TranslationKey[];
    }
    return allTranslationKeysCache;
}

export function hasTranslation(key: string): boolean {
    return resolveRawTranslationValue(key) !== undefined;
}

export function getTranslationValue(key: string, language?: SupportedLanguage): unknown {
    // Explicit language lookups must not silently substitute the active UI or English locale.
    if (language) {
        return getValueAtPath(getTranslationTree(language), key)
            ?? (readLocaleBundle(language)?.plugins as Readonly<Record<string, string | undefined>> | undefined)?.[key];
    }
    return resolveRawTranslationValue(key);
}

export function getAllTranslationKeys(): TranslationKey[] {
    return [...readAllTranslationKeys()];
}

export function setPreferredLanguageFromSettings(value: unknown): void {
    requestedLanguageOverride = normalizePreferredLanguage(value);
    const language = requestedLanguageOverride ?? resolveLanguageFromDeviceLocales();
    // An unloaded web chunk must never replace the current translated UI with fallback copy.
    if (hasLocaleBundle(language)) commitPreferredLanguage(requestedLanguageOverride);
}

/** Explicit requests (such as a voice language) load copy without changing the UI locale. */
export async function preloadTranslations(language?: SupportedLanguage): Promise<void> {
    if (language) {
        await preloadLocaleBundle(language);
        return;
    }
    // Settings can change while a chunk is in flight. Boot exposes only the latest selected locale.
    for (;;) {
        const requested = requestedLanguageOverride;
        const selected = requested ?? resolveLanguageFromDeviceLocales();
        try {
            await preloadLocaleBundle(selected);
        } catch (error) {
            if (requestedLanguageOverride !== requested) continue;
            // A missing translation never stops the App: it starts in English and the saved choice stays, so the
            // next start, and every settings projection while the language is not ready, loads it again.
            console.error('Failed to load preferred language; starting in English:', error);
            commitPreferredLanguage(DEFAULT_LANGUAGE);
            return;
        }
        if (requestedLanguageOverride !== requested) continue;
        commitPreferredLanguage(requested);
        return;
    }
}

export async function preloadTranslationsForSettings(value: unknown): Promise<void> {
    await preloadLocaleBundle(normalizePreferredLanguage(value) ?? resolveLanguageFromDeviceLocales());
}

export function areTranslationsReadyForSettings(value: unknown): boolean {
    return hasLocaleBundle(normalizePreferredLanguage(value) ?? resolveLanguageFromDeviceLocales());
}

/**
 * Common nouns that stand in for a name: a machine whose details are locked, and the Home this device uses while it
 * has no name. A sentence that starts with one takes its opening form ("This Home isn't answering"); further in it
 * takes the form that follows other words ("Sign out of this Home"; German puts that one in the dative).
 */
type SentenceNoun = Readonly<{ opening: string; inside: string }>;

function resolveSentenceNouns(): readonly SentenceNoun[] {
    const machine = resolveStringValue('machine.thisMachineInSentence');
    return [
        { opening: machine.charAt(0).toLocaleUpperCase() + machine.slice(1), inside: machine },
        { opening: resolveStringValue('settingsAccount.thisHomeTitle'), inside: resolveStringValue('settingsAccount.thisHome') },
    ];
}

/** The noun starts the text, a new sentence or a separate value ("Home: This Home"). */
const NOUN_OPENS_TEXT = /(?:^|[.!?:·•→(]\s*|\n)$/u;

function placeSentenceNouns(text: string, params: unknown): string {
    if (!params || typeof params !== 'object' || text.length === 0) return text;
    const nouns = cachedSentenceNouns ??= resolveSentenceNouns();
    const record = params as Record<string, unknown>;
    for (const key in record) {
        const value = record[key];
        if (typeof value !== 'string') continue;
        for (const noun of nouns) {
            if (value !== noun.opening && value !== noun.inside) continue;
            let placed = '';
            let from = 0;
            for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, from)) {
                placed += text.slice(from, at);
                placed += NOUN_OPENS_TEXT.test(placed) ? noun.opening : noun.inside;
                from = at + value.length;
            }
            return placed + text.slice(from);
        }
    }
    return text;
}

export function t<K extends TranslationKey>(
    key: K,
    ...params: TranslationParams<K> extends never ? [] : [params: TranslationParams<K>]
): string;
export function t(key: string, params?: unknown): string {
    const cache = cachedResolutionCache;
    if (
        cache !== null
        && getPreferredLanguage() === cachedActiveLanguage
        && getLocaleBundleRevision() === cachedBundleRevision
    ) {
        const cached = cache.get(key);
        if (cached !== undefined) {
            if (typeof cached === 'string') return cached;
            if (cached === MISSING_TRANSLATION) return key;
            if (typeof cached === 'function') {
                // Locale assets are standalone modules and share the App's formatter through this call.
                return placeSentenceNouns((cached as TranslationFunction)(params as never, formatWithCachedNumberFormatter), params);
            }
            return key;
        }
    }
    const value = resolveRawTranslationValue(key);
    if (typeof value === 'function') {
        return placeSentenceNouns((value as TranslationFunction)(params as never, formatWithCachedNumberFormatter), params);
    }
    return typeof value === 'string' ? value : key;
}

export function tLoose(key: string): string {
    return resolveStringValue(key);
}
