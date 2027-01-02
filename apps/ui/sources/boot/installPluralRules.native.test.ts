import { afterEach, describe, expect, it } from 'vitest';

import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { fillCount } from '@/text/translations/fillTranslation';

import { installPluralRules } from './installPluralRules.native';

const platformRules = Intl.PluralRules;

/** Hermes: Intl exists, PluralRules doesn't. */
function removePlatformRules() {
    Object.defineProperty(Intl, 'PluralRules', { configurable: true, writable: true, value: undefined });
}

afterEach(() => {
    Object.defineProperty(Intl, 'PluralRules', { configurable: true, writable: true, value: platformRules });
});

describe('plural rules on Hermes', () => {
    it.each(SUPPORTED_LANGUAGE_CODES)('chooses the same form as the platform rules in %s', language => {
        const expected = new platformRules(language);
        removePlatformRules();
        installPluralRules();
        const rules = new Intl.PluralRules(language);
        const numbers = [...Array.from({ length: 1_200 }, (_, n) => n), 10_011, 1_000_000, 1_000_001, 2_000_000, 0.5, 1.5, 2.5, 21.5];
        for (const n of numbers) expect([n, rules.select(n)]).toEqual([n, expected.select(n)]);
    });

    it('chooses English ordinals', () => {
        const expected = new platformRules('en', { type: 'ordinal' });
        removePlatformRules();
        installPluralRules();
        const rules = new Intl.PluralRules('en-US', { type: 'ordinal' });
        for (let n = 0; n <= 130; n++) expect([n, rules.select(n)]).toEqual([n, expected.select(n)]);
    });

    it('lets the App write a counted sentence', () => {
        removePlatformRules();
        const write = (count: number) => fillCount('pl', { one: '{count} plik', few: '{count} pliki', many: '{count} plików', other: '{count} pliku' })({ count });
        expect(() => write(1)).toThrow(TypeError);
        installPluralRules();
        expect([1, 3, 5].map(write)).toEqual(['1 plik', '3 pliki', '5 plików']);
    });

    it('keeps the rules a platform ships', () => {
        installPluralRules();
        expect(Intl.PluralRules).toBe(platformRules);
    });
});
