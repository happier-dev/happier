import { existsSync, readdirSync } from 'node:fs';

import { expect, it } from 'vitest';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, SUPPORTED_LANGUAGE_CODES } from '@/text';
import { collectStaticTranslationKeys } from '../../../../../../scripts/testing/assertPluginTranslationCoverage';
import { resolvePluginUiFrameworkTranslations } from './pluginUiFrameworkTranslations';

it('projects every shared plugin-ui message that plugin-ui or a bundled plugin asks for, in every app locale', async () => {
    const packages = new URL('../../../../../../packages/', import.meta.url);
    const pluginRoots = readdirSync(new URL('plugins/', packages), { withFileTypes: true })
        .map(entry => new URL(`plugins/${entry.name}/src/`, packages)).filter(root => existsSync(root));
    const keys = collectStaticTranslationKeys([new URL('plugin-ui/src/', packages), ...pluginRoots]
        .map(sourceRoot => ({ sourceRoot, prefix: 'happier.plugin-ui.' })));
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
    // The component shows this sentence as it comes, so the day's format is already in it.
    for (const [locale, translations] of projected) {
        expect(translations['happier.plugin-ui.propertyList.date'], locale).toContain(translations['happier.plugin-ui.propertyList.datePlaceholder']);
    }
    expect(french?.['happier.plugin-ui.form.required']).not.toBe(english?.['happier.plugin-ui.form.required']);
});
