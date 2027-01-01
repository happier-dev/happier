import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StoredJsonContentEnvelopeSchema, TaskResourceStoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '../account/encryptionMode.js';
import { ResourceAccessLevelV1Schema, ResourceCallerAccessV1Schema, ResourceAccessGrantRowV1Schema,
  ResourceRecipientKeyEnvelopeInputV1Schema, ResourceRecipientKeyEnvelopesV1Schema,
  ResourceRecipientKeyEnvelopeCommitInputV1Schema, ResourceRecipientKeyEnvelopeCommitResponseV1Schema,
  ResourceAccessRecipientCensusV1Schema, ResourceRecipientReadinessSummaryV1Schema } from '../teams/resourceGrantAccessV1.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { TaskResourceAddressV1Schema } from './taskResourceAddressV1.js';
export * from './taskResourceAddressV1.js';

/** Selection is additive; omission retains the incumbent Account inventory. */
export const TaskResourceSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('ids'), tasks: z.array(TaskResourceAddressV1Schema),
}));
export type TaskResourceSelectionV1 = z.infer<typeof TaskResourceSelectionV1Schema>;
export const TaskResourcesListQueryV1Schema = lazyZodSchema(() => z.strictObject({ selection: z.optional(z.string()) }));

export const TaskResourceContentV1Schema = lazyZodSchema(() => z.union([
  TaskResourceStoredJsonContentEnvelopeSchema, StoredJsonContentEnvelopeSchema,
]));
export type TaskResourceContentV1 = z.infer<typeof TaskResourceContentV1Schema>;
const ownerDisplayName = z.optional(z.nullable(z.string()));
export const TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 = 'resource_encryption_material_unavailable' as const;
export const TaskResourceVersionV1Schema = z.number().check(z.int(), z.nonnegative());
export const TaskResourceV1Schema = lazyZodSchema(() => z.extend(TaskResourceAddressV1Schema, {
  version: TaskResourceVersionV1Schema,
  content: exactAnswerPart(TaskResourceContentV1Schema),
  access: ResourceCallerAccessV1Schema,
  encryptionMode: z.enum(['plain', 'e2ee']),
  encryptedDataKey: z.nullable(SessionDataKeyEnvelopeBytesV1Schema),
  ownerDisplayName,
  /** The owner shared the Task with this caller by name; a Team or Group share leaves it out. */
  sharedByName: z.optional(z.literal(true)),
}));
export type TaskResourceV1 = z.infer<typeof TaskResourceV1Schema>;
export const TaskResourceUnavailableV1Schema = lazyZodSchema(() => z.extend(TaskResourceAddressV1Schema, {
  error: z.literal('task_content_unavailable'),
  reason: z.union([AccountRecipientEnvelopeUnavailableReasonSchema,
    z.enum(['recipient_key_pending', 'resource_encryption_material_unavailable', 'task_content_invalid'])]),
}));
export type TaskResourceUnavailableV1 = z.infer<typeof TaskResourceUnavailableV1Schema>;
export const TaskResourcesListResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  tasks: z.array(TaskResourceV1Schema),
  unavailableTasks: z.optional(z.array(TaskResourceUnavailableV1Schema)),
  selectionApplied: z.optional(z.literal(true)),
})));
export type TaskResourcesListResponseV1 = z.infer<typeof TaskResourcesListResponseV1Schema>;
const taskResourceWriteFields = { expectedVersion: TaskResourceVersionV1Schema, content: TaskResourceContentV1Schema };
export const TaskResourceAskEventV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['asked', 'taken', 'not_now']), accountId: TaskResourceAddressV1Schema.shape.ownerAccountId,
    replacesAccountId: z.optional(TaskResourceAddressV1Schema.shape.ownerAccountId),
    /** The Review given with the Task. The Home can't read it in an encrypted Task. */
    reviewId: z.optional(z.string().check(z.minLength(1))) }),
  z.strictObject({ kind: z.literal('taken_back'), accountId: TaskResourceAddressV1Schema.shape.ownerAccountId,
    wasTaken: z.optional(z.literal(true)) }),
]));
export type TaskResourceAskEventV1 = z.infer<typeof TaskResourceAskEventV1Schema>;
export const TaskResourceMutateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...taskResourceWriteFields, ask: z.optional(TaskResourceAskEventV1Schema),
}));
export type TaskResourceMutateRequestV1 = z.infer<typeof TaskResourceMutateRequestV1Schema>;
export const TASK_RESOURCE_DELETE_SUFFIX_V1 = '/delete';
export const TaskResourceDeleteRequestV1Schema = lazyZodSchema(() => z.strictObject({
  expectedVersion: TaskResourceMutateRequestV1Schema.shape.expectedVersion,
  changes: z.array(z.strictObject({ ...taskResourceWriteFields, taskId: TaskResourceAddressV1Schema.shape.taskId })),
}));
export type TaskResourceDeleteRequestV1 = z.infer<typeof TaskResourceDeleteRequestV1Schema>;
export const TaskResourceDeleteResponseV1Schema = lazyZodSchema(() => z.strictObject({ deleted: z.literal(true) }));
export const TaskResourcePromotionV1Schema = lazyZodSchema(() => z.strictObject({
  expectedVersion: TaskResourceVersionV1Schema,
  content: TaskResourceStoredJsonContentEnvelopeSchema,
  ownerKeyEnvelope: ResourceRecipientKeyEnvelopeInputV1Schema,
  recipientKeyEnvelopes: ResourceRecipientKeyEnvelopesV1Schema,
}));
export type TaskResourcePromotionV1 = z.infer<typeof TaskResourcePromotionV1Schema>;
export const TaskAccessGrantSetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  principal: PrincipalRefV1Schema, accessLevel: ResourceAccessLevelV1Schema,
  promotion: z.optional(TaskResourcePromotionV1Schema),
}));
export type TaskAccessGrantSetRequestV1 = z.infer<typeof TaskAccessGrantSetRequestV1Schema>;
export const TaskAccessGrantRemoveRequestV1Schema = lazyZodSchema(() => z.strictObject({ principal: PrincipalRefV1Schema }));
export type TaskAccessGrantRemoveRequestV1 = z.infer<typeof TaskAccessGrantRemoveRequestV1Schema>;
export const TaskRecipientReadinessV1Schema = ResourceRecipientReadinessSummaryV1Schema;
export type TaskRecipientReadinessV1 = z.infer<typeof TaskRecipientReadinessV1Schema>;
export const TaskAccessGrantRowV1Schema = ResourceAccessGrantRowV1Schema;
export type TaskAccessGrantRowV1 = z.infer<typeof TaskAccessGrantRowV1Schema>;
export const TaskAccessGrantsListResponseV1Schema = lazyZodSchema(() => z.extend(TaskResourceAddressV1Schema, {
  access: ResourceCallerAccessV1Schema, grants: z.array(TaskAccessGrantRowV1Schema), ownerDisplayName,
}));
export type TaskAccessGrantsListResponseV1 = z.infer<typeof TaskAccessGrantsListResponseV1Schema>;
export const TaskAccessGrantMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({ changed: z.boolean() }));
export type TaskAccessGrantMutationResponseV1 = z.infer<typeof TaskAccessGrantMutationResponseV1Schema>;
export const TaskAccessRecipientCensusRequestV1Schema = lazyZodSchema(() => z.strictObject({ principal: z.optional(PrincipalRefV1Schema) }));
export type TaskAccessRecipientCensusRequestV1 = z.infer<typeof TaskAccessRecipientCensusRequestV1Schema>;
export const TaskAccessRecipientCensusResponseV1Schema = lazyZodSchema(() => z.extend(ResourceAccessRecipientCensusV1Schema, {
  taskId: z.string().check(z.minLength(1)),
}));
export type TaskAccessRecipientCensusResponseV1 = z.infer<typeof TaskAccessRecipientCensusResponseV1Schema>;
/** The owner's owed census page (`GET /v1/tasks/recipients/owed`): only owned Tasks whose census owes an envelope. */
export const TaskOwedRecipientCensusPageV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(TaskAccessRecipientCensusResponseV1Schema), nextCursor: z.nullable(z.string().check(z.minLength(1))),
}));
export type TaskOwedRecipientCensusPageV1 = z.infer<typeof TaskOwedRecipientCensusPageV1Schema>;
export const TaskRecipientKeyEnvelopeCommitInputV1Schema = ResourceRecipientKeyEnvelopeCommitInputV1Schema;
export type TaskRecipientKeyEnvelopeCommitInputV1 = z.infer<typeof TaskRecipientKeyEnvelopeCommitInputV1Schema>;
export const TaskRecipientKeyEnvelopeCommitResponseV1Schema = ResourceRecipientKeyEnvelopeCommitResponseV1Schema;
export type TaskRecipientKeyEnvelopeCommitResponseV1 = z.infer<typeof TaskRecipientKeyEnvelopeCommitResponseV1Schema>;
export const TaskResourceErrorV1Schema = lazyZodSchema(() => z.enum([
  'task_not_found', 'task_content_unavailable', 'task_version_conflict', 'task_encryption_mode_mismatch', 'task_invalid_content',
  'task_has_discussion', 'task_promotion_required', 'task_access_forbidden', 'task_owner_grant_invalid', 'task_subject_not_found', 'task_share_required',
  'task_subject_ineligible', 'task_invalid_recipient_envelope', 'task_data_key_changed', 'team_authentication_required',
  'review_handover_recipient_access_required', 'review_handover_task_owned',
]));
export type TaskResourceErrorV1 = z.infer<typeof TaskResourceErrorV1Schema>;
export const TaskResourceErrorResponseV1Schema = lazyZodSchema(() => z.strictObject({ error: TaskResourceErrorV1Schema }));

const planBatchRevision = z.strictObject({
    ownerAccountId: z.optional(TaskResourceAddressV1Schema.shape.ownerAccountId),
    taskId: TaskResourceAddressV1Schema.shape.taskId,
    expectedVersion: z.number().check(z.int(), z.nonnegative()),
});
const planBatchWriteVersion = z.number().check(z.int(), z.minimum(-1));
export const TaskPlanBatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
    writes: z.array(z.extend(planBatchRevision, {
        expectedVersion: planBatchWriteVersion, content: TaskResourceContentV1Schema,
    })),
    checks: z.optional(z.array(z.omit(planBatchRevision, { ownerAccountId: true }))),
    removals: z.array(z.extend(TaskResourceDeleteRequestV1Schema, {
        ownerAccountId: planBatchRevision.shape.ownerAccountId,
        taskId: planBatchRevision.shape.taskId,
        changes: z._default(TaskResourceDeleteRequestV1Schema.shape.changes, []),
        preserveDiscussion: z.optional(z.literal(true)),
    })),
    index: z.strictObject({ expectedVersion: planBatchWriteVersion, value: z.base64() }),
}));
export const TaskPlanBatchFailureV1Schema = lazyZodSchema(() => z.strictObject({ error: TaskResourceErrorV1Schema, key: z.optional(z.string()) }));
export const TaskPlanBatchSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    success: z.literal(true),
    results: z.array(z.strictObject({
        ownerAccountId: z.optional(TaskResourceAddressV1Schema.shape.ownerAccountId),
        key: z.string(), version: z.number().check(z.int(), z.nonnegative()),
    })),
}));
export type TaskPlanBatchRequestV1 = z.infer<typeof TaskPlanBatchRequestV1Schema>;
export type TaskPlanBatchSuccessV1 = z.infer<typeof TaskPlanBatchSuccessV1Schema>;
