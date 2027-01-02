import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { advanceConsecutiveFailures } from '../observations/advanceConsecutiveFailures.js';
import type { WorkflowAlertConditionStateV1 } from './workflowProgressV1.js';
import { WorkflowMetricPeriodV1Schema, type WorkflowMetricGranularityV1, type WorkflowMetricSeriesV1 } from './workflowMetricSeriesV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** Complete, ordered UTC periods supplied by the Data View series Action. */
export type CompleteMetricPeriod = Readonly<{ period: Readonly<{ from: number; to: number }>; value: number; sampleCount?: number }>;
const METRIC_NOTICE_CURVE_POINTS = 12;

/** The readings retained in a private Inbox body when a check tells someone. */
export const WorkflowMetricNoticeCurveV1Schema = lazyZodSchema(() => z.strictObject({
  points: z.array(z.strictObject({
    value: z.number(),
    periodStart: z.number().check(z.int(), z.nonnegative()),
    periodEnd: z.number().check(z.int(), z.nonnegative()),
  }).check(z.refine(point => point.periodEnd > point.periodStart))).check(z.minLength(1), z.maxLength(METRIC_NOTICE_CURVE_POINTS)),
  limit: z.optional(z.strictObject({ value: z.number(), side: z.enum(['above', 'below']) })),
  pointIndex: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(curve => curve.pointIndex < curve.points.length)));
export type WorkflowMetricNoticeCurveV1 = z.infer<typeof WorkflowMetricNoticeCurveV1Schema>;

export function buildWorkflowMetricNoticeCurveV1(
  periods: readonly CompleteMetricPeriod[],
  pointPeriodEnd: number,
  limit?: WorkflowMetricNoticeCurveV1['limit'],
): WorkflowMetricNoticeCurveV1 | undefined {
  const end = periods.findIndex(reading => reading.period.to === pointPeriodEnd) + 1;
  if (!end) return undefined;
  const points = periods.slice(Math.max(0, end - METRIC_NOTICE_CURVE_POINTS), end)
    .map(({ value, period }) => ({ value, periodStart: period.from, periodEnd: period.to }));
  return { points, pointIndex: points.length - 1, ...(limit === undefined ? {} : { limit }) };
}

/** The observation and bounded Chart points carried into an alert response. */
export const WorkflowMetricCrossingV1Schema = lazyZodSchema(() => z.strictObject({
  period: WorkflowMetricPeriodV1Schema,
  value: z.number(),
  limit: z.nullable(z.number()),
  chart: WorkflowMetricNoticeCurveV1Schema,
}).check(z.refine(({ period, value, chart }) => {
  const point = chart.points[chart.pointIndex];
  return point?.periodStart === period.from && point.periodEnd === period.to && point.value === value;
})));
export type WorkflowMetricCrossingV1 = z.infer<typeof WorkflowMetricCrossingV1Schema>;

export function retainWorkflowMetricCrossingV1(
  crossing: Readonly<Pick<WorkflowMetricCrossingV1, 'period' | 'value' | 'limit'>>,
  periods: readonly CompleteMetricPeriod[],
  limit?: WorkflowMetricNoticeCurveV1['limit'],
): WorkflowMetricCrossingV1 | undefined {
  const chart = buildWorkflowMetricNoticeCurveV1(periods, crossing.period.to, limit);
  return chart && { period: crossing.period, value: crossing.value, limit: crossing.limit, chart };
}

const workflowMetricAlertPolicyShape = {
  consecutiveReadings: z.optional(z.number().check(z.int(), z.positive())),
  minimumSampleCount: z.optional(z.number().check(z.int(), z.positive())),
};

const workflowMetricChangePolicyShape = {
  ...workflowMetricAlertPolicyShape,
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
  ...workflowMetricAlertPolicyShape,
  kind: z.literal('threshold'),
  direction: z.enum(['above', 'below']),
  threshold: z.number(),
  severeThreshold: z.optional(z.number()),
  seasonality: z.literal('none'),
};

type PolicyValues<T extends Record<string, z.ZodMiniType>> = Readonly<
  { [Key in keyof T as undefined extends z.infer<T[Key]> ? never : Key]: z.infer<T[Key]> } &
  { [Key in keyof T as undefined extends z.infer<T[Key]> ? Key : never]?: z.infer<T[Key]> }
>;
export type MetricAnomalyPolicy = PolicyValues<typeof workflowMetricAnomalyPolicyShape>;
type MetricPercentChangePolicy = PolicyValues<typeof workflowPercentChangePolicyShape>;
type MetricThresholdPolicy = PolicyValues<typeof workflowThresholdPolicyShape>;
type MetricPolicy = MetricAnomalyPolicy | MetricPercentChangePolicy | MetricThresholdPolicy;

export function isWorkflowPercentChangePolicy(policy: MetricPolicy): policy is MetricPercentChangePolicy {
  return 'kind' in policy && policy.kind === 'percent_change';
}

export const WorkflowMetricEvaluationKindV1Schema = z.enum([
  'anomaly', 'normal', 'insufficient_history', 'incomplete', 'no_comparable_baseline', 'insufficient_samples',
]);
export type MetricAnomalyEvaluation = Readonly<{
  kind: z.infer<typeof WorkflowMetricEvaluationKindV1Schema>;
  score?: number | 'infinite';
  crossedLimit?: number;
  comparedLimits?: number[];
  comparableSamples?: number;
  severe?: true;
}>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const PREVIEW_DAYS = 30;
const COMPARISON_SLOTS = 6;
const MAX_ANOMALY_SAMPLES = PREVIEW_DAYS + COMPARISON_SLOTS - 1;

export function metricPeriodAlignment(granularity: WorkflowMetricGranularityV1) {
  const duration = typeof granularity === 'number' ? granularity
    : granularity === 'hour' ? HOUR_MS : granularity === 'day' ? DAY_MS : WEEK_MS;
  // The UTC Monday at or before the Unix epoch also keeps SQL divisions nonnegative.
  const epoch = duration === WEEK_MS ? -3 * DAY_MS : 0;
  const floor = (instant: number) => epoch + Math.floor((instant - epoch) / duration) * duration;
  return { duration, epoch, floor };
}

/** The single aligned bucket that closed most recently at the observation time. */
export function deriveLatestCompleteMetricPeriod(anchorMs: number, granularity: WorkflowMetricGranularityV1) {
  const { duration, floor } = metricPeriodAlignment(granularity);
  const to = floor(anchorMs);
  return { from: to - duration, to };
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
  granularity: WorkflowMetricGranularityV1,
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
  granularity: WorkflowMetricGranularityV1,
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
  includeLimit = false,
): MetricAnomalyEvaluation {
  if (sorted.length < COMPARISON_SLOTS) return { kind: 'insufficient_history', comparableSamples: sorted.length };
  const center = medianFromSorted(sorted);
  const deviation = currentValue - center;
  const absolute = Math.abs(deviation);
  const percent = center === 0 ? (absolute === 0 ? 0 : Infinity) : absolute / Math.abs(center) * 100;
  const mad = medianAbsoluteDeviationFromSorted(sorted, center);
  const score = mad === 0 ? (deviation === 0 ? 0 : Infinity) : Math.abs(0.6745 * deviation / mad);
  const anomaly = passesMinimumChange(absolute, percent, policy) && score >= policy.robustScoreThreshold;
  const limitDelta = includeLimit ? Math.max(
    policy.minAbsoluteChange, Math.abs(center) * policy.minPercentChange / 100, mad * policy.robustScoreThreshold / 0.6745,
  ) : undefined;
  return {
    kind: anomaly ? 'anomaly' : 'normal',
    ...(limitDelta === undefined ? {} : {
      comparedLimits: [center - limitDelta, center + limitDelta].filter(Number.isFinite),
      ...(anomaly ? { crossedLimit: center + Math.sign(deviation) * limitDelta } : {}),
    }),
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
  includeLimit = false,
): MetricAnomalyEvaluation {
  if (baseline === undefined || baseline === 0) return { kind: 'no_comparable_baseline' };
  const deviation = current - baseline;
  const percent = Math.abs(deviation) / Math.abs(baseline) * 100;
  const directionMatches = policy.direction === 'absolute'
    || (policy.direction === 'increase' ? deviation > 0 : deviation < 0);
  const anomaly = directionMatches && percent >= policy.percentThreshold
    && passesMinimumChange(Math.abs(deviation), percent, policy);
  const limitDelta = includeLimit ? Math.max(
    policy.minAbsoluteChange, Math.abs(baseline) * Math.max(policy.minPercentChange, policy.percentThreshold) / 100,
  ) : undefined;
  return {
    kind: anomaly ? 'anomaly' : 'normal',
    ...(limitDelta === undefined ? {} : {
      comparedLimits: [
        ...(policy.direction !== 'increase' ? [baseline - limitDelta] : []),
        ...(policy.direction !== 'decrease' ? [baseline + limitDelta] : []),
      ].filter(Number.isFinite),
      ...(anomaly ? { crossedLimit: baseline + Math.sign(deviation) * limitDelta } : {}),
    }),
  };
}

function isThresholdPolicy(policy: MetricPolicy): policy is MetricThresholdPolicy {
  return 'kind' in policy && policy.kind === 'threshold';
}

function crossesThreshold(direction: MetricThresholdPolicy['direction'], value: number, threshold: number): boolean {
  return direction === 'above' ? value > threshold : value < threshold;
}

export function isWorkflowMetricSevereThresholdStricter(policy: Readonly<{
  kind?: string; direction?: string; threshold?: number; severeThreshold?: number;
}>): boolean {
  if (policy.severeThreshold === undefined) return true;
  return policy.kind === 'threshold' && policy.threshold !== undefined
    && (policy.direction === 'above' || policy.direction === 'below')
    && crossesThreshold(policy.direction, policy.severeThreshold, policy.threshold);
}

function evaluateThreshold(value: number, policy: MetricThresholdPolicy, includeLimit = false): MetricAnomalyEvaluation {
  const compared = includeLimit ? { comparedLimits: policy.severeThreshold === undefined
    ? [policy.threshold] : [policy.threshold, policy.severeThreshold] } : {};
  if (!crossesThreshold(policy.direction, value, policy.threshold)) return { kind: 'normal', ...compared };
  const severe = policy.severeThreshold !== undefined && crossesThreshold(policy.direction, value, policy.severeThreshold);
  return { kind: 'anomaly', ...(severe ? { severe: true } : {}), ...compared,
    ...(includeLimit ? { crossedLimit: severe ? policy.severeThreshold : policy.threshold } : {}) };
}

function hasEnoughSamples(point: CompleteMetricPeriod, policy: MetricPolicy): boolean {
  return policy.minimumSampleCount === undefined || (point.sampleCount ?? 0) >= policy.minimumSampleCount;
}

export function evaluateMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricPolicy,
  incompleteCurrentPeriod?: Readonly<{ from: number; to: number }>,
  includeLimit = false,
): MetricAnomalyEvaluation {
  const lastIndex = periods.length - 1;
  if (lastIndex < 0) return { kind: incompleteCurrentPeriod ? 'incomplete'
    : isWorkflowPercentChangePolicy(policy) ? 'no_comparable_baseline' : 'insufficient_history' };
  const current = periods[lastIndex]!;
  if (!hasEnoughSamples(current, policy)) return { kind: 'insufficient_samples' };
  if (isThresholdPolicy(policy)) return evaluateThreshold(current.value, policy, includeLimit);
  if (isWorkflowPercentChangePolicy(policy)) {
    const key = comparablePeriodKey(current.period, policy);
    for (let index = lastIndex - 1; index >= 0; index -= 1) {
      const prior = periods[index]!;
      if (hasEnoughSamples(prior, policy) && comparablePeriodKey(prior.period, policy) === key) {
        return evaluatePercentChange(current.value, prior.value, policy, includeLimit);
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
    if (hasEnoughSamples(item, policy) && areComparableMetricPeriods(from, item.period.from, seasonality)) samples.push(item.value);
  }
  if (samples.length < COMPARISON_SLOTS) return { kind: 'insufficient_history', comparableSamples: samples.length };
  samples.sort((a, b) => a - b);
  return evaluateFromSorted(samples, current.value, policy, includeLimit);
}

function hasCompleteLatestMetricPeriod(series: WorkflowMetricSeriesV1, periodTo?: number): boolean {
  return series.provenance.completeness.complete && !series.truncatedTail && !series.missingPeriods?.some(period =>
    periodTo === undefined || period.to > periodTo);
}

/** Evaluate the latest complete period, retaining the source's completeness and tail semantics. */
export function evaluateWorkflowMetricSeries(
  series: WorkflowMetricSeriesV1,
  policy: MetricPolicy,
  includeLimit = false,
): Readonly<{ evaluation: MetricAnomalyEvaluation; periodTo?: number }> {
  const latest = series.periods.at(-1)?.period;
  const periodTo = latest?.to;
  if (!hasCompleteLatestMetricPeriod(series, periodTo)) return { evaluation: { kind: 'incomplete' }, periodTo };
  return { evaluation: evaluateMetricAnomaly(series.periods, policy, series.incompleteCurrentPeriod, includeLimit), periodTo };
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

type AlertCondition = Readonly<{
  cooldownMs: number;
  notifyOnMissingUpdates?: boolean;
  consecutiveReadings?: number;
  minimumSampleCount?: number;
  severeThreshold?: number;
}>;
export function usesOrderedWorkflowMetricAlert(condition: Omit<AlertCondition, 'cooldownMs'>): boolean {
  return condition.consecutiveReadings !== undefined
    || condition.minimumSampleCount !== undefined || condition.severeThreshold !== undefined;
}
type AlertDecision =
  | Readonly<{ kind: 'skip' }>
  | Readonly<{ kind: 'recovery' | 'deliverRecovery' | 'cooldown' | 'deliver'; state: WorkflowAlertConditionStateV1 }>;

function fingerprintAlertCondition(condition: AlertCondition, viewId?: string): string {
  const { notifyOnMissingUpdates: _availabilityPreference, ...numericCondition } = condition;
  return computeSha256HexDigest(createCanonicalJsonSigningInput(
    viewId === undefined ? numericCondition : { condition: numericCondition, viewId },
  ));
}

/** Keep availability alongside the last usable numeric observation for this condition. */
export function projectWorkflowMetricAvailabilityState(
  conditionFingerprint: string,
  previous: WorkflowAlertConditionStateV1 | null,
  unavailableSince?: number,
  missingUpdatesSince?: number,
): WorkflowAlertConditionStateV1 {
  const prior = previous?.conditionFingerprint === conditionFingerprint ? previous : null;
  const { unavailableSince: _previousLapse, missingUpdatesSince: _previousNotice, ...numeric } = prior
    ?? { conditionFingerprint, signal: 'recovered' as const, lastObservedPeriodTo: 0, lastDeliveredAt: null };
  return {
    ...numeric,
    ...(unavailableSince === undefined ? {} : { unavailableSince }),
    ...(missingUpdatesSince === undefined ? {} : { missingUpdatesSince }),
  };
}

/** Keep source availability alongside the numeric observation. A refused scheduled read supplies no series. */
export function observeWorkflowMetricAvailability(input: Readonly<{
  series: WorkflowMetricSeriesV1 | null;
  condition: AlertCondition;
  prior: WorkflowAlertConditionStateV1 | null;
  measured: WorkflowAlertConditionStateV1 | undefined;
  now: number;
  viewId?: string;
  approvedConditionIdentity?: string;
}>): Readonly<{
  state?: WorkflowAlertConditionStateV1;
  missedUpdate?: true;
  stateBeforeDelivery?: WorkflowAlertConditionStateV1;
  notice?: { since: number };
}> {
  const { series, condition, measured, now, viewId, approvedConditionIdentity } = input;
  const conditionFingerprint = approvedConditionIdentity ?? measured?.conditionFingerprint ?? fingerprintAlertCondition(condition, viewId);
  const prior = input.prior?.conditionFingerprint === conditionFingerprint ? input.prior : null;
  let unavailableSince = prior?.unavailableSince;
  let missingUpdatesSince = prior?.missingUpdatesSince;
  let missedSince: number | undefined;
  if (series === null) {
    missedSince = now;
  } else if (series.provenance.completeness.complete && !series.truncatedTail) {
    const latest = series.periods.at(-1)?.period.to ?? 0;
    if (unavailableSince !== undefined && latest >= unavailableSince
      && latest > (prior?.lastObservedPeriodTo ?? 0) && latest <= now) {
      unavailableSince = undefined;
      missingUpdatesSince = undefined;
    }
    const lastKnown = Math.max(latest, prior?.lastObservedPeriodTo ?? 0);
    for (const period of series.missingPeriods ?? []) {
      if (period.to <= lastKnown || period.to > now) continue;
      missedSince = Math.max(period.from, lastKnown);
      break;
    }
  }
  unavailableSince ??= missedSince;
  const noticeSince = missedSince !== undefined && condition.notifyOnMissingUpdates === true && missingUpdatesSince === undefined
    ? unavailableSince : undefined;
  if (noticeSince !== undefined) missingUpdatesSince = noticeSince;
  const current = missedSince === undefined ? {} : { missedUpdate: true as const };
  const changed = unavailableSince !== prior?.unavailableSince || missingUpdatesSince !== prior?.missingUpdatesSince;
  if (!measured && !changed) return current;
  return {
    ...current,
    state: projectWorkflowMetricAvailabilityState(conditionFingerprint, measured ?? prior, unavailableSince, missingUpdatesSince),
    ...(changed ? { stateBeforeDelivery: projectWorkflowMetricAvailabilityState(conditionFingerprint, prior, unavailableSince, missingUpdatesSince) } : {}),
    ...(noticeSince !== undefined ? { notice: { since: noticeSince } } : {}),
  };
}

export function formatWorkflowMetricMissingUpdatesNotice(savedTitle?: string): Readonly<{ title: string; body: string }> {
  return { title: `${savedTitle ?? 'Check'} stopped updating`, body: 'A scheduled update did not arrive.' };
}

/** Decide an observation of one measured period. */
export function decideWorkflowMetricAlertObservation(input: Readonly<{
  condition: AlertCondition;
  evaluation: MetricAnomalyEvaluation;
  periodTo?: number;
  viewId?: string;
  prior: WorkflowAlertConditionStateV1 | null;
  now: number;
}>): AlertDecision {
  const { condition, viewId, ...reading } = input;
  return decideMetricPeriod({ ...reading, condition, conditionFingerprint: fingerprintAlertCondition(condition, viewId) });
}

function decideMetricPeriod(input: Readonly<{
  condition: AlertCondition;
  conditionFingerprint: string;
  evaluation: MetricAnomalyEvaluation;
  periodTo?: number;
  prior: WorkflowAlertConditionStateV1 | null;
  now: number;
}>): AlertDecision {
  const { condition, conditionFingerprint, evaluation, periodTo, prior, now } = input;
  if (periodTo === undefined || (evaluation.kind !== 'anomaly' && evaluation.kind !== 'normal')) {
    return { kind: 'skip' };
  }

  const previous = prior?.conditionFingerprint === conditionFingerprint ? prior : null;
  const pendingRecovery = previous?.signal === 'recovered' && Boolean(previous.reachedDestinations?.length);
  if (previous && (previous.lastObservedPeriodTo > periodTo
    || (previous.lastObservedPeriodTo === periodTo && !(pendingRecovery && evaluation.kind === 'normal')))) {
    return { kind: 'skip' };
  }
  const ordered = usesOrderedWorkflowMetricAlert(condition);
  const consecutiveReadings = ordered ? condition.consecutiveReadings ?? 1 : undefined;
  const consecutiveFailures = consecutiveReadings === undefined ? undefined
    : advanceConsecutiveFailures(previous?.consecutiveFailures ?? 0, evaluation.kind === 'anomaly');
  const streak = consecutiveFailures === undefined ? {} : { consecutiveFailures };
  if (evaluation.kind === 'normal') {
    return {
      kind: pendingRecovery || (previous?.signal === 'active' && previous.lastDeliveredAt !== null)
        ? 'deliverRecovery' : 'recovery',
      state: {
        conditionFingerprint, signal: 'recovered', lastObservedPeriodTo: periodTo,
        lastDeliveredAt: previous?.lastDeliveredAt ?? null,
        ...streak,
      },
    };
  }
  const firstSevere = evaluation.severe === true && previous?.severeNotified !== true;
  if (consecutiveReadings !== undefined && consecutiveFailures !== undefined && !firstSevere &&
      (consecutiveFailures < consecutiveReadings || previous?.signal === 'active')) {
    return { kind: 'cooldown', state: {
      conditionFingerprint, signal: previous?.signal ?? 'recovered', lastObservedPeriodTo: periodTo,
      lastDeliveredAt: previous?.lastDeliveredAt ?? null,
      ...(previous?.signal === 'active' && previous.reachedDestinations !== undefined
        ? { reachedDestinations: previous.reachedDestinations } : {}),
      ...(previous?.severeNotified ? { severeNotified: true } : {}),
      ...streak,
    } };
  }
  if (!ordered && previous?.signal === 'active' && previous.lastDeliveredAt !== null
    && now - previous.lastDeliveredAt < condition.cooldownMs) {
    return { kind: 'cooldown', state: { ...previous, lastObservedPeriodTo: periodTo } };
  }
  return { kind: 'deliver', state: {
    conditionFingerprint, signal: 'active', lastObservedPeriodTo: periodTo,
    lastDeliveredAt: firstSevere ? previous?.lastDeliveredAt ?? null : null,
    ...(firstSevere ? { severeNotified: true } : {}),
    ...streak,
    ...(previous?.signal === 'active' && previous.reachedDestinations !== undefined
      ? { reachedDestinations: previous.reachedDestinations } : {}),
  } };
}

/** Take each complete period after the retained closing day. Preview starts from its selected range. */
export function readWorkflowMetricAlertSeries(input: Readonly<{
  series: WorkflowMetricSeriesV1;
  condition: MetricPolicy & AlertCondition;
  prior: WorkflowAlertConditionStateV1 | null;
  now: number;
  viewId?: string;
  previewRange?: Readonly<{ from: number; to: number }>;
  /** A selected live reading must cover its latest known period. */
  requireCompleteLatest?: boolean;
  /** An opaque approval identity when the condition itself is private to the executor. */
  approvedConditionIdentity?: string;
  includeLimit?: boolean;
}>) {
  const { condition, series, viewId, previewRange, approvedConditionIdentity, includeLimit } = input;
  const conditionFingerprint = approvedConditionIdentity ?? fingerprintAlertCondition(condition, viewId);
  let prior = input.prior?.conditionFingerprint === conditionFingerprint ? input.prior : null;
  const latest = series.periods.at(-1)?.period;
  if (!latest) return [];
  if (!previewRange) {
    const complete = input.requireCompleteLatest
      ? hasCompleteLatestMetricPeriod(series, latest.to) : series.provenance.completeness.complete;
    if (!complete) return [];
  }

  // A fresh live rule starts at its first look. Earlier supplied periods are comparison history.
  const range = previewRange ?? { from: prior?.lastObservedPeriodTo ? 0 : latest.from, to: latest.to };
  const observations: Array<Readonly<{
    period: CompleteMetricPeriod['period'];
    value: number;
    evaluation: MetricAnomalyEvaluation;
    decision: AlertDecision;
  }>> = [];
  const periods = !previewRange && series.truncatedTail
    ? series.periods.filter(point => point.period.to <= series.truncatedTail!.from) : series.periods;
  const byEnd = new Map(periods.map(point => [point.period.to, point]));
  for (const { period, evaluation: measured } of backtestMetricAnomaly(periods, condition, range, includeLimit)) {
    const evaluation = series.provenance.completeness.complete
      && (!series.truncatedTail || period.to <= series.truncatedTail.from)
      ? measured : { kind: 'incomplete' as const };
    if (prior && period.to < prior.lastObservedPeriodTo) continue;
    const now = previewRange ? period.to : input.now;
    const decision = decideMetricPeriod({ condition, conditionFingerprint, evaluation, prior, periodTo: period.to, now });
    observations.push({ period, evaluation, decision, value: byEnd.get(period.to)!.value });
    if (decision.kind === 'skip') {
      if (evaluation.kind === 'insufficient_samples' && (!prior || period.to > prior.lastObservedPeriodTo)) {
        prior = prior ? { ...prior, lastObservedPeriodTo: period.to }
          : { conditionFingerprint, lastObservedPeriodTo: period.to, signal: 'recovered', lastDeliveredAt: null };
        observations[observations.length - 1] = {
          period, evaluation, value: byEnd.get(period.to)!.value, decision: { kind: 'cooldown', state: prior },
        };
      }
      continue;
    }
    prior = decision.kind === 'deliver' ? { ...decision.state, lastDeliveredAt: now } : decision.state;
  }
  return observations;
}

type WorkflowMetricNoticeObservation = Readonly<{
  kind: 'breach' | 'severe' | 'recovery';
  periodFrom: number;
  periodTo: number;
  value: number;
  crossedLimit?: number;
}>;

/** Fold one look into a single delivery, while keeping the final observation and each crossing. */
export function foldWorkflowMetricAlertObservations(
  observations: ReturnType<typeof readWorkflowMetricAlertSeries>,
  input: Omit<Parameters<typeof observeWorkflowMetricAvailability>[0], 'measured' | 'series'> & Readonly<{
    series: WorkflowMetricSeriesV1;
    scheduled?: boolean;
    priorComparable?: boolean;
  }>,
) {
  const { prior, series } = input;
  const readings: Array<Readonly<{
    kind: 'breach' | 'severe' | 'recovery'; periodTo: number; value: number; crossedLimit?: number;
  }>> = [];
  const earlierReadings: WorkflowMetricNoticeObservation[] = [];
  const crossings: number[] = [];
  let previousState = prior;
  let comparable = prior?.unavailableSince === undefined
    && (input.priorComparable ?? (prior?.signal === 'recovered' && prior.lastObservedPeriodTo > 0));
  let investigationCrossing: Readonly<{ period: CompleteMetricPeriod['period']; value: number; limit: number | null; from: number }> | undefined;
  let latestReading: WorkflowMetricNoticeObservation | undefined;
  let latest: Exclude<AlertDecision, { kind: 'skip' }> | undefined;
  let delivery: 'deliver' | 'deliverRecovery' | undefined;
  for (const { period, evaluation, decision, value } of observations) {
    if (decision.kind === 'skip') continue;
    latest = decision;
    if (!previousState || previousState.conditionFingerprint !== decision.state.conditionFingerprint
      || previousState.lastObservedPeriodTo < period.from) {
      comparable = false;
      investigationCrossing = undefined;
    }
    if (evaluation.kind === 'normal') investigationCrossing = undefined;
    if (comparable && previousState?.signal === 'recovered' && decision.kind === 'deliver' && evaluation.kind === 'anomaly') {
      investigationCrossing = { period, value, limit: evaluation.crossedLimit ?? null, from: previousState.lastObservedPeriodTo };
    }
    // A complete first breach can be the baseline when the streak is still unconfirmed.
    const firstUnconfirmedBreach = !previousState && input.priorComparable !== false && decision.state.signal === 'recovered';
    comparable = evaluation.kind === 'normal' || (evaluation.kind === 'anomaly' && (comparable || firstUnconfirmedBreach));
    if (evaluation.kind === 'anomaly' || evaluation.kind === 'normal') {
      if (latestReading && latestReading.kind !== 'recovery') earlierReadings.push(latestReading);
      latestReading = {
        kind: evaluation.kind === 'normal' ? 'recovery' : evaluation.severe ? 'severe' : 'breach',
        periodFrom: period.from, periodTo: period.to, value,
        ...(evaluation.crossedLimit === undefined ? {} : { crossedLimit: evaluation.crossedLimit }),
      };
    }
    if (decision.kind === 'deliver') {
      if (previousState?.conditionFingerprint !== decision.state.conditionFingerprint || previousState.signal !== 'active') {
        crossings.push(period.to);
      }
      delivery = 'deliver';
      readings.push({ kind: evaluation.severe ? 'severe' : 'breach', periodTo: period.to, value,
        ...(evaluation.crossedLimit === undefined ? {} : { crossedLimit: evaluation.crossedLimit }) });
    } else if (decision.kind === 'deliverRecovery') {
      delivery ??= 'deliverRecovery';
      readings.push({ kind: 'recovery', periodTo: period.to, value });
    }
    previousState = decision.state;
  }
  // The per-period pass assumes delivery to evaluate subsequent readings. Only the sender confirms it.
  const state = latest && {
    ...latest.state,
    lastDeliveredAt: prior?.conditionFingerprint === latest.state.conditionFingerprint ? prior.lastDeliveredAt : null,
  };
  const availability = input.scheduled === false ? undefined : observeWorkflowMetricAvailability({ ...input, measured: state });
  comparable = comparable && !!previousState && previousState.lastObservedPeriodTo === series.periods.at(-1)?.period.to
    && series.provenance.completeness.complete && !series.truncatedTail && !availability?.missedUpdate;
  const investigation = { comparable, crossing: comparable && prior ? investigationCrossing : undefined };
  if (!latest || !state) return { kind: 'skip' as const, availability, investigation };
  const crossing = crossings.at(-1);
  const noticePeriodTo = readings.reduce<number | undefined>((selectedPeriodTo, reading) =>
    reading.kind === 'severe' && (crossing === undefined || reading.periodTo >= crossing)
      ? reading.periodTo : selectedPeriodTo,
  crossing ?? latestReading?.periodTo);
  const noticeReading = latestReading?.periodTo === noticePeriodTo
    ? latestReading : earlierReadings.find(reading => reading.periodTo === noticePeriodTo);
  // Mark the investigation's crossing when there is one, otherwise the reading the notice tells.
  return { kind: delivery ?? latest.kind, state, readings, latestReading, noticeReading, noticeCurvePeriodTo: crossing ?? noticePeriodTo,
    earlierReadings, crossings, availability, investigation };
}

export function formatWorkflowMetricAlertPeriodLabel(periodTo: number, periodFrom?: number): string {
  const end = new Date(periodTo).toISOString();
  return periodFrom !== undefined && periodTo - periodFrom === DAY_MS && periodTo % DAY_MS === 0
    ? `period ${new Date(periodFrom).toISOString().slice(0, 10)}`
    : `period ending ${end.slice(0, 10)} ${end.slice(11, 16)} UTC`;
}

export function formatWorkflowMetricAlertPeriod(periodTo: number, value: number, periodFrom?: number): string {
  return `${formatWorkflowMetricAlertPeriodLabel(periodTo, periodFrom)}. Observed value: ${value}.`;
}

type WorkflowThresholdNoticeLimit = Readonly<{ side: MetricThresholdPolicy['direction']; limit: string }>;

export function workflowCheckNumberFormatOptions(value: number): Intl.NumberFormatOptions {
  return { maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 };
}

export function formatWorkflowThresholdNoticeTitle({ name, side, limit }: WorkflowThresholdNoticeLimit & { name: string }): string {
  return `${name} is ${side} ${limit}`;
}

export function formatWorkflowRecoveryNoticeTitle(name?: string): string {
  return `${name || 'Your alert'} is back to normal`;
}

export function formatWorkflowThresholdNoticeLimit({ side, limit }: WorkflowThresholdNoticeLimit): string {
  return `You wanted to know ${side} ${limit}.`;
}

export function formatWorkflowThresholdNoticeBody(
  { value, side, limit, when }: WorkflowThresholdNoticeLimit & { value: string; when?: string },
): string {
  const opening = when ? `${value} ${when}` : `It's ${value}`;
  return `${opening}. ${formatWorkflowThresholdNoticeLimit({ side, limit })}`;
}

const WorkflowNoticeReadingV1Schema = lazyZodSchema(() => z.strictObject({
  value: z.string(), periodEnd: z.number(), periodStart: z.optional(z.number()),
}));
const WorkflowThresholdNoticeLimitV1Schema = lazyZodSchema(() => z.strictObject({
  side: z.enum(['above', 'below']), limit: z.string(),
}));

export const WorkflowMetricNoticeCopyV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.optional(z.string()), kind: z.enum(['threshold', 'recovery', 'alert']),
  latest: WorkflowNoticeReadingV1Schema, earlier: z.optional(z.array(WorkflowNoticeReadingV1Schema)),
  threshold: z.optional(WorkflowThresholdNoticeLimitV1Schema), secondThreshold: z.optional(WorkflowThresholdNoticeLimitV1Schema),
  clock: z.enum(['local', 'utc']),
}));
export type WorkflowMetricNoticeCopyV1 = z.infer<typeof WorkflowMetricNoticeCopyV1Schema>;

export function formatWorkflowNoticePeriod(
  { periodStart, periodEnd }: WorkflowMetricNoticeCopyV1['latest'],
  now: number,
  earlier?: { latestPeriodEnd: number; clock: WorkflowMetricNoticeCopyV1['clock'] },
): string {
  const duration = periodStart === undefined ? 0 : periodEnd - periodStart;
  if (periodStart !== undefined) {
    if (duration === DAY_MS) {
      return `on ${new Date(periodStart).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}`;
    }
    if (duration === WEEK_MS) {
      if (periodEnd === deriveLatestCompleteMetricPeriod(now, 'week').to) return 'last week';
      return `in the week of ${new Date(periodStart).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}`;
    }
    if (earlier && duration > DAY_MS && duration % DAY_MS === 0) {
      return `on ${new Date(periodStart).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
    }
  }

  const shortPeriod = duration > 0 && duration < DAY_MS;
  if (!earlier && !shortPeriod) return '';
  const utc = shortPeriod || earlier?.clock === 'utc';
  const timeZone = utc ? 'UTC' : undefined;
  const end = new Date(periodEnd);
  const hour = end.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const calendarDay = (instant: Date) => utc ? instant.toISOString().slice(0, 10) : instant.toDateString();
  if (earlier && calendarDay(end) !== calendarDay(new Date(earlier.latestPeriodEnd))) {
    const date = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });
    return `at ${hour}${shortPeriod ? ' UTC' : ''} on ${date}`;
  }
  return `at ${hour}${utc ? ' UTC' : ''}`;
}

export function formatWorkflowMetricNotice({
  name, kind, latest, earlier = [], threshold, secondThreshold, clock, saved, now = Date.now(),
}: Readonly<Omit<WorkflowMetricNoticeCopyV1, 'earlier'> & {
  earlier?: readonly WorkflowMetricNoticeCopyV1['latest'][];
  saved?: { title?: string; body?: string };
  now?: number;
}>): { title: string; body: string } {
  const recovered = kind === 'recovery';
  const noticeName = name || 'Your alert';
  const hasThreshold = kind === 'threshold' && threshold !== undefined;
  const title = recovered
    ? saved ? (saved.title ? `Back to normal: ${saved.title}` : 'Back to normal') : formatWorkflowRecoveryNoticeTitle(name)
    : saved?.title ?? (hasThreshold
        ? formatWorkflowThresholdNoticeTitle({ name: noticeName, ...threshold })
        : name || 'Your alert was reached');
  // The App saves its usual words with a check. Words that only repeat the rule leave the period to the notice.
  const usualWords = hasThreshold && saved?.body === formatWorkflowThresholdNoticeBody({ value: latest.value, ...threshold });
  const savedBody = earlier.length === 0 && !recovered && !usualWords ? saved?.body : undefined;
  const when = savedBody === undefined ? formatWorkflowNoticePeriod(latest, now) : '';
  let body = savedBody ?? (hasThreshold
    ? formatWorkflowThresholdNoticeBody({ value: latest.value, ...threshold, when })
    : when ? `${recovered ? 'Back to ' : ''}${latest.value} ${when}.` : `It's ${latest.value}.`);
  if (secondThreshold && !recovered) body += ` It's also ${secondThreshold.side} ${secondThreshold.limit}.`;
  if (earlier.length) {
    const listed = earlier.slice(-3).map(reading =>
      `${reading.value} ${formatWorkflowNoticePeriod(reading, now, { latestPeriodEnd: latest.periodEnd, clock })}`);
    if (earlier.length > listed.length) listed.push(`${earlier.length - listed.length} more`);
    const summary = listed.length > 1 ? `${listed.slice(0, -1).join(', ')} and ${listed.at(-1)}` : listed[0];
    body += recovered ? ` It was ${summary}.` : ` Also ${summary}.`;
  }
  return { title, body };
}

/** Preview a selected range against earlier complete periods in the supplied series. */
export function backtestMetricAnomaly(
  periods: readonly CompleteMetricPeriod[],
  policy: MetricPolicy,
  previewRange: Readonly<{ from: number; to: number }>,
  includeLimit = false,
): readonly Readonly<{
  period: CompleteMetricPeriod['period']; evaluation: MetricAnomalyEvaluation;
}>[] {
  const results: Array<Readonly<{ period: CompleteMetricPeriod['period']; evaluation: MetricAnomalyEvaluation }>> = [];
  if (policy.minimumSampleCount !== undefined) {
    const qualified = periods.filter(point => hasEnoughSamples(point, policy));
    const evaluations = new Map(
      backtestMetricAnomaly(qualified, { ...policy, minimumSampleCount: undefined }, previewRange, includeLimit)
        .map(point => [point.period.to, point.evaluation]),
    );
    for (const { period } of periods) {
      if (period.from >= previewRange.from && period.to <= previewRange.to) {
        results.push({ period, evaluation: evaluations.get(period.to) ?? { kind: 'insufficient_samples' } });
      }
    }
    return results;
  }
  if (isThresholdPolicy(policy)) {
    for (const { period, value } of periods) {
      if (period.from >= previewRange.from && period.to <= previewRange.to) {
        results.push({ period, evaluation: evaluateThreshold(value, policy, includeLimit) });
      }
    }
    return results;
  }
  if (isWorkflowPercentChangePolicy(policy)) {
    const previousByKey = new Map<string, number>();
    for (const point of periods) {
      const key = comparablePeriodKey(point.period, policy);
      if (point.period.from >= previewRange.from && point.period.to <= previewRange.to) {
        results.push({ period: point.period, evaluation: evaluatePercentChange(point.value, previousByKey.get(key), policy, includeLimit) });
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
      results.push({ period, evaluation: evaluateFromSorted(sorted, value, policy, includeLimit) });
    }
    if (history.length === MAX_ANOMALY_SAMPLES) sorted.splice(sorted.indexOf(history.shift()!.value), 1);
    history.push({ from, value });
    insertSorted(sorted, value);
  }
  return results;
}
