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

// "Forgot 1 facts" (Memory Undo): one fact keeps its own sentence, more are counted.
describe('Memory forgotten-fact plurals', () => {
    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca], ['pl', pl], ['ru', ru]] as const)('inflects the fact count in %s', (_name, locale) => {
        const { forgot } = locale.memoryContext.memory;
        expect(forgot({ count: 1 })).not.toBe(forgot({ count: 2 }).replace('2', '1'));
        expect(forgot({ count: 12 })).toContain('12');
    });
    it('uses the few and many forms of Polish and Russian', () => {
        expect([2, 5, 12, 22].map((count) => pl.memoryContext.memory.forgot({ count }))).toEqual([
            'Zapomniano 2 fakty', 'Zapomniano 5 faktów', 'Zapomniano 12 faktów', 'Zapomniano 22 fakty']);
        expect([1, 2, 5, 11, 21].map((count) => ru.memoryContext.memory.forgot({ count }))).toEqual([
            'Забыт 1 факт', 'Забыто 2 факта', 'Забыто 5 фактов', 'Забыто 11 фактов', 'Забыт 21 факт']);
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

// "1 Merged PRs" (Shipped card, D1): the counted unit and the lines beside it take the singular for one.
describe('Usage merged-PR plurals', () => {
    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca], ['pl', pl], ['ru', ru]] as const)('inflects the merged-PR unit in %s', (_name, locale) => {
        const { mergedPrsUnit } = locale.usage.board.page;
        expect(mergedPrsUnit({ count: 1 })).not.toBe(mergedPrsUnit({ count: 5 }));
    });

    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca], ['pl', pl]] as const)('inflects the linked-PR count in %s', (_name, locale) => {
        const { shippedCount } = locale.usage.board.charts;
        expect(shippedCount({ count: 1 })).not.toBe(shippedCount({ count: 5 }).replace('5', '1'));
    });

    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['pt', pt], ['ca', ca]] as const)('inflects the pull-request caption in %s', (_name, locale) => {
        const { outcomesCaption } = locale.usage.board.work;
        expect(outcomesCaption({ count: 1 })).not.toBe(outcomesCaption({ count: 2 }).replace('2', '1'));
    });
});

// "adds 1 themes" (Store theme preview): installing one theme adds one theme.
describe('Theme install consequence plurals', () => {
    it.each([['en', en], ['de', de], ['fr', fr], ['es', es], ['it', itLocale], ['pt', pt], ['ca', ca], ['pl', pl]] as const)('inflects the theme count in %s', (_name, locale) => {
        const line = (count: number) => locale.themeStore.installConsequence({ face: 'F', here: 'H', count });
        expect(line(1)).not.toBe(line(2).replace('2', '1'));
        expect(line(1)).toContain('1');
    });
    it('uses the few and many forms of Polish', () => {
        expect([1, 2, 5, 12, 22].map((count) => pl.themeStore.installConsequence({ face: 'F', here: 'H', count }).match(/doda (\d+ \S+)/)?.[1]))
            .toEqual(['1 motyw', '2 motywy', '5 motywów', '12 motywów', '22 motywy']);
    });
});
