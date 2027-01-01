import { ProjectScriptRunInputV1Schema } from '../actions/projectScriptRunInputV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewRoundAddressV1.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowMeasurementDecimalV1Schema } from './workflowDecimalV1.js';
import { WorkflowMetricPeriodV1Schema } from './workflowMetricSeriesV1.js';
import { WorkflowAcceptedInvocationAddressV1Schema } from './workflowIdsV1.js';
import { WorkflowRangedReadingBindingV1Schema, WorkflowReadingUnavailableReasonV1Schema } from './workflowReadingV1.js';
import { WorkflowReadingReportDeclarationV1Schema } from './workflowReportDeclarationV1.js';
import { WorkflowMachineCommandInputV1Schema } from './workflowMachineCommandInputV1.js';

const catalogReadingSource = lazyZodSchema(() => z.strictObject({
  kind: z.literal('reading'),
  binding: WorkflowRangedReadingBindingV1Schema,
  // An omitted range selects the latest complete period at each check.
  range: z.optional(WorkflowMetricPeriodV1Schema),
}));
const commandSource = lazyZodSchema(() => z.strictObject({
  kind: z.literal('command'),
  input: z.omit(WorkflowMachineCommandInputV1Schema, { report: true }),
  report: WorkflowReadingReportDeclarationV1Schema,
}));
const projectScriptSource = lazyZodSchema(() => z.strictObject({
  kind: z.literal('project_script'),
  input: ProjectScriptRunInputV1Schema,
  report: WorkflowReadingReportDeclarationV1Schema,
}).check(z.refine(source => source.input.selection.kind === 'named', {
  path: ['input', 'selection'], message: 'A Goal source needs a named Project Script',
})));

export const WorkflowGoalMeasurementSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  catalogReadingSource, commandSource, projectScriptSource,
]));
export type WorkflowGoalMeasurementSourceV1 = z.infer<typeof WorkflowGoalMeasurementSourceV1Schema>;

const name = z.string().check(z.minLength(1));
export const WorkflowGoalConditionIdV1Schema = name;
const uniqueNames = z.array(name).check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length));
const commonCondition = {
  id: WorkflowGoalConditionIdV1Schema,
  name,
  mustStay: z.boolean(),
  proof: z.enum(['self', 'independent', 'person']),
  caseIds: z.optional(uniqueNames),
};
const qualitativeCondition = z.strictObject({ kind: z.literal('qualitative'), ...commonCondition, words: name });
const reviewCondition = lazyZodSchema(() => z.extend(qualitativeCondition, {
  proof: z.literal('independent'),
  source: z.strictObject({ kind: z.literal('review'), round: ReviewRoundBindingV1Schema }),
}));
const measurementCriterion = z.strictObject({
  kind: z.literal('measure'),
  ...commonCondition,
  measure: z.optional(name),
  subject: z.optional(name),
  unit: name,
  comparator: z.enum(['lt', 'lte', 'eq', 'gte', 'gt']),
  target: WorkflowMeasurementDecimalV1Schema,
  precision: z.number().check(z.int(), z.nonnegative()),
});

export const WorkflowGoalCriterionV1Schema = lazyZodSchema(() =>
  z.union([reviewCondition, qualitativeCondition, measurementCriterion]));
export type WorkflowGoalCriterionV1 = z.infer<typeof WorkflowGoalCriterionV1Schema>;

export function readWorkflowGoalReviewSourceV1(condition: WorkflowGoalCriterionV1) {
  return condition.kind === 'qualitative' && 'source' in condition ? condition.source : undefined;
}

const namedMeasurementCriterion = z.extend(measurementCriterion, { measure: name, subject: name });

/** An Experiment chooses its own measurement command and needs both report labels in advance. */
export const WorkflowGoalConditionWithoutSourceV1Schema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [qualitativeCondition, namedMeasurementCriterion]));

/** A named Script or Command can supply labels on its first report. */
export const WorkflowGoalConditionV1Schema = lazyZodSchema(() => z.union([
  // Before the plain words: a stored read passes over keys it doesn't know, and would lose the Review.
  reviewCondition,
  z.extend(namedMeasurementCriterion, { source: z.optional(catalogReadingSource) }),
  z.extend(measurementCriterion, {
    source: z.discriminatedUnion('kind', [commandSource, projectScriptSource]),
  }),
  qualitativeCondition,
]));
export type WorkflowGoalConditionV1 = z.infer<typeof WorkflowGoalConditionV1Schema>;

/** A check sees the criterion without the native operands used to collect its evidence. */
export function projectWorkflowGoalCriterionV1(condition: WorkflowGoalConditionV1) {
  if (condition.kind === 'qualitative') return condition;
  const { source: _source, ...criterion } = condition;
  return criterion;
}

export const WorkflowGoalPersonAnswerV1Schema = z.enum(['yes', 'no']);
export const WorkflowGoalPersonIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: name,
  answeredAt: z.number().check(z.int(), z.nonnegative()),
}));
export const WorkflowGoalSourceFailureV1Schema = lazyZodSchema(() => z.strictObject({
  invocation: WorkflowAcceptedInvocationAddressV1Schema,
  code: name,
}));
export type WorkflowGoalSourceFailureV1 = z.infer<typeof WorkflowGoalSourceFailureV1Schema>;

export const WorkflowGoalEvidenceReferenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('invocation'), invocation: WorkflowAcceptedInvocationAddressV1Schema }),
  z.strictObject({ kind: z.literal('review'), round: ReviewRoundBindingV1Schema }),
  z.strictObject({ kind: z.literal('person'), ...WorkflowGoalPersonIdentityV1Schema.shape }),
]));
export type WorkflowGoalEvidenceReferenceV1 = z.infer<typeof WorkflowGoalEvidenceReferenceV1Schema>;

const count = z.number().check(z.int(), z.nonnegative());
export const WorkflowGoalConditionStatusV1Schema = z.enum(['met', 'not_met', 'not_known']);

export const WorkflowGoalCheckConditionAnswerV1Schema = lazyZodSchema(() => z.strictObject({
  conditionId: WorkflowGoalConditionIdV1Schema,
  caseId: z.optional(name),
  verdict: WorkflowGoalConditionStatusV1Schema,
  reason: z.string().check(z.trim(), z.minLength(1)),
}));
const reason = lazyZodSchema(() => z.union([WorkflowReadingUnavailableReasonV1Schema, z.enum([
  'reading_missing', 'reading_partial', 'reading_truncated', 'selection_missing', 'revision_changed',
  'source_changed', 'basis_changed', 'check_missing', 'proof_missing', 'proof_changed', 'skipped', 'cancelled',
  'no_access', 'target_missed', 'check_failed', 'opinion_disagreed', 'review_requested_changes', 'person_answered_no', 'source_failed',
])]));

const outcome = {
  status: WorkflowGoalConditionStatusV1Schema,
  reason: z.optional(reason),
  detail: z.optional(z.string()),
  value: z.optional(z.number()),
  evidence: z.optional(z.array(WorkflowGoalEvidenceReferenceV1Schema)),
  sourceFailure: z.optional(WorkflowGoalSourceFailureV1Schema),
};

const conditionVerdict = lazyZodSchema(() => z.strictObject({
  conditionId: name,
  ...outcome,
  coverage: z.optional(z.strictObject({ passed: count, checked: count, total: count })),
  cases: z.optional(z.array(z.strictObject({ caseId: name, ...outcome }))),
}));
export const WorkflowGoalVerdictV1Schema = lazyZodSchema(() => z.strictObject({
  revision: name,
  status: WorkflowGoalConditionStatusV1Schema,
  conditions: z.array(conditionVerdict),
}));
export type WorkflowGoalVerdictV1 = z.infer<typeof WorkflowGoalVerdictV1Schema>;
export type WorkflowGoalConditionVerdictV1 = WorkflowGoalVerdictV1['conditions'][number];
export type WorkflowGoalEvidenceReasonV1 = NonNullable<WorkflowGoalConditionVerdictV1['reason']>;
