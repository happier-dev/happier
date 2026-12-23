import { Asset } from 'expo-asset';
import type { SupportedLanguage } from './_all';
import type { LocaleBundle } from './localeBundlesSync';
import { LOCALE_ASSETS } from './localeAssets.generated';

// Browsers keep a failed module fetch per URL, in the module map and in the HTTP cache (a stored response
// without a JavaScript content type is refused again on every reload, and a persisted language then stops boot).
// A failed acquisition therefore retries once under a fresh URL, and the next acquisition starts from another;
// locale choice and settled caching stay in localeBundlesSync.
const failedImports = new Map<SupportedLanguage, number>();

/** Execute authored formatters as a same-origin module under script-src 'self'. */
export async function loadLocaleBundle(language: Exclude<SupportedLanguage, 'en'>): Promise<LocaleBundle> {
    const assetUri = Asset.fromModule(LOCALE_ASSETS[language]).uri;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const failures = failedImports.get(language) ?? 0;
        let uri = assetUri;
        if (failures > 0) {
            const retry = new URL(assetUri, globalThis.location.href);
            retry.searchParams.set('happierLocaleRetry', String(failures));
            uri = retry.href;
        }
        try {
            const module: { bundle: LocaleBundle } = await import(/* @metro-ignore */ uri);
            return module.bundle;
        } catch (error) {
            failedImports.set(language, failures + 1);
            lastError = error;
        }
    }
    throw lastError;
}
