import { expect, it } from 'vitest';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, SUPPORTED_LANGUAGE_CODES } from '@/text';
import { collectStaticTranslationKeys } from '../../../../../../scripts/testing/assertPluginTranslationCoverage';
import { resolvePluginUiFrameworkTranslations } from './pluginUiFrameworkTranslations';

it('projects every shared Collection, Tabs, Capture, Form and Review publication message in every app locale', async () => {
    const sourceRoot = new URL('../../../../../../packages/plugin-ui/src/', import.meta.url);
    const keys = collectStaticTranslationKeys([
        { sourceRoot, prefix: 'happier.plugin-ui.capture.' },
        { sourceRoot, prefix: 'happier.plugin-ui.form.' },
        { sourceRoot, prefix: 'happier.plugin-ui.collection.' },
        { sourceRoot, prefix: 'happier.plugin-ui.tabs.' },
        { sourceRoot, prefix: 'happier.plugin-ui.reviewPublication.' },
    ]);
    expect(keys.size).toBeGreaterThan(0);

    const previous = getPreferredLanguage();
    const missing: string[] = [];
    const projected = new Map<string, Readonly<Record<string, string>>>();
    try {
        for (const locale of SUPPORTED_LANGUAGE_CODES) {
            await preloadTranslations(locale);
            setPreferredLanguageFromSettings(locale);
            const translations = resolvePluginUiFrameworkTranslations();
            projected.set(locale, translations);
            for (const key of keys) {
                const value = translations[key];
                if (!value?.trim()) missing.push(`${locale}: ${key}`);
            }
        }
    } finally {
        setPreferredLanguageFromSettings(previous);
    }
    expect(missing).toEqual([]);
    const french = projected.get('fr');
    const english = projected.get('en');
    expect(french?.['happier.plugin-ui.capture.noQueries']).not.toBe(english?.['happier.plugin-ui.capture.noQueries']);
    expect(french?.['happier.plugin-ui.form.required']).not.toBe(english?.['happier.plugin-ui.form.required']);
});
