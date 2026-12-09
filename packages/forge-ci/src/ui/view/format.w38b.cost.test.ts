import { afterEach, describe, expect, it } from 'vitest';
import { formatForgeCiDurationV1 } from './format.js';

const OriginalNumberFormat = Intl.NumberFormat;

afterEach(() => {
  Object.defineProperty(Intl, 'NumberFormat', {
    value: OriginalNumberFormat,
    configurable: true,
    writable: true,
  });
});

describe('formatForgeCiDurationV1 cost contract (W38-B)', () => {
  it('reuses Intl.NumberFormat instances across repeated calls and invalidates on constructor identity change', () => {
    let constructions = 0;
    const CountingNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      constructions += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    Object.defineProperty(Intl, 'NumberFormat', {
      value: CountingNumberFormat,
      configurable: true,
      writable: true,
    });

    const expectedHourMin =
      new OriginalNumberFormat('en-US', { style: 'unit', unit: 'hour', unitDisplay: 'narrow' }).format(1) +
      ' ' +
      new OriginalNumberFormat('en-US', { style: 'unit', unit: 'minute', unitDisplay: 'narrow' }).format(2);
    const expectedMinSec =
      new OriginalNumberFormat('en-US', { style: 'unit', unit: 'minute', unitDisplay: 'narrow' }).format(2) +
      ' ' +
      new OriginalNumberFormat('en-US', { style: 'unit', unit: 'second', unitDisplay: 'narrow' }).format(5);
    const expectedSec = new OriginalNumberFormat('en-US', {
      style: 'unit',
      unit: 'second',
      unitDisplay: 'narrow',
    }).format(45);

    constructions = 0;
    for (let i = 0; i < 200; i += 1) {
      expect(formatForgeCiDurationV1(3_725_000, 'en-US')).toBe(expectedHourMin);
      expect(formatForgeCiDurationV1(125_000, 'en-US')).toBe(expectedMinSec);
      expect(formatForgeCiDurationV1(45_000, 'en-US')).toBe(expectedSec);
    }

    // 600 calls (1,000 unit formats) should construct at most 3 Intl.NumberFormat instances (hour, minute, second).
    expect(constructions).toBeLessThanOrEqual(6);

    // Hermes / runtime constructor replacement must invalidate cached formatters.
    let secondCtorConstructions = 0;
    const ReplacementNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      secondCtorConstructions += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    Object.defineProperty(Intl, 'NumberFormat', {
      value: ReplacementNumberFormat,
      configurable: true,
      writable: true,
    });

    expect(formatForgeCiDurationV1(45_000, 'en-US')).toBe(expectedSec);
    expect(secondCtorConstructions).toBe(1);
    expect(formatForgeCiDurationV1(45_000, 'en-US')).toBe(expectedSec);
    expect(secondCtorConstructions).toBe(1);
  });
});
