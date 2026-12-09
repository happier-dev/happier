const MAX_FORMATTER_CACHE = 64;

let lastDateTimeCtor: typeof Intl.DateTimeFormat | undefined;
const dateTimeCache = new Map<string, Intl.DateTimeFormat>();

let lastNumberCtor: typeof Intl.NumberFormat | undefined;
const numberCache = new Map<string, Intl.NumberFormat>();

let lastPluralRulesCtor: typeof Intl.PluralRules | undefined;
const pluralRulesCache = new Map<string, Intl.PluralRules>();

let lastListFormatCtor: typeof Intl.ListFormat | undefined;
const listFormatCache = new Map<string, Intl.ListFormat>();

function setBounded<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= MAX_FORMATTER_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

export function formatTriageDateTime(
  locale: string | undefined,
  styleKey: string,
  options: Intl.DateTimeFormatOptions,
  value: Date | number,
): string {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') {
    const date = typeof value === 'number' ? new Date(value) : value;
    return date.toISOString();
  }
  if (lastDateTimeCtor !== Ctor) {
    dateTimeCache.clear();
    lastDateTimeCtor = Ctor;
  }
  const key = `${locale ?? ''}\0${styleKey}`;
  let formatter = dateTimeCache.get(key);
  if (formatter === undefined) {
    formatter = setBounded(dateTimeCache, key, new Ctor(locale, options));
  }
  return formatter.format(value);
}

export function formatTriageNumber(
  locale: string | undefined,
  compact: boolean,
  value: number,
): string {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.NumberFormat : undefined;
  if (typeof Ctor !== 'function') return String(value);
  if (lastNumberCtor !== Ctor) {
    numberCache.clear();
    lastNumberCtor = Ctor;
  }
  const key = `${locale ?? ''}\0${compact ? 'c' : 's'}`;
  let formatter = numberCache.get(key);
  if (formatter === undefined) {
    formatter = setBounded(
      numberCache,
      key,
      compact ? new Ctor(locale, { notation: 'compact' }) : new Ctor(locale),
    );
  }
  return formatter.format(value);
}

export function getTriagePluralRules(locale: string | undefined): Intl.PluralRules {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.PluralRules : undefined;
  if (typeof Ctor !== 'function') {
    return {
      select: (n: number) => (n === 1 ? 'one' : 'other'),
      resolvedOptions: () => ({
        locale: 'en',
        maximumFractionDigits: 3,
        maximumSignificantDigits: undefined,
        minimumFractionDigits: 0,
        minimumIntegerDigits: 1,
        minimumSignificantDigits: undefined,
        pluralCategories: ['one', 'other'],
        roundingIncrement: 1,
        roundingMode: 'halfExpand',
        roundingPriority: 'auto',
        trailingZeroDisplay: 'auto',
        type: 'cardinal',
      }),
    } as unknown as Intl.PluralRules;
  }
  if (lastPluralRulesCtor !== Ctor) {
    pluralRulesCache.clear();
    lastPluralRulesCtor = Ctor;
  }
  const key = locale ?? '';
  let rules = pluralRulesCache.get(key);
  if (rules === undefined) {
    try {
      rules = new Ctor(locale);
    } catch {
      rules = new Ctor('en');
    }
    setBounded(pluralRulesCache, key, rules);
  }
  return rules;
}

export function getTriageNameListFormat(locale: string | undefined): Intl.ListFormat | null {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.ListFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (lastListFormatCtor !== Ctor) {
    listFormatCache.clear();
    lastListFormatCtor = Ctor;
  }
  const key = locale ?? '';
  let formatter = listFormatCache.get(key);
  if (formatter === undefined) {
    formatter = setBounded(listFormatCache, key, new Ctor(locale, { style: 'long', type: 'conjunction' }));
  }
  return formatter;
}
