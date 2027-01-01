import type { SupportedLanguage } from './_all';
import { en } from './translations/en';
import {
    BUNDLED_PLUGIN_TRANSLATIONS as englishPlugins,
    BUNDLED_PLUGIN_TRANSLATION_KEY_RANGES_BY_PLUGIN_ID as englishPluginKeyRangesByPluginId,
} from './bundledPluginTranslations/en.generated';

export type BundledPluginTranslationKeyRangesByPluginId = Readonly<
    Record<string, readonly (readonly [number, number])[]>
>;

export type LocaleBundle = Readonly<{
    host: Record<string, unknown>;
    plugins: Readonly<Record<string, string | undefined>>;
    pluginKeyRangesByPluginId?: BundledPluginTranslationKeyRangesByPluginId;
}>;

const pluginKeysCache = new WeakMap<LocaleBundle['plugins'], readonly string[]>();

export function readBundledPluginLocaleMessages(
    bundle: LocaleBundle | undefined,
    pluginId: string,
): Readonly<Record<string, string>> | null {
    const rangesByPluginId = bundle?.pluginKeyRangesByPluginId;
    if (!bundle || !rangesByPluginId || !Object.hasOwn(rangesByPluginId, pluginId)) return null;
    const ranges = rangesByPluginId[pluginId];
    if (!Array.isArray(ranges)) return null;
    let keys = pluginKeysCache.get(bundle.plugins);
    if (!keys) {
        keys = Object.keys(bundle.plugins);
        pluginKeysCache.set(bundle.plugins, keys);
    }
    const messages: Record<string, string> = {};
    for (const [start, end] of ranges) {
        for (let index = start; index <= end && index < keys.length; index += 1) {
            const key = keys[index]!;
            const value = bundle.plugins[key];
            if (typeof value === 'string') messages[key] = value;
        }
    }
    return messages;
}

export function getHostTranslationValue(root: LocaleBundle['host'], key: string): unknown {
    if (key.length === 0) return undefined;
    let current: unknown = root;
    let start = 0;
    while (true) {
        const dot = key.indexOf('.', start);
        const end = dot === -1 ? key.length : dot;
        if (end === start || !current || typeof current !== 'object') return undefined;
        const segment = start === 0 && end === key.length ? key : key.slice(start, end);
        if (!Object.hasOwn(current, segment)) return undefined;
        current = (current as Record<string, unknown>)[segment];
        if (dot === -1) return current;
        start = dot + 1;
    }
}

// Platform adapters supply bytes; this owner retains locale choice, caching and retries.
// English stays synchronous without evaluating its translation graph before first copy lookup.
const bundles = new Map<SupportedLanguage, LocaleBundle>();
const pending = new Map<SupportedLanguage, Promise<void>>();
let localeBundleRevision = 0;

export function getLocaleBundleRevision(): number {
    return localeBundleRevision;
}

export function hasLocaleBundle(language: SupportedLanguage): boolean {
    return language === 'en' || bundles.has(language);
}

export function readLocaleBundle(language: SupportedLanguage): LocaleBundle | undefined {
    if (language === 'en' && !bundles.has('en')) {
        bundles.set('en', {
            host: en,
            plugins: englishPlugins,
            pluginKeyRangesByPluginId: englishPluginKeyRangesByPluginId,
        });
        localeBundleRevision += 1;
    }
    return bundles.get(language);
}

export function preloadLocaleBundle(language: SupportedLanguage): Promise<void> {
    if (language === 'en' || bundles.has(language)) return Promise.resolve();
    const existing = pending.get(language);
    if (existing) return existing;
    const operation = import('./localeBundleLoaders').then(({ loadLocaleBundle }) => loadLocaleBundle(language)).then((bundle) => {
        bundles.set(language, bundle);
        localeBundleRevision += 1;
    }).finally(() => { pending.delete(language); });
    pending.set(language, operation);
    return operation;
}
