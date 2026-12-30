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
const PREVIEW_DAYS = 30;
const COMPARISON_SLOTS = 6;
const MAX_ANOMALY_SAMPLES = PREVIEW_DAYS + COMPARISON_SLOTS - 1;

type MetricGranularity = 'hour' | 'day' | 'week' | number;

export function metricPeriodAlignment(granularity: MetricGranularity) {
  const duration = typeof granularity === 'number' ? granularity
    : granularity === 'hour' ? HOUR_MS : granularity === 'day' ? DAY_MS : WEEK_MS;
  // The UTC Monday at or before the Unix epoch also keeps SQL divisions nonnegative.
  const epoch = duration === WEEK_MS ? -3 * DAY_MS : 0;
  const floor = (instant: number) => epoch + Math.floor((instant - epoch) / duration) * duration;
  return { duration, epoch, floor };
}

function comparableHistoryMs(periodMs: number, seasonality: MetricAnomalyPolicy['seasonality'], recordedMs: number): number {
  if (seasonality === 'none') return COMPARISON_SLOTS * periodMs;
  const cycleMs = seasonality === 'hour' ? DAY_MS : WEEK_MS;
  const slotMs = seasonality === 'weekday' ? DAY_MS : HOUR_MS;
  if (periodMs < slotMs) return COMPARISON_SLOTS * cycleMs;

  // Each step moves the period start through the UTC cycle. The first steps that land less than one
  // slot ahead of the start and less than one slot behind it bound the longest wait for the same slot.
  // Once the wait already reaches back over all recorded time, its exact length no longer matters.
  let ahead = 0;
  let behind = 0;
  for (let steps = 1; !ahead || !behind; steps += 1) {
    if (COMPARISON_SLOTS * periodMs * steps >= recordedMs) return recordedMs;
    const moved = steps * (periodMs % cycleMs) % cycleMs;
    if (moved === 0) return COMPARISON_SLOTS * periodMs * steps;
    if (moved < slotMs) ahead ||= steps;
    else if (cycleMs - moved < slotMs) behind ||= steps;
  }
  return COMPARISON_SLOTS * periodMs * (ahead + behind);
}

function anomalyHistoryFrom(
  to: number,
  duration: number,
  seasonality: MetricAnomalyPolicy['seasonality'],
  comparableMs = comparableHistoryMs(duration, seasonality, to),
): number {
  return Math.max(0, to - Math.max(PREVIEW_DAYS * DAY_MS, duration) - comparableMs);
}

/** Read through the observation time so visits can continue beyond the last complete period. */
export function deriveMetricSeriesRange(
  anchorMs: number,
  granularity: MetricGranularity,
  ...seasonalities: readonly [MetricAnomalyPolicy['seasonality'], ...MetricAnomalyPolicy['seasonality'][]]
): Readonly<{ from: number; to: number }> {
  const { duration, floor } = metricPeriodAlignment(granularity);
  const completeTo = floor(anchorMs);
  const from = Math.min(...seasonalities.map(seasonality => anomalyHistoryFrom(completeTo, duration, seasonality)));
  return { from, to: anchorMs };
}

/** A sparse read ranks available comparable values. A count read can choose its periods before querying. */
export function planMetricAlertSeries(
  anchorMs: number,
  granularity: MetricGranularity,
  seasonality: MetricAnomalyPolicy['seasonality'],
  fillsEmptyPeriods = false,
) {
  const { duration, floor } = metricPeriodAlignment(granularity);
  const { from: earliest, to } = deriveMetricSeriesRange(anchorMs, granularity, seasonality);
  const completeTo = floor(to);
  const from = floor(earliest + duration - 1);
  const maxPeriods = MAX_ANOMALY_SAMPLES + 1;
  if (!fillsEmptyPeriods) return { range: { from, to }, completeTo, maxPeriods };

  const latest = completeTo - duration;
  const periodStarts: number[] = [];
  for (let at = latest; at >= from && periodStarts.length < maxPeriods;) {
    if (areComparableMetricPeriods(at, latest, seasonality)) {
      periodStarts.push(at);
      at -= duration;
    } else {
      // Jump past the rest of a different weekday/hour, including for sub-minute buckets.
      const unit = seasonality === 'weekday' ? DAY_MS : HOUR_MS;
      at = floor(Math.floor(at / unit) * unit - 1);
    }
  }
  periodStarts.reverse();
  return { range: { from: periodStarts[0] ?? completeTo, to }, completeTo, maxPeriods, periodStarts };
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
  if (sorted.length < COMPARISON_SLOTS) return { kind: 'insufficient_history', comparableSamples: sorted.length };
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
  const { from, to } = current.period;
  const earliest = anomalyHistoryFrom(to, to - from, seasonality);
  const samples: number[] = [];
  for (let i = lastIndex - 1; i >= 0 && samples.length < MAX_ANOMALY_SAMPLES; i -= 1) {
    const item = periods[i]!;
    if (item.period.from < earliest) break;
    if (areComparableMetricPeriods(from, item.period.from, seasonality)) samples.push(item.value);
  }
  if (samples.length < COMPARISON_SLOTS) return { kind: 'insufficient_history', comparableSamples: samples.length };
  samples.sort((a, b) => a - b);
  return evaluateFromSorted(samples, current.value, policy);
}

/** Evaluate the latest complete period, retaining the source's completeness and tail semantics. */
export function evaluateWorkflowMetricSeries(
  series: WorkflowMetricSeriesV1,
  policy: MetricPolicy,
): Readonly<{ evaluation: MetricAnomalyEvaluation; periodTo?: number }> {
  const latest = series.periods.at(-1)?.period;
  const periodTo = latest?.to;
  if (!series.provenance.completeness.complete || series.truncatedTail || series.missingPeriods?.some(period =>
    periodTo === undefined || period.to > periodTo)) return { evaluation: { kind: 'incomplete' }, periodTo };
  return { evaluation: evaluateMetricAnomaly(series.periods, policy, series.incompleteCurrentPeriod), periodTo };
}

/**
 * A selected Goal window proves its full interval. Scheduled alerts separately use the latest
 * comparable periods and can tolerate gaps earlier in their history.
 */
export function readCompleteWorkflowMetricWindowV1(
  series: WorkflowMetricSeriesV1,
  window: CompleteMetricPeriod['period'],
): Readonly<{ kind: 'complete'; latest: CompleteMetricPeriod } | { kind: 'partial' | 'truncated' }> {
  if (series.truncatedTail) return { kind: 'truncated' };
  if (!series.provenance.completeness.complete || series.incompleteCurrentPeriod || series.missingPeriods?.length) {
    return { kind: 'partial' };
  }
  let coveredTo = window.from;
  for (const { period } of series.periods) {
    if (period.from !== coveredTo) return { kind: 'partial' };
    coveredTo = period.to;
  }
  const latest = series.periods.at(-1);
  return latest && coveredTo === window.to ? { kind: 'complete', latest } : { kind: 'partial' };
}

/** Decide what a scheduled alert observes from its latest complete period. */
export function decideWorkflowMetricAlertObservation(input: Readonly<{
  condition: Readonly<{ cooldownMs: number }>;
  evaluation: MetricAnomalyEvaluation;
  periodTo?: number;
  viewId?: string;
  prior: WorkflowAlertConditionStateV1 | null;
  now: number;
}>):
  | Readonly<{ kind: 'skip' }>
  | Readonly<{ kind: 'recovery' | 'deliverRecovery' | 'cooldown' | 'deliver'; state: WorkflowAlertConditionStateV1 }> {
  const { condition, evaluation, periodTo, viewId, prior, now } = input;
  if (periodTo === undefined || (evaluation.kind !== 'anomaly' && evaluation.kind !== 'normal')) {
    return { kind: 'skip' };
  }

  const conditionFingerprint = computeSha256HexDigest(createCanonicalJsonSigningInput(
    viewId === undefined ? condition : { condition, viewId },
  ));
  const previous = prior?.conditionFingerprint === conditionFingerprint ? prior : null;
  const pendingRecovery = previous?.signal === 'recovered' && Boolean(previous.reachedDestinations?.length);
  if (previous && (previous.lastObservedPeriodTo > periodTo
    || (previous.lastObservedPeriodTo === periodTo && !(pendingRecovery && evaluation.kind === 'normal')))) {
    return { kind: 'skip' };
  }
  if (evaluation.kind === 'normal') {
    return {
      kind: pendingRecovery || (previous?.signal === 'active' && previous.lastDeliveredAt !== null)
        ? 'deliverRecovery' : 'recovery',
      state: {
        conditionFingerprint, signal: 'recovered', lastObservedPeriodTo: periodTo,
        lastDeliveredAt: previous?.lastDeliveredAt ?? null,
      },
    };
  }
  if (previous?.signal === 'active' && previous.lastDeliveredAt !== null
    && now - previous.lastDeliveredAt < condition.cooldownMs) {
    return { kind: 'cooldown', state: { ...previous, lastObservedPeriodTo: periodTo } };
  }
  return { kind: 'deliver', state: {
    conditionFingerprint, signal: 'active', lastObservedPeriodTo: periodTo, lastDeliveredAt: null,
    ...(previous?.signal === 'active' && previous.reachedDestinations !== undefined
      ? { reachedDestinations: previous.reachedDestinations } : {}),
  } };
}

export function formatWorkflowMetricAlertPeriod(periodTo: number, value: number): string {
  return `period ending ${new Date(periodTo).toISOString()}. Observed value: ${value}.`;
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
  const recordedMs = periods.at(-1)?.period.to ?? 0;
  let comparable: Readonly<{ duration: number; ms: number }> | undefined;
  const buckets = new Map<number, { history: Array<{ from: number; value: number }>; sorted: number[] }>();
  for (const { period, value } of periods) {
    const { from, to } = period;
    const key = seasonalityBucketKey(from, seasonality);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { history: [], sorted: [] };
      buckets.set(key, bucket);
    }
    const { history, sorted } = bucket;
    const duration = to - from;
    if (comparable?.duration !== duration) {
      comparable = { duration, ms: comparableHistoryMs(duration, seasonality, recordedMs) };
    }
    const earliest = anomalyHistoryFrom(to, duration, seasonality, comparable.ms);
    while (history[0] && history[0].from < earliest) {
      sorted.splice(sorted.indexOf(history.shift()!.value), 1);
    }
    if (from >= previewRange.from && to <= previewRange.to) {
      results.push({ period, evaluation: evaluateFromSorted(sorted, value, policy) });
    }
    if (history.length === MAX_ANOMALY_SAMPLES) sorted.splice(sorted.indexOf(history.shift()!.value), 1);
    history.push({ from, value });
    insertSorted(sorted, value);
  }
  return results;
}
