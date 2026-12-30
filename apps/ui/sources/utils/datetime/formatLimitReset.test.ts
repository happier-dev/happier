import { afterEach, describe, expect, it } from 'vitest';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import { formatLimitReset } from './formatLimitReset';

const previousLanguage = getPreferredLanguage();
afterEach(() => setPreferredLanguageFromSettings(previousLanguage));

const now = new Date(2026, 1, 2, 12).getTime();

describe('formatLimitReset', () => {
  it.each([
    ['en', new Date(2026, 1, 2, 22, 37), 'resets 10:37 PM'],
    ['de', new Date(2026, 1, 2, 22, 37), 'wird um 22:37 zurückgesetzt'],
    ['de', new Date(2026, 1, 6, 22, 37), 'wird Fr um 22:37 zurückgesetzt'],
    ['de', new Date(2026, 1, 20, 22, 37), 'wird am 20. Feb. zurückgesetzt'],
    ['fr', new Date(2026, 1, 2, 22, 37), 'à 22:37'],
  ] as const)('reads as a sentence in %s for %s', async (language, at, words) => {
    await preloadTranslationsForSettings(language);
    setPreferredLanguageFromSettings(language);
    expect(formatLimitReset(at.getTime(), now).replace(/\u202f/g, ' ')).toContain(words);
  });
});
