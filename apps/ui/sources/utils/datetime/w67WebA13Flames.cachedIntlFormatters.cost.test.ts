import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    formatWithCachedDateTimeFormatter,
    formatWithCachedNumberFormatter,
} from './cachedIntlFormatters';
import {
    formatUsageCalendarDate,
    formatUsageObservedAt,
    formatUsageWeeklyBucketLabel,
} from '@/sync/domains/usage/usageCalendarPresentation';

describe('W67-WEB-A13-FLAMES P1-W66-3 cachedIntlFormatters & usageCalendarPresentation cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('T6: cachedIntlFormatters avoids localeCompare & JSON.stringify on unfrozen options while keeping Hermes constructor-identity & typeof guards', () => {
        const localeCompareSpy = vi.spyOn(String.prototype, 'localeCompare');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const ts = Date.UTC(2026, 9, 18, 14, 30);

        for (let i = 0; i < 200; i += 1) {
            formatWithCachedDateTimeFormatter(ts + i * 60_000, 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
            formatWithCachedDateTimeFormatter(ts + i * 60_000, 'en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
            formatWithCachedDateTimeFormatter(ts + i * 60_000, 'en-US', { hour: 'numeric', minute: '2-digit' });
            formatWithCachedNumberFormatter(i * 1.25, 'en-US', { maximumFractionDigits: 2, minimumFractionDigits: 1 });
        }

        const localeCompareCalls = localeCompareSpy.mock.calls.length;
        const stringifyCalls = stringifySpy.mock.calls.length;
        localeCompareSpy.mockRestore();
        stringifySpy.mockRestore();

        // Before fix: 1,400 ICU localeCompare calls + 800 JSON.stringify calls!
        expect(localeCompareCalls).toBe(0);
        expect(stringifyCalls).toBe(0);

        // Verify usageCalendarPresentation hits frozen option constants cleanly.
        expect(typeof formatUsageCalendarDate(ts, 0, undefined, 'en-US')).toBe('string');
        expect(typeof formatUsageObservedAt(ts, ts, 'en-US')).toBe('string');
        expect(typeof formatUsageObservedAt(ts - 86_400_000 * 5, ts, 'en-US')).toBe('string');
        expect(typeof formatUsageObservedAt(ts - 86_400_000 * 400, ts, 'en-US')).toBe('string');
        expect(typeof formatUsageWeeklyBucketLabel(ts, { startMs: ts, endMs: ts + 7 * 86_400_000, granularity: 'week', timeZoneOffsetMinutes: 0 })).toBe('string');

        // Hermes guard correctness control: replacing constructor invalidates cache (incl. MRU slot); non-function falls back safely.
        const OrigDTF = Intl.DateTimeFormat;
        try {
            let ctorCalls = 0;
            const MockDTF = vi.fn(function MockCtor() {
                ctorCalls += 1;
                return { format: () => `v1:${ctorCalls}` };
            }) as unknown as typeof Intl.DateTimeFormat;
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: MockDTF });
            expect(formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short', day: 'numeric' })).toBe('v1:1');
            expect(formatWithCachedDateTimeFormatter(ts, 'en-US', { day: 'numeric', month: 'short' })).toBe('v1:1');
            expect(ctorCalls).toBe(1);

            const MockDTF2 = vi.fn(function MockCtor2() {
                return { format: () => 'v2' };
            }) as unknown as typeof Intl.DateTimeFormat;
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: MockDTF2 });
            expect(formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short', day: 'numeric' })).toBe('v2');

            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: undefined });
            const fallback = formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short', day: 'numeric' });
            expect(typeof fallback).toBe('string');
            expect(fallback.length).toBeGreaterThan(0);
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: OrigDTF });
        }
    });
});
