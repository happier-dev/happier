import { afterEach, expect, it, vi } from 'vitest';

import { formatWorkflowMetricNotice } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

import { t } from '@/text';
import { sayToldReading } from './CheckToldChart';
import { formatCheckDays, sayNoticeHours, sayWithComputer } from './checkFormat';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterEach(() => { vi.unstubAllEnvs(); });

it('names an hour by its end as its alert does, and a day or a week by the day it was counted for', () => {
    vi.stubEnv('TZ', 'Asia/Kolkata');
    const end = Date.UTC(2027, 0, 2, 6);
    const said = (length: number, to: number) => sayToldReading({ points: [{ value: 41, periodStart: to - length, periodEnd: to }], pointIndex: 0, limit: { side: 'below', value: 50 } });
    expect(said(HOUR, end).join(' · ')).toMatch(/^41 on Saturday, January 2 at 11:30\sAM · Below 50$/u);
    expect(formatCheckDays([{ from: end - HOUR, to: end }], false)).toMatch(/11:30\sAM$/u);
    const midnight = Date.UTC(2027, 0, 2);
    expect(said(DAY, midnight)[0]).toBe('41 on Friday, January 1');
    expect(formatCheckDays([{ from: midnight - DAY, to: midnight }], true)).toBe('Friday, January 1');
    expect(said(7 * DAY, Date.UTC(2026, 11, 28))[0]).toBe('41 in the week of December 21');
});

const hourlyPoints = (end: number, values: readonly number[], length = HOUR) => values.map((value, index) => ({ value,
    periodStart: end - (values.length - index) * length, periodEnd: end - (values.length - 1 - index) * length }));
const reading = (point: ReturnType<typeof hourlyPoints>[number]) => ({ ...point, value: String(point.value) });
const plain = (text: string) => text.replaceAll('\u202f', ' ');

it('says the hours of a stored notice as the reader’s own, as its chart does', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const points = hourlyPoints(Date.UTC(2027, 3, 29, 5), [62, 1240, 61, 44, 41]);
    const curve = { points, pointIndex: 4 };
    const told = formatWorkflowMetricNotice({ kind: 'threshold', threshold: { side: 'below', limit: '50' }, latest: reading(points[4]!), earlier: [reading(points[3]!)], clock: 'utc' }).body;
    expect(told).toContain('41 at 05:00 UTC');
    expect(told).toContain('44 at 04:00 UTC');
    expect(plain(sayNoticeHours(told, curve))).toBe(told.replace('05:00 UTC', '1:00 AM').replace('04:00 UTC', '12:00 AM'));
    const back = formatWorkflowMetricNotice({ kind: 'recovery', latest: reading(points[4]!), earlier: [reading(points[1]!)], clock: 'utc' }).body;
    expect(back).toContain('1240 at 02:00 UTC');
    // One day in UTC, but the evening before for this reader.
    expect(plain(sayNoticeHours(back, curve))).toBe(back.replace('05:00 UTC', '1:00 AM').replace('02:00 UTC', '10:00 PM on Apr 28'));
});

it('names no day where two days in UTC are one for the reader', async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    // A running App keeps its formatters in the zone it started in.
    vi.resetModules();
    const { sayNoticeHours: say } = await import('./checkFormat');
    const points = hourlyPoints(Date.UTC(2027, 3, 29, 2), [44, 1240, 61, 58, 41]);
    const body = formatWorkflowMetricNotice({ kind: 'recovery', latest: reading(points[4]!), earlier: [reading(points[0]!), reading(points[1]!)], clock: 'utc' }).body;
    expect(body).toContain('44 at 22:00 UTC on Apr 28 and 1240 at 23:00 UTC on Apr 28');
    expect(plain(say(body, { points, pointIndex: 4 }))).toBe('Back to 41 at 11:00 AM. It was 44 at 7:00 AM and 1240 at 8:00 AM.');
});

it('leaves a notice as it is stored where there is no hour of its curve to say', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const end = Date.UTC(2027, 3, 29, 5);
    const points = hourlyPoints(end, [44, 41]);
    const curve = { points, pointIndex: 1 };
    const body = formatWorkflowMetricNotice({ kind: 'recovery', latest: reading(points[1]!), clock: 'utc' }).body;
    expect(sayNoticeHours(body, undefined)).toBe(body);
    // A dip that is older than the curve keeps its own date, whatever number and hour it shares with a point.
    for (const words of ['Call Ben, he looks at 05:00 UTC.', '41 at 05:00 UTC on Apr 20.']) expect(sayNoticeHours(words, curve)).toBe(words);
    const days = hourlyPoints(Date.UTC(2027, 3, 29), [44, 41], DAY);
    const daily = formatWorkflowMetricNotice({ kind: 'recovery', latest: reading(days[1]!), earlier: [reading(days[0]!)], clock: 'utc' }).body;
    expect(sayNoticeHours(daily, { points: days, pointIndex: 1 })).toBe(daily);
    vi.stubEnv('TZ', 'UTC');
    expect(sayNoticeHours(body, curve)).toBe(body);
});

it('a computer whose name is not known has its capital only at the start of a sentence', () => {
    const unnamed = t('viewChecks.thisComputer');
    const starts = (computer: string) => sayWithComputer(computer, name => t('viewChecks.startsWhenOn', { computer: name }));
    const looks = (computer: string) => sayWithComputer(computer, name => t('viewChecks.computerLooks', { computer: name }));
    expect(starts(unnamed)).toBe('Starts when your computer is on');
    expect(looks(unnamed)).toBe('Your computer looks, while it is on');
    expect(looks('mac-mini')).toBe('mac-mini looks, while it is on');
});
