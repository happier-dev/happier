import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGE_CODES, SUPPORTED_LANGUAGES, getLanguageEnglishName, getLanguageNativeName, type SupportedLanguage } from './_all';
import type { Translations } from './_types';
import type { TranslationsEn } from './translations/en';
import { commitPreferredLanguage, getPreferredLanguage, normalizePreferredLanguage, resolveLanguageFromDeviceLocales } from './preferredLanguage';
import { getLocaleBundleRevision, hasLocaleBundle, preloadLocaleBundle, readLocaleBundle, type LocaleBundle } from './localeBundlesSync';
import type { BundledPluginTranslationKey } from './bundledPluginTranslationKeys.generated';

export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGE_CODES, SUPPORTED_LANGUAGES, getLanguageEnglishName, getLanguageNativeName, type SupportedLanguage };
export { getPreferredLanguage, resolveSupportedLanguageFromTag, subscribePreferredLanguage } from './preferredLanguage';

type TranslationFunction = (...args: any[]) => string;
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

type HostTranslationParams<K extends HostTranslationKey> =
    TranslationValueAtPath<Translations, K> extends (...args: infer Args) => string
        ? Args extends []
            ? never
            : Args[0]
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
let cachedSentenceCommonNoun: string | null = null;
let cachedSentenceCommonNounFirstChar = -1;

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
        cachedSentenceCommonNoun = null;
        cachedSentenceCommonNounFirstChar = -1;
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
    if (language) return getValueAtPath(getTranslationTree(language), key);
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
 * Common nouns that stand in for a name inside sentences ("this machine" while a machine's details are
 * locked). Mid-sentence they keep the locale's lowercase; a sentence that starts with one capitalizes it.
 */
const SENTENCE_COMMON_NOUN_KEYS = ['machine.thisMachineInSentence'] as const;

function paramsContainValue(params: object, target: string): boolean {
    const record = params as Record<string, unknown>;
    for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key) && record[key] === target) {
            return true;
        }
    }
    return false;
}

function capitalizeLeadingCommonNoun(text: string, params: unknown): string {
    if (!params || typeof params !== 'object' || text.length === 0) return text;
    let noun = cachedSentenceCommonNoun;
    if (noun === null) {
        noun = resolveStringValue(SENTENCE_COMMON_NOUN_KEYS[0]);
        cachedSentenceCommonNoun = noun;
        cachedSentenceCommonNounFirstChar = noun.length > 0 ? noun.charCodeAt(0) : -1;
    }
    if (
        cachedSentenceCommonNounFirstChar !== -1
        && text.charCodeAt(0) === cachedSentenceCommonNounFirstChar
        && text.startsWith(noun)
        && paramsContainValue(params, noun)
    ) {
        return noun.charAt(0).toLocaleUpperCase() + text.slice(1);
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
                const text = (cached as TranslationFunction)(params as never);
                if (
                    params !== undefined
                    && params !== null
                    && typeof params === 'object'
                    && text.length > 0
                    && (cachedSentenceCommonNounFirstChar === -1 || text.charCodeAt(0) === cachedSentenceCommonNounFirstChar)
                ) {
                    return capitalizeLeadingCommonNoun(text, params);
                }
                return text;
            }
            return key;
        }
    }
    const value = resolveRawTranslationValue(key);
    if (typeof value === 'function') {
        const text = (value as TranslationFunction)(params as never);
        if (
            params !== undefined
            && params !== null
            && typeof params === 'object'
            && text.length > 0
            && (cachedSentenceCommonNounFirstChar === -1 || text.charCodeAt(0) === cachedSentenceCommonNounFirstChar)
        ) {
            return capitalizeLeadingCommonNoun(text, params);
        }
        return text;
    }
    return typeof value === 'string' ? value : key;
}

export function tLoose(key: string): string {
    return resolveStringValue(key);
}
