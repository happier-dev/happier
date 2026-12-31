import { describe, expect, it } from 'vitest';
import { formatTokenCount, formatTokenCountLong, formatUsageCost, formatUsageCalendarDate, formatUsageCalendarRange, formatUsageChartClock, formatUsageDuration,
    formatUsageDurationCompact, formatUsageSharePercent, formatUsageUtcOffset, isUnattributedUsageAgentId } from './usageFormatting.js';

describe('shared Usage formatting', () => {
    it('keeps unknown quantities distinct from measured zero', () => {
        expect(formatTokenCount(null)).toBe('—');
        expect(formatTokenCountLong(null)).toBe('—');
        expect(formatUsageCost(null, 'USD')).toBe('—');
        expect(formatTokenCount(0, 'en')).toBe('0');
        expect(formatTokenCountLong(0, 'en')).toBe('0');
        expect(formatUsageCost(0, 'USD', 'en')).toBe('$0.00');
    });
    it('drops the cents of a glanced amount only from ten up, and never rounds an amount to nothing', () => {
        const short = (amount: number | null) => formatUsageCost(amount, 'USD', 'en', 'short');
        expect(short(null)).toBe('—');
        expect(short(38.4)).toBe('$38');
        expect(short(1234.56)).toBe('$1,235');
        expect(short(9.4)).toBe('$9.40');
        expect(short(0.0012)).toBe(formatUsageCost(0.0012, 'USD', 'en'));
        expect(short(0)).toBe('$0.00');
        // Without the style the amount keeps its cents.
        expect(formatUsageCost(38.4, 'USD', 'en')).toBe('$38.40');
    });
    it('formats money and compact quantities in the supplied reader locale', () => {
        expect(formatTokenCount(321_900_000, 'fr')).toBe('321,9\u00a0M');
        expect(formatUsageCost(21.76, 'USD', 'fr')).toBe('21,76\u00a0$US');
        expect(formatTokenCount(1_000, 'en')).toBe('1K');
    });
    it('keeps measured duration rounding and host-owned long/narrow unit labels', () => {
        const labels = {
            seconds: (seconds: number) => `${seconds} s`,
            minutes: (minutes: number) => `${minutes} min`,
            hours: (hours: number, minutes: number) => `${hours} h ${minutes} min`,
        };
        // A measured zero is said in the smallest unit, so a column of short turns keeps one unit (R137 run length).
        expect(formatUsageDuration(0, labels)).toBe('0 s');
        expect(formatUsageDuration(40_000, labels)).toBe('40 s');
        // A measured turn too short to round to a second is under one, never "0 min" (R135 N4).
        expect(formatUsageDuration(300, labels)).toBe('<1 s');
        expect(formatUsageDurationCompact(300, 'en-US')).toBe('<1s');
        expect(formatUsageDuration(59_500, labels)).toBe('1 min');
        expect(formatUsageDuration(3_570_000, labels)).toBe('1 h 0 min');
        expect(formatUsageDuration(11_520_000, labels)).toBe('3 h 12 min');
        expect(formatUsageDurationCompact(0, 'en-US')).toBe('0s');
        expect(formatUsageDurationCompact(3_570_000, 'en-US')).toBe('1h');
        expect(formatUsageDurationCompact(11_520_000, 'en-US')).toBe('3h 12m');
        expect(formatUsageDurationCompact(40_000, 'fr-FR')).toBe(new Intl.NumberFormat('fr-FR', {
            style: 'unit', unit: 'second', unitDisplay: 'narrow',
        }).format(40));
    });

    it('formats the supplied fixed-offset calendar with an exclusive end and collapses one displayed day', () => {
        const date = (day: number) => new Intl.DateTimeFormat('en-US', {
            month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
        }).format(Date.UTC(2026, 0, day));
        const startMs = Date.parse('2026-01-01T22:00:00Z');
        const oneDayEnd = Date.parse('2026-01-02T22:00:00Z');
        expect(formatUsageCalendarDate(startMs, 120, undefined, 'en-US')).toBe(date(2));
        expect(formatUsageCalendarRange(startMs, oneDayEnd, 120, 'en-US')).toBe(date(2));
        expect(formatUsageCalendarRange(startMs, oneDayEnd + 86_400_000, 120, 'en-US')).toBe(`${date(2)} – ${date(3)}`);
        expect(formatUsageCalendarRange(startMs, startMs, 120, 'en-US')).toBe(date(2));
        expect(formatUsageCalendarDate(Date.UTC(2026, 0, 2, 2), -330, undefined, 'en-US')).toBe(date(1));
    });

    it('retains the chart closing tick, fractional hours, share units and explicit fixed offsets', () => {
        expect(formatUsageChartClock(0)).toBe('00:00');
        expect(formatUsageChartClock(24)).toBe('24:00');
        expect(formatUsageChartClock(7.5)).toBe('07:30');
        expect(formatUsageSharePercent(0)).toBe('0%');
        expect(formatUsageSharePercent(0.245)).toBe('25%');
        // A partial share never reads as none or all: Claude's 94k beside Codex's 321M is not "0%".
        expect([formatUsageSharePercent(0.0003), formatUsageSharePercent(0.9997), formatUsageSharePercent(1)]).toEqual(['<1%', '>99%', '100%']);
        expect(formatUsageUtcOffset(120)).toBe('UTC+02:00');
        expect(formatUsageUtcOffset(-330)).toBe('UTC−05:30');
    });

    it('identifies Usage bridge ids that mean the Agent was not attributed', () => {
        expect(['', 'unknown', 'legacy'].map(isUnattributedUsageAgentId)).toEqual([true, true, true]);
        expect(isUnattributedUsageAgentId('custom-acp')).toBe(false);
    });
});
