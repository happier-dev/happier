import { HAPPIER_TYPE_SCALE, formatHappierDataBytesParts, resolveHappierSeriesAreaWash } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import type { MachineVitalsRange } from '@/sync/domains/machines/resources/machineRpc';

import { resolveMachineUptimeParts, type MachineVitalsTimeline } from './machineVitalsPresentation';

const UPTIME_DAYS_ONLY_AFTER = 7;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let cachedNumberFormatCtor: typeof Intl.NumberFormat | undefined;
let cachedWholeNumberFormat: Intl.NumberFormat | undefined;
let cachedOneDecimalNumberFormat: Intl.NumberFormat | undefined;
let cachedTwoDecimalNumberFormat: Intl.NumberFormat | undefined;

function getCachedVitalsNumberFormat(kind: 'whole' | 'oneDecimal' | 'twoDecimal'): Intl.NumberFormat | null {
  const Ctor = typeof Intl !== 'undefined' ? Intl.NumberFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (cachedNumberFormatCtor !== Ctor) {
    cachedNumberFormatCtor = Ctor;
    cachedWholeNumberFormat = undefined;
    cachedOneDecimalNumberFormat = undefined;
    cachedTwoDecimalNumberFormat = undefined;
  }
  if (kind === 'whole') {
    cachedWholeNumberFormat ??= new Ctor();
    return cachedWholeNumberFormat;
  }
  if (kind === 'oneDecimal') {
    cachedOneDecimalNumberFormat ??= new Ctor(undefined, { maximumFractionDigits: 1 });
    return cachedOneDecimalNumberFormat;
  }
  cachedTwoDecimalNumberFormat ??= new Ctor(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return cachedTwoDecimalNumberFormat;
}

/** "12", "0.4": whole percent from one, one decimal below it, so an idle machine never reads "0". */
export function formatVitalsPercent(value: number): string {
  if (value > 0 && value < 1) {
    const rounded = Math.round(value * 10) / 10;
    const formatter = getCachedVitalsNumberFormat('oneDecimal');
    return formatter ? formatter.format(rounded) : rounded.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }
  const rounded = Math.round(value);
  const formatter = getCachedVitalsNumberFormat('whole');
  return formatter ? formatter.format(rounded) : rounded.toLocaleString();
}

export function formatVitalsLoad(value: number): string {
  const formatter = getCachedVitalsNumberFormat('twoDecimal');
  return formatter ? formatter.format(value) : value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** A transfer rate in the storage base ("2.1 MB/s", "340 KB/s"). */
export function formatVitalsRate(bytesPerSecond: number): string {
  const parts = formatHappierDataBytesParts(bytesPerSecond, {
    kind: 'storage',
  });
  return t('machineVitals.rate', { value: parts.value, unit: parts.unit });
}

export function formatVitalsRateParts(bytesPerSecond: number) {
  return formatHappierDataBytesParts(bytesPerSecond, { kind: 'storage' });
}

/** A history point's time, as the lens titles it. */
export function formatVitalsPointTime(at: number): string {
  return formatAsOfTime(at);
}

/** The light wash under a history line, owned by the shared chart family. */
export function vitalsAreaWash(dark: boolean): number {
  return resolveHappierSeriesAreaWash(dark ? 'dark' : 'light');
}

/** Percent charts keep a fixed 0–100 % scale, so a busy minute never reads as a near-empty machine. */
export const vitalsPercentScale = Object.freeze({
  domain: Object.freeze({ min: 0, max: 100 }),
  ticks: Object.freeze([
    Object.freeze({ value: 0, label: '' }),
    Object.freeze({ value: 50, label: '50%' }),
    Object.freeze({ value: 100, label: '100%' }),
  ]),
});

/** The least room at a chart's right for its scale labels: what a percent scale ("100%") takes. */
const VITALS_SCALE_GUTTER_MIN_PX = 40;
// A scale label is drawn in the data caption (the micro role), ending on the chart's right edge: about this much of
// its size per glyph, then the gap that keeps the plot and its gridlines off the label.
const SCALE_LABEL_GLYPH_EM = 0.62;
const SCALE_LABEL_GAP_PX = 6;

/**
 * Room at a chart's right for its own scale labels. The plot and its gridlines stop where it starts, so a scale with
 * longer labels than a percent ("120 GiB") takes more of it and its line never runs under the digits.
 */
export function resolveVitalsScaleGutterPx(ticks: readonly Readonly<{ label: string }>[]): number {
  const longest = ticks.reduce((most, tick) => Math.max(most, tick.label.length), 0);
  return Math.max(VITALS_SCALE_GUTTER_MIN_PX,
    Math.ceil(longest * HAPPIER_TYPE_SCALE.micro.fontSize * SCALE_LABEL_GLYPH_EM) + SCALE_LABEL_GAP_PX);
}

const RANGE_START_KEYS = {
  '1h': 'machineVitals.range.hourAgo',
  '24h': 'machineVitals.range.dayAgo',
  '7d': 'machineVitals.range.weekAgo',
} as const satisfies Record<MachineVitalsRange, string>;

/** The two ends under a chart: "1 h ago · now" while live, the real times once the values are held. */
export function resolveVitalsAxis(
  range: MachineVitalsRange,
  timeline: MachineVitalsTimeline | null,
  live: boolean,
): readonly [string, string] {
  if (live || !timeline)
    return [t(RANGE_START_KEYS[range]), t('machineVitals.range.now')];
  return [formatAsOfTime(timeline.start), formatAsOfTime(timeline.end)];
}

/** "Up 6 d 4 h", "Up 41 d", "Up 3 h 20 min", "Up 12 min": a machine's time since boot (header facts). */
/**
 * How long since `startedAt`, without the "Up" the header says ("2 d 6 h", "12 d"): a figure under a column
 * already titled Up (Machine → Services). Same rounding as {@link describeMachineUptime}.
 */
export function describeMachineUptimeSpan(startedAt: number, nowMs: number): string {
  const { days, hours, minutes } = resolveMachineUptimeParts(startedAt, nowMs);
  const daysText = t('machineVitals.alerts.durations.days', { days });
  if (days >= UPTIME_DAYS_ONLY_AFTER || (days > 0 && hours === 0)) return daysText;
  if (days > 0) return `${daysText} ${t('machineVitals.alerts.durations.hours', { hours })}`;
  if (hours > 0) return minutes === 0 ? t('machineVitals.alerts.durations.hours', { hours }) : t('machineVitals.alerts.durations.hoursMinutes', { hours, minutes });
  return t('machineVitals.alerts.durations.minutes', { minutes });
}

export function describeMachineUptime(bootedAt: number, nowMs: number): string {
  const { days, hours, minutes } = resolveMachineUptimeParts(bootedAt, nowMs);
  if (days >= UPTIME_DAYS_ONLY_AFTER || (days > 0 && hours === 0)) return t('machineVitals.header.upDays', { days });
  if (days > 0) return t('machineVitals.header.upDaysHours', { days, hours });
  if (hours > 0) return minutes === 0 ? t('machineVitals.header.upHours', { hours }) : t('machineVitals.header.upHoursMinutes', { hours, minutes });
  return t('machineVitals.header.upMinutes', { minutes });
}

/** The next change in the displayed uptime, aligned to boot time. */
export function readMachineUptimeRefreshAtMs(bootedAt: number, nowMs: number): number {
  const { days } = resolveMachineUptimeParts(bootedAt, nowMs);
  const step = days >= UPTIME_DAYS_ONLY_AFTER ? DAY_MS : days > 0 ? HOUR_MS : MINUTE_MS;
  return bootedAt + (Math.floor(Math.max(0, nowMs - bootedAt) / step) + 1) * step;
}
