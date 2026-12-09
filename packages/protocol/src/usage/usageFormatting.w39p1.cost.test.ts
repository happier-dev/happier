import { afterEach, describe, expect, it } from 'vitest';
import {
  formatTokenCount,
  formatTokenCountLong,
  formatUsageCalendarDate,
  formatUsageCalendarRange,
  formatUsageCost,
  formatUsageDurationCompact,
} from './usageFormatting.js';

const OriginalNumberFormat = Intl.NumberFormat;
const OriginalDateTimeFormat = Intl.DateTimeFormat;

afterEach(() => {
  Object.defineProperty(Intl, 'NumberFormat', {
    value: OriginalNumberFormat,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(Intl, 'DateTimeFormat', {
    value: OriginalDateTimeFormat,
    configurable: true,
    writable: true,
  });
});

describe('usageFormatting cost contract (W39-P1)', () => {
  it('reuses bounded Intl.NumberFormat & Intl.DateTimeFormat caches across 1,000 calls and invalidates on constructor identity change', () => {
    let nfConstructions = 0;
    let dtfConstructions = 0;

    const CountingNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      nfConstructions += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;

    const CountingDateTimeFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      dtfConstructions += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    Object.defineProperty(Intl, 'NumberFormat', {
      value: CountingNumberFormat,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: CountingDateTimeFormat,
      configurable: true,
      writable: true,
    });

    const sampleTs = Date.UTC(2026, 0, 15, 0, 0, 0);
    const expectedCompact = new OriginalNumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(321_900_000);
    const expectedLong = new OriginalNumberFormat('en-US').format(321_900_000);
    const expectedCost = new OriginalNumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(21.76);
    const expectedDur = new OriginalNumberFormat('en-US', {
      style: 'unit',
      unit: 'second',
      unitDisplay: 'narrow',
    }).format(40);
    const expectedDate = new OriginalDateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(sampleTs);

    nfConstructions = 0;
    dtfConstructions = 0;
    for (let i = 0; i < 200; i += 1) {
      expect(formatTokenCount(321_900_000, 'en-US')).toBe(expectedCompact);
      expect(formatTokenCountLong(321_900_000, 'en-US')).toBe(expectedLong);
      expect(formatUsageCost(21.76, 'USD', 'en-US')).toBe(expectedCost);
      expect(formatUsageDurationCompact(40_000, 'en-US')).toBe(expectedDur);
      expect(formatUsageCalendarDate(sampleTs, 0, undefined, 'en-US')).toBe(expectedDate);
    }

    // 1,000 formatting calls across 5 distinct formatter configs -> <= 6 constructions (>=100x reduction).
    expect(nfConstructions + dtfConstructions).toBeLessThanOrEqual(6);
    expect(nfConstructions).toBe(4);
    expect(dtfConstructions).toBe(1);

    // Additional edge cases: sub-dime cost (4 decimals), invalid currency fallback, hours+minutes, calendar range, option key order.
    const expectedSmallCost = new OriginalNumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(0.0125);
    expect(formatUsageCost(0.0125, 'USD', 'en-US')).toBe(expectedSmallCost);
    expect(formatUsageCost(1.5, 'NOT_A_CURRENCY', 'en-US')).toBe('NOT_A_CURRENCY 1.50');
    expect(formatUsageDurationCompact(3_720_000, 'en-US')).toBe(
      `${new OriginalNumberFormat('en-US', { style: 'unit', unit: 'hour', unitDisplay: 'narrow' }).format(1)} ${new OriginalNumberFormat('en-US', { style: 'unit', unit: 'minute', unitDisplay: 'narrow' }).format(2)}`,
    );
    expect(
      formatUsageCalendarDate(sampleTs, 0, { year: 'numeric', day: 'numeric', month: 'short' }, 'en-US'),
    ).toBe(expectedDate);
    expect(dtfConstructions).toBe(1);
    expect(formatUsageCalendarRange(sampleTs, sampleTs + 86_400_000, 0, 'en-US')).toBe(expectedDate);
    expect(dtfConstructions).toBe(1);

    // Constructor identity change MUST invalidate both caches.
    let replacementNfConstructions = 0;
    let replacementDtfConstructions = 0;
    const ReplacementNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      replacementNfConstructions += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    const ReplacementDateTimeFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      replacementDtfConstructions += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    Object.defineProperty(Intl, 'NumberFormat', {
      value: ReplacementNumberFormat,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: ReplacementDateTimeFormat,
      configurable: true,
      writable: true,
    });

    expect(formatTokenCount(321_900_000, 'en-US')).toBe(expectedCompact);
    expect(replacementNfConstructions).toBe(1);
    expect(formatTokenCount(321_900_000, 'en-US')).toBe(expectedCompact);
    expect(replacementNfConstructions).toBe(1);

    expect(formatUsageCalendarDate(sampleTs, 0, undefined, 'en-US')).toBe(expectedDate);
    expect(replacementDtfConstructions).toBe(1);
    expect(formatUsageCalendarDate(sampleTs, 0, undefined, 'en-US')).toBe(expectedDate);
    expect(replacementDtfConstructions).toBe(1);

    // Bounded cache eviction (max 64): filling 70 distinct locales evicts the earliest entry.
    for (let i = 0; i < 70; i += 1) {
      formatTokenCount(1000, `en-US-u-nu-latn` + (i === 0 ? '' : `-x-k${i}`));
    }
    const beforeEvictedCheck = replacementNfConstructions;
    formatTokenCount(321_900_000, 'en-US');
    expect(replacementNfConstructions).toBe(beforeEvictedCheck + 1);
  });

  it('handles Hermes environments where Intl.NumberFormat or Intl.DateTimeFormat is absent', () => {
    Object.defineProperty(Intl, 'NumberFormat', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    expect(formatTokenCount(1234, 'en-US')).toBe('1234');
    expect(formatTokenCountLong(1234, 'en-US')).toBe('1234');
    expect(formatUsageCost(1.5, 'USD', 'en-US')).toBe('USD 1.50');
    expect(formatUsageDurationCompact(40_000, 'en-US')).toBe('40s');
    expect(formatUsageCalendarDate(Date.UTC(2026, 0, 15, 12), 0, undefined, 'en-US')).toBe('2026-01-15');
  });
});
