/**
 * Hermes-safe cached Intl formatters for GitHub UI surfaces.
 *
 * Guards `typeof Intl !== 'undefined' && typeof Intl.<Ctor> === 'function'` and
 * validates constructor identity (`ctor === cachedCtor`) on every lookup so
 * Hermes/runtime polyfill swaps and test mocks never read stale formatters.
 */

let cachedDateTimeCtor: typeof Intl.DateTimeFormat | undefined;
const dateTimeCache = new Map<string, Intl.DateTimeFormat>();

let cachedNumberCtor: typeof Intl.NumberFormat | undefined;
const numberCache = new Map<string, Intl.NumberFormat>();

export function formatGithubDateTime(
  locale: string | undefined,
  styleKey: string,
  options: Intl.DateTimeFormatOptions,
  value: Date | number,
): string {
  const ctor = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
    ? Intl.DateTimeFormat
    : undefined;
  if (ctor === undefined) {
    const date = typeof value === 'number' ? new Date(value) : value;
    return date.toISOString();
  }
  if (ctor !== cachedDateTimeCtor) {
    dateTimeCache.clear();
    cachedDateTimeCtor = ctor;
  }
  const key = `${locale ?? ''}\0${styleKey}`;
  let formatter = dateTimeCache.get(key);
  if (formatter === undefined) {
    formatter = new ctor(locale, options);
    dateTimeCache.set(key, formatter);
  }
  return formatter.format(value);
}

export function formatGithubNumber(
  locale: string | undefined,
  value: number,
): string {
  const ctor = typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function'
    ? Intl.NumberFormat
    : undefined;
  if (ctor === undefined) {
    return String(value);
  }
  if (ctor !== cachedNumberCtor) {
    numberCache.clear();
    cachedNumberCtor = ctor;
  }
  const key = locale ?? '';
  let formatter = numberCache.get(key);
  if (formatter === undefined) {
    formatter = new ctor(locale);
    numberCache.set(key, formatter);
  }
  return formatter.format(value);
}
