import { afterEach, describe, expect, it, vi } from 'vitest';

import { en } from './translations/en';
import { ru } from './translations/ru';

// Default-language assertions must not depend on the host machine's locale
// (Windows CI can resolve `Intl` to ja-JP). Device-locale resolution itself is
// covered by i18n.deviceLocales.test.ts.
vi.mock('./deviceLocales', () => ({
    getDeviceLocales: () => [{ languageCode: 'en', languageScriptCode: null }],
}));

import { hasTranslation, setPreferredLanguageFromSettings, t, tLoose } from './i18n';

describe('text/i18n', () => {
    afterEach(() => {
        setPreferredLanguageFromSettings(null);
    });

    it('translates the default language and nested function entries', () => {
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
        expect(t('promptLibrary.profileStacksSubtitle', { count: 2 })).toBe(en.promptLibrary.profileStacksSubtitle({ count: 2 }));
        expect(tLoose('tabs.inbox')).toBe(en.tabs.inbox);
    });

    it('uses the Antigravity product name for the agy backend', () => {
        expect(en.settingsProviders.plugins.agy.title).toBe('Antigravity');
        expect(en.agentInput.agent.agy).toBe('Antigravity');
        expect(en.profiles.aiBackend.agySubtitleExperimental).toBe('Antigravity CLI (experimental)');
    });

    it('reports missing keys without throwing', () => {
        expect(hasTranslation('tabs.inbox')).toBe(true);
        expect(hasTranslation('not.a.real.key')).toBe(false);
        expect(tLoose('not.a.real.key')).toBe('not.a.real.key');
    });

    it('resolves a non-default preferred language and returns to the default when it is cleared', () => {
        // Locale trees are materialized lazily, so a preferred language that is not the default is
        // the case that proves the right tree is reachable rather than silently falling back to `en`.
        expect(ru.tabs.inbox).not.toBe(en.tabs.inbox);

        setPreferredLanguageFromSettings('ru');
        expect(t('tabs.inbox')).toBe(ru.tabs.inbox);
        expect(t('promptLibrary.profileStacksSubtitle', { count: 2 })).toBe(
            ru.promptLibrary.profileStacksSubtitle({ count: 2 }),
        );

        setPreferredLanguageFromSettings(null);
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
    });

    it('ignores an unsupported preferred language instead of losing translations', () => {
        setPreferredLanguageFromSettings('kl');
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
    });
});
