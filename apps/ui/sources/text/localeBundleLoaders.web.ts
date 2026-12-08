import { Asset } from 'expo-asset';
import type { SupportedLanguage } from './_all';
import type { LocaleBundle } from './localeBundlesSync';
import { LOCALE_ASSETS } from './localeAssets.generated';

// Browsers cache a failed module fetch in their module map. A person's next
// acquisition must use a fresh URL; locale choice and settled caching stay in localeBundlesSync.
const failedImports = new Map<SupportedLanguage, number>();

/** Execute authored formatters as a same-origin module under script-src 'self'. */
export async function loadLocaleBundle(language: Exclude<SupportedLanguage, 'en'>): Promise<LocaleBundle> {
    let uri = Asset.fromModule(LOCALE_ASSETS[language]).uri;
    const failures = failedImports.get(language) ?? 0;
    if (failures > 0) {
        const retry = new URL(uri, globalThis.location.href);
        retry.searchParams.set('happierLocaleRetry', String(failures));
        uri = retry.href;
    }
    try {
        const module: { bundle: LocaleBundle } = await import(/* @metro-ignore */ uri);
        return module.bundle;
    } catch (error) {
        failedImports.set(language, failures + 1);
        throw error;
    }
}
