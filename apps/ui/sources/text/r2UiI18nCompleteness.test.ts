import { describe, expect, it } from 'vitest';

import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from './_all';
import { en } from './translations/en';
import { ru } from './translations/ru';
import { pl } from './translations/pl';
import { es } from './translations/es';
import { fr } from './translations/fr';
import { it as itLocale } from './translations/it';
import { pt } from './translations/pt';
import { ca } from './translations/ca';
import { de } from './translations/de';
import { zhHans } from './translations/zh-Hans';
import { zhHant } from './translations/zh-Hant';
import { ja } from './translations/ja';

const LOCALES: Record<SupportedLanguage, typeof en> = {
    en,
    ru,
    pl,
    es,
    fr,
    it: itLocale,
    pt,
    ca,
    de,
    'zh-Hans': zhHans,
    'zh-Hant': zhHant,
    ja,
};

function readPath(root: unknown, path: string): unknown {
    return path.split('.').reduce<unknown>(
        (cursor, segment) =>
            cursor && typeof cursor === 'object' ? (cursor as Record<string, unknown>)[segment] : undefined,
        root,
    );
}

describe('r2 UI 12-locale i18n completeness', () => {
    const namespaces = [
        'session.externalRestricted',
        'localServices.runningPrograms',
        'browserSurface.targetSwitcher',
        'homesJourneys.certificate',
    ] as const;

    it('covers all 12 supported locales with matching leaf types and non-English translations', () => {
        expect(SUPPORTED_LANGUAGE_CODES).toHaveLength(12);

        for (const ns of namespaces) {
            const enSection = readPath(en, ns) as Record<string, unknown>;
            expect(enSection, `en.${ns}`).toBeTruthy();
            const keys = Object.keys(enSection);
            expect(keys.length).toBeGreaterThan(0);

            for (const code of SUPPORTED_LANGUAGE_CODES) {
                const localeSection = readPath(LOCALES[code], ns) as Record<string, unknown> | undefined;
                expect(localeSection, `${code}.${ns}`).toBeTruthy();
                for (const key of keys) {
                    const enVal = enSection[key];
                    const locVal = localeSection?.[key];
                    expect(typeof locVal, `${code}.${ns}.${key}`).toBe(typeof enVal);
                    if (typeof enVal === 'string' && typeof locVal === 'string') {
                        expect(locVal.trim().length, `${code}.${ns}.${key} non-empty`).toBeGreaterThan(0);
                        if (code !== 'en') {
                            expect(locVal, `${code}.${ns}.${key} localized`).not.toBe(enVal);
                        }
                    }
                }
            }
        }
    });
});
