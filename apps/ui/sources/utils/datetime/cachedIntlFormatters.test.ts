import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getDeviceLocales } = vi.hoisted(() => ({ getDeviceLocales: vi.fn() }));
vi.mock('@/text/deviceLocales', () => ({ getDeviceLocales }));

describe('cached Intl date/time formatters', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        getDeviceLocales.mockReset().mockReturnValue([{ languageTag: 'en-US', languageCode: 'en' }]);
    });

    const evening = Date.UTC(2026, 11, 26, 20);
    const clock = Object.freeze<Intl.DateTimeFormatOptions>({ timeStyle: 'short', timeZone: 'UTC' });

    it.each([
        ['de', 'en-US', '20:00'],
        ['en', 'en-GB', '20:00'],
        ['en', 'de-DE', '8:00 PM'],
    ] as const)('formats an evening in app language %s on a %s device', async (language, deviceTag, expected) => {
        getDeviceLocales.mockReturnValue([{ languageTag: deviceTag, languageCode: deviceTag.split('-')[0] }]);
        const { commitPreferredLanguage } = await import('@/text/preferredLanguage');
        const { formatWithCachedDateTimeFormatter } = await import('./cachedIntlFormatters');
        commitPreferredLanguage(language);

        expect(formatWithCachedDateTimeFormatter(evening, undefined, clock)).toBe(expected);
    });

    it('updates both frozen formatter lookups when the app language changes without rereading the device locale', async () => {
        const { commitPreferredLanguage } = await import('@/text/preferredLanguage');
        const { getCachedDateTimeFormatter, getCachedNumberFormatter } = await import('./cachedIntlFormatters');
        const decimals = Object.freeze<Intl.NumberFormatOptions>({ minimumFractionDigits: 2 });
        commitPreferredLanguage('en');
        expect(getCachedDateTimeFormatter(undefined, clock).format(evening)).toBe('8:00 PM');
        expect(getCachedNumberFormatter(undefined, decimals).format(1234.5)).toBe('1,234.50');
        const initialReadCount = getDeviceLocales.mock.calls.length;

        commitPreferredLanguage('de');
        expect(getCachedDateTimeFormatter(undefined, clock).format(evening)).toBe('20:00');
        expect(getCachedNumberFormatter(undefined, decimals).format(1234.5)).toBe('1.234,50');
        expect(getCachedDateTimeFormatter('en-US', clock).format(evening)).toBe('8:00 PM');
        expect(getCachedNumberFormatter('en-US', decimals).format(1234.5)).toBe('1,234.50');
        expect(getDeviceLocales).toHaveBeenCalledTimes(initialReadCount);
    });

    it('uses the device region only for the matching Chinese script', async () => {
        getDeviceLocales.mockReturnValue([{ languageTag: 'zh-HK', languageCode: 'zh' }]);
        const { commitPreferredLanguage } = await import('@/text/preferredLanguage');
        const { getCachedDateTimeFormatter } = await import('./cachedIntlFormatters');
        commitPreferredLanguage('zh-Hant');
        expect(getCachedDateTimeFormatter(undefined, clock).resolvedOptions().locale).toBe('zh-HK');
        commitPreferredLanguage('zh-Hans');
        expect(getCachedDateTimeFormatter(undefined, clock).resolvedOptions().locale).toBe('zh-Hans');
    });

    it('reuses DateTimeFormat instances for equivalent locale and option sets', async () => {
        const formatSpy = vi.fn(() => 'formatted');
        const constructorSpy = vi
            .spyOn(Intl, 'DateTimeFormat')
            .mockImplementation(function () { return { format: formatSpy }; } as unknown as typeof Intl.DateTimeFormat);
        const { formatWithCachedDateTimeFormatter } = await import('./cachedIntlFormatters');

        expect(formatWithCachedDateTimeFormatter(new Date(1), undefined, { timeStyle: 'short', dateStyle: 'medium' }))
            .toBe('formatted');
        expect(formatWithCachedDateTimeFormatter(new Date(2), undefined, { dateStyle: 'medium', timeStyle: 'short' }))
            .toBe('formatted');
        expect(formatWithCachedDateTimeFormatter(new Date(3), undefined, { hour: 'numeric' }))
            .toBe('formatted');

        expect(constructorSpy).toHaveBeenCalledTimes(2);
        expect(formatSpy).toHaveBeenCalledTimes(3);
    });

    it('names a calendar day without the year only while it is the current year', async () => {
        const { formatCalendarDate } = await import('./cachedIntlFormatters');
        // Local noon: the owner reads the local calendar year, so UTC-built dates shift days on far-east runners.
        const now = new Date(2026, 9, 12, 12).getTime();
        expect(formatCalendarDate(new Date(2026, 9, 18, 12).getTime(), 'en', now)).toBe('Oct 18');
        expect(formatCalendarDate(new Date(2027, 0, 3, 12).getTime(), 'en', now)).toBe('Jan 3, 2027');
        expect(formatCalendarDate(new Date(2025, 11, 30, 12).getTime(), 'en', now)).toBe('Dec 30, 2025');
    });

    it('never confuses percent and currency NumberFormat options on the same locale across frozen, reused, and fresh objects', async () => {
        const { formatWithCachedNumberFormatter, getCachedNumberFormatter } = await import('./cachedIntlFormatters');
        const frozenPercent = Object.freeze<Intl.NumberFormatOptions>({ style: 'percent' });
        const frozenPercentDecimal = Object.freeze<Intl.NumberFormatOptions>({
            style: 'percent',
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
        });
        const reusedCurrency: Intl.NumberFormatOptions = {
            style: 'currency',
            currency: 'USD',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        };
        const makeFreshCurrency = (): Intl.NumberFormatOptions => ({
            style: 'currency',
            currency: 'USD',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });

        // Warm both frozen percent and currency options on the same locale, then interleave them.
        expect(getCachedNumberFormatter('en-US', frozenPercentDecimal).format(0.5)).toBe('50.0%');
        expect(getCachedNumberFormatter('en-US', frozenPercent).format(1)).toBe('100%');
        expect(formatWithCachedNumberFormatter(10, 'en-US', makeFreshCurrency())).toBe('$10.00');

        // Hitting a warmed frozen percent option must not poison the next fresh or reused currency lookup.
        expect(getCachedNumberFormatter('en-US', frozenPercent).format(1)).toBe('100%');
        expect(formatWithCachedNumberFormatter(10, 'en-US', makeFreshCurrency())).toBe('$10.00');

        expect(getCachedNumberFormatter('en-US', frozenPercentDecimal).format(0.25)).toBe('25.0%');
        expect(formatWithCachedNumberFormatter(10, 'en-US', reusedCurrency)).toBe('$10.00');

        // Reused unfrozen option object mutated between calls must reflect its new options.
        const mutableOptions: Intl.NumberFormatOptions = { style: 'percent' };
        expect(formatWithCachedNumberFormatter(0.5, 'en-US', mutableOptions)).toBe('50%');
        mutableOptions.style = 'currency';
        mutableOptions.currency = 'USD';
        expect(formatWithCachedNumberFormatter(10, 'en-US', mutableOptions)).toBe('$10.00');
    });

    it('never confuses distinct DateTimeFormat options on the same locale across frozen, reused, and fresh objects', async () => {
        const { formatCalendarDate, formatWithCachedDateTimeFormatter } = await import('./cachedIntlFormatters');
        const ts = Date.UTC(2027, 0, 15, 12, 0, 0);
        const now = Date.UTC(2027, 0, 12, 12, 0, 0);
        const frozenShortTime = Object.freeze<Intl.DateTimeFormatOptions>({
            hour: 'numeric',
            minute: '2-digit',
            timeZone: 'UTC',
        });
        const reusedMonthYear: Intl.DateTimeFormatOptions = {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
        };
        const makeFreshMonthYear = (): Intl.DateTimeFormatOptions => ({
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
        });

        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', frozenShortTime)).toBe('12:00 PM');
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', makeFreshMonthYear())).toBe('January 2027');

        // Hitting a warmed frozen option must not poison the next fresh or reused DateTimeFormat lookup.
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', frozenShortTime)).toBe('12:00 PM');
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', makeFreshMonthYear())).toBe('January 2027');

        expect(formatCalendarDate(ts, 'en-US', now)).toBe('Jan 15');
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', reusedMonthYear)).toBe('January 2027');

        // Reused unfrozen option object mutated between calls must reflect its new options.
        const mutableOptions: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric', timeZone: 'UTC' };
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', mutableOptions)).toBe('January 2027');
        mutableOptions.month = 'short';
        expect(formatWithCachedDateTimeFormatter(ts, 'en-US', mutableOptions)).toBe('Jan 2027');
    });
});
