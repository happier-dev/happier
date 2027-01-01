import {
    defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, DiscussionAddressV1ProtocolSchema,
    defineProtocolObject, defineProtocolString, defineProtocolUnion, TodoClaimMutationV1ProtocolSchema,
    type ProtocolComposableSchema, type ProtocolJsonValue, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import {
    TriageEntryLocatorV1Schema, TriageEntryRefV1Schema, TriageIdentifierV1ProtocolSchema,
    TriageSourceEntryLocalRefV1Schema,
    TriageSourceScopeUnitIdV1Schema,
} from './identity.js';
import { TriageConfiguredSourceInstanceV1Schema, TriageConfiguredSourceConnectedAccountInstanceV1Schema, TriageConfiguredSourceCredentialInstanceV1Schema } from './instances.js';
import { TriageSourcePresentObservationV1Fields, TriageTaskFieldV1Schema } from './observations.js';
import { TriageSourceFailureV1Schema } from './diagnostics.js';
import { TRIAGE_SINGLE_LINE_STRING_PATTERN_V1 } from './bounds.js';
import { TriageTaskVersionV1Schema } from './listSourceSchemas.js';
export { TriageTaskVersionV1Schema } from './listSourceSchemas.js';

export const TriageAssigneeIdsV1Schema = defineProtocolArray(TriageIdentifierV1ProtocolSchema);
// Some sources address labels by their exact name. The source and Action envelope own its size.
const taskLabelValue = defineProtocolString({ minLength: 1, pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1 });

// These are write inputs, not bounded row-display projections. The containing
// Action envelope and each provider's validation own document/field budgets.
const taskFields = {
    title: defineProtocolString({ minLength: 1 }).optional(),
    body: defineProtocolString().optional(),
    howTested: defineProtocolString().optional(),
    assigneeIds: TriageAssigneeIdsV1Schema.optional(),
    labelIds: defineProtocolArray(taskLabelValue).optional(),
    // A scope may be a provider route (GitHub owner/repository is up to 140
    // bytes), not an entity id. Its provider and the Action envelope own size.
    scopeId: defineProtocolString({ minLength: 1, pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1 }).optional(),
    projectId: defineProtocolUnion([TriageIdentifierV1ProtocolSchema, defineProtocolLiteral(null)]).optional(),
    priority: defineProtocolUnion([defineProtocolNumber(), TriageIdentifierV1ProtocolSchema, defineProtocolLiteral(null)]).optional(),
    dueDate: defineProtocolUnion([defineProtocolString({ minLength: 1 }), defineProtocolLiteral(null)]).optional(),
    estimate: defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]).optional(),
    parent: defineProtocolUnion([TriageEntryRefV1Schema, defineProtocolLiteral(null)]).optional(),
    blockedBy: defineProtocolArray(TriageEntryRefV1Schema).optional(),
    discussion: defineProtocolUnion([DiscussionAddressV1ProtocolSchema, defineProtocolLiteral(null)]).optional(),
} as const;
export const TriageTaskFieldsV1Schema = defineProtocolObject(taskFields, { policy: 'closed' });
export type TriageTaskFieldsV1 = ReturnType<typeof TriageTaskFieldsV1Schema.parse>;
const taskFieldChoiceLabel = defineProtocolString({ minLength: 1, pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1 });
const assigneeChoice = defineProtocolObject({ id: TriageIdentifierV1ProtocolSchema, label: taskFieldChoiceLabel }, { policy: 'closed' });
const labelChoice = defineProtocolObject({ id: taskLabelValue, label: taskFieldChoiceLabel }, { policy: 'closed' });
/**
 * What a task's name-valued fields can be set to, from the source's own directory, for the exact read that asked.
 * A present list is complete; an omitted field means the source has no directory for it or could not read one, so
 * the field keeps typed names.
 */
export const TriageTaskFieldChoicesV1Schema = defineProtocolObject({
    assigneeIds: defineProtocolArray(assigneeChoice).optional(),
    labelIds: defineProtocolArray(labelChoice).optional(),
}, { policy: 'closed' });
export type TriageTaskFieldChoicesV1 = ReturnType<typeof TriageTaskFieldChoicesV1Schema.parse>;
export const TriageTaskCreateFieldsV1Schema = defineProtocolObject({
    ...taskFields, title: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export type TriageTaskCreateFieldsV1 = ReturnType<typeof TriageTaskCreateFieldsV1Schema.parse>;

function createInput<TInput, TOutput>(instance: ProtocolComposableSchema<TInput, TOutput>) {
    return defineProtocolObject({
        v: defineProtocolLiteral(1), instance, kindId: TriageIdentifierV1ProtocolSchema,
        fields: TriageTaskCreateFieldsV1Schema,
        /** Opaque source-owned selection returned by listCreationPlaces. */
        placeId: TriageSourceScopeUnitIdV1Schema.optional(),
        /** A source-owned initialStatuses id; omission retains the source's default. */
        initialStatusId: TriageIdentifierV1ProtocolSchema.optional(),
        /** Caller-generated issue UUID for sources that support exact create recovery. */
        requestedId: defineProtocolString({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' }).optional(),
    }, { policy: 'closed' });
}
const taskVersionPrecondition = { expectedVersion: TriageTaskVersionV1Schema.optional() };
function editInput<TInput, TOutput, TPrecondition extends object>(instance: ProtocolComposableSchema<TInput, TOutput>, precondition: TPrecondition) {
    return defineProtocolObject({
        v: defineProtocolLiteral(1), instance, localRef: TriageSourceEntryLocalRefV1Schema,
        lastKnownLocator: TriageEntryLocatorV1Schema.optional(), fields: TriageTaskFieldsV1Schema, ...precondition,
    }, { policy: 'closed' });
}
/** Typed native values are reauthorized against the source's current workflow. */
export const TriageTaskTransitionFieldValuesV1Schema = defineProtocolArray(defineProtocolObject({
    fieldId: TriageIdentifierV1ProtocolSchema,
    value: defineProtocolUnion([defineProtocolString(), defineProtocolNumber(), defineProtocolArray(defineProtocolString())]),
}, { policy: 'closed' }));
export type TriageTaskTransitionFieldValuesV1 = ReturnType<typeof TriageTaskTransitionFieldValuesV1Schema.parse>;
function transitionInput<TInput, TOutput, TPrecondition extends object>(instance: ProtocolComposableSchema<TInput, TOutput>, precondition: TPrecondition) {
    return defineProtocolObject({
        v: defineProtocolLiteral(1), instance, localRef: TriageSourceEntryLocalRefV1Schema,
        lastKnownLocator: TriageEntryLocatorV1Schema.optional(), transitionId: TriageIdentifierV1ProtocolSchema,
        fieldValues: TriageTaskTransitionFieldValuesV1Schema.optional(), ...precondition,
    }, { policy: 'closed' });
}
export const TriageTaskCreateInputV1Schema = createInput(TriageConfiguredSourceInstanceV1Schema);
export const TriageTaskEditInputV1Schema = editInput(TriageConfiguredSourceInstanceV1Schema, taskVersionPrecondition);
export const TriageTaskTransitionInputV1Schema = transitionInput(TriageConfiguredSourceInstanceV1Schema, {
    ...taskVersionPrecondition, claim: TodoClaimMutationV1ProtocolSchema.optional(),
});
export const TriageTaskCreateConnectedAccountInputV1Schema = createInput(TriageConfiguredSourceConnectedAccountInstanceV1Schema);
export const TriageTaskEditConnectedAccountInputV1Schema = editInput(TriageConfiguredSourceConnectedAccountInstanceV1Schema, {});
export const TriageTaskVersionedEditConnectedAccountInputV1Schema = editInput(TriageConfiguredSourceConnectedAccountInstanceV1Schema, taskVersionPrecondition);
export const TriageTaskTransitionConnectedAccountInputV1Schema = transitionInput(TriageConfiguredSourceConnectedAccountInstanceV1Schema, {});
export const TriageTaskCreateCredentialInputV1Schema = createInput(TriageConfiguredSourceCredentialInstanceV1Schema);
export const TriageTaskEditCredentialInputV1Schema = editInput(TriageConfiguredSourceCredentialInstanceV1Schema, {});
export const TriageTaskTransitionCredentialInputV1Schema = transitionInput(TriageConfiguredSourceCredentialInstanceV1Schema, {});
export type TriageTaskCreateInputV1 = ReturnType<typeof TriageTaskCreateInputV1Schema.parse>;
export type TriageTaskEditInputV1 = ReturnType<typeof TriageTaskEditInputV1Schema.parse>;
export type TriageTaskTransitionInputV1 = ReturnType<typeof TriageTaskTransitionInputV1Schema.parse>;

const observation = defineProtocolObject(TriageSourcePresentObservationV1Fields, { policy: 'closed' });
const taskWriteRefusalDetails: ProtocolComposableSchema<ProtocolJsonValue, ProtocolJsonValue> = defineProtocolJsonValue();
const taskWriteRefused = defineProtocolObject({
    kind: defineProtocolLiteral('refused'), reason: TriageIdentifierV1ProtocolSchema,
    message: defineProtocolString().optional(), details: taskWriteRefusalDetails.optional(),
    retryable: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
    requestId: defineProtocolString().optional(),
}, { policy: 'closed' });
/** A named result arm keeps the SDK-owned JSON type out of external declaration inference. */
export interface TriageTaskWriteRefusedV1 extends ProtocolSchemaOutput<typeof taskWriteRefused> {}
const taskWriteRefusedSchema: ProtocolComposableSchema<TriageTaskWriteRefusedV1> = taskWriteRefused;
const taskWriteUncertainSchema = defineProtocolObject({
    kind: defineProtocolLiteral('uncertain'), observation: observation.optional(), failure: TriageSourceFailureV1Schema.optional(),
}, { policy: 'closed' });
/** The existing invocation failure arms, shared by write and relationship settlement. */
export const TriageTaskWriteInvocationFailureV1Schema = defineProtocolUnion([taskWriteRefusedSchema, taskWriteUncertainSchema]);
export type TriageTaskWriteInvocationFailureV1 = ReturnType<typeof TriageTaskWriteInvocationFailureV1Schema.parse>;

export const TriageTaskWriteResultV1Schema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('applied'), observation, unappliedNotes: defineProtocolString().optional(),
        unappliedFields: defineProtocolArray(TriageTaskFieldV1Schema).optional(),
    }, { policy: 'closed' }),
    taskWriteRefusedSchema,
    taskWriteUncertainSchema,
    defineProtocolObject({ kind: defineProtocolLiteral('failed'), failure: TriageSourceFailureV1Schema }, { policy: 'closed' }),
]);
export type TriageTaskWriteResultV1 = ReturnType<typeof TriageTaskWriteResultV1Schema.parse>;

/** The edition that the current return can merge. The write still checks permission and the Task version. */
export function projectTriageTaskReturnMergeV1(todo: Readonly<{
    state?: string;
    access?: string;
    version?: number;
    lastReturned?: Readonly<{ version: number }>;
    handoff?: Readonly<{ returnVersion?: number; mergeCommitSha?: string; prRef: Readonly<{ url: string }> }>;
}>) {
    const { handoff, lastReturned, version } = todo;
    if (todo.access === 'view' || todo.state !== 'ready_for_review' || version === undefined
      || handoff === undefined || lastReturned === undefined || handoff.returnVersion !== lastReturned.version
      || handoff.mergeCommitSha !== undefined) return null;
    return { returnVersion: lastReturned.version, pullRequestUrl: handoff.prRef.url, expectedVersion: version };
}
