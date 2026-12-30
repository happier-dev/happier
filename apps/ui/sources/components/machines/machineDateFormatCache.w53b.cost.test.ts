import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { formatStorageDay } = await import('./storage/storageCategoryText');
const { formatStorageWeekday } = await import('./storage/storageTidyChoices');
const { formatGuardClock } = await import('./guard/guardPresentation');

const OriginalDateTimeFormat = Intl.DateTimeFormat;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 9, 17, 12), toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(Intl, 'DateTimeFormat', {
    value: OriginalDateTimeFormat,
    configurable: true,
    writable: true,
  });
});

describe('Machines Intl.DateTimeFormat W53-B Hermes-guarded cache cost contract', () => {
  it('constructs Intl.DateTimeFormat once per unique (locale, options) across 1500 row formats (1500 -> 4)', () => {
    let constructions = 0;
    const SpyCtor = function DateTimeFormatSpy(
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      constructions += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: SpyCtor,
      configurable: true,
      writable: true,
    });

    const base = Date.UTC(2026, 9, 17, 15, 4, 0);
    for (let i = 0; i < 500; i += 1) {
      expect(formatStorageDay(base + i * 86_400_000)).toBeTruthy();
      expect(formatStorageWeekday(i % 7)).toBeTruthy();
      expect(formatGuardClock(base + i * 60_000)).toBeTruthy();
    }

    // The storage day has two forms: with and without the year.
    expect(constructions).toBe(4);
  });

  it('invalidates cache when Intl.DateTimeFormat constructor identity changes and falls back safely when absent (Hermes)', () => {
    let firstCount = 0;
    const CtorA = function CtorA(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      firstCount += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    let secondCount = 0;
    const CtorB = function CtorB(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      secondCount += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    const sample = Date.UTC(2026, 9, 17, 15, 4, 0);

    Object.defineProperty(Intl, 'DateTimeFormat', { value: CtorA, configurable: true, writable: true });
    formatStorageDay(sample);
    formatStorageDay(sample + 86_400_000);
    expect(firstCount).toBe(1);

    // Constructor identity swap must clear cache immediately.
    Object.defineProperty(Intl, 'DateTimeFormat', { value: CtorB, configurable: true, writable: true });
    formatStorageDay(sample);
    formatStorageDay(sample + 86_400_000);
    expect(secondCount).toBe(1);

    // Hermes build without Intl.DateTimeFormat falls back cleanly without throwing.
    Object.defineProperty(Intl, 'DateTimeFormat', { value: undefined, configurable: true, writable: true });
    expect(() => formatStorageDay(sample)).not.toThrow();
    expect(() => formatStorageWeekday(1)).not.toThrow();
    expect(() => formatGuardClock(sample)).not.toThrow();
  });
});
