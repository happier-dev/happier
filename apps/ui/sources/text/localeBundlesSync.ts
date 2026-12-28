import type { SupportedLanguage } from './_all';
import { en } from './translations/en';
import { BUNDLED_PLUGIN_TRANSLATIONS as englishPlugins } from './bundledPluginTranslations/en.generated';

export type LocaleBundle = Readonly<{
    host: Record<string, unknown>;
    plugins: Readonly<Record<string, string | undefined>>;
}>;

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
        bundles.set('en', { host: en, plugins: englishPlugins });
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
