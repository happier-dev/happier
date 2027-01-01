import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';

import type { TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import type { RepeatWord } from '@/text/translations/repeatResultTranslations.shared';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

type ScheduleWhen = Extract<TriggerWhenValue, { kind: 'schedule' }>;

export function readRepeatWord(when: ScheduleWhen): RepeatWord {
    switch (when.schedule?.repeat) {
        case 'monthlyWeekday': return 'month';
        case 'weekly': return 'week';
        case 'daily': return 'day';
        case 'weekdays': return 'weekdays';
        case 'hourly': return 'again';
        default: return when.everyMs === undefined ? 'schedule' : 'again';
    }
}

/** One coming date in the schedule's own time zone, and the month it is about when it is about one. */
export type RepeatEdition = Readonly<{
    at: number;
    timeZone: string;
    month: string;
    day: string;
    /** "6 April" */
    date: string;
    /** "Monday 6 April" */
    fullDate: string;
    /** "Monday, 09:00" */
    weekdayTime: string;
    time: string;
    about: string | null;
}>;

/** The clock as the window's own At field shows and takes it, so its sheets and that field say one time one way. */
const AT_FIELD_CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

const part = (at: number, timeZone: string, options: Intl.DateTimeFormatOptions) => formatWithCachedDateTimeFormatter(at, undefined, { ...options, timeZone });

export function describeRepeatEdition(at: number, timeZone: string, monthly: boolean): RepeatEdition {
    const covers = monthly ? previousCalendarMonth(at, timeZone) : undefined;
    const time = part(at, timeZone, AT_FIELD_CLOCK);
    return {
        at,
        timeZone,
        month: part(at, timeZone, { month: 'long' }),
        day: part(at, timeZone, { day: 'numeric' }).replace(/\D/gu, ''),
        date: part(at, timeZone, { day: 'numeric', month: 'long' }),
        fullDate: part(at, timeZone, { weekday: 'long', day: 'numeric', month: 'long' }),
        weekdayTime: `${part(at, timeZone, { weekday: 'long' })}, ${time}`,
        time,
        about: covers ? monthName(covers.startDate) : null,
    };
}

/** "4月6日月曜日" has no spaces to break at, so a line could end inside 月曜日. Joined, it goes to the next line whole. */
export function unbrokenDate(date: string): string {
    return date.replace(/[\p{Script=Han}\d](?=\p{Script=Han})|\p{Script=Han}(?=\d)/gu, '$&\u2060');
}

export function monthName(startDate: string, withYear = false): string {
    return part(Date.parse(startDate), 'UTC', { month: 'long', ...(withYear ? { year: 'numeric' } : {}) });
}

/** "1 – 5 March": the days one made now is about. */
export function describeDays(period: Readonly<{ startDate: string; endDate: string }>): string {
    const start = Date.parse(period.startDate);
    const end = Date.parse(period.endDate);
    const options = { day: 'numeric', month: 'long', timeZone: 'UTC' } as const;
    const formatter = new Intl.DateTimeFormat(undefined, options);
    return typeof formatter.formatRange === 'function' ? formatter.formatRange(start, end)
        : `${formatter.format(start)} – ${formatter.format(end)}`;
}

/**
 * The months another one can be made of, newest first, as "2026-02": before the one this result is about, else the last
 * complete ones. A month that is already here isn't offered again.
 */
export function offeredMonths(input: Readonly<{ covered: string | null; made: readonly string[]; at: number; timeZone: string; count: number }>): string[] {
    const newest = input.covered ? shiftMonth(input.covered, -1) : previousCalendarMonth(input.at, input.timeZone)?.startDate.slice(0, 7);
    if (newest === undefined) return [];
    return Array.from({ length: input.count + input.made.length }, (_, index) => shiftMonth(newest, -index))
        .filter(month => !input.made.includes(month)).slice(0, input.count);
}

function shiftMonth(month: string, by: number): string {
    return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * The month a result's own title names ("Marketing in November"), when it names exactly one: the last such month before
 * it was made, or the year standing beside it. Read in this device's language and in English, the way each writes it.
 */
export function readTitledMonth(title: string, madeAt: number, timeZone: string): string | null {
    const named = [...Array(12).keys()].filter(month => monthWords(month).some(word =>
        new RegExp(`(?<![\\p{Ll}\\p{Lu}\\d十])${word}(?!\\p{Ll})`, 'u').test(title)));
    if (named.length !== 1) return null;
    const month = String(named[0]! + 1).padStart(2, '0');
    const years = new Set(title.match(/(?<!\d)20\d{2}(?!\d)/gu) ?? []);
    if (years.size > 1) return null;
    const made = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).format(madeAt).slice(0, 7);
    const [year] = years;
    const stated = `${year ?? made.slice(0, 4)}-${month}`;
    return year || stated <= made ? stated : `${Number(made.slice(0, 4)) - 1}-${month}`;
}

/** "listopad" and "listopada", "noviembre" and "Noviembre": how a title may write one month. */
function monthWords(month: number): string[] {
    const at = Date.UTC(2026, month, 1);
    const written = [undefined, 'en'].flatMap(locale => [
        new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(at),
        new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).formatToParts(at).find(part => part.type === 'month')?.value ?? '',
    ]).filter(word => /\p{L}/u.test(word));
    return [...new Set(written.flatMap(word => [word, word.charAt(0).toLocaleUpperCase() + word.slice(1)]))];
}
