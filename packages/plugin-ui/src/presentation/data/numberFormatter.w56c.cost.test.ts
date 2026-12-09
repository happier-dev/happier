import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNumberFormatter } from './numberFormatter.js';
import { formatHappierDataValue } from './dataModel.js';
import { formatHappierCapabilityCount } from '../capabilities/capabilityFacts.js';

describe('W56-C numberFormatter & capability count cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats safe English integers with 0 Intl.NumberFormat constructions and bit-for-bit ICU parity', () => {
    const samples = [
      0, 1, 7, 42, 999, 1000, 1284, 999999, 1_000_000, 1_234_567_890_123_456,
      Number.MAX_SAFE_INTEGER, -1, -42, -999, -1000, -1284, -Number.MAX_SAFE_INTEGER,
    ];
    const locales = ['en', 'en-US', 'en-GB', 'en-CA', 'en-AU'] as const;
    const expected = new Map<string, string>();
    for (const locale of locales) {
      const ref = new Intl.NumberFormat([locale], { maximumFractionDigits: 0 });
      for (const n of samples) {
        expected.set(`${locale}:${n}`, ref.format(n));
      }
    }

    const nfSpy = vi.spyOn(Intl, 'NumberFormat');
    for (const locale of locales) {
      for (const n of samples) {
        expect(formatHappierDataValue(n, locale)).toBe(expected.get(`${locale}:${n}`));
      }
    }
    expect(nfSpy).toHaveBeenCalledTimes(0);
  });

  it('preserves locale parity and caches invalid locales so RangeError is never repeated', () => {
    const nfSpy = vi.spyOn(Intl, 'NumberFormat');
    expect(formatHappierDataValue(1284, 'de-DE')).toBe('1.284');
    expect(formatHappierDataValue(1239, 'es-ES')).toBe('1239');
    expect(formatHappierDataValue(42, 'ar-EG')).toBe(new Intl.NumberFormat(['ar-EG'], { maximumFractionDigits: 0 }).format(42));

    const callsBeforeInvalid = nfSpy.mock.calls.length;
    for (let i = 0; i < 20; i += 1) {
      expect(formatHappierDataValue(1234, 'not_a_real_locale_tag!!')).toBe('1234');
    }
    expect(nfSpy.mock.calls.length - callsBeforeInvalid).toBeLessThanOrEqual(1);

    expect(formatHappierDataValue(42, '')).toBe('42');
  });

  it('is Hermes-safe when Intl.NumberFormat is unavailable', () => {
    const originalIntl = globalThis.Intl;
    const formatter = createNumberFormatter({ maximumFractionDigits: 0 });
    const decimalFormatter = createNumberFormatter({ maximumSignificantDigits: 15 });
    try {
      Object.defineProperty(globalThis, 'Intl', { value: {}, configurable: true, writable: true });
      expect(formatter(1284, 'en-US')).toBe('1,284');
      expect(formatter(1284, 'de-DE')).toBe('1284');
      expect(decimalFormatter(1.25, 'de-DE')).toBe('1.25');
    } finally {
      Object.defineProperty(globalThis, 'Intl', { value: originalIntl, configurable: true, writable: true });
    }
  });

  it('memoizes formatHappierCapabilityCount so 100 calls construct <= 1 Intl.NumberFormat', () => {
    const nfSpy = vi.spyOn(Intl, 'NumberFormat');
    const results: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      results.push(formatHappierCapabilityCount(1200 + i));
    }
    expect(results[0]).toBe('1.2k');
    expect(nfSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
