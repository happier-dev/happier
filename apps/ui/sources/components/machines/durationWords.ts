import { t } from '@/text';
import { formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { joinList } from '@/utils/text/joinList';

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

const LONG_UNIT_FORMATS = {
    second: Object.freeze({ style: 'unit', unit: 'second', unitDisplay: 'long' }),
    minute: Object.freeze({ style: 'unit', unit: 'minute', unitDisplay: 'long' }),
    hour: Object.freeze({ style: 'unit', unit: 'hour', unitDisplay: 'long' }),
    day: Object.freeze({ style: 'unit', unit: 'day', unitDisplay: 'long' }),
} as const satisfies Record<string, Intl.NumberFormatOptions>;

function formatLongUnit(unit: keyof typeof LONG_UNIT_FORMATS, count: number): string {
    return formatWithCachedNumberFormatter(count, undefined, LONG_UNIT_FORMATS[unit]);
}

/**
 * "5 min", "1 h", "2 h 30 min", "2 d": how long, as a person says it. The one duration wording for
 * machine rules (alert sustains, guard delays and leads), Activity receipts and the session stop marker.
 */
export function formatMachineDuration(ms: number, style: 'short' | 'long' = 'short'): string {
    const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
    if (minutes < 60) return style === 'long' ? formatLongUnit('minute', minutes) : t('machineVitals.alerts.durations.minutes', { minutes });
    if (minutes % DAY_MINUTES === 0) {
        const days = minutes / DAY_MINUTES;
        return style === 'long' ? formatLongUnit('day', days) : t('machineVitals.alerts.durations.days', { days });
    }
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (style === 'long') {
        const text = formatLongUnit('hour', hours);
        return rest === 0 ? text : joinList([text, formatLongUnit('minute', rest)]);
    }
    return rest === 0
        ? t('machineVitals.alerts.durations.hours', { hours })
        : t('machineVitals.alerts.durations.hoursMinutes', { hours, minutes: rest });
}

/**
 * A running or finished tool's elapsed time as a person says it: whole seconds under a minute ("45s"), then
 * the same words as every other duration ("2 min", "9 h 21 min"). Never a raw seconds counter.
 */
export function formatElapsedDuration(ms: number, style: 'short' | 'long' = 'short'): string {
    const safe = Math.max(0, ms);
    if (safe >= MINUTE_MS) return formatMachineDuration(safe, style);
    const seconds = Math.floor(safe / 1000);
    return style === 'long' ? formatLongUnit('second', seconds) : t('tools.common.elapsedSeconds', { seconds: String(seconds) });
}

const SECONDS_TENTHS_FORMAT = Object.freeze({ minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }) satisfies Intl.NumberFormatOptions;

/** "6.4", in German "6,4": the number alone, for a sentence or unit that says seconds to the tenth. */
export function formatElapsedSecondsNumber(ms: number): string {
    return formatWithCachedNumberFormatter(ms / 1000, undefined, SECONDS_TENTHS_FORMAT);
}

const ENGLISH_HOURS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const;

/** A rounded estimate uses whole minutes below an hour and half-hours above it. English says it as a person does: "an hour and a half". */
export function formatWorkEstimateDuration(minutes: number): string {
    if (minutes < 60) return formatMachineDuration(minutes * MINUTE_MS, 'long');
    if (getAppFormattingLocale().split('-')[0] !== 'en') return formatLongUnit('hour', minutes / 60);
    const half = minutes % 60 === 0 ? '' : ' and a half';
    const hours = Math.floor(minutes / 60);
    return hours === 1 ? `an hour${half}` : `${ENGLISH_HOURS[hours - 2] ?? hours}${half} hours`;
}

/** "4:52" under ten minutes (the countdown a stop warning shows), else the duration ("10 min", "1 h 5 min"). */
export function formatMachineCountdown(remainingMs: number): string {
    const ms = Math.max(0, remainingMs);
    if (ms >= 10 * MINUTE_MS) return formatMachineDuration(ms);
    const seconds = Math.ceil(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
