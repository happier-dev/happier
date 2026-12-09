import { afterEach, describe, expect, it } from 'vitest';
import {
  formatTriageCompactAgeV1,
  formatTriageCountV1,
  formatTriageTimestampV1,
} from './presentation.js';

const OriginalDateTimeFormat = Intl.DateTimeFormat;
const OriginalRelativeTimeFormat = Intl.RelativeTimeFormat;
const OriginalNumberFormat = Intl.NumberFormat;

afterEach(() => {
  Object.defineProperty(Intl, 'DateTimeFormat', { value: OriginalDateTimeFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, 'RelativeTimeFormat', {
    value: OriginalRelativeTimeFormat,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(Intl, 'NumberFormat', { value: OriginalNumberFormat, configurable: true, writable: true });
});

describe('triage presentation Intl formatter cost contract (W38-B)', () => {
  it('reuses Intl formatters across hundreds of triage list rows and invalidates on constructor replacement', () => {
    let dtCount = 0;
    let rtCount = 0;
    let numCount = 0;

    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: function (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
        dtCount += 1;
        return new OriginalDateTimeFormat(locales, options);
      } as unknown as typeof Intl.DateTimeFormat,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(Intl, 'RelativeTimeFormat', {
      value: function (locales?: Intl.LocalesArgument, options?: Intl.RelativeTimeFormatOptions) {
        rtCount += 1;
        return new OriginalRelativeTimeFormat(locales, options);
      } as unknown as typeof Intl.RelativeTimeFormat,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(Intl, 'NumberFormat', {
      value: function (locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
        numCount += 1;
        return new OriginalNumberFormat(locales, options);
      } as unknown as typeof Intl.NumberFormat,
      configurable: true,
      writable: true,
    });

    const nowMs = Date.parse('2026-06-01T12:00:00.000Z');
    const deltas = [5 * 60_000, 3 * 3_600_000, 4 * 86_400_000, 60 * 86_400_000, 400 * 86_400_000];
    const expectedAbs = new OriginalDateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(nowMs - 60_000),
    );
    const expectedCompact = new OriginalNumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(12_400);

    dtCount = 0;
    rtCount = 0;
    numCount = 0;

    for (let i = 0; i < 200; i += 1) {
      const delta = deltas[i % deltas.length]!;
      expect(formatTriageTimestampV1('en-US', nowMs - 60_000, 'absolute', nowMs)).toBe(expectedAbs);
      formatTriageTimestampV1('en-US', nowMs - delta, 'relative', nowMs);
      formatTriageCompactAgeV1('en-US', nowMs - delta, nowMs);
      expect(formatTriageCountV1('en-US', 12_400, 'compact')).toBe(expectedCompact);
      formatTriageCountV1('en-US', 42 + i, 'exact');
    }

    // On HEAD: dtCount=200, rtCount=200, numCount=600 (total 1,000 constructions).
    // After fix: dtCount=1, rtCount=1, numCount=7 (5 units + compact + exact).
    expect(dtCount).toBeLessThanOrEqual(2);
    expect(rtCount).toBeLessThanOrEqual(2);
    expect(numCount).toBeLessThanOrEqual(10);

    // Hermes fallback when RelativeTimeFormat is missing
    Object.defineProperty(Intl, 'RelativeTimeFormat', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(formatTriageTimestampV1('en-US', nowMs - 60_000, 'relative', nowMs)).toBe(expectedAbs);
    expect(formatTriageCompactAgeV1('en-US', nowMs - 60_000, nowMs)).toBe(expectedAbs);

    // Constructor identity replacement invalidates cache
    let replacementNumCount = 0;
    Object.defineProperty(Intl, 'NumberFormat', {
      value: function (locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
        replacementNumCount += 1;
        return new OriginalNumberFormat(locales, options);
      } as unknown as typeof Intl.NumberFormat,
      configurable: true,
      writable: true,
    });
    expect(formatTriageCountV1('en-US', 12_400, 'compact')).toBe(expectedCompact);
    expect(replacementNumCount).toBe(1);
    expect(formatTriageCountV1('en-US', 12_400, 'compact')).toBe(expectedCompact);
    expect(replacementNumCount).toBe(1);
  });
});
