import { SessionGoalControlFailureV1Schema } from './sessionGoalControlFailureV1.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { WorkflowGoalVerdictV1Schema, WorkflowGoalPersonIdentityV1Schema, WorkflowGoalPersonAnswerV1Schema, WorkflowGoalCheckConditionAnswerV1Schema, WorkflowGoalConditionStatusV1Schema, WorkflowGoalConditionIdV1Schema, WorkflowGoalConditionV1Schema } from '../../../workflows/workflowGoalConditionsV1.js';
import { WorkflowAcceptedInvocationAddressV1Schema } from '../../../workflows/workflowIdsV1.js';
import { WorkflowMetricPeriodV1Schema } from '../../../workflows/workflowMetricSeriesV1.js';
import { WorkflowReadingMetadataV1Schema } from '../../../workflows/workflowReadingV1.js';

export const SessionWorkStateStatusV1Schema = lazyZodSchema(() => z.enum([
  'pending',
  'active',
  'paused',
  'blocked',
  'complete',
  'cancelled',
  'unknown',
]));
export type SessionWorkStateStatusV1 = z.infer<typeof SessionWorkStateStatusV1Schema>;

export const SessionWorkStateStatusReasonV1Schema = lazyZodSchema(() => z.enum([
  'blocked',
  'usageLimited',
  'budgetLimited',
  'interrupted',
]));
export type SessionWorkStateStatusReasonV1 = z.infer<typeof SessionWorkStateStatusReasonV1Schema>;

export const SessionWorkStateItemKindV1Schema = lazyZodSchema(() => z.enum(['goal', 'task', 'todo']));
export type SessionWorkStateItemKindV1 = z.infer<typeof SessionWorkStateItemKindV1Schema>;

export const SessionWorkStateItemOriginV1Schema = lazyZodSchema(() => z.enum(['vendor', 'happier', 'derived']));
export type SessionWorkStateItemOriginV1 = z.infer<typeof SessionWorkStateItemOriginV1Schema>;

// Provider-derived goal capabilities. The owning provider computes these from its own signals
// (Codex from app-server goal mode; Claude from observed `goal_status` + native `/goal` support) so
// generic UI gating stays capability-driven instead of branching on provider id. All members
// optional + passthrough so the projection is additive and forward-compatible.
export const SessionWorkStateGoalCapabilitiesV1Schema = lazyZodSchema(() => z.looseObject({
    canEdit: z.optional(z.boolean()),
    canStop: z.optional(z.boolean()),
    canClear: z.optional(z.boolean()),
  }));
export type SessionWorkStateGoalCapabilitiesV1 = z.infer<typeof SessionWorkStateGoalCapabilitiesV1Schema>;

// The one field owner for work state. The private owner metadata envelope derives its strict
// stored form from these shapes and only adds closure (no unknown keys), the private
// `providerData` field and its storage item cap.
export const SessionWorkStateIdentifierV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const SessionWorkStateTimestampV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

export const SessionGoalConditionsV1Schema = lazyZodSchema(() => z.array(WorkflowGoalConditionV1Schema)
  .check(z.refine(conditions => new Set(conditions.map(condition => condition.id)).size === conditions.length,
    { message: 'A Goal cannot use the same condition id twice' })));

const conditionAddress = () => ({
  conditionId: WorkflowGoalConditionIdV1Schema,
  revision: SessionWorkStateIdentifierV1Schema,
});
export const SessionGoalConditionAnswerInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...conditionAddress(),
  answer: WorkflowGoalPersonAnswerV1Schema,
}));
export const SessionGoalAdmittedPersonAnswerV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionGoalConditionAnswerInputV1Schema.shape,
  ...WorkflowGoalPersonIdentityV1Schema.shape,
}));
export type SessionGoalAdmittedPersonAnswerV1 = z.infer<typeof SessionGoalAdmittedPersonAnswerV1Schema>;

const checkFields = lazyZodSchema(() => z.strictObject({
  ...conditionAddress(),
  invocation: WorkflowAcceptedInvocationAddressV1Schema,
  verdict: WorkflowGoalConditionStatusV1Schema,
  reason: z.optional(WorkflowGoalCheckConditionAnswerV1Schema.shape.reason),
  value: z.optional(z.strictObject({
    value: z.number(),
    unit: WorkflowReadingMetadataV1Schema.shape.unit,
    period: WorkflowMetricPeriodV1Schema,
  })),
}));
const conditionSnapshot = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.pick(WorkflowGoalConditionV1Schema.def.options[0], { kind: true, name: true, words: true, caseIds: true }),
  z.pick(WorkflowGoalConditionV1Schema.def.options[1], { kind: true, name: true, unit: true, comparator: true, target: true, caseIds: true }),
]));
const checkReceipt = lazyZodSchema(() => z.strictObject({
  ...checkFields.shape,
  evidenceReason: WorkflowGoalVerdictV1Schema.shape.conditions.def.element.shape.reason,
  coverage: WorkflowGoalVerdictV1Schema.shape.conditions.def.element.shape.coverage,
  evidence: WorkflowGoalVerdictV1Schema.shape.conditions.def.element.shape.evidence,
  sourceFailure: WorkflowGoalVerdictV1Schema.shape.conditions.def.element.shape.sourceFailure,
  condition: conditionSnapshot,
}));
const personReceipt = lazyZodSchema(() => z.strictObject({
  ...conditionAddress(),
  person: z.strictObject({ ...WorkflowGoalPersonIdentityV1Schema.shape, answer: WorkflowGoalPersonAnswerV1Schema }),
  verdict: z.enum(['met', 'not_met']),
  condition: conditionSnapshot,
}));
export type SessionGoalCheckAnswerV1 = z.infer<typeof checkReceipt>;
export const SessionGoalConditionAnswerV1Schema = lazyZodSchema(() => z.union([checkReceipt, personReceipt]));
export type SessionGoalConditionAnswerV1 = z.infer<typeof SessionGoalConditionAnswerV1Schema>;

const SessionWorkStateNoteV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.maxLength(8000)));
export const SessionGoalConditionChangeReasonV1Schema = SessionWorkStateNoteV1Schema;

export const SessionGoalConditionHistoryEntryV1Schema = lazyZodSchema(() => {
  const change = {
    changedAt: SessionWorkStateTimestampV1Schema,
    reason: z.optional(SessionGoalConditionChangeReasonV1Schema),
  };
  return z.union([
    z.strictObject({ ...change, answer: SessionGoalConditionAnswerV1Schema }),
    z.strictObject({
      ...change,
      answer: z.optional(z.never()),
      conditionId: WorkflowGoalConditionIdV1Schema,
      condition: conditionSnapshot,
    }),
  ]);
});
export type SessionGoalConditionHistoryEntryV1 = z.infer<typeof SessionGoalConditionHistoryEntryV1Schema>;

export { SessionGoalControlFailureV1Schema, type SessionGoalControlFailureV1 } from './sessionGoalControlFailureV1.js';

export const SessionGoalApplicationFailureV1Schema = lazyZodSchema(() => z.strictObject({
  errorCode: SessionWorkStateIdentifierV1Schema,
  goalControlFailure: z.optional(SessionGoalControlFailureV1Schema),
}));
export type SessionGoalApplicationFailureV1 = z.infer<typeof SessionGoalApplicationFailureV1Schema>;

export const SessionWorkStateItemV1Schema = lazyZodSchema(() => z.looseObject({
    id: SessionWorkStateIdentifierV1Schema,
    kind: SessionWorkStateItemKindV1Schema,
    origin: SessionWorkStateItemOriginV1Schema,
    status: SessionWorkStateStatusV1Schema,
    title: z.string().check(z.trim(), z.minLength(1), z.maxLength(4000)),
    summary: z.optional(SessionWorkStateNoteV1Schema),
    backendId: z.optional(SessionWorkStateIdentifierV1Schema),
    agentId: z.optional(SessionWorkStateIdentifierV1Schema),
    vendorRef: z.optional(SessionWorkStateIdentifierV1Schema),
    order: z.optional(z.number().check(z.int(), z.nonnegative())),
    parentId: z.optional(SessionWorkStateIdentifierV1Schema),
    priority: z.optional(z.string().check(z.maxLength(256))),
    progress: z.optional(z.number().check(z.minimum(0), z.maximum(1))),
    statusReason: z.optional(SessionWorkStateStatusReasonV1Schema),
    goalCapabilities: z.optional(SessionWorkStateGoalCapabilitiesV1Schema),
    /** The native Agent reports completion. The Goal's effective standing remains in status. */
    providerStatus: z.optional(z.literal('complete')),
    goalApplication: z.optional(z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('pending') }),
      z.strictObject({ status: z.literal('refused'), ...SessionGoalApplicationFailureV1Schema.shape }),
    ])),
    /** Changes with the Goal's criteria, independently of its progress and limits. */
    revision: z.optional(SessionWorkStateIdentifierV1Schema),
    conditions: z.optional(SessionGoalConditionsV1Schema),
    conditionAnswers: z.optional(z.array(SessionGoalConditionAnswerV1Schema)),
    conditionHistory: z.optional(z.array(SessionGoalConditionHistoryEntryV1Schema)),
    tokenBudget: z.optional(z.nullable(z.number().check(z.positive()))),
    tokensUsed: z.optional(z.number().check(z.int(), z.nonnegative())),
    timeUsedSeconds: z.optional(z.number().check(z.nonnegative())),
    createdAt: z.optional(SessionWorkStateTimestampV1Schema),
    startedAt: z.optional(SessionWorkStateTimestampV1Schema),
    completedAt: z.optional(SessionWorkStateTimestampV1Schema),
    // Transcript boundaries of a task/todo step, stamped only by the CLI work-state owner:
    // the last committed transcript message seq when the step became active / complete.
    // Rows with startedSeq < seq <= completedSeq belong to the step. One span per step:
    // a reopened step keeps its first startedSeq and loses completedSeq until it completes again.
    startedSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
    completedSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
    updatedAt: SessionWorkStateTimestampV1Schema,
  }));
export type SessionWorkStateItemV1 = z.infer<typeof SessionWorkStateItemV1Schema>;

/** Replace the Happier checklist in the Session bound to the tool. */
export const SessionTasksSetInputV1Schema = lazyZodSchema(() => z.strictObject({
    items: z.array(z.strictObject(z.pick(SessionWorkStateItemV1Schema, { title: true, status: true }).shape)),
}));
export type SessionTasksSetInputV1 = z.infer<typeof SessionTasksSetInputV1Schema>;

export const SessionWorkStateTruncationV1Schema = lazyZodSchema(() => z.looseObject({
    reason: z.enum(['item_limit', 'provider_limit']),
    omittedCount: z.optional(z.number().check(z.int(), z.nonnegative())),
    /** The source-local reason behind a provider_limit bucket. */
    sourceReason: z.optional(z.enum(['providerLimit', 'byteLimit'])),
  }));
export type SessionWorkStateTruncationV1 = z.infer<typeof SessionWorkStateTruncationV1Schema>;

export const SessionWorkStateV1Schema = lazyZodSchema(() => z.looseObject({
    v: z.literal(1),
    backendId: SessionWorkStateIdentifierV1Schema,
    agentId: z.optional(SessionWorkStateIdentifierV1Schema),
    updatedAt: SessionWorkStateTimestampV1Schema,
    items: z.array(SessionWorkStateItemV1Schema),
    primaryItemId: z.optional(z.nullable(SessionWorkStateIdentifierV1Schema)),
    /** Per-source truncation bookkeeping; `truncated` is their aggregate. */
    sourceTruncations: z.optional(z.record(z.string().check(z.minLength(1)), SessionWorkStateTruncationV1Schema)),
    truncated: z.optional(SessionWorkStateTruncationV1Schema),
  }));
export type SessionWorkStateV1 = z.infer<typeof SessionWorkStateV1Schema>;

export type SessionWorkStateUnknownItemV1 = Readonly<Record<string, unknown>>;
export type SessionWorkStateWriteItemV1 = SessionWorkStateItemV1 | SessionWorkStateUnknownItemV1;
export type SessionWorkStateWriteSnapshotV1 = Omit<SessionWorkStateV1, 'items'> &
  Readonly<{ items: readonly SessionWorkStateWriteItemV1[] }>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function readPrimaryItemId(value: unknown): string | null | undefined {
  if (value === null) return null;
  return readNonEmptyString(value) ?? undefined;
}

export function readDisplayableSessionWorkStateV1(value: unknown): SessionWorkStateV1 | null {
  const record = asRecord(value);
  if (!record || record.v !== 1) return null;

  const backendId = readNonEmptyString(record.backendId);
  const updatedAt = readNonNegativeInteger(record.updatedAt);
  if (!backendId || updatedAt === null || !Array.isArray(record.items)) return null;

  const displayableItems = record.items.flatMap((item): SessionWorkStateItemV1[] => {
    const parsed = SessionWorkStateItemV1Schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  if (record.items.length > 0 && displayableItems.length === 0) return null;

  const agentId = readNonEmptyString(record.agentId);
  const primaryItemId = readPrimaryItemId(record.primaryItemId);
  const truncated = SessionWorkStateTruncationV1Schema.safeParse(record.truncated);
  const {
    agentId: _agentId,
    backendId: _backendId,
    items: _items,
    primaryItemId: _primaryItemId,
    truncated: _truncated,
    updatedAt: _updatedAt,
    v: _v,
    ...passthrough
  } = record;

  return {
    ...passthrough,
    v: 1,
    backendId,
    ...(agentId ? { agentId } : {}),
    updatedAt,
    items: displayableItems,
    ...(primaryItemId !== undefined ? { primaryItemId } : {}),
    ...(truncated.success ? { truncated: truncated.data } : {}),
  };
}

export function readSessionWorkStateV1FromMetadata(metadata: unknown): SessionWorkStateV1 | null {
  return readDisplayableSessionWorkStateV1(asRecord(metadata)?.sessionWorkStateV1);
}

export function writeSessionWorkStateV1ToMetadata<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  workState: SessionWorkStateV1 | null,
): TMetadata {
  const next = { ...metadata };
  if (workState === null) {
    delete next.sessionWorkStateV1;
    return next;
  }
  return {
    ...next,
    sessionWorkStateV1: SessionWorkStateV1Schema.parse(workState),
  };
}
