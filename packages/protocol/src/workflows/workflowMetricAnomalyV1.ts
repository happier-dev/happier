import { z } from '../zodRuntimePolicy.js';

/** Complete, ordered UTC periods supplied by the Data View series Action. */
export type CompleteMetricPeriod = Readonly<{ period: Readonly<{ from: number; to: number }>; value: number }>;
const workflowMetricChangePolicyShape = {
  minAbsoluteChange: z.number().check(z.nonnegative()),
  minPercentChange: z.number().check(z.nonnegative()),
  seasonality: z.enum(['none', 'weekday', 'hour', 'weekday_hour']),
};

export const workflowMetricAnomalyPolicyShape = {
  ...workflowMetricChangePolicyShape,
  robustScoreThreshold: z.number().check(z.nonnegative()),
};

export const workflowPercentChangePolicyShape = {
  ...workflowMetricChangePolicyShape,
  kind: z.literal('percent_change'),
  direction: z.enum(['increase', 'decrease', 'absolute']),
  percentThreshold: z.number().check(z.nonnegative()),
};

type PolicyValues<T extends Record<string, z.ZodMiniType>> = Readonly<{ [Key in keyof T]: z.infer<T[Key]> }>;
export type MetricAnomalyPolicy = PolicyValues<typeof workflowMetricAnomalyPolicyShape>;
type MetricPercentChangePolicy = PolicyValues<typeof workflowPercentChangePolicyShape>;
type MetricPolicy = MetricAnomalyPolicy | MetricPercentChangePolicy;

export function isWorkflowPercentChangePolicy(policy: MetricPolicy): policy is MetricPercentChangePolicy {
  return 'kind' in policy && policy.kind === 'percent_change';
}

export const WorkflowMetricEvaluationKindV1Schema = z.enum([
  'anomaly', 'normal', 'insufficient_history', 'incomplete', 'no_comparable_baseline',
]);
export type MetricAnomalyEvaluation = Readonly<{
  kind: z.infer<typeof WorkflowMetricEvaluationKindV1Schema>;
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

function seasonalityBucketKey(fromMs: number, seasonality: MetricAnomalyPolicy['seasonality']): number {
  if (seasonality === 'none') return 0;
  const date = new Date(fromMs);
  if (seasonality === 'weekday') return date.getUTCDay();
  if (seasonality === 'hour') return date.getUTCHours();
  return date.getUTCDay() * 24 + date.getUTCHours();
}

function passesMinimumChange(absolute: number, percent: number, policy: MetricPolicy): boolean {
  return absolute > 0 && absolute >= policy.minAbsoluteChange && percent >= policy.minPercentChange;
}

function comparablePeriodKey(period: CompleteMetricPeriod['period'], policy: MetricPercentChangePolicy): string {
  return `${period.to - period.from}:${seasonalityBucketKey(period.from, policy.seasonality)}`;
}

function evaluatePercentChange(
  current: number,
  baseline: number | undefined,
  policy: MetricPercentChangePolicy,
): MetricAnomalyEvaluation {
  if (baseline === undefined || baseline === 0) return { kind: 'no_comparable_baseline' };
  const deviation = current - baseline;
  const percent = Math.abs(deviation) / Math.abs(baseline) * 100;
  const directionMatches = policy.direction === 'absolute'
    || (policy.direction === 'increase' ? deviation > 0 : deviation < 0);
  return {
    kind: directionMatches && percent >= policy.percentThreshold
      && passesMinimumChange(Math.abs(deviation), percent, policy) ? 'anomaly' : 'normal',
  };
}

export function evaluateMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricPolicy,
  incompleteCurrentPeriod?: Readonly<{ from: number; to: number }>,
): MetricAnomalyEvaluation {
  const lastIndex = periods.length - 1;
  if (lastIndex < 0) return { kind: incompleteCurrentPeriod ? 'incomplete'
    : isWorkflowPercentChangePolicy(policy) ? 'no_comparable_baseline' : 'insufficient_history' };
  const current = periods[lastIndex]!;
  if (isWorkflowPercentChangePolicy(policy)) {
    const key = comparablePeriodKey(current.period, policy);
    for (let index = lastIndex - 1; index >= 0; index -= 1) {
      const prior = periods[index]!;
      if (comparablePeriodKey(prior.period, policy) === key) {
        return evaluatePercentChange(current.value, prior.value, policy);
      }
    }
    return { kind: 'no_comparable_baseline' };
  }
  const key = seasonalityBucketKey(current.period.from, policy.seasonality);
  const samples = periods.slice(0, -1)
    .filter(period => seasonalityBucketKey(period.period.from, policy.seasonality) === key)
    .map(period => period.value);
  if (samples.length < 6) return { kind: 'insufficient_history', comparableSamples: samples.length };
  const center = median(samples);
  const deviation = current.value - center;
  const absolute = Math.abs(deviation);
  const percent = center === 0 ? (absolute === 0 ? 0 : Infinity) : absolute / Math.abs(center) * 100;
  const mad = median(samples.map(sample => Math.abs(sample - center)));
  const score = mad === 0 ? (deviation === 0 ? 0 : Infinity) : Math.abs(0.6745 * deviation / mad);
  return { kind: passesMinimumChange(absolute, percent, policy) && score >= policy.robustScoreThreshold ? 'anomaly' : 'normal',
    score: Number.isFinite(score) ? score : 'infinite', comparableSamples: samples.length };
}

/** Preview a selected range against earlier complete periods in the supplied series. */
export function backtestMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricPolicy,
  previewRange: Readonly<{ from: number; to: number }>,
): readonly Readonly<{
  period: CompleteMetricPeriod['period']; evaluation: MetricAnomalyEvaluation;
}>[] {
  const results: Array<Readonly<{ period: CompleteMetricPeriod['period']; evaluation: MetricAnomalyEvaluation }>> = [];
  if (isWorkflowPercentChangePolicy(policy)) {
    const previousByKey = new Map<string, number>();
    for (const point of periods) {
      const key = comparablePeriodKey(point.period, policy);
      if (point.period.from >= previewRange.from && point.period.to <= previewRange.to) {
        results.push({ period: point.period, evaluation: evaluatePercentChange(point.value, previousByKey.get(key), policy) });
      }
      previousByKey.set(key, point.value);
    }
    return results;
  }
  return periods.flatMap((point, index) => point.period.from >= previewRange.from && point.period.to <= previewRange.to
    ? [{ period: point.period, evaluation: evaluateMetricAnomaly(periods.slice(0, index + 1), policy) }]
    : []);
}
