import { formatWorkflowNoticePeriod, workflowCheckNumberFormatOptions, type WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { getConjunctionListFormat } from '@/utils/text/joinList';

import type { CheckPeriod } from './viewCheck';

const DAY_MS = 86_400_000;
const HOUR = { hour: 'numeric', minute: '2-digit' } as const;
const DATE = { tick: { day: 'numeric', month: 'short' }, hourTick: HOUR, day: { weekday: 'long', day: 'numeric', month: 'long' },
    since: { day: 'numeric', month: 'long' } } as const;

/** A sentence that names a computer. "Your computer", said while its own name isn't known, has its capital only at the start. */
export function sayWithComputer(computer: string, say: (computer: string) => string): string {
    const unnamed = t('viewChecks.thisComputer');
    if (computer !== unnamed) return say(computer);
    const said = say(unnamed.charAt(0).toLocaleLowerCase() + unnamed.slice(1));
    return said.charAt(0).toLocaleUpperCase() + said.slice(1);
}

export function formatCheckNumber(value: number): string {
    return formatWithCachedNumberFormatter(value, undefined, workflowCheckNumberFormatOptions(value));
}

/** A day or week is the calendar day it was counted for, whatever the reader's zone; an hour is the reader's own hour. */
export function formatCheckPeriod(at: number, daily: boolean, kind: keyof typeof DATE): string {
    return formatWithCachedDateTimeFormatter(at, undefined, daily ? { ...DATE[kind], timeZone: 'UTC' }
        : { ...DATE[kind], ...(kind === 'day' ? HOUR : {}) });
}

/** The moment a period is named by: the day or week it was counted for; a shorter one is named by its end, as its alert says. */
export function readCheckPeriodMoment({ from, to }: CheckPeriod['period'], daily: boolean): number {
    return daily ? from : to;
}

/** An hourly notice names its hours in UTC, as its phone message and its stored words do. Here each of them is the reader's own hour, as in its chart,
 *  with its day where that isn't the newest number's. */
export function sayNoticeHours(sentence: string, curve: WorkflowMetricNoticeCurveV1 | undefined): string {
    const hours = curve?.points.filter(({ periodStart, periodEnd }) => periodEnd - periodStart < DAY_MS
        && new Date(periodEnd).getTimezoneOffset() !== 0) ?? [];
    const day = (at: number) => formatCheckPeriod(at, false, 'tick');
    const today = curve && day(curve.points[curve.pointIndex]!.periodEnd);
    let said = sentence;
    // Stored with a date where the UTC day is another one. Those come first: without it they read the same.
    for (const dated of [true, false]) for (const { value, periodStart, periodEnd } of hours) {
        const stored = formatWorkflowNoticePeriod({ value: String(value), periodStart, periodEnd }, periodEnd,
            dated ? { latestPeriodEnd: periodEnd + DAY_MS, clock: 'utc' } : undefined);
        const own = `at ${formatCheckPeriod(periodEnd, false, 'hourTick')}${day(periodEnd) === today ? '' : ` on ${day(periodEnd)}`}`;
        said = said.split(`${value} ${stored}`).reduce((before, after) => `${before}${value} ${after.startsWith(' on ') ? stored : own}${after}`);
    }
    return said;
}

/** "Saturday 28 February and Thursday 5 March", in the reader's language; null once there are too many to read. */
export function formatCheckDays(periods: readonly CheckPeriod['period'][], daily: boolean): string | null {
    if (periods.length === 0 || periods.length > 3) return null;
    const days = periods.map(period => formatCheckPeriod(readCheckPeriodMoment(period, daily), daily, 'day'));
    return getConjunctionListFormat().format(days);
}

/** What a person types for a number, with either decimal sign; null while it isn't one. */
export function readTypedLimit(text: string): number | null {
    const groupSign = formatCheckNumber(12_345).match(/[^\d]/u)?.[0];
    const digits = text.replace(/[\s'\u2019]/gu, '');
    const signs = digits.match(/[.,]/gu) ?? [];
    const last = signs.at(-1);
    // "1,000" is a thousand where commas group and "0,5" is a half; a sign used twice always groups.
    const groups = last !== undefined && (signs.filter(sign => sign === last).length > 1
        || (last === groupSign && /^-?[1-9]\d{0,2}[.,]\d{3}$/u.test(digits)));
    const plain = last === undefined ? digits : groups ? digits.replace(/[.,]/gu, '')
        : digits.replace(new RegExp(`[.,](?=.*[${last}])`, 'gu'), '').replace(last, '.');
    return /^-?(\d+\.?\d*|\.\d+)$/u.test(plain) ? Number(plain) : null;
}
