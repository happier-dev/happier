import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import type { WorkflowAlertConditionStateV1 } from './workflowProgressV1.js';
import type { WorkflowMetricSeriesV1 } from './workflowMetricSeriesV1.js';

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

export const workflowThresholdPolicyShape = {
  kind: z.literal('threshold'),
  direction: z.enum(['above', 'below']),
  threshold: z.number(),
  seasonality: z.literal('none'),
};

type PolicyValues<T extends Record<string, z.ZodMiniType>> = Readonly<{ [Key in keyof T]: z.infer<T[Key]> }>;
export type MetricAnomalyPolicy = PolicyValues<typeof workflowMetricAnomalyPolicyShape>;
type MetricPercentChangePolicy = PolicyValues<typeof workflowPercentChangePolicyShape>;
type MetricThresholdPolicy = PolicyValues<typeof workflowThresholdPolicyShape>;
type MetricPolicy = MetricAnomalyPolicy | MetricPercentChangePolicy | MetricThresholdPolicy;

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

function comparableHistoryMs(periodMs: number, seasonality: MetricAnomalyPolicy['seasonality']): number {
  const recurrenceMs = seasonality === 'weekday' || seasonality === 'weekday_hour' ? WEEK_MS
    : seasonality === 'hour' && periodMs <= HOUR_MS ? DAY_MS : periodMs;
  return 6 * Math.max(periodMs, recurrenceMs);
}

/** Request the preview plus six complete comparison slots before its earliest point. */
export function deriveMetricSeriesRange(
  anchorMs: number,
  granularity: 'hour' | 'day' | 'week' | number,
  ...seasonalities: readonly [MetricAnomalyPolicy['seasonality'], ...MetricAnomalyPolicy['seasonality'][]]
): Readonly<{ from: number; to: number }> {
  const periodMs = typeof granularity === 'number' ? granularity
    : granularity === 'hour' ? HOUR_MS : granularity === 'day' ? DAY_MS : WEEK_MS;
  return { from: anchorMs - 30 * DAY_MS - Math.max(...seasonalities.map(seasonality => comparableHistoryMs(periodMs, seasonality))), to: anchorMs };
}

/** Request the latest complete observation and its six comparison slots for live delivery. */
export function deriveLiveMetricSeriesRange(
  anchorMs: number,
  periodMs: number,
  seasonality: MetricAnomalyPolicy['seasonality'],
): Readonly<{ from: number; to: number }> {
  const completeTo = Math.floor(anchorMs / periodMs) * periodMs;
  return { from: Math.max(0, completeTo - periodMs - comparableHistoryMs(periodMs, seasonality)), to: completeTo };
}

function medianFromSorted(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

/**
 * Computes MAD directly from a sorted array in O(log K) without allocating or sorting a second array:
 * distances from `center` decrease toward `leftLen - 1` on the left and increase from `leftLen` on the right,
 * forming two non-decreasing sequences whose combined k-th smallest element is found by binary search.
 */
function medianAbsoluteDeviationFromSorted(sorted: readonly number[], center: number): number {
  const n = sorted.length;
  const leftLen = Math.floor(n / 2);
  const rightLen = n - leftLen;
  const leftDist = (i: number) => center - sorted[leftLen - 1 - i]!;
  const rightDist = (j: number) => sorted[leftLen + j]! - center;
  const kthSmallest = (k: number): number => {
    const count = k + 1;
    let lo = Math.max(0, count - rightLen);
    let hi = Math.min(leftLen, count);
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      const j = count - i;
      if (i < leftLen && j > 0 && leftDist(i) < rightDist(j - 1)) lo = i + 1;
      else hi = i;
    }
    const i = lo;
    const j = count - i;
    const leftVal = i > 0 ? leftDist(i - 1) : -Infinity;
    const rightVal = j > 0 ? rightDist(j - 1) : -Infinity;
    return leftVal >= rightVal ? leftVal : rightVal;
  };
  const middle = Math.floor(n / 2);
  return n % 2 === 0 ? (kthSmallest(middle - 1) + kthSmallest(middle)) / 2 : kthSmallest(middle);
}

/** O(1) arithmetic UTC bucket key matching Date#getUTCDay / Date#getUTCHours with zero Date allocations. */
function seasonalityBucketKey(fromMs: number, seasonality: MetricAnomalyPolicy['seasonality']): number {
  if (seasonality === 'none') return 0;
  if (seasonality === 'hour') {
    const hours = Math.floor(fromMs / HOUR_MS);
    return ((hours % 24) + 24) % 24;
  }
  const days = Math.floor(fromMs / DAY_MS);
  const weekday = (((days + 4) % 7) + 7) % 7;
  if (seasonality === 'weekday') return weekday;
  const hours = Math.floor(fromMs / HOUR_MS);
  return weekday * 24 + (((hours % 24) + 24) % 24);
}

/** Whether two periods occupy the same recurring slot, and so may be compared under this seasonality. */
export function areComparableMetricPeriods(leftFromMs: number, rightFromMs: number, seasonality: MetricAnomalyPolicy['seasonality']): boolean {
  return seasonalityBucketKey(leftFromMs, seasonality) === seasonalityBucketKey(rightFromMs, seasonality);
}

function insertSorted(sorted: number[], value: number): void {
  const len = sorted.length;
  if (len === 0 || value >= sorted[len - 1]!) {
    sorted.push(value);
    return;
  }
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  sorted.splice(lo, 0, value);
}

function passesMinimumChange(absolute: number, percent: number, policy: MetricAnomalyPolicy | MetricPercentChangePolicy): boolean {
  return absolute > 0 && absolute >= policy.minAbsoluteChange && percent >= policy.minPercentChange;
}

function evaluateFromSorted(
  sorted: readonly number[],
  currentValue: number,
  policy: MetricAnomalyPolicy,
): MetricAnomalyEvaluation {
  if (sorted.length < 6) return { kind: 'insufficient_history', comparableSamples: sorted.length };
  const center = medianFromSorted(sorted);
  const deviation = currentValue - center;
  const absolute = Math.abs(deviation);
  const percent = center === 0 ? (absolute === 0 ? 0 : Infinity) : absolute / Math.abs(center) * 100;
  const mad = medianAbsoluteDeviationFromSorted(sorted, center);
  const score = mad === 0 ? (deviation === 0 ? 0 : Infinity) : Math.abs(0.6745 * deviation / mad);
  return {
    kind: passesMinimumChange(absolute, percent, policy) && score >= policy.robustScoreThreshold ? 'anomaly' : 'normal',
    score: Number.isFinite(score) ? score : 'infinite',
    comparableSamples: sorted.length,
  };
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

function isThresholdPolicy(policy: MetricPolicy): policy is MetricThresholdPolicy {
  return 'kind' in policy && policy.kind === 'threshold';
}

function evaluateThreshold(value: number, policy: MetricThresholdPolicy): MetricAnomalyEvaluation {
  const beyondThreshold = policy.direction === 'above' ? value > policy.threshold : value < policy.threshold;
  return { kind: beyondThreshold ? 'anomaly' : 'normal' };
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
  if (isThresholdPolicy(policy)) return evaluateThreshold(current.value, policy);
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
  const seasonality = policy.seasonality;
  const targetKey = seasonalityBucketKey(current.period.from, seasonality);
  const samples: number[] = [];
  for (let i = 0; i < lastIndex; i += 1) {
    const item = periods[i]!;
    if (seasonality === 'none' || seasonalityBucketKey(item.period.from, seasonality) === targetKey) {
      samples.push(item.value);
    }
  }
  if (samples.length < 6) return { kind: 'insufficient_history', comparableSamples: samples.length };
  samples.sort((a, b) => a - b);
  return evaluateFromSorted(samples, current.value, policy);
}

/** Evaluate the latest complete period, retaining the source's completeness and tail semantics. */
export function evaluateWorkflowMetricSeries(
  series: WorkflowMetricSeriesV1,
  policy: MetricPolicy,
): Readonly<{ evaluation: MetricAnomalyEvaluation; periodTo?: number }> {
  const periodTo = series.periods.at(-1)?.period.to;
  if (!series.provenance.completeness.complete || series.truncatedTail || series.missingPeriods?.some(period =>
    periodTo === undefined || period.to > periodTo)) return { evaluation: { kind: 'incomplete' }, periodTo };
  return { evaluation: evaluateMetricAnomaly(series.periods, policy, series.incompleteCurrentPeriod), periodTo };
}

/** Decide what a scheduled alert observes from its latest complete period. */
export function decideWorkflowMetricAlertObservation(input: Readonly<{
  condition: Readonly<{ cooldownMs: number }>;
  evaluation: MetricAnomalyEvaluation;
  periodTo?: number;
  prior: WorkflowAlertConditionStateV1 | null;
  now: number;
}>):
  | Readonly<{ kind: 'skip' }>
  | Readonly<{ kind: 'recovery' | 'cooldown' | 'deliver'; state: WorkflowAlertConditionStateV1 }> {
  const { condition, evaluation, periodTo, prior, now } = input;
  if (periodTo === undefined || (evaluation.kind !== 'anomaly' && evaluation.kind !== 'normal')) {
    return { kind: 'skip' };
  }

  const conditionFingerprint = computeSha256HexDigest(createCanonicalJsonSigningInput(condition));
  const previous = prior?.conditionFingerprint === conditionFingerprint ? prior : null;
  if (previous && previous.lastObservedPeriodTo >= periodTo) return { kind: 'skip' };
  if (evaluation.kind === 'normal') {
    return { kind: 'recovery', state: {
      conditionFingerprint, signal: 'recovered', lastObservedPeriodTo: periodTo,
      lastDeliveredAt: previous?.lastDeliveredAt ?? null,
    } };
  }
  if (previous?.signal === 'active' && previous.lastDeliveredAt !== null
    && now - previous.lastDeliveredAt < condition.cooldownMs) {
    return { kind: 'cooldown', state: { ...previous, lastObservedPeriodTo: periodTo } };
  }
  return { kind: 'deliver', state: {
    conditionFingerprint, signal: 'active', lastObservedPeriodTo: periodTo, lastDeliveredAt: null,
  } };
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
  if (isThresholdPolicy(policy)) {
    for (const { period, value } of periods) {
      if (period.from >= previewRange.from && period.to <= previewRange.to) {
        results.push({ period, evaluation: evaluateThreshold(value, policy) });
      }
    }
    return results;
  }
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
  const seasonality = policy.seasonality;
  const buckets = seasonality === 'none' ? null : new Map<number, number[]>();
  const singleBucket: number[] = [];

  for (let index = 0; index < periods.length; index += 1) {
    const point = periods[index]!;
    const from = point.period.from;
    let bucket: number[] | undefined;
    let key = 0;
    if (buckets === null) {
      bucket = singleBucket;
    } else {
      key = seasonalityBucketKey(from, seasonality);
      bucket = buckets.get(key);
    }
    if (from >= previewRange.from && point.period.to <= previewRange.to) {
      results.push({
        period: point.period,
        evaluation: bucket
          ? evaluateFromSorted(bucket, point.value, policy)
          : { kind: 'insufficient_history', comparableSamples: 0 },
      });
    }
    if (!bucket) {
      bucket = [point.value];
      buckets!.set(key, bucket);
    } else {
      insertSorted(bucket, point.value);
    }
  }
  return results;
}
