import { describe, expect, it } from 'vitest';

import { formatClockTimeInput } from '@/components/workflows/triggers/triggerSchedule';
import { describeRepeatEdition, offeredMonths, readTitledMonth, unbrokenDate } from './repeatDates';

const at = Date.parse('2026-12-30T10:00:00Z');
const timeZone = 'Europe/Berlin';

describe('one coming date', () => {
    it.each([[7, 0], [22, 5]])('says the time as the At field beside it does', (hour, minute) => {
        const edition = describeRepeatEdition(Date.UTC(2027, 0, 4, hour, minute), 'UTC', true);
        expect(edition.time).toBe(formatClockTimeInput({ hour, minute }));
        expect(edition.weekdayTime).toContain(edition.time);
    });
});

it('a date without spaces breaks nowhere inside, and one with spaces stays as it is', () => {
    expect(unbrokenDate('4月6日月曜日').split('\u2060')).toEqual(['4', '月', '6', '日', '月', '曜', '日']);
    expect(unbrokenDate('Monday 6 April')).toBe('Monday 6 April');
});

describe('the months another one can be made of', () => {
    it('starts before the month the result is about, whatever today is, and leaves out what is already here', () => {
        expect(offeredMonths({ covered: '2026-11', made: [], at, timeZone, count: 2 })).toEqual(['2026-10', '2026-09']);
        expect(offeredMonths({ covered: '2026-02', made: ['2026-01', '2026-02'], at, timeZone, count: 2 })).toEqual(['2025-12', '2025-11']);
        expect(offeredMonths({ covered: null, made: [], at, timeZone, count: 2 })).toEqual(['2026-11', '2026-10']);
    });

    it.each([
        ['Marketing in November', '2026-11'],
        ['Marketing in January', '2026-01'],
        ['Shop, March 2024', '2024-03'],
        ['Marketing, November against October', null],
        ['Marketing report', null],
        ['What this may change', null],
        ['Decembers past', null],
    ])('reads the one month "%s" names', (title, month) => {
        expect(readTitledMonth(title, at, timeZone)).toBe(month);
    });

    it('takes a month that had not come yet from the year before', () => {
        expect(readTitledMonth('Marketing in December', Date.parse('2026-01-05T10:00:00Z'), timeZone)).toBe('2025-12');
    });
});
