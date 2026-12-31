import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { projectReviewResultEvidenceV1, reviewRoundEvidenceKeyV1, type ReviewRoundEvidenceFactsV1 } from '../reviews/reviewListV1.js';
import type { ReviewVerdictKindV1 } from '../reviews/reviewHumanV1.js';
import type { ReviewRoundBindingV1 } from '../reviews/reviewRoundBindingV1.js';
import type { WorkflowAddressedReadingV1 } from './workflowReadingV1.js';
import { atWorkflowDecimalPrecision, compareWorkflowDecimal, parseWorkflowMeasurementDecimal,
  type WorkflowExactDecimal } from './workflowDecimalV1.js';
import { readCompleteWorkflowMetricWindowV1, type CompleteMetricPeriod } from './workflowMetricAnomalyV1.js';
import { readWorkflowGoalReviewSourceV1, type WorkflowGoalCriterionV1, type WorkflowGoalConditionVerdictV1, type WorkflowGoalEvidenceReasonV1,
  type WorkflowGoalEvidenceReferenceV1, type WorkflowGoalSourceFailureV1, type WorkflowGoalVerdictV1 } from './workflowGoalConditionsV1.js';

export * from './workflowGoalConditionsV1.js';

type ReadingSource = WorkflowAddressedReadingV1['source'];
type Source = Exclude<ReadingSource, { kind: 'catalog' }>;
type InvocationAddress = Source['invocation'];
type Period = CompleteMetricPeriod['period'];
type ExecutionBasis = Omit<Source, 'invocation'> & Readonly<{ workload?: string; fixtures?: string; harness?: string }>;
type Basis = ExecutionBasis & Readonly<{ revision: string }>;
type Person = Omit<Extract<WorkflowGoalEvidenceReferenceV1, { kind: 'person' }>, 'kind'>;

type CriterionAddress = Readonly<{ conditionId: string; caseId?: string }>;
type Selection = CriterionAddress & Readonly<{
  invocation?: InvocationAddress;
  period?: Period;
  readingBasis?: ExecutionBasis;
  readingCatalogAction?: PluginContributionIdentityV1;
  person?: Person;
  opinion?: InvocationAddress;
  review?: ReviewRoundBindingV1;
  reviewerId?: string;
}>;

/** A fresh read by the requester's Reviews reader. A refusal carries only the supplied address and the reader's reason. */
export type WorkflowGoalReviewRoundReadV1 =
  | Readonly<{ address: ReviewRoundBindingV1; admitted: false; reason: string }>
  | (Pick<Parameters<typeof projectReviewResultEvidenceV1>[0], 'address' | 'record' | 'subject' | 'observedPullRequest'>
    & Readonly<{ admitted: true; facts?: ReviewRoundEvidenceFactsV1 | undefined }>);

export type WorkflowGoalEvidenceV1 = CriterionAddress & Readonly<{ revision: string }> & (
  | Readonly<{ reading: WorkflowAddressedReadingV1 }>
  | Readonly<{ observation: { source: Source; passed: boolean } }>
  | Readonly<{ opinion: { source: Source; verdict: 'agree' | 'disagree' } }>
  | Readonly<{ independentCheck: { invocation: InvocationAddress; revision: string;
      status: WorkflowGoalConditionVerdictV1['status']; detail: string } }>
  | Readonly<{ review: { round: ReviewRoundBindingV1; reviewedHead: string; reviewerId: string; verdict: ReviewVerdictKindV1 } }>
  | Readonly<{ reviewRound: WorkflowGoalReviewRoundReadV1 }>
  | Readonly<{ person: Person & Readonly<{ answer: 'yes' | 'no' }> }>
  | Readonly<{ sourceFailure: WorkflowGoalSourceFailureV1 }>
  | Readonly<{ disposition: 'skipped' | 'cancelled' }>
);

export type WorkflowGoalEvaluationInputV1 = Readonly<{
  conditions: readonly WorkflowGoalCriterionV1[];
  expected: Readonly<{ revision: string; basis: Basis; selections: readonly Selection[] }>;
  evidence: readonly WorkflowGoalEvidenceV1[];
}>;

type Outcome = Omit<WorkflowGoalConditionVerdictV1, 'conditionId' | 'coverage' | 'cases'>;
type Measure = Extract<WorkflowGoalCriterionV1, { kind: 'measure' }>;
type ReadingBasis = Pick<Partial<Basis>, 'workload' | 'fixtures' | 'harness'> &
  Readonly<{ duration: number; sampleDuration?: number; expectedSamples?: number }>;
type Measurement = Readonly<{ value: WorkflowExactDecimal; basis: ReadingBasis; invocation: InvocationAddress }>;
type Assessment = Readonly<{ outcome: Outcome; measurement?: Measurement }>;

const unknown = (reason: WorkflowGoalEvidenceReasonV1): Outcome => ({ status: 'not_known', reason });
const invocation = (source: Pick<ReadingSource, 'invocation'>): WorkflowGoalEvidenceReferenceV1 => ({ kind: 'invocation', invocation: source.invocation });
const sameInvocation = (left: InvocationAddress, right: InvocationAddress) =>
  left.runId === right.runId && left.invocationRecordId === right.invocationRecordId && left.invocationAttempt === right.invocationAttempt;

function sourceMatches(source: Source, expected: ExecutionBasis): boolean {
  return source.revision === expected.revision && source.environment === expected.environment && source.runner === expected.runner;
}

function conditionKey({ conditionId, caseId }: CriterionAddress): string {
  return JSON.stringify([conditionId, caseId ?? null]);
}

function indexByCriterion<T extends CriterionAddress>(items: readonly T[]): ReadonlyMap<string, T[]> {
  const index = new Map<string, T[]>();
  for (const item of items) {
    const key = conditionKey(item);
    const group = index.get(key);
    if (group) group.push(item);
    else index.set(key, [item]);
  }
  return index;
}

function outcomeFromComparison(comparator: Measure['comparator'], difference: number): Outcome {
  const met = { lt: difference < 0, lte: difference <= 0, eq: difference === 0,
    gte: difference >= 0, gt: difference > 0 }[comparator];
  return met ? { status: 'met' } : { status: 'not_met', reason: 'target_missed' };
}

function evaluateReading(
  condition: Measure,
  addressed: WorkflowAddressedReadingV1,
  selection: Selection,
  goalBasis: Basis,
  target: WorkflowExactDecimal | undefined,
): Assessment {
  const { reading, source } = addressed;
  const evidence = [invocation(source)];
  const unavailable = (reason: WorkflowGoalEvidenceReasonV1): Assessment => ({ outcome: { ...unknown(reason), evidence } });
  const catalogAction = selection.readingCatalogAction;
  const basis = selection.readingBasis ?? goalBasis;
  const catalog = 'kind' in source;
  if (catalog) {
    if (!catalogAction || buildQualifiedPluginContributionKey(source.action) !== buildQualifiedPluginContributionKey(catalogAction)) {
      return unavailable('source_changed');
    }
  } else {
    if (catalogAction) return unavailable('source_changed');
    if (!sourceMatches(source, basis)) return unavailable('basis_changed');
  }
  const period = selection.period;
  if (reading.kind === 'unavailable') return unavailable(reading.reason);
  if (!period || !target) return unavailable('selection_missing');
  if (reading.unit !== condition.unit) return unavailable('unit_changed');
  if (condition.measure !== undefined && reading.measure !== condition.measure) return unavailable('measure_changed');
  if (condition.subject !== undefined && reading.subject !== condition.subject) return unavailable('subject_changed');
  if (reading.period.from !== period.from || reading.period.to !== period.to) return unavailable('range_out_of_bounds');
  if (!catalog && ((basis.workload !== undefined && reading.workload !== basis.workload)
    || (basis.fixtures !== undefined && reading.fixtures !== basis.fixtures)
    || (basis.harness !== undefined && reading.harness !== basis.harness))) return unavailable('basis_changed');
  if (reading.samples && reading.samples.observed < reading.samples.expected) return unavailable('reading_partial');

  let value: number;
  let sampleDuration: number | undefined;
  if (reading.kind === 'series') {
    const observed = readCompleteWorkflowMetricWindowV1(reading.series, period);
    if (observed.kind !== 'complete') return unavailable(observed.kind === 'truncated' ? 'reading_truncated' : 'reading_partial');
    value = observed.latest.value;
    sampleDuration = observed.latest.period.to - observed.latest.period.from;
  } else {
    if (reading.coverage === 'partial') return unavailable('reading_partial');
    value = reading.value;
  }
  const exact = atWorkflowDecimalPrecision(parseWorkflowMeasurementDecimal(String(value)), condition.precision);
  return {
    outcome: { ...outcomeFromComparison(condition.comparator, compareWorkflowDecimal(exact, target)), value, evidence },
    measurement: { value: exact, invocation: source.invocation, basis: {
      duration: period.to - period.from, sampleDuration, expectedSamples: reading.samples?.expected,
      workload: reading.workload, fixtures: reading.fixtures, harness: reading.harness,
    } },
  };
}

function evaluateSelectedProof(
  proof: 'independent' | 'person',
  selection: Selection,
  evidence: readonly WorkflowGoalEvidenceV1[],
  basis: Basis,
): Outcome {
  const person = selection.person;
  if (proof === 'person' && person) {
    const answer = evidence.find(item => 'person' in item && item.person.accountId === person.accountId
      && item.person.answeredAt === person.answeredAt);
    if (!answer || !('person' in answer)) {
      return unknown(evidence.some(item => 'person' in item) ? 'proof_changed' : 'proof_missing');
    }
    const reference: WorkflowGoalEvidenceReferenceV1[] = [{ kind: 'person', accountId: person.accountId, answeredAt: person.answeredAt }];
    return answer.person.answer === 'yes' ? { status: 'met', evidence: reference }
      : { status: 'not_met', reason: 'person_answered_no', evidence: reference };
  }
  if (proof === 'independent' && selection.opinion
    && (!selection.invocation || !sameInvocation(selection.invocation, selection.opinion))) {
    const selectedOpinion = selection.opinion;
    const verified = evidence.filter(item => 'independentCheck' in item)
      .find(item => sameInvocation(item.independentCheck.invocation, selectedOpinion))?.independentCheck;
    if (verified) {
      if (verified.revision !== basis.revision) return unknown('basis_changed');
      const reference = [{ kind: 'invocation', invocation: verified.invocation }] satisfies WorkflowGoalEvidenceReferenceV1[];
      const outcome = verified.status === 'met' ? { status: 'met' } as const
        : verified.status === 'not_met' ? { status: 'not_met', reason: 'opinion_disagreed' } as const
          : unknown('proof_missing');
      return { ...outcome, detail: verified.detail, evidence: reference };
    }
    const opinion = evidence.filter(item => 'opinion' in item)
      .find(item => sameInvocation(item.opinion.source.invocation, selectedOpinion));
    if (opinion) {
      if (!sourceMatches(opinion.opinion.source, basis)) return unknown('basis_changed');
      const reference = [invocation(opinion.opinion.source)];
      return opinion.opinion.verdict === 'agree' ? { status: 'met', evidence: reference }
        : { status: 'not_met', reason: 'opinion_disagreed', evidence: reference };
    }
  }

  const selectedRound = selection.review;
  if (selectedRound && selection.reviewerId) {
    const matchesRound = (round: ReviewRoundBindingV1) =>
      round.reviewId === selectedRound.reviewId && round.roundOrdinal === selectedRound.roundOrdinal;
    const review = evidence.find(item => 'review' in item && matchesRound(item.review.round)
      && item.review.reviewerId === selection.reviewerId);
    if (review && 'review' in review) {
      if (review.review.reviewedHead !== basis.revision) return unknown('basis_changed');
      const reference = [{ kind: 'review', round: selectedRound }] satisfies WorkflowGoalEvidenceReferenceV1[];
      if (review.review.verdict === 'approve') return { status: 'met', evidence: reference };
      if (review.review.verdict === 'request_changes') return { status: 'not_met', reason: 'review_requested_changes', evidence: reference };
      return { ...unknown('proof_missing'), evidence: reference };
    }
  }
  return unknown(evidence.some(item => 'review' in item || 'opinion' in item || 'independentCheck' in item) ? 'proof_changed' : 'proof_missing');
}

function evaluateReviewRound(round: ReviewRoundBindingV1, evidence: readonly WorkflowGoalEvidenceV1[]): Outcome {
  const key = reviewRoundEvidenceKeyV1(round);
  const read = evidence.find(item => 'reviewRound' in item && reviewRoundEvidenceKeyV1(item.reviewRound.address) === key);
  if (!read || !('reviewRound' in read)) return unknown('proof_missing');
  if (!read.reviewRound.admitted) return { ...unknown('no_access'), detail: read.reviewRound.reason };

  const result = projectReviewResultEvidenceV1({ ...read.reviewRound, requireCurrentSubject: true });
  if (result.kind === 'changed') return unknown('source_changed');
  if (result.kind === 'unknown' || result.kind === 'reported') return unknown('proof_missing');

  const { facts } = read.reviewRound;
  const reference = [{ kind: 'review', round }] satisfies WorkflowGoalEvidenceReferenceV1[];
  if (facts?.roundOrdinal !== round.roundOrdinal) return unknown('proof_missing');
  if (facts.changesRequested) return { status: 'not_met', reason: 'review_requested_changes', evidence: reference };
  if (facts.hasOpenFinding === true) return { status: 'not_met', reason: 'check_failed', evidence: reference };
  return facts.requiredRepliesSettled && facts.hasOpenFinding === false
    ? { status: 'met', evidence: reference }
    : { ...unknown('proof_missing'), evidence: reference };
}

type ReviewedGoal = Readonly<{ revision: string; conditions: readonly WorkflowGoalCriterionV1[] }>;
type ReadReviewRound = (round: ReviewRoundBindingV1) => Promise<WorkflowGoalReviewRoundReadV1>;

/** Reads every named Review round once, through the reader the host bound to the requester. */
export async function readWorkflowGoalReviewEvidenceV1(
  { revision, conditions }: ReviewedGoal, readRound: ReadReviewRound,
): Promise<Extract<WorkflowGoalEvidenceV1, { reviewRound: unknown }>[]> {
  const reads = new Map<string, Promise<WorkflowGoalReviewRoundReadV1>>();
  return Promise.all(conditions.flatMap(condition => {
    const round = readWorkflowGoalReviewSourceV1(condition)?.round;
    if (!round) return [];
    const key = reviewRoundEvidenceKeyV1(round);
    const read = reads.get(key) ?? readRound(round);
    reads.set(key, read);
    return [read.then(reviewRound => ({ conditionId: condition.id, revision, reviewRound }))];
  }));
}

/** What the addressed Reviews say about their conditions now. */
export async function readWorkflowGoalReviewVerdictsV1(
  goal: ReviewedGoal, readRound: ReadReviewRound,
): Promise<WorkflowGoalConditionVerdictV1[]> {
  const evidence = await readWorkflowGoalReviewEvidenceV1(goal, readRound);
  return evidence.map(item => ({ conditionId: item.conditionId, ...evaluateReviewRound(item.reviewRound.address, [item]) }));
}

function evaluateSelection(
  condition: WorkflowGoalCriterionV1,
  selection: Selection,
  evidence: readonly WorkflowGoalEvidenceV1[],
  basis: Basis,
  target: WorkflowExactDecimal | undefined,
): Assessment {
  const address = selection.invocation;
  let assessment: Assessment;
  if (condition.kind === 'measure') {
    if (!address) return { outcome: unknown('selection_missing') };
    const failure = evidence.find(item => 'sourceFailure' in item && sameInvocation(item.sourceFailure.invocation, address));
    if (failure && 'sourceFailure' in failure) return { outcome: { ...unknown('source_failed'), sourceFailure: failure.sourceFailure } };
    const readings = evidence.filter(item => 'reading' in item);
    const accepted = readings.find(item => sameInvocation(item.reading.source.invocation, address));
    assessment = accepted ? evaluateReading(condition, accepted.reading, selection, basis, target)
      : { outcome: unknown(readings.length ? 'source_changed' : 'reading_missing') };
  } else if (condition.proof === 'self') {
    if (!address) return { outcome: unknown('selection_missing') };
    const checks = evidence.filter(item => 'observation' in item);
    const accepted = checks.find(item => sameInvocation(item.observation.source.invocation, address));
    if (!accepted) return { outcome: unknown(checks.length ? 'source_changed' : 'check_missing') };
    const { source, passed } = accepted.observation;
    if (!sourceMatches(source, basis)) return { outcome: unknown('basis_changed') };
    return { outcome: passed ? { status: 'met', evidence: [invocation(source)] }
      : { status: 'not_met', reason: 'check_failed', evidence: [invocation(source)] } };
  } else {
    return { outcome: evaluateSelectedProof(condition.proof, selection, evidence, basis) };
  }

  if (condition.proof === 'self' || assessment.outcome.status !== 'met') return assessment;
  const proof = evaluateSelectedProof(condition.proof, selection, evidence, basis);
  return { ...assessment, outcome: { ...assessment.outcome, ...proof,
    evidence: [...assessment.outcome.evidence ?? [], ...proof.evidence ?? []] } };
}

function aggregateOutcomes(outcomes: readonly Outcome[]): Outcome {
  if (outcomes.length === 1) return outcomes[0]!;
  const decisive = outcomes.find(item => item.status === 'not_met') ?? outcomes.find(item => item.status === 'not_known');
  const evidence = outcomes.flatMap(item => item.evidence ?? []);
  return {
    status: decisive?.status ?? 'met',
    ...(decisive?.reason === undefined ? {} : { reason: decisive.reason }),
    ...(decisive?.detail === undefined ? {} : { detail: decisive.detail }),
    ...(decisive?.value === undefined ? {} : { value: decisive.value }),
    ...(decisive?.sourceFailure === undefined ? {} : { sourceFailure: decisive.sourceFailure }),
    ...(evidence.length ? { evidence } : {}),
  };
}

function evaluateScope(
  condition: WorkflowGoalCriterionV1,
  selections: readonly Selection[],
  historical: readonly WorkflowGoalEvidenceV1[],
  expected: WorkflowGoalEvaluationInputV1['expected'],
  target: WorkflowExactDecimal | undefined,
): Assessment[] {
  const current = historical.filter(item => item.revision === expected.revision);
  if (current.length === 0 && historical.length > 0) return [{ outcome: unknown('revision_changed') }];
  const review = readWorkflowGoalReviewSourceV1(condition);
  if (review) return [{ outcome: evaluateReviewRound(review.round, current) }];
  const skipped = current.find(item => 'disposition' in item);
  if (skipped && 'disposition' in skipped) return [{ outcome: unknown(skipped.disposition) }];
  if (selections.length === 0) return [{ outcome: unknown('selection_missing') }];
  return selections.map(selection => evaluateSelection(condition, selection, current, expected.basis, target));
}

export function assessWorkflowGoalV1({ conditions, expected, evidence }: WorkflowGoalEvaluationInputV1) {
  const selections = indexByCriterion(expected.selections);
  const allEvidence = indexByCriterion(evidence);
  const scopes = conditions.flatMap(condition => {
    const target = condition.kind === 'measure'
      ? atWorkflowDecimalPrecision(parseWorkflowMeasurementDecimal(condition.target), condition.precision) : undefined;
    const conditionSelections = selections.get(conditionKey({ conditionId: condition.id }));
    const personAnswersCondition = condition.kind === 'qualitative' && condition.proof === 'person'
      && conditionSelections?.some(selection => selection.person !== undefined);
    const cases = readWorkflowGoalReviewSourceV1(condition) || personAnswersCondition ? [undefined] : condition.caseIds ?? [undefined];
    return cases.map(caseId => {
      const key = conditionKey({ conditionId: condition.id, caseId });
      return { condition, caseId, target, assessments: evaluateScope(condition,
        selections.get(key) ?? [], allEvidence.get(key) ?? [], expected, target) };
    });
  });
  const byCondition = new Map<WorkflowGoalCriterionV1, typeof scopes>();
  for (const scope of scopes) {
    const group = byCondition.get(scope.condition);
    if (group) group.push(scope);
    else byCondition.set(scope.condition, [scope]);
  }
  const verdicts = conditions.map((condition): WorkflowGoalConditionVerdictV1 => {
    const group = byCondition.get(condition) ?? [];
    const summarized = group.map(scope => ({ caseId: scope.caseId, ...aggregateOutcomes(scope.assessments.map(item => item.outcome)) }));
    const outcomes = aggregateOutcomes(summarized);
    return {
      conditionId: condition.id,
      status: outcomes.status,
      ...(outcomes.reason === undefined ? {} : { reason: outcomes.reason }),
      ...(outcomes.detail === undefined ? {} : { detail: outcomes.detail }),
      ...(outcomes.value === undefined ? {} : { value: outcomes.value }),
      ...(outcomes.sourceFailure === undefined ? {} : { sourceFailure: outcomes.sourceFailure }),
      ...(outcomes.evidence === undefined ? {} : { evidence: outcomes.evidence }),
      ...(summarized[0]?.caseId !== undefined ? {
        cases: summarized.map(item => ({ ...item, caseId: item.caseId! })),
        coverage: { passed: summarized.filter(item => item.status === 'met').length,
          checked: summarized.filter(item => item.status !== 'not_known').length, total: summarized.length },
      } : {}),
    };
  });
  const verdict: WorkflowGoalVerdictV1 = { revision: expected.revision, status: verdicts.length ? aggregateOutcomes(verdicts).status : 'not_known', conditions: verdicts };
  return { verdict, scopes, basis: expected.basis };
}

/** Receives opened evidence and admission selections from their existing owners. */
export function evaluateWorkflowGoalV1(input: WorkflowGoalEvaluationInputV1): WorkflowGoalVerdictV1 {
  return assessWorkflowGoalV1(input).verdict;
}
