const MAX_FORMATTER_CACHE = 64;
let lastDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

export function getDateTimeFormatter(
  key: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (lastDateTimeFormatCtor !== Ctor) {
    dateTimeFormatters.clear();
    lastDateTimeFormatCtor = Ctor;
  }
  let formatter = dateTimeFormatters.get(key);
  if (!formatter) {
    if (dateTimeFormatters.size >= MAX_FORMATTER_CACHE) {
      const oldest = dateTimeFormatters.keys().next().value;
      if (oldest !== undefined) dateTimeFormatters.delete(oldest);
    }
    formatter = new Ctor(locale, options);
    dateTimeFormatters.set(key, formatter);
  }
  return formatter;
}

export function formatSocialDateTime(
  locale: string,
  timeZone: string,
  styleKey: string,
  options: Intl.DateTimeFormatOptions,
  atMs: number,
): string {
  const formatter = getDateTimeFormatter(
    `${styleKey}\0${locale}\0${timeZone}`,
    locale,
    { ...options, timeZone },
  );
  return formatter ? formatter.format(atMs) : new Date(atMs).toISOString();
}

function zonedDayFormatter(timeZone: string): Intl.DateTimeFormat {
  const formatter = getDateTimeFormatter(`ymd\0${timeZone}`, 'en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  if (!formatter) throw new Error('Intl.DateTimeFormat is unavailable');
  return formatter;
}

export function zonedDate(
  at: number,
  timeZone: string,
): Readonly<{ year: number; month: number; day: number }> {
  const parts = zonedDayFormatter(timeZone).formatToParts(at);
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
  }
  return { year, month, day };
}

const pad = (value: number) => String(value).padStart(2, '0');

export function socialCalendarDayFilter(fromDay: string, throughDay: string, networks?: readonly string[]) {
    const wanted = networks === undefined ? null : new Set(networks);
    return (day: string, network: string) => day >= fromDay && day <= throughDay && (wanted === null || wanted.has(network));
}

/** The calendar date of an instant in the person's zone, `YYYY-MM-DD`. */
export function socialCalendarDate(at: number, timeZone: string): string {
  const { year, month, day } = zonedDate(at, timeZone);
  return `${year}-${pad(month)}-${pad(day)}`;
}
