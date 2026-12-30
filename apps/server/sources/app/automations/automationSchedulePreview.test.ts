import { CronExpressionParser } from 'cron-parser';
import { describe, expect, it, vi } from 'vitest';
import { previewAutomationSchedule, previewPreferredAutomationSlot } from './automationSchedulePreview';

describe('proposed schedule occurrence', () => {
    it('refuses a blank timezone in a preferred-time request', () => {
        expect(previewPreferredAutomationSlot({ timeZone: '   ', preferredTimes: ['09:00'], occupied: [] },
            new Date('2026-03-07T08:00:00Z'))).toEqual({ status: 'invalid_schedule' });
    });
    it.each([
        ['2026-02-12T13:00:00Z', '2026-02-12T14:00:00Z'],
        ['2026-07-12T12:00:00Z', '2026-07-12T13:00:00Z'],
    ])('uses the saved scheduler timezone from %s', (now, expected) => {
        expect(previewAutomationSchedule({ kind: 'cron', scheduleExpr: '0 9 * * *',
            everyMs: null, timezone: 'America/New_York' }, new Date(now))).toMatchObject({
            status: 'ready', nextRunAt: Date.parse(expected),
        });
    });
    it.each([
        { kind: 'cron', scheduleExpr: 'broken', everyMs: null, timezone: 'UTC' },
        { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'Invalid/Zone' },
        { kind: 'interval', scheduleExpr: null, everyMs: -1, timezone: null },
    ])('returns a typed invalid result for an unsavable schedule', schedule => {
        expect(previewAutomationSchedule(schedule, new Date('2026-03-07T15:00:00Z')))
            .toEqual({ status: 'invalid_schedule' });
    });
    it('previews interval and once schedules without writing a saved trigger', () => {
        const now = new Date('2026-03-07T15:00:00Z');
        expect(previewAutomationSchedule({ kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null }, now))
            .toEqual({ status: 'ready', nextRunAt: now.getTime() + 60_000,
                nextRunAts: [60_000, 120_000, 180_000].map(offset => now.getTime() + offset) });
        expect(previewAutomationSchedule({ kind: 'once', scheduledAt: now.getTime() + 120_000 }, now))
            .toEqual({ status: 'ready', nextRunAt: now.getTime() + 120_000, nextRunAts: [now.getTime() + 120_000] });
    });

    it.each([
        ['1#1', ['2026-03-02T14:00:00Z', '2026-04-06T13:00:00Z', '2026-05-04T13:00:00Z']],
        ['5L', ['2026-02-27T14:00:00Z', '2026-03-27T13:00:00Z', '2026-04-24T13:00:00Z']],
    ])('previews three %s dates across a daylight-saving transition', (weekday, dates) => {
        const expected = dates.map(date => Date.parse(date));
        expect(previewAutomationSchedule({ kind: 'cron', scheduleExpr: `0 9 * * ${weekday}`,
            everyMs: null, timezone: 'America/New_York' }, new Date('2026-02-26T15:00:00Z'))).toEqual({
            status: 'ready', nextRunAt: expected[0], nextRunAts: expected,
        });
    });

    it('skips a booked daily occurrence using the saved scheduler across a daylight-saving transition', () => {
        const now = new Date('2026-03-07T12:00:00Z');
        const daily = { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'America/New_York' };
        expect(previewAutomationSchedule(daily, now, new Set([Date.parse('2026-03-07T14:00:00Z')]))).toEqual({
            status: 'ready', nextRunAt: Date.parse('2026-03-08T13:00:00Z'),
            nextRunAts: ['2026-03-08T13:00:00Z', '2026-03-09T13:00:00Z', '2026-03-10T13:00:00Z'].map(date => Date.parse(date)),
        });
    });
});

describe('preferred slot computation', () => {
    const now = new Date('2026-03-07T07:00:00Z');
    const firstAtNine = Date.parse('2026-03-07T09:00:00Z');
    const bookedAtNine = Array.from({ length: 10 }, (_, day) => firstAtNine + day * 86_400_000);

    it('does not walk the booked future of a later preference when an earlier occurrence is free', () => {
        const parse = vi.spyOn(CronExpressionParser, 'parse');
        try {
            expect(previewPreferredAutomationSlot({ timeZone: 'UTC', preferredTimes: ['09:00', '08:00'],
                occupied: bookedAtNine }, now)).toEqual({ status: 'ready', nextRunAt: Date.parse('2026-03-07T08:00:00Z') });
            expect(parse).toHaveBeenCalledTimes(4);
        } finally { parse.mockRestore(); }
    });

    it('starts at a later day the person chose, and never before now', () => {
        const at = (notBefore: string) => previewPreferredAutomationSlot({ timeZone: 'America/New_York',
            preferredTimes: ['09:00'], occupied: [Date.parse('2026-03-20T13:00:00Z')],
            notBefore: Date.parse(notBefore) }, now);
        expect(at('2026-03-19T13:00:00Z')).toEqual({ status: 'ready', nextRunAt: Date.parse('2026-03-19T13:00:00Z') });
        expect(at('2026-03-20T04:00:00Z')).toEqual({ status: 'ready', nextRunAt: Date.parse('2026-03-21T13:00:00Z') });
        expect(at('2026-01-01T00:00:00Z')).toEqual({ status: 'ready', nextRunAt: Date.parse('2026-03-07T14:00:00Z') });
    });

    it('advances one parsed schedule through the booked prefix to the first free day', () => {
        const parse = vi.spyOn(CronExpressionParser, 'parse');
        try {
            expect(previewPreferredAutomationSlot({ timeZone: 'UTC', preferredTimes: ['09:00'],
                occupied: bookedAtNine }, now)).toEqual({ status: 'ready', nextRunAt: Date.parse('2026-03-17T09:00:00Z') });
            expect(parse).toHaveBeenCalledTimes(2);
        } finally { parse.mockRestore(); }
    });
});
