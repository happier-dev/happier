import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, InternalTaskStartChoiceV1ProtocolSchema, TodoBeforeTakeV1ProtocolSchema, TodoClaimAttemptBindingV1ProtocolSchema, TodoOutsideTakeFailureV1ProtocolSchema, TodoOutsideTaskAddressV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { TriageEntryRefV1Schema, TriageTaskVersionV1Schema } from '@happier-dev/triage-protocol/v1';

export const TriageTakeTaskV1Schema = defineProtocolObject({
    /** The Task version the person saw as ready. */
    expectedVersion: TriageTaskVersionV1Schema,
    /** The ended attempt whose claim this one replaces. */
    replaceAttempt: TodoClaimAttemptBindingV1ProtocolSchema.optional(),
    base: InternalTaskStartChoiceV1ProtocolSchema.optional(),
    requestChanges: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export type TriageTakeTaskV1 = ReturnType<typeof TriageTakeTaskV1Schema.parse>;

const archivedOutsideTaskTake = defineProtocolObject({
    task: TodoOutsideTaskAddressV1ProtocolSchema,
    expectedVersion: TriageTaskVersionV1Schema,
    replaceAttempt: TodoClaimAttemptBindingV1ProtocolSchema,
}, { policy: 'closed' });
export type TriageArchivedOutsideTaskTakeV1 = ReturnType<typeof archivedOutsideTaskTake.parse>;

export const TriageOutsideTaskTakeV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('outside'),
    title: defineProtocolString({ minLength: 1 }),
    archivedTake: archivedOutsideTaskTake.optional(),
}, { policy: 'closed' });

export const TriageEntrySessionTakeV1Schema = defineProtocolUnion([TriageTakeTaskV1Schema, TriageOutsideTaskTakeV1Schema]);
export type TriageEntrySessionTakeV1 = ReturnType<typeof TriageEntrySessionTakeV1Schema.parse>;

export const TriageOutsideTakeRefusalRowV1Schema = defineProtocolObject({
    entryRef: TriageEntryRefV1Schema,
    refusal: TodoOutsideTakeFailureV1ProtocolSchema,
}, { policy: 'closed' });
export type TriageOutsideTakeRefusalRowV1 = ReturnType<typeof TriageOutsideTakeRefusalRowV1Schema.parse>;

export const TriageTaskClaimReceiptV1Schema = defineProtocolObject({
    attempt: TodoClaimAttemptBindingV1ProtocolSchema,
    version: TriageTaskVersionV1Schema,
    task: TodoOutsideTaskAddressV1ProtocolSchema.optional(),
    beforeTake: TodoBeforeTakeV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageTaskClaimReceiptV1 = ReturnType<typeof TriageTaskClaimReceiptV1Schema.parse>;

/** Only the host's checked Take reply can supply the facts needed for give-back. */
export function readTriageBeforeTakeV1(answer: object): Pick<TriageTaskClaimReceiptV1, 'beforeTake'> {
    if (!('beforeTake' in answer)) return {};
    const parsed = TodoBeforeTakeV1ProtocolSchema.safeParse(answer.beforeTake);
    return parsed.success ? { beforeTake: parsed.data } : {};
}
