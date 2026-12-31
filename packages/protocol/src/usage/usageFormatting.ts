const MAX_USAGE_INTL_FORMATTERS = 64;

let cachedNumberFormatCtor: typeof Intl.NumberFormat | null = null;
const numberFormatCache = new Map<string, Intl.NumberFormat>();

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | null = null;
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

function serializeLocalesKey(locales: Intl.LocalesArgument | undefined): string | null {
    if (locales === undefined) return '';
    if (typeof locales === 'string') return `s:${locales}`;
    const LocaleCtor = typeof Intl !== 'undefined' ? Intl.Locale : undefined;
    if (Array.isArray(locales)) {
        let out = 'a:';
        for (let i = 0; i < locales.length; i += 1) {
            const entry = locales[i];
            if (typeof entry !== 'string' && !(typeof LocaleCtor === 'function' && entry instanceof LocaleCtor)) {
                return null;
            }
            if (i > 0) out += '\x1f';
            out += String(entry);
        }
        return out;
    }
    if (typeof LocaleCtor === 'function' && locales instanceof LocaleCtor) {
        return `l:${locales.toString()}`;
    }
    return null;
}

function serializeDateTimeOptionsKey(options: Intl.DateTimeFormatOptions): string | null {
    const keys = Object.keys(options).sort();
    let out = '';
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const value = (options as Record<string, unknown>)[key];
        if (value === undefined) continue;
        const type = typeof value;
        if (type !== 'string' && type !== 'number' && type !== 'boolean') return null;
        out += `${key}=${type}:${String(value)}\0`;
    }
    return out;
}

function getNumberFormat(
    locales: Intl.LocalesArgument | undefined,
    keySuffix: string,
    createOptions?: () => Intl.NumberFormatOptions,
): Intl.NumberFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.NumberFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedNumberFormatCtor !== Ctor) {
        numberFormatCache.clear();
        cachedNumberFormatCtor = Ctor;
    }
    const localesKey = serializeLocalesKey(locales);
    if (localesKey === null) {
        return createOptions ? new Ctor(locales, createOptions()) : new Ctor(locales);
    }
    const key = `${localesKey}\0${keySuffix}`;
    let formatter = numberFormatCache.get(key);
    if (!formatter) {
        formatter = createOptions ? new Ctor(locales, createOptions()) : new Ctor(locales);
        if (numberFormatCache.size >= MAX_USAGE_INTL_FORMATTERS) {
            const oldest = numberFormatCache.keys().next().value;
            if (oldest !== undefined) numberFormatCache.delete(oldest);
        }
        numberFormatCache.set(key, formatter);
    }
    return formatter;
}

function getDateTimeFormat(
    locales: Intl.LocalesArgument | undefined,
    options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedDateTimeFormatCtor !== Ctor) {
        dateTimeFormatCache.clear();
        cachedDateTimeFormatCtor = Ctor;
    }
    const localesKey = serializeLocalesKey(locales);
    const optionsKey = serializeDateTimeOptionsKey(options);
    if (localesKey === null || optionsKey === null) {
        return new Ctor(locales, options);
    }
    const key = `${localesKey}\0${optionsKey}`;
    let formatter = dateTimeFormatCache.get(key);
    if (!formatter) {
        formatter = new Ctor(locales, options);
        if (dateTimeFormatCache.size >= MAX_USAGE_INTL_FORMATTERS) {
            const oldest = dateTimeFormatCache.keys().next().value;
            if (oldest !== undefined) dateTimeFormatCache.delete(oldest);
        }
        dateTimeFormatCache.set(key, formatter);
    }
    return formatter;
}

function isValidUsageNumber(value: number | null): value is number {
    return value !== null && Number.isFinite(value) && value >= 0;
}

function trimTrailingZero(value: string): string {
    return value.endsWith('.0') ? value.slice(0, -2) : value;
}

export function formatTokenCount(
    value: number | null,
    locales?: Intl.LocalesArgument,
): string {
    if (!isValidUsageNumber(value)) return '—';

    const truncated = Math.trunc(value);
    const formatter = getNumberFormat(locales, 'compact1', () => ({
        notation: 'compact',
        maximumFractionDigits: 1,
    }));
    return formatter ? formatter.format(truncated) : String(truncated);
}

export function formatTokenCountLong(
    value: number | null,
    locales?: Intl.LocalesArgument,
): string {
    if (!isValidUsageNumber(value)) return '—';
    const truncated = Math.trunc(value);
    const formatter = getNumberFormat(locales, 'long');
    return formatter ? formatter.format(truncated) : String(truncated);
}

/** `short` drops the cents from ten up ("$38", "$4.80"), for a list read at a glance whose exact amounts stay reachable. */
export type UsageCostStyle = 'exact' | 'short';

export function formatUsageCost(
    usd: number | null,
    currency: string,
    locales?: Intl.LocalesArgument,
    style: UsageCostStyle = 'exact',
): string {
    if (!isValidUsageNumber(usd)) return '—';

    // Cents from a dime up; smaller amounts keep the digits that show them.
    const whole = style === 'short' && Math.round(usd * 100) >= 1000;
    const maximumFractionDigits = whole ? 0 : usd < 0.1 ? 4 : 2;
    try {
        const formatter = getNumberFormat(
            locales,
            `currency\0${currency}\0${maximumFractionDigits}`,
            () => ({
                style: 'currency',
                currency,
                minimumFractionDigits: whole ? 0 : 2,
                maximumFractionDigits,
            }),
        );
        return formatter ? formatter.format(usd) : `${currency} ${usd.toFixed(maximumFractionDigits)}`;
    } catch {
        return `${currency} ${usd.toFixed(maximumFractionDigits)}`;
    }
}

export function formatPercent(value: number): string {
    if (!isValidUsageNumber(value)) return '—';
    return `${trimTrailingZero(value.toFixed(1))}%`;
}

/** A share, not a percentage-valued measure. A partial share never rounds to none or all ("<1%", ">99%"). */
export const formatUsageSharePercent = (share: number): string => {
    const percent = Math.round(share * 100);
    if (share > 0 && percent === 0) return '<1%';
    if (share < 1 && percent === 100) return '>99%';
    return `${percent}%`;
};

/** Hours on the Usage chart's calendar, including its closing 24:00 tick. */
export const formatUsageChartClock = (hour: number): string => `${String(Math.floor(hour) % 24 === 0 && hour >= 24 ? 24 : Math.floor(hour) % 24).padStart(2, '0')}:${String(Math.round((hour % 1) * 60)).padStart(2, '0')}`;

/** The fixed calendar offset, stated rather than assumed to be the viewer's local zone. */
export function formatUsageUtcOffset(offsetMinutes: number): string {
    const sign = offsetMinutes < 0 ? '−' : '+';
    const absolute = Math.abs(Math.round(offsetMinutes));
    return `UTC${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

/** Usage bridge ids that explicitly mean the producing Agent was not attributed. */
export function isUnattributedUsageAgentId(agentId: string | null | undefined): boolean {
    const normalized = String(agentId ?? '').trim().toLowerCase();
    return normalized === '' || normalized === 'unknown' || normalized === 'legacy';
}

/** Keep a short trailing model/Agent-id segment together with a non-breaking hyphen. */
export function formatIdentifierLabel(value: string): string {
    return value.replace(/-(?=[^-]{1,3}$)/, '‑');
}

export type UsageDurationLabels = Readonly<{
    seconds(value: number): string;
    minutes(value: number): string;
    hours(hours: number, minutes: number): string;
}>;

function usageDurationParts(ms: number) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return { seconds, minutes: Math.round(seconds / 60) };
}

/** A measured duration; labels retain the host's language and a measured zero is not missing. */
export function formatUsageDuration(ms: number, labels: UsageDurationLabels): string {
    const { seconds, minutes } = usageDurationParts(ms);
    // A measured nothing reads "0 s", in the smallest unit, so a column of short turns keeps one unit; a real
    // duration too short to round to a second is under one, never zero.
    if (seconds === 0) return ms > 0 ? `<${labels.seconds(1)}` : labels.seconds(0);
    if (seconds < 60) return labels.seconds(seconds);
    if (minutes < 60) return labels.minutes(minutes);
    return labels.hours(Math.floor(minutes / 60), minutes % 60);
}

/** Native narrow unit names, preserving the measured-duration rounding used by the long form. */
export function formatUsageDurationCompact(ms: number, locales?: Intl.LocalesArgument): string {
    const { seconds, minutes } = usageDurationParts(ms);
    const unit = (value: number, name: 'hour' | 'minute' | 'second') => {
        const formatter = getNumberFormat(locales, `unit\0${name}`, () => ({
            style: 'unit',
            unit: name,
            unitDisplay: 'narrow',
        }));
        return formatter ? formatter.format(value) : `${value}${name[0]}`;
    };
    if (seconds === 0) return ms > 0 ? `<${unit(1, 'second')}` : unit(0, 'second');
    if (seconds < 60) return unit(seconds, 'second');
    if (minutes < 60) return unit(minutes, 'minute');
    return minutes % 60 === 0 ? unit(minutes / 60, 'hour')
        : `${unit(Math.floor(minutes / 60), 'hour')} ${unit(minutes % 60, 'minute')}`;
}

/** Hosts may retain their existing Intl formatter cache without owning calendar semantics. */
export type UsageDateTimeFormatter = (
    timestampMs: number, locales: Intl.LocalesArgument, options: Intl.DateTimeFormatOptions,
) => string;

const formatDateTime: UsageDateTimeFormatter = (timestampMs, locales, options) => {
    const formatter = getDateTimeFormat(locales, options);
    return formatter ? formatter.format(timestampMs) : new Date(timestampMs).toISOString().slice(0, 10);
};

export function formatUsageCalendarDate(timestampMs: number, timeZoneOffsetMinutes: number,
    options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' },
    locales?: Intl.LocalesArgument, formatter: UsageDateTimeFormatter = formatDateTime): string {
    return formatter(timestampMs + timeZoneOffsetMinutes * 60_000, locales, { ...options, timeZone: 'UTC' });
}

/** Exact bounded calendar dates, with an exclusive end and a single label for one displayed day. */
export function formatUsageCalendarRange(startMs: number, endMs: number, timeZoneOffsetMinutes: number,
    locales?: Intl.LocalesArgument, formatter: UsageDateTimeFormatter = formatDateTime): string {
    const start = formatUsageCalendarDate(startMs, timeZoneOffsetMinutes, undefined, locales, formatter);
    const end = formatUsageCalendarDate(Math.max(startMs, endMs - 1), timeZoneOffsetMinutes, undefined, locales, formatter);
    return start === end ? start : `${start} – ${end}`;
}
