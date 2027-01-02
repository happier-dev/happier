import { compareWorkflowDecimal, formatWorkflowDecimal, parseWorkflowMeasurementDecimal, subtractWorkflowDecimals,
  type WorkflowExactDecimal } from './workflowDecimalV1.js';
import { assessWorkflowGoalV1, type WorkflowGoalEvaluationInputV1 } from './workflowGoalEvaluationV1.js';
import type { WorkflowGoalVerdictV1 } from './workflowGoalConditionsV1.js';

export type WorkflowGoalVersionV1 = Omit<WorkflowGoalEvaluationInputV1, 'conditions'> & Readonly<{ id: string }>;
export type WorkflowGoalMeasurementRefusalV1 = 'measurement_changed' | 'measurement_unverified';
type ComparisonInput = Readonly<{
  conditions: WorkflowGoalEvaluationInputV1['conditions'];
  baseline?: WorkflowGoalVersionV1;
  candidates: readonly WorkflowGoalVersionV1[];
  priorities?: readonly string[];
  requireMet?: boolean;
  measurementRefusals?: ReadonlyMap<string, WorkflowGoalMeasurementRefusalV1>;
  /** The admitted minimum repeats and optional maximum acceptable within-version spread, in each measure's unit. */
  repeat: Readonly<{ count: number; maxSpread?: Readonly<Record<string, string>> }>;
}>;

type Comparison = 'better' | 'tie' | 'worse' | 'not_comparable';
type InvalidTrial = 'missing' | 'unstable' | 'contradictory';
type Reason = 'basis_changed' | 'guard_failed' | WorkflowGoalMeasurementRefusalV1 | 'guard_unresolved' | 'conflicting_measures' | 'candidate_unresolved'
  | `baseline_${InvalidTrial}` | `candidate_${InvalidTrial}`;
type Delta = Readonly<{
  conditionId: string;
  caseId?: string;
  baseline: string;
  candidate: string;
  delta: string;
  change: Exclude<Comparison, 'not_comparable'>;
}>;
type CandidateVerdict = Readonly<{
  id: string;
  absolute: WorkflowGoalVerdictV1;
  comparison: Comparison;
  reason?: Reason;
  measurements?: readonly Delta[];
}>;
export type WorkflowGoalComparisonV1 = Readonly<{
  baseline?: Readonly<{ id: string; absolute: WorkflowGoalVerdictV1; reason?: Reason }>;
  candidates: readonly CandidateVerdict[];
  bestCandidateIds: readonly string[];
  reviewCandidateIds: readonly string[];
  retainId?: string;
}>;

type Evaluation = ReturnType<typeof assessWorkflowGoalV1>;
type MeasuredScope = Evaluation['scopes'][number];
type Measurement = NonNullable<MeasuredScope['assessments'][number]['measurement']>;
type TrialBasis = Measurement['basis'];
type TrialMetric = Readonly<{
  conditionId: string;
  caseId?: string;
  center: WorkflowExactDecimal;
  spread: WorkflowExactDecimal;
  target: WorkflowExactDecimal;
  comparator: Extract<MeasuredScope['condition'], { kind: 'measure' }>['comparator'];
  basis: TrialBasis;
  guard: boolean;
}>;
type Trial = Readonly<{ metrics: readonly TrialMetric[]; failure?: InvalidTrial }>;

const zero = { units: 0n, scale: 0 };
const magnitude = (value: WorkflowExactDecimal) => value.units < 0n ? { ...value, units: -value.units } : value;

function canCompareBasis(left: TrialBasis, right: TrialBasis): boolean {
  return left.duration === right.duration && left.sampleDuration === right.sampleDuration
    && left.expectedSamples === right.expectedSamples && left.workload === right.workload
    && left.fixtures === right.fixtures && left.harness === right.harness;
}

/** Choose held measurements against the same basis that decides the eventual comparison. */
export function selectComparableWorkflowGoalReadingsV1(
  conditions: ComparisonInput['conditions'], baseline: WorkflowGoalVersionV1,
) {
  const reference = assessWorkflowGoalV1({ ...baseline, conditions });
  return (candidate: WorkflowGoalVersionV1): ReadonlySet<Measurement['invocation']> => {
    const { runner, environment } = reference.basis;
    const expected = { ...candidate.expected, basis: { ...candidate.expected.basis, runner, environment } };
    const accepted = new Set<Measurement['invocation']>();
    for (const { condition, caseId, assessments } of assessWorkflowGoalV1({ ...candidate, expected, conditions }).scopes) {
      if (condition.kind !== 'measure') continue;
      const referenceBasis = reference.scopes.find(scope => scope.condition === condition && scope.caseId === caseId)
        ?.assessments.find(item => item.measurement)?.measurement?.basis;
      for (const { measurement } of assessments) {
        if (measurement && (!referenceBasis || canCompareBasis(measurement.basis, referenceBasis))) {
          accepted.add(measurement.invocation);
        }
      }
    }
    return accepted;
  };
}

function median(sorted: readonly WorkflowExactDecimal[]): WorkflowExactDecimal {
  const upper = sorted[Math.floor(sorted.length / 2)]!;
  if (sorted.length % 2 !== 0) return upper;
  const lower = sorted[sorted.length / 2 - 1]!;
  const sum = subtractWorkflowDecimals(upper, { ...lower, units: -lower.units });
  return { units: sum.units * 5n, scale: sum.scale + 1 };
}

function inspectTrial(scopes: Evaluation['scopes'], repeat: ComparisonInput['repeat']): Trial {
  const metrics: TrialMetric[] = [];
  for (const { condition, caseId, target, assessments } of scopes) {
    if (condition.kind !== 'measure' || target === undefined) continue;
    const observed = new Map<string, Measurement>();
    for (const { measurement } of assessments) {
      if (!measurement) return { metrics, failure: 'missing' };
      const address = measurement.invocation;
      observed.set(JSON.stringify([address.runId, address.invocationRecordId, address.invocationAttempt]), measurement);
    }
    const measurements = [...observed.values()];
    const first = measurements[0];
    if (!first || measurements.length < repeat.count) return { metrics, failure: 'missing' };
    if (measurements.some(item => !canCompareBasis(item.basis, first.basis))
      || (assessments.some(item => item.outcome.status === 'met') && assessments.some(item => item.outcome.status === 'not_met'))) {
      return { metrics, failure: 'contradictory' };
    }
    const sorted = measurements.map(item => item.value).sort(compareWorkflowDecimal);
    const spread = subtractWorkflowDecimals(sorted.at(-1)!, sorted[0]!);
    const agreedSpread = repeat.maxSpread?.[condition.id];
    if (agreedSpread !== undefined && compareWorkflowDecimal(spread, parseWorkflowMeasurementDecimal(agreedSpread)) > 0) {
      return { metrics, failure: 'unstable' };
    }
    metrics.push({ conditionId: condition.id, caseId, center: median(sorted), spread,
      target, comparator: condition.comparator, basis: first.basis, guard: condition.mustStay });
  }
  return metrics.some(item => !item.guard) ? { metrics } : { metrics, failure: 'missing' };
}

/** A sign below zero means the left version is better. A target with equality rewards closeness. */
function directionalDelta(left: TrialMetric, right: TrialMetric): WorkflowExactDecimal {
  if (left.comparator === 'eq') return subtractWorkflowDecimals(
    magnitude(subtractWorkflowDecimals(left.center, left.target)), magnitude(subtractWorkflowDecimals(right.center, right.target)));
  return left.comparator === 'gt' || left.comparator === 'gte'
    ? subtractWorkflowDecimals(right.center, left.center) : subtractWorkflowDecimals(left.center, right.center);
}

function changeAgainst(candidate: TrialMetric, baseline: TrialMetric): Delta['change'] {
  const delta = directionalDelta(candidate, baseline);
  const absolute = magnitude(delta);
  if (compareWorkflowDecimal(delta, zero) === 0 || compareWorkflowDecimal(absolute, baseline.spread) < 0
    || compareWorkflowDecimal(absolute, candidate.spread) < 0) return 'tie';
  return delta.units < 0n ? 'better' : 'worse';
}

function compareTrial(candidate: Trial, baseline: Trial, priorities: readonly string[]): Readonly<{
  comparison: Comparison;
  reason?: Reason;
  measurements?: readonly Delta[];
}> {
  if (candidate.failure) return { comparison: 'not_comparable', reason: `candidate_${candidate.failure}` };
  const measurements: Delta[] = [];
  for (const [index, measured] of candidate.metrics.entries()) {
    const reference = baseline.metrics[index]!;
    if (!canCompareBasis(measured.basis, reference.basis)) return { comparison: 'not_comparable', reason: 'basis_changed' };
    if (measured.guard) continue;
    measurements.push({
      conditionId: measured.conditionId,
      ...(measured.caseId === undefined ? {} : { caseId: measured.caseId }),
      candidate: formatWorkflowDecimal(measured.center),
      baseline: formatWorkflowDecimal(reference.center),
      delta: formatWorkflowDecimal(subtractWorkflowDecimals(measured.center, reference.center)),
      change: changeAgainst(measured, reference),
    });
  }
  const changes = (selected: readonly Delta[]) => ({
    improved: selected.some(measurement => measurement.change === 'better'),
    regressed: selected.some(measurement => measurement.change === 'worse'),
  });
  for (const id of priorities) {
    const { improved, regressed } = changes(measurements.filter(measurement => measurement.conditionId === id));
    if (improved && regressed) return { comparison: 'not_comparable', reason: 'conflicting_measures', measurements };
    if (improved || regressed) return { comparison: improved ? 'better' : 'worse', measurements };
  }
  const { improved, regressed } = changes(measurements);
  if (improved && regressed) return { comparison: 'not_comparable', reason: 'conflicting_measures', measurements };
  return { comparison: improved ? 'better' : regressed ? 'worse' : 'tie', measurements };
}

function guardReason(conditions: ComparisonInput['conditions'], verdict: WorkflowGoalVerdictV1):
  'guard_failed' | 'guard_unresolved' | undefined {
  const guards = verdict.conditions.filter((_, index) => conditions[index]?.mustStay);
  if (guards.some(item => item.status === 'not_met')) return 'guard_failed';
  if (guards.some(item => item.status === 'not_known')) return 'guard_unresolved';
}

function dominates(left: Trial, right: Trial, priorities: readonly string[]): boolean {
  // Raw ordering forbids a dominance cycle caused by treating overlapping noise intervals as equivalence.
  for (const id of priorities) {
    const matching = left.metrics.flatMap((metric, index) => !metric.guard && metric.conditionId === id
      ? [{ metric, counterpart: right.metrics[index]! }] : []);
    if (matching.every(({ metric, counterpart }) => directionalDelta(metric, counterpart).units === 0n)) continue;
    return matching.every(({ metric, counterpart }) => directionalDelta(metric, counterpart).units <= 0n)
      && matching.some(({ metric, counterpart }) => changeAgainst(metric, counterpart) === 'better');
  }
  return left.metrics.every((metric, index) => metric.guard || directionalDelta(metric, right.metrics[index]!).units <= 0n)
    && left.metrics.some((metric, index) => !metric.guard && changeAgainst(metric, right.metrics[index]!) === 'better');
}

/** Relative comparisons reuse the absolute evaluation and keep the baseline available for a tie or no eligible gain. */
export function compareWorkflowGoalCandidatesV1({ conditions, baseline, candidates, repeat, priorities = [], requireMet = false, measurementRefusals }: ComparisonInput): WorkflowGoalComparisonV1 {
  const reference = baseline && assessWorkflowGoalV1({ ...baseline, conditions });
  const base = reference && inspectTrial(reference.scopes, repeat);
  const baselineReason = base?.failure ? `baseline_${base.failure}` as const : base ? undefined : 'baseline_missing';
  const baselineRefusal = baseline && measurementRefusals?.get(baseline.id);
  const assessed = candidates.map(candidate => {
    const evaluation = assessWorkflowGoalV1({ ...candidate, conditions });
    const trial = inspectTrial(evaluation.scopes, repeat);
    const absolute = evaluation.verdict;
    let relative: Pick<CandidateVerdict, 'comparison' | 'reason' | 'measurements'>;
    const guard = guardReason(conditions, absolute);
    if (!base || !reference || baselineReason) relative = { comparison: 'not_comparable', reason: baselineReason };
    else if (absolute.revision !== reference.verdict.revision || evaluation.basis.runner !== reference.basis.runner
      || evaluation.basis.environment !== reference.basis.environment) {
      relative = { comparison: 'not_comparable', reason: 'basis_changed' };
    } else {
      relative = compareTrial(trial, base, priorities);
      if (guard === 'guard_failed') relative = { ...relative, comparison: 'worse', reason: guard };
      // Only a version that could still win needs its open answers; worse and equal are decided by the numbers.
      else if (relative.comparison !== 'worse' && relative.comparison !== 'tie' && (guard || (absolute.status === 'not_known'
        && (relative.comparison === 'better' || relative.reason === 'conflicting_measures')))) {
        relative = { ...relative, comparison: 'not_comparable', reason: guard ?? 'candidate_unresolved' };
      }
    }
    const refusal = measurementRefusals?.get(candidate.id);
    if (refusal) relative = { ...relative, reason: refusal,
      comparison: refusal === 'measurement_changed' ? 'worse' : 'not_comparable' };
    return { trial, verdict: { id: candidate.id, absolute, ...relative } };
  });
  const eligible = requireMet ? assessed.filter(({ verdict }) => verdict.absolute.status === 'met') : assessed;
  const improved = eligible.filter(({ verdict }) => verdict.comparison === 'better');
  const best = improved.filter(candidate => !improved.some(other => other !== candidate
    && dominates(other.trial, candidate.trial, priorities)));
  const comparableChoices = eligible.filter(({ verdict }) => verdict.comparison === 'better' || verdict.reason === 'conflicting_measures');
  const review = comparableChoices.filter(candidate => !comparableChoices.some(other => other !== candidate
    && dominates(other.trial, candidate.trial, priorities)));
  const needsChoice = review.length > 1 || review.some(item => item.verdict.reason === 'conflicting_measures');
  const keepBaseline = baseline && reference && !baselineRefusal && !baselineReason && !guardReason(conditions, reference.verdict);
  const reportedBaselineReason = baselineRefusal ?? baselineReason;
  return {
    ...(baseline && reference ? { baseline: { id: baseline.id, absolute: reference.verdict,
      ...(reportedBaselineReason ? { reason: reportedBaselineReason } : {}) } } : {}),
    candidates: assessed.map(item => item.verdict),
    bestCandidateIds: best.map(item => item.verdict.id),
    reviewCandidateIds: needsChoice ? review.map(item => item.verdict.id) : [],
    ...(keepBaseline ? { retainId: baseline.id } : {}),
  };
}
