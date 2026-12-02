import { describe, expect, it } from 'vitest';

import { ca } from './translations/ca';
import { de } from './translations/de';
import { en } from './translations/en';
import { es } from './translations/es';
import { fr } from './translations/fr';
import { it as itLocale } from './translations/it';
import { pl } from './translations/pl';
import { pt } from './translations/pt';
import { ru } from './translations/ru';

// "Longest streak: 1 days" (Usage r10): a count of one takes the singular in every locale that inflects it.
describe('Usage longest-streak plurals', () => {
    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca]] as const)('inflects the day count in %s', (_name, locale) => {
        const line = locale.usage.board.howYouWork.longestStreak;
        expect(line({ count: 1 })).not.toBe(line({ count: 2 }).replace('2', '1'));
    });
});

// "1 active days" (Usage lab fidelity D13): the recap's streak lines take the singular for one active day too.
describe('Usage recap active-day plurals', () => {
    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca], ['pl', pl], ['ru', ru]] as const)('inflects the active-day count in %s', (_name, locale) => {
        const { currentStreakSubtitle, currentStreakSubtitleForPeriod } = locale.usage.summary;
        expect(currentStreakSubtitle({ count: 1 })).not.toBe(currentStreakSubtitle({ count: 2 }).replace('2', '1'));
        const period = (count: number) => currentStreakSubtitleForPeriod({ count, period: 'P' });
        expect(period(1)).not.toBe(period(2).replace('2', '1'));
    });
});
