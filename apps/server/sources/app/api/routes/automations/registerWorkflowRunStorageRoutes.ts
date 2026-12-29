import { sendWorkflowHomeOriginInput } from '@/app/workflows/sendWorkflowHomeOriginInput';
import { WorkflowPaidWorkObservationV1Schema, WorkflowRunHomeOriginCancelV1Schema, WorkflowRunHomeOriginInputV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowCanvasDiscussionSourceV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { DiscussionWorkflowProducerV1Schema } from '@happier-dev/protocol/discussions/content';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDiscussionInTx, prepareDiscussionCreationMutationAccounts } from '@/app/discussions/mutations';
import { statusForDiscussionFailure } from '../discussions/registerDiscussionRoutes';
import { MachineAutomationRunClaimGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowRunTriageSubjectIndexV1Schema } from '@happier-dev/protocol/automations/automationSubjectV1';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, isRestrictedWorkflowStartBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isTransactionStorageError, readDatabaseErrorCode } from '@/storage/transactionErrors';
import { z } from "zod/mini";
import { extend } from "zod/mini";
import { AutomationAccountCurrentnessWitnessV1Schema } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { isWorkflowRunExecutorStorageOperationV1, WORKFLOW_RUN_STORAGE_HTTP_PATH as PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowInvocationLifecycleV1Schema, WorkflowRunDirectOriginV1Schema, WorkflowRunStateV1Schema, WorkflowRunStoredEnvelopeStringSchema, WorkflowRunSummaryV1Schema, WorkflowRunDestinationWriteV1Schema, WORKFLOW_PR_HEAD_UNAVAILABLE_V1, WORKFLOW_RUN_RECIPIENT_KEY_NEXT_STEP_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowInvocationListRequestV1Schema, WorkflowRunCancelRequestV1Schema, WorkflowRunSummariesRequestV1Schema, RepositoryWorkflowLookupKeyV1Schema, WorkflowRunWaitConditionsV1Schema, WorkflowRunReadStateSetRequestV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDefinitionIdV1Schema, WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { WorkflowRunAdmissionPreparationInputV1Schema, WorkflowRunExecutionAdmissionV1Schema, WorkflowRunRecipientCensusInputV1Schema, WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowRunOnCompleteV1Schema } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { WorkflowDiscussionRoundProgressV1Schema } from '@happier-dev/protocol/workflows';
import { DiscussionRoundOutcomeV1Schema } from '@happier-dev/protocol/discussions/models';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';

import {
    admitWorkflowRun,
    admitWorkflowInvocations,
    reserveWorkflowRunObservation,
    readWorkflowPaidWorkMonth,
    settleWorkflowPaidWork,
    commitWorkflowInvocationFact,
    publishWorkflowInvocationDraft,
    completeWorkflowInvocationReview,
    deleteWorkflowRun,
    getWorkflowRun,
    getWorkflowRunControl,
    setWorkflowRunReadState,
    getWorkflowRunInvocation,
    getCurrentWorkflowRunInvocation,
    initializeWorkflowRunExecution,
    recordWorkflowTriggerAdmission, readPrivateWorkflowTriggerAdmission,
    listWorkflowRunInvocations,
    listWorkflowRunsForRecovery,
    pauseWorkflowRun,
    resumeWorkflowRunBoundary,
    cancelWorkflowRun,
    cancelWorkflowRunAsMachineOwner,
    waitWorkflowRun,
    recoverWorkflowInvocations,
    resolveAutomationWorkflowAcceptedSnapshot,
    pullWorkflowRunOriginDelivery,
    ackWorkflowRunOriginDelivery,
    recordWorkflowRunOriginInputWithdrawn,
    transitionWorkflowRun,
    WorkflowRunServiceError,
    recordWorkflowRequesterCustodyUnavailable,
} from "@/app/workflows/workflowRunService";
import { listStoredWorkflowRuns, readStoredWorkflowRunSummaries, WorkflowRunListStorageOperationSchema, WorkflowRunPageByteLimitSchema as PageByteLimitSchema } from "@/app/workflows/runs/listStorage";
import { WorkflowStoredContentError } from "@/app/workflows/runs/storedContent";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { log } from "@/utils/logging/log";
import { readWorkflowRunRecipientCensusInTx, commitWorkflowRunRecipientKeyEnvelopesInTx, WorkflowRunAccessError } from "@/app/workflows/workflowRunAccess";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { prepareWorkflowRunLifecyclePoolSelections } from '@/app/automations/automationRunLifecycleAdmission';

import type { Fastify } from "../../types";
import { isApiTokenGrantRestrictedV1 } from "@happier-dev/protocol/auth/apiTokenGrantSchemaV1";
import { isRestrictedAuthTokenKind } from "../../utils/apiTokenRouteAdmission";
import {
    DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    resolveWorkflowAutomationWorkerPublisher,
    type AutomationWorkerPublisherDependencies,
    type ExactAutomationWorkerPublisher,
} from "./automationWorkerPublisher";

const InvocationContentWriteShape = {
    publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), invocationId: z.string().check(z.minLength(1)),
    invocationAttempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
};
const InvocationFactOperationSchema = z.strictObject({
    operation: z.literal("invocations.fact"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)),
    parentAttempt: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
    expectedRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, invocationId: z.string().check(z.minLength(1)),
    invocationAttempt: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)),
    expectedLifecycle: WorkflowInvocationLifecycleV1Schema, lifecycle: WorkflowInvocationLifecycleV1Schema,
    contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, cancelCleanup: z.optional(z.literal(true)), resolution: z.optional(z.enum(["observed_terminal_execution", "root_list_progress"])),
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
        ? value.parentAttempt !== undefined || value.resolution === undefined
        : value.parentAttempt === undefined || value.resolution === "root_list_progress") {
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

const OperationSchema = lazyZodSchema(() => z.discriminatedUnion("operation", [
    z.strictObject({ operation: z.literal('discussion.canvas.create'),
        publisherMachineId: z.string().check(z.minLength(1)), runId: WorkflowRunIdV1Schema,
        source: WorkflowCanvasDiscussionSourceV1Schema, producer: DiscussionWorkflowProducerV1Schema,
        request: DiscussionCreateRequestV1Schema }),
    extend(WorkflowRunReadStateSetRequestV1Schema, { operation: z.literal("read_state.set") }),
    extend(WorkflowRunRecipientCensusInputV1Schema, { operation: z.literal("run-key.census"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    extend(WorkflowRunRecipientKeyEnvelopeCommitInputV1Schema, { operation: z.literal("run-key.commit"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    z.strictObject({ operation: z.literal("admit"), pressedWorkflowStart: z.optional(ExternalActionExecutionAuthorizationV1Schema),
        pressedWorkflowEnvelope: z.optional(ExternalActionRequestEnvelopeV1Schema), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), origin: WorkflowRunDirectOriginV1Schema, machineId: z.string().check(z.minLength(1)), managedCreation: WorkflowRunStartRequestV1Schema.shape.managedCreation, subjectIndex: z.optional(WorkflowRunTriageSubjectIndexV1Schema), sourceArtifactId: z.optional(z.nullable(WorkflowDefinitionIdV1Schema)), repositoryWorkflowLookupKey: z.optional(RepositoryWorkflowLookupKeyV1Schema), visibleTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))), executionAdmission: z.optional(WorkflowRunExecutionAdmissionV1Schema), recipientKeyEnvelopes: z.optional(WorkflowRunRecipientKeyEnvelopesV1Schema), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, acceptedEnvelope: WorkflowRunStoredEnvelopeStringSchema, displayEnvelope: z.optional(z.string().check(z.minLength(1))), hasCleanup: z.optional(z.boolean()), resultDelivery: z.optional(WorkflowRunOnCompleteV1Schema), discussionTargetSessionIds: z.optional(z.array(z.string().check(z.minLength(1)))), discussionRoundPattern: z.optional(DiscussionRoundOutcomeV1Schema.shape.pattern) }),
    z.strictObject({ operation: z.literal("initialize"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, rootInvocation: z.strictObject({ id: z.string().check(z.minLength(1)), contentEnvelope: WorkflowRunStoredEnvelopeStringSchema, destinationWrites: z.optional(z.array(WorkflowRunDestinationWriteV1Schema)) }), rootLifecycle: z.optional(z.literal("running")), ...PrivateFirstStartShape }),
    z.strictObject({ operation: z.literal("accepted-snapshot.resolve"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), automationId: z.string().check(z.minLength(1)), originSessionId: z.optional(z.string().check(z.minLength(1))), resultDelivery: z.optional(z.strictObject({ kind: z.literal("originating_session") })), sourceArtifactId: z.optional(z.nullable(WorkflowDefinitionIdV1Schema)), repositoryWorkflowLookupKey: z.optional(RepositoryWorkflowLookupKeyV1Schema), visibleTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))), recipientKeyEnvelopes: z.optional(WorkflowRunRecipientKeyEnvelopesV1Schema), expectedAttempt: z.number().check(z.int(), z.nonnegative()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, definitionEnvelope: z.string().check(z.minLength(1)), acceptedEnvelope: WorkflowRunStoredEnvelopeStringSchema, displayEnvelope: z.optional(z.string().check(z.minLength(1))), hasCleanup: z.optional(z.boolean()), ...PrivateFirstStartShape }),
    z.strictObject({ operation: z.literal("get"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), projection: z.optional(z.enum(['control', 'revision'])), prepareAdmission: z.optional(WorkflowRunAdmissionPreparationInputV1Schema), includeUsage: z.optional(z.literal(true)), retainedHistory: z.optional(z.literal(true)) }),
    z.strictObject({ operation: z.literal("wait"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), conditions: z.optional(WorkflowRunWaitConditionsV1Schema), timeoutSeconds: z.optional(z.literal(0)), afterRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())) }),
    z.strictObject({ operation: z.enum(["pause", "resume"]), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()) }),
    extend(WorkflowRunCancelRequestV1Schema, { operation: z.literal("cancel"), publisherMachineId: z.optional(z.string().check(z.minLength(1))) }),
    extend(WorkflowRunListStorageOperationSchema, { retainedHistory: z.optional(z.literal(true)) }),
    z.strictObject({ operation: z.literal("summaries"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), request: WorkflowRunSummariesRequestV1Schema, pageByteLimit: PageByteLimitSchema }),
    z.strictObject({ operation: z.literal("delivery.pull"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), originSessionId: z.string().check(z.minLength(1)), cursor: z.optional(z.string()), limit: z.optional(z.number().check(z.int(), z.positive(), z.int())), pageByteLimit: PageByteLimitSchema }),
    z.strictObject({ operation: z.literal("delivery.ack"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), revision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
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
        key: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
    }),
    InvocationFactOperationSchema,
    z.strictObject({ operation: z.literal("invocations.publish_draft"), ...InvocationContentWriteShape }),
    z.strictObject({ operation: z.literal("invocations.complete_review"), ...InvocationContentWriteShape, mode: z.enum(["use_result", "generate", "withdraw"]) }),
    z.strictObject({ operation: z.literal("usage.month"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()) }),
    z.strictObject({ operation: z.literal("usage.settle"), publisherMachineId: z.string().check(z.minLength(1)),
        runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative()),
        observation: WorkflowPaidWorkObservationV1Schema }),
    z.strictObject({ operation: z.literal("transition"), publisherMachineId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, state: WorkflowRunStateV1Schema, errorCode: WorkflowRunSummaryV1Schema.shape.errorCode, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, resultEnvelope: z.optional(z.nullable(WorkflowRunStoredEnvelopeStringSchema)), custodyState: z.optional(z.enum(["pending", "settled"])), settleCustodyWhenClear: z.optional(z.literal(true)), discussionRound: z.optional(WorkflowDiscussionRoundProgressV1Schema), invocationTransitions: z.optional(z.array(z.strictObject({ id: z.string().check(z.minLength(1)), expectedLifecycle: WorkflowInvocationLifecycleV1Schema, lifecycle: WorkflowInvocationLifecycleV1Schema, expectedContentRevision: z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)) }))) }),
    z.strictObject({ operation: z.literal("invocations.recover"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()), accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema, checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema, recoveries: z.array(z.strictObject({ invocationId: z.string().check(z.minLength(1)), newInvocationId: WorkflowInvocationRecordIdSchema, contentEnvelope: WorkflowRunStoredEnvelopeStringSchema })).check(z.minLength(1)) }),
    z.strictObject({ operation: z.literal("delete"), publisherMachineId: z.optional(z.string().check(z.minLength(1))), runId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()) }),
]));

export function registerWorkflowRunStorageRoutes(
    app: Fastify,
    dependencies: AutomationWorkerPublisherDependencies = DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
): void {
    app.post('/v3/automations/runs/:runId/requester-custody-unavailable', {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ runId: z.string().check(z.minLength(1)) }),
            body: z.strictObject({ machineId: z.string().check(z.minLength(1)) }) },
    }, async (request, reply) => {
        const publisher = await resolveWorkflowAutomationWorkerPublisher({ dependencies,
            accountId: request.userId, request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/requester-custody-unavailable`,
            machineId: request.body.machineId, runId: request.params.runId, purpose: 'custody_refusal' });
        if (!publisher) return reply.code(401).send(null);
        const lifecyclePoolSelections = app.machineDaemonPresence
            ? await prepareWorkflowRunLifecyclePoolSelections({ runId: request.params.runId,
                io: app.machineDaemonPresence })
            : undefined;
        await recordWorkflowRequesterCustodyUnavailable({ runId: request.params.runId,
            machineId: publisher.machineId, installationId: publisher.machineInstallationId, lifecyclePoolSelections });
        return { recorded: true };
    });
    app.post(PATH, { preHandler: app.authenticate, config: { allowAdmittedRemoteMcpAction: WORKFLOW_RUN_CANCEL_ACTION_ID_V1 }, schema: { body: OperationSchema } }, async (request, reply) => {
        const body = request.body;
        const executorOperation = isWorkflowRunExecutorStorageOperationV1(body.operation);
        const publisherMachineId = 'publisherMachineId' in body ? body.publisherMachineId : undefined;
        const externalAction = request.externalActionExecutionAuthorized === true;
        const internalCancel = request.admittedInternalActionId === WORKFLOW_RUN_CANCEL_ACTION_ID_V1;
        if (internalCancel && body.operation !== 'cancel') {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        if (body.operation === 'admit' && body.subjectIndex && (!externalAction
            || request.externalActionEffectActionId !== WORKFLOW_RUN_START_ACTION_ID_V1)) {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        if (!executorOperation && !externalAction && !internalCancel && !request.restrictedMachineRunAdmission
            && isRestrictedAuthTokenKind(request.authTokenKind)) {
            return reply.code(401).send(null);
        }
        const signedRoot = request.externalActionExecutionAuthorizationBinding;
        const lookupGrant = request.apiTokenPrincipal?.grant ?? (signedRoot && !('authentication' in signedRoot) ? signedRoot.grant : undefined);
        const repositoryWorkflowLookupKey = (body.operation === 'admit' || body.operation === 'accepted-snapshot.resolve')
            && !request.restrictedMachineRunAdmission
            && (!signedRoot || (signedRoot.custodianAccountId === request.userId && !isRestrictedWorkflowStartBindingV1(signedRoot)))
            && (!lookupGrant || !isApiTokenGrantRestrictedV1(lookupGrant))
            ? body.repositoryWorkflowLookupKey : undefined;
        const pressedWorkflowStart = body.operation === 'admit' ? body.pressedWorkflowStart : undefined;
        const pressedWorkflowEnvelope = body.operation === 'admit' ? body.pressedWorkflowEnvelope : undefined;
        const pressedAdmission = body.operation === 'admit' && signedRoot !== undefined
            && isRestrictedWorkflowStartBindingV1(signedRoot);
        if (Boolean(pressedWorkflowStart) !== pressedAdmission
            || pressedWorkflowStart && (!externalAction || request.externalActionEffectActionId !== WORKFLOW_RUN_START_ACTION_ID_V1
                || pressedWorkflowStart.token !== request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
                || !sameStrictJsonValue(pressedWorkflowStart.binding, signedRoot)
                || publisherMachineId !== signedRoot?.machineId)
            || pressedWorkflowEnvelope && (!pressedAdmission || signedRoot?.accountEncryptionMode !== 'plain'
                || !pressedWorkflowEnvelope.workflowRunProviderSignIns
                || computeExternalActionRequestEnvelopeDigestV1(pressedWorkflowEnvelope) !== signedRoot.requestEnvelopeDigest)) {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        let signedPublisher: ExactAutomationWorkerPublisher | undefined;
        if (executorOperation && !pressedAdmission) {
            if (publisherMachineId === undefined) return reply.code(401).send(null);
            const publisher = request.restrictedMachineRunAdmission?.publisher ?? await resolveWorkflowAutomationWorkerPublisher({
                dependencies,
                accountId: request.userId,
                request,
                path: PATH,
                machineId: publisherMachineId,
                ...('runId' in body && body.runId ? { runId: body.runId } : {}),
                ...(body.operation === 'admit' ? { purpose: 'admission' as const }
                    : body.operation === 'accepted-snapshot.resolve' || body.operation === 'usage.month'
                        ? { purpose: 'first_start' as const } : {}),
            });
            if (!publisher) return reply.code(401).send(null);
            signedPublisher = publisher;
            if (body.operation === "admit" && body.machineId !== publisher.machineId) {
                return reply.code(422).send({ error: "target_unavailable" });
            }
        }
        try {
            // Carry only server-verified credential facts; the strict body cannot supply Team authority.
            const authentication = request.authAuthority ? readTeamOperationAuthenticationFromRequest(request) : undefined;
            const readArtifactAuthentication = () => request.authAuthority ? readSessionAccessAuthenticationFromRequest(request) : undefined;
            if ('retainedHistory' in body && body.retainedHistory
                && (publisherMachineId !== undefined || readArtifactAuthentication()?.verifiedPresentAccountCredential !== true
                    || body.operation === 'get' && (body.prepareAdmission || body.projection))) {
                throw new WorkflowRunAccessError('run_access_denied');
            }
            const lifecyclePoolSelections = app.machineDaemonPresence && (
                body.operation === 'accepted-snapshot.resolve' || body.operation === 'pause' || body.operation === 'resume'
                || body.operation === 'cancel' || body.operation === 'origin-input.withdrawn'
                || body.operation === 'invocations.publish_draft' || body.operation === 'invocations.complete_review'
                || body.operation === 'transition' || body.operation === 'invocations.recover' || body.operation === 'invocations.record_admission')
                ? await prepareWorkflowRunLifecyclePoolSelections({ runId: body.runId,
                    io: app.machineDaemonPresence })
                : undefined;
            switch (body.operation) {
                case 'origin-input.home': {
                    if (!signedPublisher || signedPublisher.machineId !== body.publisherMachineId) return reply.code(401).send(null);
                    return await sendWorkflowHomeOriginInput({
                        accountId: request.userId, runId: body.runId, machineId: signedPublisher.machineId,
                        installationId: signedPublisher.machineInstallationId, input: body.input, cancel: body.cancel,
                        authentication: readSessionAccessAuthenticationFromRequest(request),
                        openPublisher: app.openHomeCloudPublisher, cancelTurn: app.cancelHomeCloudTurn,
                        reportPublicationFailure() { request.log.warn('Home Workflow input publication failed'); },
                    });
                }
                case 'discussion.canvas.create': {
                    if (body.runId !== body.source.result.runId) {
                        return reply.code(403).send({ error: 'discussion_workflow_producer_mismatch' });
                    }
                    const input = { actorAccountId: request.userId,
                        authentication: readSessionAccessAuthenticationFromRequest(request),
                        request: body.request, producer: body.producer,
                        workflowCanvasCreation: { source: body.source } };
                    const result = await inTx(tx => createDiscussionInTx(tx, input), {
                        prepare: () => prepareDiscussionCreationMutationAccounts(input),
                    });
                    return result.ok ? result.value : reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
                }
                case "run-key.census": return await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, { ...body, actorAccountId: request.userId, authentication, artifactAuthentication: readArtifactAuthentication() }), { transactionClass: "workflow-run-key-census" });
                case "run-key.commit": return await inTx(tx => commitWorkflowRunRecipientKeyEnvelopesInTx(tx, { ...body, actorAccountId: request.userId, authentication: readArtifactAuthentication() }), { transactionClass: "workflow-run-key-commit" });
                case "admit": {
                    const root = request.externalActionExecutionAuthorizationBinding;
                    const workflowRequesterConfirmation = root?.workflowRequesterConfirmation;
                    const requesterConfirmation = root && workflowRequesterConfirmation ? { ...root, workflowRequesterConfirmation } : undefined;
                    const continuation = root?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? root.managedContinuation : undefined;
                    const heldCreation = continuation && !continuation.controller ? continuation : undefined;
                    return await admitWorkflowRun({ accountId: request.userId, runId: body.runId, requesterConfirmation, pressedWorkflowStart, brokerRental: pressedWorkflowStart?.binding.workflowRequesterConfirmation?.brokerRental,
                        workflowRunProviderSignIns: pressedWorkflowEnvelope?.workflowRunProviderSignIns, requireOwnedAdmission: !root && !request.restrictedMachineRunAdmission, origin: body.origin, machineId: body.machineId, heldCreation, ...(body.managedCreation ? { managedCreation: body.managedCreation } : {}), subjectIndex: body.subjectIndex, sourceArtifactId: body.sourceArtifactId, repositoryWorkflowLookupKey, visibleTeamId: body.visibleTeamId, executionAdmission: body.executionAdmission, authentication, artifactAuthentication: readArtifactAuthentication(), recipientKeyEnvelopes: body.recipientKeyEnvelopes, accountCurrentness: body.accountCurrentness, acceptedEnvelope: body.acceptedEnvelope, hasCleanup: body.hasCleanup, ...(body.displayEnvelope ? { displayEnvelope: body.displayEnvelope } : {}), ...(body.discussionRoundPattern ? { discussionRoundPattern: body.discussionRoundPattern } : {}), ...(body.resultDelivery ? { resultDelivery: body.resultDelivery } : {}), ...(body.discussionTargetSessionIds ? { discussionTargetSessionIds: body.discussionTargetSessionIds } : {}), ...(body.origin.discussion ? { discussionAuthentication: readSessionAccessAuthenticationFromRequest(request) } : {}) }, await readRequestHomeEnv(request));
                }
                case "invocations.record_admission":
                    return await recordWorkflowTriggerAdmission({ ...body, accountId: request.userId,
                        machineId: body.publisherMachineId, lifecyclePoolSelections });
                case "invocations.read_admission":
                    return await readPrivateWorkflowTriggerAdmission({ ...body, accountId: request.userId,
                        machineId: body.publisherMachineId });
                case "initialize": return await initializeWorkflowRunExecution({ accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId, parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, checkpointEnvelope: body.checkpointEnvelope, rootInvocation: body.rootInvocation, restrictedRunGrant: body.restrictedRunGrant, ...(body.rootLifecycle ? { rootLifecycle: body.rootLifecycle } : {}) });
                case "accepted-snapshot.resolve":
                    return await resolveAutomationWorkflowAcceptedSnapshot({ accountId: request.userId, runId: body.runId, automationId: body.automationId, machineId: body.publisherMachineId, originSessionId: body.originSessionId, resultDelivery: body.resultDelivery, sourceArtifactId: body.sourceArtifactId, repositoryWorkflowLookupKey, visibleTeamId: body.visibleTeamId, authentication, artifactAuthentication: readArtifactAuthentication(), recipientKeyEnvelopes: body.recipientKeyEnvelopes, expectedAttempt: body.expectedAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, definitionEnvelope: body.definitionEnvelope, acceptedEnvelope: body.acceptedEnvelope, hasCleanup: body.hasCleanup, lifecyclePoolSelections, restrictedRunGrant: body.restrictedRunGrant, ...(body.displayEnvelope ? { displayEnvelope: body.displayEnvelope } : {}) });
                case "get": {
                    const artifactAuthentication = readArtifactAuthentication();
                    const actor = { accountId: request.userId, runId: body.runId, authentication: artifactAuthentication };
                    if (body.projection) return await getWorkflowRunControl({ ...actor, projection: body.projection });
                    try { return await getWorkflowRun({ ...actor, retainedHistory: body.retainedHistory,
                        ...(body.includeUsage ? { includeUsage: true } : {}),
                        ...(request.restrictedMachineRunAdmission?.pressedRun ? { forPressedRunner: true } : {}) }); }
                    catch (error) {
                        if (!(error instanceof WorkflowRunServiceError) || error.code !== "run_not_found" || !body.prepareAdmission) throw error;
                        // The same census owner authorizes the source and Team audience.
                        // Admission still validates currentness and recipient bindings.
                        const keyCensus = await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, {
                            ...body.prepareAdmission, runId: body.runId, actorAccountId: request.userId, authentication, artifactAuthentication,
                        }), { transactionClass: "workflow-run-key-census" });
                        return { run: null, keyCensus };
                    }
                }
                case "wait": {
                    const controller = new AbortController();
                    const abort = () => controller.abort(new Error("workflow_wait_caller_aborted"));
                    request.raw.once("aborted", abort);
                    reply.raw.once("close", abort);
                    try {
                        return await waitWorkflowRun({
                            accountId: request.userId,
                            runId: body.runId,
                            authentication: readArtifactAuthentication(),
                            ...(body.conditions === undefined ? {} : { conditions: body.conditions }),
                            ...(body.timeoutSeconds === undefined ? {} : { timeoutSeconds: body.timeoutSeconds }),
                            ...(body.afterRevision === undefined ? {} : { afterRevision: body.afterRevision }),
                            signal: controller.signal,
                        });
                    } finally {
                        request.raw.off("aborted", abort);
                        reply.raw.off("close", abort);
                    }
                }
                case "pause": return await pauseWorkflowRun({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "resume": return await resumeWorkflowRunBoundary({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "cancel": {
                    const input = { accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections };
                    return body.machineId ? await cancelWorkflowRunAsMachineOwner({ ...input, machineId: body.machineId }) : await cancelWorkflowRun(input);
                }
                case "list": return await listStoredWorkflowRuns(request.userId, body, readArtifactAuthentication(), body.retainedHistory);
                case "summaries": return await readStoredWorkflowRunSummaries(request.userId, body.request, body.pageByteLimit, readArtifactAuthentication());
                case "delivery.pull": return await pullWorkflowRunOriginDelivery({ accountId: request.userId, originSessionId: body.originSessionId, ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), pageByteLimit: body.pageByteLimit });
                case "delivery.ack": return await ackWorkflowRunOriginDelivery({ accountId: request.userId, runId: body.runId, revision: body.revision });
                case "read_state.set": return await setWorkflowRunReadState({ accountId: request.userId, runId: body.runId, revision: body.revision, failedAt: body.failedAt, authentication: readArtifactAuthentication() });
                case "origin-input.withdrawn": return await recordWorkflowRunOriginInputWithdrawn({ accountId: request.userId, originSessionId: body.originSessionId, runId: body.runId, invocationRecordId: body.invocationRecordId, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, lifecyclePoolSelections });
                case "recovery.list": return await listWorkflowRunsForRecovery({ accountId: request.userId, machineId: body.publisherMachineId, ...(body.runId ? { runId: body.runId } : {}), ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), pageByteLimit: body.pageByteLimit });
                case "invocations.list": return await listWorkflowRunInvocations({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), retainedHistory: body.retainedHistory, ...(body.knownProgressRevisions === undefined ? {} : { knownProgressRevisions: body.knownProgressRevisions }), ...(body.knownContentRevisions === undefined ? {} : { knownContentRevisions: body.knownContentRevisions }), ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), ...(body.invocationId !== undefined ? { invocationId: body.invocationId } : {}), ...(body.invocationIds !== undefined ? { invocationIds: body.invocationIds } : {}), ...(body.parentRecordId !== undefined ? { parentRecordId: body.parentRecordId } : {}), ...(body.parentRecordIds !== undefined ? { parentRecordIds: body.parentRecordIds } : {}), ...(body.memberOrdinal !== undefined ? { memberOrdinal: body.memberOrdinal } : {}), ...(body.lifecycles ? { lifecycles: body.lifecycles } : {}), ...(body.progressEnvelopes ? { progressEnvelopes: body.progressEnvelopes } : {}), pageByteLimit: body.pageByteLimit });
                case "invocations.admit": {
                    const admission = {
                        accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                        parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision,
                        accountCurrentness: body.accountCurrentness, cancelCleanup: body.cancelCleanup,
                        checkpointEnvelope: body.checkpointEnvelope,
                        invocations: body.invocations.map((item) => ({
                            id: item.id, sequence: BigInt(item.sequence), parentRecordId: item.parentRecordId,
                            memberOrdinal: BigInt(item.memberOrdinal),
                            ...(item.lifecycle ? { lifecycle: item.lifecycle } : {}), contentEnvelope: item.contentEnvelope,
                            ...(item.replaces ? { replaces: { id: item.replaces.id, attempt: BigInt(item.replaces.attempt),
                                contentRevision: BigInt(item.replaces.contentRevision) } } : {}),
                        })),
                    };
                    return await admitWorkflowInvocations(admission);
                }
                case "invocations.get": return await getWorkflowRunInvocation({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), retainedHistory: body.retainedHistory, invocationId: body.invocationId });
                case "invocations.current": return await getCurrentWorkflowRunInvocation({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), parentRecordId: body.parentRecordId, memberOrdinal: BigInt(body.memberOrdinal) });
                case "usage.month": return await readWorkflowPaidWorkMonth({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt,
                });
                case "usage.settle": return await settleWorkflowPaidWork({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt, observation: body.observation,
                });
                case "observation.reserve": return await reserveWorkflowRunObservation({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt, accountCurrentness: body.accountCurrentness, key: body.key,
                });
                case "invocations.fact": {
                    const { machineDaemonPresence: io } = app;
                    const prepareLifecyclePools = io
                        ? () => prepareWorkflowRunLifecyclePoolSelections({ runId: body.runId, io })
                        : undefined;
                    const fact = { accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                        accountCurrentness: body.accountCurrentness, cancelCleanup: body.cancelCleanup, invocationId: body.invocationId,
                        invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), expectedLifecycle: body.expectedLifecycle,
                        lifecycle: body.lifecycle, contentEnvelope: body.contentEnvelope,
                        ...(body.destinationWrites ? { destinationWrites: body.destinationWrites } : {}),
                        ...(body.discussionRound ? { discussionRound: body.discussionRound } : {}) };
                    if (body.expectedRevision !== undefined && body.resolution !== undefined) {
                        return await commitWorkflowInvocationFact({ ...fact, expectedRevision: body.expectedRevision, resolution: body.resolution }, prepareLifecyclePools);
                    }
                    if (body.parentAttempt === undefined || body.resolution === "root_list_progress") throw new WorkflowRunServiceError("invalid_input");
                    return await commitWorkflowInvocationFact({ ...fact, parentAttempt: body.parentAttempt,
                        ...(body.resolution ? { resolution: body.resolution } : {}),
                        ...(body.frontier ? { frontier: body.frontier } : {}),
                        ...(body.rootProgress ? { rootProgress: {
                            invocationId: body.rootProgress.invocationId,
                            invocationAttempt: BigInt(body.rootProgress.invocationAttempt),
                            expectedContentRevision: BigInt(body.rootProgress.expectedContentRevision),
                            expectedLifecycle: body.rootProgress.expectedLifecycle,
                            contentEnvelope: body.rootProgress.contentEnvelope,
                            ...(body.rootProgress.destinationWrites ? { destinationWrites: body.rootProgress.destinationWrites } : {}),
                        } } : {}) }, prepareLifecyclePools);
                }
                case "invocations.publish_draft": return await publishWorkflowInvocationDraft({ ...body, accountId: request.userId, invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), artifactAuthentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "invocations.complete_review": return await completeWorkflowInvocationReview({ ...body, accountId: request.userId, authentication, invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), artifactAuthentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "transition": return await transitionWorkflowRun({ accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId, parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, state: body.state, lifecyclePoolSelections, ...(body.errorCode !== undefined ? { errorCode: body.errorCode } : {}), checkpointEnvelope: body.checkpointEnvelope, ...(body.discussionRound ? { discussionRound: body.discussionRound } : {}), ...(body.resultEnvelope !== undefined ? { resultEnvelope: body.resultEnvelope } : {}), ...(body.custodyState ? { custodyState: body.custodyState } : {}), ...(body.settleCustodyWhenClear ? { settleCustodyWhenClear: true } : {}), ...(body.invocationTransitions ? { invocationTransitions: body.invocationTransitions.map((item) => ({ ...item, expectedContentRevision: BigInt(item.expectedContentRevision) })) } : {}) });
                case "invocations.recover": return await recoverWorkflowInvocations({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, checkpointEnvelope: body.checkpointEnvelope, lifecyclePoolSelections, recoveries: body.recoveries.map((item) => ({ invocationId: item.invocationId, newInvocationId: item.newInvocationId, contentEnvelope: item.contentEnvelope })) });
                case "delete": return await deleteWorkflowRun({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision });
            }
        } catch (error) {
            if (error instanceof WorkflowRunAccessError) {
                return reply.code(error.code === "run_not_found" ? 404 : error.code === "run_access_denied" ? 403 : error.code === "currentness_conflict" ? 409 : 422).send({ error: error.code });
            }
            if (error instanceof WorkflowStoredContentError) return reply.code(422).send({ error: error.code });
            const prisma = getActivePrismaRuntime();
            if (error instanceof prisma.PrismaClientKnownRequestError
                || error instanceof prisma.PrismaClientUnknownRequestError
                || error instanceof prisma.PrismaClientInitializationError
                || error instanceof prisma.PrismaClientRustPanicError
                || isTransactionStorageError(error)) {
                // Keep operational failures distinct from unreadable private content.
                // Unexpected application errors still reach the global error owner.
                log({ module: "workflow-storage", level: "error", operation: body.operation,
                    errorCode: "code" in error ? error.code : error.name }, "Workflow storage is unavailable");
                return reply.code(503).send({ error: readDatabaseErrorCode(error) ?? "storage_unavailable" });
            }
            if (!(error instanceof WorkflowRunServiceError)) throw error;
            const status = error.code === "run_not_found" ? 404 : error.code === "run_access_denied" ? 403 : (error.code === "currentness_conflict" || error.code === "approval_stale" || error.code === "workflow_requester_confirmation_required" || error.code === "feature_disabled") ? 409 : 422;
            return reply.code(status).send({ error: error.code,
                ...(error.code === 'recipient_key_unavailable' ? { nextStep: WORKFLOW_RUN_RECIPIENT_KEY_NEXT_STEP_V1 } : {}),
                ...(error.preExecutionFailure === undefined ? {} : { preExecutionFailure: error.preExecutionFailure }) });
        }
    });
}
