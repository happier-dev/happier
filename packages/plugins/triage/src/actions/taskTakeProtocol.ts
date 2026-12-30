import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, TodoClaimAttemptBindingV1ProtocolSchema, TodoOutsideTaskAddressV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { TriageTaskVersionV1Schema } from '@happier-dev/triage-protocol/v1';

export const TriageTakeTaskV1Schema = defineProtocolObject({
    /** The Task version the person saw as ready. */
    expectedVersion: TriageTaskVersionV1Schema,
    /** The ended attempt whose claim this one replaces. */
    replaceAttempt: TodoClaimAttemptBindingV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageTakeTaskV1 = ReturnType<typeof TriageTakeTaskV1Schema.parse>;

const takeOutsideTask = defineProtocolObject({
    kind: defineProtocolLiteral('outside'),
    title: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });

export const TriageEntrySessionTakeV1Schema = defineProtocolUnion([TriageTakeTaskV1Schema, takeOutsideTask]);
export type TriageEntrySessionTakeV1 = ReturnType<typeof TriageEntrySessionTakeV1Schema.parse>;

export const TriageTaskClaimReceiptV1Schema = defineProtocolObject({
    attempt: TodoClaimAttemptBindingV1ProtocolSchema,
    version: TriageTaskVersionV1Schema,
    task: TodoOutsideTaskAddressV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageTaskClaimReceiptV1 = ReturnType<typeof TriageTaskClaimReceiptV1Schema.parse>;
