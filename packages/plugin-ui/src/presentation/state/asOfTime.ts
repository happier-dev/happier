/**
 * The one clock every Happier time reads in: the viewer's own locale clock, as people say it ("3:42 PM",
 * "15:42"), never a padded hour or seconds. Freshness lines, Event times and schedule summaries ("Every day at
 * 9:00 AM", "Once at Nov 17, 4:12 PM") spread these options into their own date parts so one page never mixes
 * two clocks.
 */
export const HAPPIER_CLOCK_TIME_FORMAT: Readonly<Pick<Intl.DateTimeFormatOptions, 'hour' | 'minute'>> = Object.freeze({
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * When cached facts were read, as a person says it: the time for a read made today ("10:42"), the
 * day and time for another one ("26 Sep, 18:44"), with the year when it isn't this one, in the viewer's own
 * locale clock like every other time on the page. Never seconds.
 *
 * The one "as of" formatter: Happier core's freshness line and the public plugin `FreshnessLine`
 * both say it through here, so a stale pane reads the same whoever drew it.
 */
const AS_OF_DAY_MONTH_FORMAT: Readonly<Pick<Intl.DateTimeFormatOptions, 'day' | 'month'>> = Object.freeze({
  day: 'numeric',
  month: 'short',
});
const AS_OF_DAY_MONTH_YEAR_FORMAT = Object.freeze({ ...AS_OF_DAY_MONTH_FORMAT, year: 'numeric' as const });
const AS_OF_FORMATTER_CACHE_MAX = 32;
let cachedAsOfDateTimeFormatCtor: typeof Intl.DateTimeFormat | null = null;
const asOfTimeFormatters = new Map<string, Intl.DateTimeFormat | null>();
const asOfDateFormatters = new Map<string, Intl.DateTimeFormat | null>();

function getAsOfDateTimeFormatter(
  cache: Map<string, Intl.DateTimeFormat | null>,
  locale: string | undefined,
  options: Readonly<Intl.DateTimeFormatOptions>,
): Intl.DateTimeFormat | null {
  const DateTimeFormatCtor = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
    ? Intl.DateTimeFormat
    : null;
  if (DateTimeFormatCtor === null) {
    if (cachedAsOfDateTimeFormatCtor !== null) {
      cachedAsOfDateTimeFormatCtor = null;
      asOfTimeFormatters.clear();
      asOfDateFormatters.clear();
    }
    return null;
  }
  if (cachedAsOfDateTimeFormatCtor !== DateTimeFormatCtor) {
    cachedAsOfDateTimeFormatCtor = DateTimeFormatCtor;
    asOfTimeFormatters.clear();
    asOfDateFormatters.clear();
  }
  const key = `${locale ?? ''} ${options.year ?? ''}`;
  if (cache.has(key)) {
    return cache.get(key) ?? null;
  }
  let formatter: Intl.DateTimeFormat | null;
  try {
    formatter = new DateTimeFormatCtor(locale === undefined ? [] : [locale], { ...options, timeZone: 'UTC' });
  } catch {
    formatter = null;
  }
  if (cache.size >= AS_OF_FORMATTER_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, formatter);
  return formatter;
}

export function formatHappierAsOfTime(at: number, now: number = Date.now(), locale?: string): string {
  const read = new Date(at);
  const today = new Date(now);
  // Project the current local clock into UTC so cached formatters never capture the host time zone.
  const localClock = read.getTime() - read.getTimezoneOffset() * 60_000;
  const timeFormatter = getAsOfDateTimeFormatter(asOfTimeFormatters, locale, HAPPIER_CLOCK_TIME_FORMAT);
  const time = timeFormatter
    ? timeFormatter.format(localClock)
    : read.toLocaleTimeString(locale === undefined ? [] : [locale], HAPPIER_CLOCK_TIME_FORMAT);
  const sameDay = read.getFullYear() === today.getFullYear()
    && read.getMonth() === today.getMonth()
    && read.getDate() === today.getDate();
  if (sameDay) return time;
  const dateFormat = read.getFullYear() === today.getFullYear() ? AS_OF_DAY_MONTH_FORMAT : AS_OF_DAY_MONTH_YEAR_FORMAT;
  const dateFormatter = getAsOfDateTimeFormatter(asOfDateFormatters, locale, dateFormat);
  const date = dateFormatter
    ? dateFormatter.format(localClock)
    : read.toLocaleDateString(locale === undefined ? [] : [locale], dateFormat);
  return `${date}, ${time}`;
}

/**
 * The one text policy of a freshness line (UI primitives audit P1), shared by Happier core's
 * `SurfaceFreshnessLine` and the public plugin `FreshnessLine` so the two cannot drift: "As of 10:42 ·
 * why" when the content's read time is known, the reason alone otherwise — busy or not. Each realm
 * keeps its own render binding and says "As of {time}" in its own i18n (`formatAsOf`).
 */
type HappierFreshnessTextInput = Readonly<{
  asOf?: number | null;
  reason: string;
  formatAsOf: (time: string) => string;
  now?: number;
  /** The locale the host shows its other times in; the runtime's own when absent. */
  locale?: string;
}>;

export type HappierFreshnessTextParts = Readonly<{ text: string; asOf: string | null; reason: string }>;

/** Separate clauses for wrapping layouts; existing callers retain the joined string API. */
export function resolveHappierFreshnessText(input: HappierFreshnessTextInput & { parts: true }): HappierFreshnessTextParts;
export function resolveHappierFreshnessText(input: HappierFreshnessTextInput & { parts?: false }): string;
export function resolveHappierFreshnessText(input: HappierFreshnessTextInput & { parts?: boolean }): string | HappierFreshnessTextParts {
  const asOf = typeof input.asOf === 'number'
    ? input.formatAsOf(formatHappierAsOfTime(input.asOf, input.now, input.locale))
    : null;
  const text = asOf !== null ? (input.reason ? `${asOf} · ${input.reason}` : asOf) : input.reason;
  return input.parts ? { text, asOf, reason: input.reason } : text;
}
