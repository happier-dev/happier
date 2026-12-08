/** Reuse the ICU formatter for each locale at a fixed presentation precision. */
export function createNumberFormatter(options: Intl.NumberFormatOptions): (value: number, locale?: string) => string {
  const formatters = new Map<string | undefined, Intl.NumberFormat>();
  return (value, locale) => {
    let formatter = formatters.get(locale);
    if (!formatter) {
      formatter = new Intl.NumberFormat(locale === undefined ? undefined : [locale], options);
      formatters.set(locale, formatter);
    }
    return formatter.format(value);
  };
}
