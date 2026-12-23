import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { de } from './translations/de';
import { en } from './translations/en';

// The only fake is the locale file transport (a network fetch on the web): the language state under it is real.
const unavailable = vi.hoisted(() => ({ languages: new Set<string>() }));

async function loadText() {
    vi.resetModules();
    vi.doMock('./localeBundleLoaders', async () => {
        const real = await vi.importActual<typeof import('./localeBundleLoaders')>('./localeBundleLoaders');
        return {
            loadLocaleBundle: async (language: Parameters<typeof real.loadLocaleBundle>[0]) => {
                if (unavailable.languages.has(language)) throw new Error(`Failed to fetch dynamically imported module: ${language}`);
                return real.loadLocaleBundle(language);
            },
        };
    });
    return import('./i18n');
}

describe('boot when the selected language file is unavailable', () => {
    beforeEach(() => { unavailable.languages.clear(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); vi.doUnmock('./localeBundleLoaders'); });

    it('starts in English instead of failing, and keeps the saved choice for the next attempt', async () => {
        const text = await loadText();
        unavailable.languages.add('de');
        text.setPreferredLanguageFromSettings('de');

        await expect(text.preloadTranslations()).resolves.toBeUndefined();
        expect(text.getPreferredLanguage()).toBe('en');
        expect(text.t('tabs.inbox')).toBe(en.tabs.inbox);

        // The choice was not dropped: the next start (a later preload with the file back) activates it.
        unavailable.languages.clear();
        await text.preloadTranslations();
        expect(text.getPreferredLanguage()).toBe('de');
        expect(text.t('tabs.inbox')).toBe(de.tabs.inbox);
    });

    it('still refuses a Settings change to a language it cannot load, leaving the current language', async () => {
        const text = await loadText();
        unavailable.languages.add('de');
        await expect(text.preloadTranslationsForSettings('de')).rejects.toThrow();
        expect(text.getPreferredLanguage()).toBe('en');
    });
});
