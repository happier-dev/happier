const ENGLISH_COMMA_GROUPING_LOCALES = new Set([
  'en',
  'en-us',
  'en-gb',
  'en-ca',
  'en-au',
  'en-nz',
  'en-ie',
  'en-sg',
]);

function formatAsciiIntegerWithCommas(value: number): string {
  if (value > -1000 && value < 1000) return String(value);
  const negative = value < 0;
  const digits = String(negative ? -value : value);
  let out = '';
  let count = 0;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    if (count === 3) {
      out = `,${out}`;
      count = 0;
    }
    out = `${digits[i]}${out}`;
    count += 1;
  }
  return negative ? `-${out}` : out;
}

function isPlainIntegerDecimalOptions(options: Intl.NumberFormatOptions): boolean {
  if (options.maximumFractionDigits !== 0) return false;
  for (const key of Object.keys(options) as (keyof Intl.NumberFormatOptions)[]) {
    const value = options[key];
    if (value === undefined) continue;
    if (key === 'maximumFractionDigits') continue;
    if (key === 'style' && value === 'decimal') continue;
    if (key === 'useGrouping' && value === true) continue;
    return false;
  }
  return true;
}

function normalizeLocaleTag(locale: string | undefined): string | undefined {
  if (locale === undefined) return undefined;
  const trimmed = locale.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function isEnglishCommaGroupingLocale(locale: string | undefined): boolean {
  return locale !== undefined && ENGLISH_COMMA_GROUPING_LOCALES.has(locale.toLowerCase());
}

/** Reuse the ICU formatter for each locale at a fixed presentation precision. */
export function createNumberFormatter(options: Intl.NumberFormatOptions): (value: number, locale?: string) => string {
  const plainInteger = isPlainIntegerDecimalOptions(options);
  const formattersByCtor = new WeakMap<typeof Intl.NumberFormat, Map<string | undefined, Intl.NumberFormat | null>>();

  return (value, rawLocale) => {
    const locale = normalizeLocaleTag(rawLocale);
    if (
      plainInteger
      && Number.isSafeInteger(value)
      && !Object.is(value, -0)
      && isEnglishCommaGroupingLocale(locale)
    ) {
      return formatAsciiIntegerWithCommas(value);
    }

    const NumberFormatCtor = typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function'
      ? Intl.NumberFormat
      : null;
    if (!NumberFormatCtor) {
      return String(value);
    }

    let formatters = formattersByCtor.get(NumberFormatCtor);
    if (!formatters) {
      formatters = new Map<string | undefined, Intl.NumberFormat | null>();
      formattersByCtor.set(NumberFormatCtor, formatters);
    }

    let formatter = formatters.get(locale);
    if (formatter === undefined) {
      try {
        formatter = new NumberFormatCtor(locale === undefined ? undefined : [locale], options);
      } catch {
        formatter = null;
      }
      formatters.set(locale, formatter);
      if (locale === undefined && formatter !== null) {
        try {
          const resolvedLocale = formatter.resolvedOptions?.().locale;
          if (resolvedLocale && !formatters.has(resolvedLocale)) {
            formatters.set(resolvedLocale, formatter);
          }
        } catch {
          // Ignore resolvedOptions errors on minimal Intl implementations.
        }
      }
    }

    if (formatter === null) {
      throw new RangeError(`Invalid locale: ${String(locale)}`);
    }
    return formatter.format(value);
  };
}
