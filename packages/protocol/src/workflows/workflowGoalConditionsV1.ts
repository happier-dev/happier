import { lazyZodSchema } from '../lazyZodSchema.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewRoundBindingV1.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowMeasurementDecimalV1Schema } from './workflowDecimalV1.js';
import { WorkflowAcceptedInvocationAddressV1Schema } from './workflowIdsV1.js';
import { WorkflowReadingUnavailableReasonV1Schema } from './workflowReadingV1.js';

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

/** A saved Goal and a Workflow draft admit the same criteria, including the fixed case identities. */
export const WorkflowGoalConditionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('qualitative'), ...commonCondition, words: name }),
  z.strictObject({
    kind: z.literal('measure'),
    ...commonCondition,
    measure: name,
    subject: name,
    unit: name,
    comparator: z.enum(['lt', 'lte', 'eq', 'gte', 'gt']),
    target: WorkflowMeasurementDecimalV1Schema,
    precision: z.number().check(z.int(), z.nonnegative()),
  }),
]));
export type WorkflowGoalConditionV1 = z.infer<typeof WorkflowGoalConditionV1Schema>;

export const WorkflowGoalEvidenceReferenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('invocation'), invocation: WorkflowAcceptedInvocationAddressV1Schema }),
  z.strictObject({ kind: z.literal('review'), round: ReviewRoundBindingV1Schema }),
]));
export type WorkflowGoalEvidenceReferenceV1 = z.infer<typeof WorkflowGoalEvidenceReferenceV1Schema>;

const count = z.number().check(z.int(), z.nonnegative());
export const WorkflowGoalConditionStatusV1Schema = z.enum(['met', 'not_met', 'not_known']);

export const WorkflowGoalCheckConditionAnswerV1Schema = lazyZodSchema(() => z.strictObject({
  conditionId: WorkflowGoalConditionIdV1Schema,
  verdict: WorkflowGoalConditionStatusV1Schema,
  reason: z.string().check(z.trim(), z.minLength(1)),
}));
const reason = lazyZodSchema(() => z.union([WorkflowReadingUnavailableReasonV1Schema, z.enum([
  'reading_missing', 'reading_partial', 'reading_truncated', 'selection_missing', 'revision_changed',
  'source_changed', 'basis_changed', 'check_missing', 'proof_missing', 'proof_changed', 'skipped', 'cancelled',
  'target_missed', 'check_failed', 'opinion_disagreed', 'review_requested_changes',
])]));

const outcome = {
  status: WorkflowGoalConditionStatusV1Schema,
  reason: z.optional(reason),
  detail: z.optional(z.string()),
  value: z.optional(z.number()),
  evidence: z.optional(z.array(WorkflowGoalEvidenceReferenceV1Schema)),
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
