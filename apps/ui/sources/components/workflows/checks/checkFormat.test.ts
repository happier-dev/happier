import { afterEach, expect, it, vi } from 'vitest';

import { t } from '@/text';
import { sayToldReading } from './CheckToldChart';
import { formatCheckDays, sayWithComputer } from './checkFormat';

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

it('a computer whose name is not known has its capital only at the start of a sentence', () => {
    const unnamed = t('viewChecks.thisComputer');
    const starts = (computer: string) => sayWithComputer(computer, name => t('viewChecks.startsWhenOn', { computer: name }));
    const looks = (computer: string) => sayWithComputer(computer, name => t('viewChecks.computerLooks', { computer: name }));
    expect(starts(unnamed)).toBe('Starts when your computer is on');
    expect(looks(unnamed)).toBe('Your computer looks, while it is on');
    expect(looks('mac-mini')).toBe('mac-mini looks, while it is on');
});
