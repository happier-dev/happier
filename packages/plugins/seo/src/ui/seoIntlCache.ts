/**
 * Hermes-safe cached Intl formatters for SEO view models and surfaces.
 * Guards constructor availability and resets caches if a runtime/test swaps
 * Intl.DateTimeFormat or Intl.NumberFormat.
 */

type DateTimeFormatCtor = typeof Intl.DateTimeFormat;
type NumberFormatCtor = typeof Intl.NumberFormat;

let cachedDateTimeCtor: DateTimeFormatCtor | null = null;
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

let cachedNumberCtor: NumberFormatCtor | null = null;
let cachedEnUsNumberFormatter: Intl.NumberFormat | null = null;
const numberFormatters = new Map<string, Intl.NumberFormat>();

function getDateTimeFormatter(
  key: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') {
    return null;
  }
  const ctor = Intl.DateTimeFormat;
  if (ctor !== cachedDateTimeCtor) {
    cachedDateTimeCtor = ctor;
    dateTimeFormatters.clear();
  }
  let formatter = dateTimeFormatters.get(key);
  if (!formatter) {
    formatter = new ctor(locale, options);
    dateTimeFormatters.set(key, formatter);
  }
  return formatter;
}

/** How many decimals a number shows (`min` keeps trailing zeros), and whether a ratio reads as a percentage. */
export type SeoNumberShape = Readonly<{ min?: number; max: number; percent?: true }>;

function getNumberFormatter(locale: string, shape: SeoNumberShape | undefined): Intl.NumberFormat | null {
  if (typeof Intl === 'undefined' || typeof Intl.NumberFormat !== 'function') {
    return null;
  }
  const ctor = Intl.NumberFormat;
  if (ctor !== cachedNumberCtor) {
    cachedNumberCtor = ctor;
    numberFormatters.clear();
    cachedEnUsNumberFormatter = null;
  }
  if (locale === 'en-US' && shape === undefined) {
    return (cachedEnUsNumberFormatter ??= new ctor('en-US'));
  }
  const key = shape === undefined ? locale : `${locale}:${shape.min ?? 0}:${shape.max}:${shape.percent ?? ''}`;
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = shape === undefined ? new ctor(locale) : new ctor(locale, {
      minimumFractionDigits: shape.min ?? 0,
      maximumFractionDigits: shape.max,
      ...(shape.percent ? { style: 'percent' } : {}),
    });
    numberFormatters.set(key, formatter);
  }
  return formatter;
}

export function formatSeoDay(date: string, locale = 'en-US'): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const formatter = getDateTimeFormatter(`day:${locale}`, locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return formatter ? formatter.format(ms) : date;
}

export function formatSeoSearchDay(at: number): string {
  const formatter = getDateTimeFormatter('searchDay:en-CA', 'en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter ? formatter.format(at) : new Date(at).toISOString().slice(0, 10);
}

export function formatSeoTimeUtc(at: number, locale = 'en-US'): string {
  const formatter = getDateTimeFormatter(`time:${locale}`, locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  });
  return formatter ? formatter.format(at) : new Date(at).toISOString().slice(11, 16);
}

export function formatSeoWeekdayDayUtc(at: number, locale = 'en-US'): string {
  const formatter = getDateTimeFormatter(`weekdayDay:${locale}`, locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return formatter ? formatter.format(at) : new Date(at).toISOString().slice(0, 10);
}

export function formatSeoDateUtc(at: number, locale = 'en-US'): string {
  const formatter = getDateTimeFormatter(`date:${locale}`, locale, { dateStyle: 'medium', timeZone: 'UTC' });
  return formatter ? formatter.format(at) : new Date(at).toISOString().slice(0, 10);
}

export function formatSeoNumber(value: number, locale = 'en-US', shape?: SeoNumberShape): string {
  const formatter = getNumberFormatter(locale, shape);
  if (formatter) return formatter.format(value);
  if (shape === undefined) return String(value);
  return shape.percent ? `${(value * 100).toFixed(shape.max)}%` : value.toFixed(shape.max);
}
