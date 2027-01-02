import { ScopedWorkflowOriginReportEnvelopeSchema } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { WorkflowRunHandoverRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkSpendingLimitDateRangeSchema } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { WorkflowRunReadingsRequestV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WorkflowWaitEndsAtV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowRunOnStopV1Schema, WorkflowRunRevisionSubmissionV1Schema, WorkflowRunRevisionRecordV1Schema, WorkflowRunRevisionRangeV1Schema, WorkflowPaidWorkObservationV1Schema, WorkflowRunHomeOriginCancelV1Schema, WorkflowRunHomeOriginInputV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowCanvasDiscussionSourceV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { DiscussionWorkflowProducerV1Schema } from '@happier-dev/protocol/discussions/content';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { MachineAutomationRunClaimGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowRunTriageSubjectIndexV1Schema } from '@happier-dev/protocol/automations/automationSubjectV1';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { z, extend } from 'zod/mini';
import { WorkflowObservationDigestSchema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { AutomationAccountCurrentnessWitnessV1Schema } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { WorkflowInvocationLifecycleV1Schema, WorkflowRunDirectOriginV1Schema, WorkflowRunStateV1Schema, WorkflowRunStoredEnvelopeStringSchema, WorkflowRunSummaryV1Schema, WorkflowRunDestinationWriteV1Schema, WORKFLOW_PR_HEAD_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowInvocationListRequestV1Schema, WorkflowRunCancelRequestV1Schema, WorkflowRunSummariesRequestV1Schema, RepositoryWorkflowLookupKeyV1Schema, WorkflowRunWaitConditionsV1Schema, WorkflowRunReadStateSetRequestV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunListRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDefinitionIdV1Schema, WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { WorkflowRunAdmissionPreparationInputV1Schema, WorkflowRunExecutionAdmissionV1Schema, WorkflowRunRecipientCensusInputV1Schema, WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowRunOnCompleteV1Schema } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { WorkflowDiscussionRoundProgressV1Schema } from '@happier-dev/protocol/workflows';
import { DiscussionRoundOutcomeV1Schema } from '@happier-dev/protocol/discussions/models';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

// Keep the wire string intact until the route verifies the signed request body.
const StarterOriginWireSchema = z.optional(z.string());

const PageByteLimitSchema = z.number().check(z.int(), z.positive(),
    z.maximum(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES));

export const WorkflowRunListStorageOperationSchema = z.strictObject({
    operation: z.literal("list"),
    publisherMachineId: z.optional(z.string().check(z.minLength(1))),
    request: WorkflowRunListRequestV1Schema,
    subjectIndex: z.optional(WorkflowRunTriageSubjectIndexV1Schema),
    includeSubjectActiveWaits: z.optional(z.literal(true)),
    activeOrPendingCustody: z.optional(z.literal(true)),
    pageByteLimit: PageByteLimitSchema,
});

const InvocationContentWriteShape = {
    publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), invocationId: z.string().check(z.minLength(1)),
    invocationAttempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
};
const InvocationFactOperationSchema = z.strictObject({
    operation: z.literal("invocations.fact"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)),
    firstAdmissionParentRevision: z.optional(z.number().check(z.int(), z.nonnegative())),
    parentAttempt: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
    expectedRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, invocationId: z.string().check(z.minLength(1)),
    invocationAttempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedLifecycle: WorkflowInvocationLifecycleV1Schema, lifecycle: WorkflowInvocationLifecycleV1Schema,
    waitEndsAt: z.optional(WorkflowWaitEndsAtV1Schema),
    waitDateOnly: z.optional(z.literal(true)),
    onStop: z.optional(z.nullable(WorkflowRunOnStopV1Schema)),
    suiteAnswerRecordingEnvelope: z.optional(WorkflowRunStoredEnvelopeStringSchema),
    contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, cancelCleanup: z.optional(z.literal(true)), resolution: z.optional(z.enum(["observed_terminal_execution", "root_list_progress", "root_answer_recording", "review_update_refusal"])),
    discussionRound: z.optional(WorkflowDiscussionRoundProgressV1Schema),
    destinationWrites: z.optional(z.array(WorkflowRunDestinationWriteV1Schema).check(z.minLength(1))),
    frontier: z.optional(z.strictObject({ expectedParentRevision: z.number().check(z.int(), z.nonnegative()),
        checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema })),
    rootProgress: z.optional(z.strictObject({
        invocationId: WorkflowInvocationRecordIdSchema,
        invocationAttempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
        expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
        expectedLifecycle: WorkflowInvocationLifecycleV1Schema,
        contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
        destinationWrites: z.optional(z.array(WorkflowRunDestinationWriteV1Schema).check(z.minLength(1))),
    })),
}).check(z.superRefine((value, context) => {
    const observation = value.expectedRevision !== undefined;
    if (observation
        ? value.parentAttempt !== undefined || value.resolution === undefined || value.resolution === "review_update_refusal"
        : value.parentAttempt === undefined || value.resolution === "root_list_progress" || value.resolution === "root_answer_recording") {
        context.addIssue({ code: "custom", message: "Invocation facts require one exact worker attempt or terminal observation revision" });
    }
    if (value.frontier && observation) {
        context.addIssue({ code: "custom", message: "Only the current worker may commit a checkpoint with an invocation fact" });
    }
    if (value.rootProgress && observation) {
        context.addIssue({ code: "custom", message: "Only the current worker may commit root progress with an invocation fact" });
    }
}));
const PrivateFirstStartShape = {
    restrictedRunGrant: z.optional(MachineAutomationRunClaimGrantV1Schema),
};
const TriggerAdmissionRecordShape = {
    operation: z.literal("invocations.record_admission"), publisherMachineId: z.string().check(z.minLength(1)),
    runId: z.string().check(z.minLength(1)), occurrenceKey: z.string().check(z.minLength(1)),
    parentAttempt: z.number().check(z.int(), z.nonnegative()), expectedRevision: z.number().check(z.int(), z.nonnegative()),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, ...PrivateFirstStartShape,
};

export const WorkflowRunStorageHttpOperationSchema = lazyZodSchema(() => z.discriminatedUnion("operation", [
    z.strictObject({ operation: z.literal('discussion.canvas.create'),
        publisherMachineId: z.string().check(z.minLength(1)), runId: WorkflowRunIdV1Schema,
        source: WorkflowCanvasDiscussionSourceV1Schema, producer: DiscussionWorkflowProducerV1Schema,
        request: DiscussionCreateRequestV1Schema }),
    extend(WorkflowRunReadStateSetRequestV1Schema, { operation: z.literal("read_state.set") }),
    extend(WorkflowRunRecipientCensusInputV1Schema, { operation: z.literal("run-key.census"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    extend(WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema, { operation: z.literal("run-key.commit"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    z.strictObject({ operation: z.literal("admit"), pressedWorkflowStart: z.optional(ExternalActionExecutionAuthorizationV1Schema),
        pressedWorkflowEnvelope: z.optional(ExternalActionRequestEnvelopeV1Schema), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), origin: WorkflowRunDirectOriginV1Schema, machineId: z.string().check(z.minLength(1)), managedCreation: WorkflowRunStartRequestV1Schema.shape.managedCreation, observationComparison: WorkflowRunStartRequestV1Schema.shape.observationComparison, subjectIndex: z.optional(WorkflowRunTriageSubjectIndexV1Schema), sourceArtifactId: z.optional(z.nullable(WorkflowDefinitionIdV1Schema)), repositoryWorkflowLookupKey: z.optional(RepositoryWorkflowLookupKeyV1Schema), starterOrigin: StarterOriginWireSchema, visibleTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))), executionAdmission: z.optional(WorkflowRunExecutionAdmissionV1Schema), recipientKeyEnvelopes: z.optional(WorkflowRunRecipientKeyEnvelopesV1Schema), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, acceptedEnvelope: WorkflowRunStoredEnvelopeStringSchema, displayEnvelope: z.optional(z.string().check(z.minLength(1))), hasCleanup: z.optional(z.boolean()), resultDelivery: z.optional(WorkflowRunOnCompleteV1Schema), discussionTargetSessionIds: z.optional(z.array(z.string().check(z.minLength(1)))), discussionRoundPattern: z.optional(DiscussionRoundOutcomeV1Schema.shape.pattern) }),
    z.strictObject({ operation: z.literal("initialize"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, rootInvocation: z.strictObject({ id: z.string().check(z.minLength(1)), contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, destinationWrites: z.optional(z.array(WorkflowRunDestinationWriteV1Schema)) }), rootLifecycle: z.optional(z.literal("running")), ...PrivateFirstStartShape }),
    z.strictObject({ operation: z.literal("accepted-snapshot.resolve"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), automationId: z.string().check(z.minLength(1)), originSessionId: z.optional(z.string().check(z.minLength(1))), resultDelivery: z.optional(z.strictObject({ kind: z.literal("originating_session") })), sourceArtifactId: z.optional(z.nullable(WorkflowDefinitionIdV1Schema)), repositoryWorkflowLookupKey: z.optional(RepositoryWorkflowLookupKeyV1Schema), starterOrigin: StarterOriginWireSchema, visibleTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))), recipientKeyEnvelopes: z.optional(WorkflowRunRecipientKeyEnvelopesV1Schema), expectedAttempt: z.number().check(z.int(), z.nonnegative()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, definitionEnvelope: z.string().check(z.minLength(1)), acceptedEnvelope: WorkflowRunStoredEnvelopeStringSchema, displayEnvelope: z.optional(z.string().check(z.minLength(1))), hasCleanup: z.optional(z.boolean()), ...PrivateFirstStartShape }),
    z.strictObject({ operation: z.literal("get"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), projection: z.optional(z.enum(['control', 'revision'])), prepareAdmission: z.optional(WorkflowRunAdmissionPreparationInputV1Schema), includeUsage: z.optional(z.literal(true)), retainedHistory: z.optional(z.literal(true)) }),
    z.strictObject({ operation: z.literal("wait"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), conditions: z.optional(WorkflowRunWaitConditionsV1Schema), timeoutSeconds: z.optional(z.literal(0)), afterRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())) }),
    z.strictObject({ operation: z.enum(["pause", "resume"]), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()) }),
    extend(WorkflowRunCancelRequestV1Schema, { operation: z.literal("cancel"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    extend(WorkflowRunListStorageOperationSchema, { retainedHistory: z.optional(z.literal(true)) }),
    WorkflowRunReadingsRequestV1Schema,
    z.strictObject({ operation: z.literal("summaries"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), request: WorkflowRunSummariesRequestV1Schema, pageByteLimit: PageByteLimitSchema }),
    z.strictObject({ operation: z.literal("delivery.pull"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), originSessionId: z.string().check(z.minLength(1)), cursor: z.optional(z.string()), limit: z.optional(z.number().check(z.int(), z.positive(), z.int())), pageByteLimit: PageByteLimitSchema }),
    z.strictObject({ operation: z.literal("delivery.handover"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), ...WorkflowRunHandoverRequestV1Schema.shape, recipientEnvelope: z.nullable(WorkflowRunStoredEnvelopeStringSchema) }),
    z.strictObject({ operation: z.literal("delivery.ack"), recipientSessionId: z.string().check(z.minLength(1)), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), revision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
    z.strictObject({ operation: z.literal("origin-input.home"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: WorkflowRunIdV1Schema, input: z.optional(WorkflowRunHomeOriginInputV1Schema),
        cancel: z.optional(WorkflowRunHomeOriginCancelV1Schema) })
        .check(z.refine(value => !value.input || !value.cancel)),
    z.strictObject({ operation: z.literal("origin-input.withdrawn"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), originSessionId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), invocationRecordId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema }),
    z.strictObject({ operation: z.literal("recovery.list"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.optional(z.string().check(z.minLength(1))), cursor: z.optional(z.string()), limit: z.optional(z.number().check(z.int(), z.positive(), z.int())), pageByteLimit: PageByteLimitSchema }),
    z.strictObject({ operation: z.literal("invocations.list"), knownProgressRevisions: WorkflowInvocationListRequestV1Schema.shape.knownProgressRevisions, knownContentRevisions: WorkflowInvocationListRequestV1Schema.shape.knownContentRevisions, publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), cursor: z.optional(z.string()), limit: z.optional(z.number().check(z.int(), z.positive())), invocationId: z.optional(WorkflowInvocationRecordIdSchema), invocationIds: z.optional(z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1))), parentRecordId: z.optional(z.nullable(z.string())), parentRecordIds: z.optional(z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1))), memberOrdinal: z.optional(z.string().check(z.regex(/^(0|[1-9][0-9]*)$/))), lifecycles: z.optional(z.array(WorkflowInvocationLifecycleV1Schema).check(z.minLength(1))), progressEnvelopes: z.optional(z.literal(true)), retainedHistory: z.optional(z.literal(true)), pageByteLimit: PageByteLimitSchema }).check(z.superRefine((value, context) => {
        if (value.knownProgressRevisions !== undefined && value.progressEnvelopes !== true) {
            context.addIssue({ code: "custom", path: ["knownProgressRevisions"], message: "Known progress revisions require a content page" });
        }
        if ((value.invocationId !== undefined || value.invocationIds !== undefined) && ((value.invocationId !== undefined && value.invocationIds !== undefined)
            || value.parentRecordId !== undefined || value.parentRecordIds !== undefined || value.memberOrdinal !== undefined || value.lifecycles !== undefined)) {
            context.addIssue({ code: "custom", path: [value.invocationIds !== undefined ? "invocationIds" : "invocationId"], message: "An exact selection requires one invocation selector" });
        }
        if (value.memberOrdinal !== undefined && value.parentRecordId === undefined) {
            context.addIssue({ code: "custom", path: ["memberOrdinal"], message: "A member slot requires its parent" });
        }
        if (value.parentRecordIds !== undefined && (value.parentRecordId !== undefined || value.memberOrdinal !== undefined)) {
            context.addIssue({ code: "custom", path: ["parentRecordIds"], message: "A parent set selects histories, not one newest-member window" });
        }
    })),
    z.strictObject({ operation: z.literal("invocations.admit"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, cancelCleanup: z.optional(z.literal(true)), checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, invocations: z.array(z.strictObject({ id: WorkflowInvocationRecordIdSchema, sequence: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)), parentRecordId: z.string().check(z.minLength(1)), memberOrdinal: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)), lifecycle: z.optional(z.enum(["pending", "waiting_for_capacity", "running", "admitting", "skipped"])), contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, replaces: z.optional(z.strictObject({ id: WorkflowInvocationRecordIdSchema, attempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)), contentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)) })) })).check(z.minLength(1)) }),
    z.discriminatedUnion('decision', [
        z.strictObject({ ...TriggerAdmissionRecordShape, decision: z.enum(['admitted', 'waiting_for_review']),
            contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema }),
        z.strictObject({ ...TriggerAdmissionRecordShape, decision: z.literal(WORKFLOW_PR_HEAD_UNAVAILABLE_V1) }),
    ]),
    z.strictObject({ operation: z.literal("run-revisions.submit"), ...WorkflowRunRevisionSubmissionV1Schema.shape,
        runId: WorkflowRunIdV1Schema,
        publisherMachineId: z.optional(z.string().check(z.minLength(1))),
        revisionRecord: z.strictObject({ ...WorkflowRunRevisionRecordV1Schema.shape, contentEnvelope: WorkflowRunStoredEnvelopeStringSchema }) }),
    z.strictObject({ operation: z.literal("run-revisions.read"), runId: WorkflowRunIdV1Schema,
        publisherMachineId: z.optional(z.string().check(z.minLength(1))),
        selector: z.union([
            z.strictObject({ recordId: WorkflowInvocationRecordIdSchema }),
            WorkflowRunRevisionRangeV1Schema,
        ]) }),
    z.strictObject({ operation: z.literal("invocations.read_admission"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), occurrenceKey: z.string().check(z.minLength(1)),
        parentAttempt: z.number().check(z.int(), z.nonnegative()), expectedRevision: z.number().check(z.int(), z.nonnegative()),
        ...PrivateFirstStartShape }),
    z.strictObject({ operation: z.literal("invocations.get"), retainedHistory: z.optional(z.literal(true)), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), invocationId: z.string().check(z.minLength(1)) }),
    z.strictObject({ operation: z.literal("invocations.current"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), parentRecordId: z.string().check(z.minLength(1)), memberOrdinal: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)) }),
    z.strictObject({
        operation: z.literal("observation.reserve"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()),
        accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
        key: WorkflowObservationDigestSchema,
        comparisonScope: z.optional(WorkflowObservationDigestSchema),
    }),
    InvocationFactOperationSchema,
    z.strictObject({ operation: z.literal("invocations.publish_draft"), ...InvocationContentWriteShape }),
    z.strictObject({ operation: z.literal("invocations.complete_review"), ...InvocationContentWriteShape, mode: z.enum(["use_result", "generate", "withdraw"]),
        lifecycle: z.optional(z.literal("failed")), updateRequestId: z.optional(WorkflowInvocationRecordIdSchema) }),
    z.strictObject({ operation: z.literal("usage.month"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()) }),
    z.strictObject({ operation: z.literal("usage.spending"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()),
        dateRange: WorkSpendingLimitDateRangeSchema }),
    z.strictObject({ operation: z.literal("usage.settle"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()),
        observation: WorkflowPaidWorkObservationV1Schema }),
    z.strictObject({ operation: z.literal("transition"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, state: WorkflowRunStateV1Schema, errorCode: WorkflowRunSummaryV1Schema.shape.errorCode, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, revisionRecord: z.optional(WorkflowRunRevisionRecordV1Schema), resultEnvelope: z.optional(z.nullable(WorkflowRunStoredEnvelopeStringSchema)), scopedOriginReport: z.optional(ScopedWorkflowOriginReportEnvelopeSchema), custodyState: z.optional(z.enum(["pending", "settled"])), settleCustodyWhenClear: z.optional(z.literal(true)), releaseObservationReservation: z.optional(z.literal(true)), discussionRound: z.optional(WorkflowDiscussionRoundProgressV1Schema), invocationTransitions: z.optional(z.array(z.strictObject({ id: z.string().check(z.minLength(1)), expectedLifecycle: WorkflowInvocationLifecycleV1Schema, lifecycle: WorkflowInvocationLifecycleV1Schema, expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)) }))) }),
    z.strictObject({ operation: z.literal("invocations.recover"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, recoveries: z.array(z.strictObject({ invocationId: z.string().check(z.minLength(1)), newInvocationId: WorkflowInvocationRecordIdSchema, contentEnvelope: WorkflowRunStoredEnvelopeStringSchema })).check(z.minLength(1)) }),
    z.strictObject({ operation: z.literal("delete"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()) }),
]));
