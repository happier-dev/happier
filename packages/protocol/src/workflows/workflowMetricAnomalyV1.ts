/** Complete, ordered UTC periods supplied by the Data View series Action. */
export type CompleteMetricPeriod = Readonly<{ period: Readonly<{ from: number; to: number }>; value: number }>;
export type MetricAnomalyPolicy = Readonly<{
  robustScoreThreshold: number;
  minAbsoluteChange: number;
  minPercentChange: number;
  seasonality: 'none' | 'weekday' | 'hour' | 'weekday_hour';
}>;
export type MetricAnomalyEvaluation = Readonly<{
  kind: 'anomaly' | 'normal' | 'insufficient_history' | 'incomplete';
  score?: number | 'infinite';
  comparableSamples?: number;
}>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** Request the preview plus six complete comparison slots before its earliest point. */
export function deriveMetricSeriesRange(
  anchorMs: number,
  granularity: 'hour' | 'day' | 'week',
  seasonality: MetricAnomalyPolicy['seasonality'],
): Readonly<{ from: number; to: number }> {
  const periodMs = granularity === 'hour' ? HOUR_MS : granularity === 'day' ? DAY_MS : WEEK_MS;
  const recurrenceMs = seasonality === 'weekday' || seasonality === 'weekday_hour' ? WEEK_MS
    : seasonality === 'hour' && granularity === 'hour' ? DAY_MS : periodMs;
  return { from: anchorMs - 30 * DAY_MS - 6 * Math.max(periodMs, recurrenceMs), to: anchorMs };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function comparable(a: CompleteMetricPeriod, b: CompleteMetricPeriod, seasonality: MetricAnomalyPolicy['seasonality']): boolean {
  if (seasonality === 'none') return true;
  const first = new Date(a.period.from);
  const second = new Date(b.period.from);
  return (seasonality !== 'weekday' && seasonality !== 'weekday_hour' || first.getUTCDay() === second.getUTCDay())
    && (seasonality !== 'hour' && seasonality !== 'weekday_hour' || first.getUTCHours() === second.getUTCHours());
}

export function evaluateMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricAnomalyPolicy,
  incompleteCurrentPeriod?: Readonly<{ from: number; to: number }>,
): MetricAnomalyEvaluation {
  const current = periods.at(-1);
  if (!current) return { kind: incompleteCurrentPeriod ? 'incomplete' : 'insufficient_history' };
  const samples = periods.slice(0, -1).filter(period => comparable(period, current, policy.seasonality)).map(period => period.value);
  if (samples.length < 6) return { kind: 'insufficient_history', comparableSamples: samples.length };
  const center = median(samples);
  const deviation = current.value - center;
  const absolute = Math.abs(deviation);
  const percent = center === 0 ? (absolute === 0 ? 0 : Infinity) : absolute / Math.abs(center) * 100;
  const mad = median(samples.map(sample => Math.abs(sample - center)));
  const score = mad === 0 ? (deviation === 0 ? 0 : Infinity) : Math.abs(0.6745 * deviation / mad);
  return { kind: absolute > 0 && absolute >= policy.minAbsoluteChange && percent >= policy.minPercentChange
    && score >= policy.robustScoreThreshold ? 'anomaly' : 'normal',
    score: Number.isFinite(score) ? score : 'infinite', comparableSamples: samples.length };
}

/** Preview a selected range against earlier complete periods in the supplied series. */
export function backtestMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricAnomalyPolicy,
  previewRange: Readonly<{ from: number; to: number }>,
): readonly Readonly<{
  period: CompleteMetricPeriod['period']; evaluation: MetricAnomalyEvaluation;
}>[] {
  return periods.flatMap((point, index) => point.period.from >= previewRange.from && point.period.to <= previewRange.to
    ? [{ period: point.period, evaluation: evaluateMetricAnomaly(periods.slice(0, index + 1), policy) }]
    : []);
}
