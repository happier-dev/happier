import { keepScopedWorkflowOriginReportInTx } from './scopedWorkflowOriginReport';
import { clearScopedWorkflowOriginReportsInTx } from './scopedWorkflowOriginReportGrantStorage';
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { openWorkflowResultRecipientStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { hasOutstandingWorkflowResult, workflowDeliveryRecipient, workflowDeliveryResultConditions, workflowResultRecipient, workflowResultRecipientArms, workflowResultRecipientSelect, workflowResultRecipientWhere } from './workflowResultRecipient';
import { mayInjectSessionContextInTx } from '@/app/session/access/sessionContextInjection';
import { assertSessionCapabilityInTx, resolveEffectiveSessionAccessForSessionsInTx } from '@/app/session/access/sessionAccess';
import { isDeepStrictEqual } from 'node:util';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { WorkflowCheckReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { BrokerDataViewSealedReadingV1Schema, projectBrokerDataViewReadingV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { executeWorkflowRunOnStopInTx, readWorkflowRunOnStop } from './runs/workflowRunOnStop';
import type { WorkflowRunReadingEntryV1, WorkflowRunReadingsRequestV1, WorkflowRunReadingsResultV1 } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { hostedAlertObservationEvent, hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { workflowResultFollowsRunV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowStarterOriginV1Schema, type WorkflowStarterOriginV1 } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { WORKFLOW_RUN_REVISION_MEMBER_ORDINAL_V1, isWorkflowRunRevisionRecordV1, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionRecordV1, type WorkflowRunRevisionRangeV1, type WorkflowRunRevisionSubmissionV1, WORKFLOW_ADMISSION_REVIEW_SLOT_V1, isWorkflowAdmissionReviewInvocationV1, isWorkflowActionApprovalInvocationV1, workflowAdmissionReviewIdV1, type WorkflowPaidWorkObservationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { serializeUsageCostUsd } from '@happier-dev/protocol/usage/usageMoney';
import { readSettledPaidAutomaticWorkMonthInTx, readWorkflowRunUsageInTx } from '@/app/usage/usageQueryService';
import type { WorkSpendingLimitDateRange, WorkflowScheduleSpendingUsageV1, WorkSpendingLimitRunUsageV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { recordWorkflowPaidWorkUsageInTx } from '@/app/usage/usageWriteService';
import { listAutomationTriggerDispositionsInSnapshot, readRecoveryRotatedScheduleSignInsInTx,
    RECOVERY_ROTATED_SCHEDULE_REASON } from "@/app/automations/automationTriggerDispositionStore";
import { readSharedWorkflowTriggerAudienceInTx } from '@/app/automations/automationSharedWorkflowSummaries';
import type { AutomationV3WorkerClaimRequest } from '@happier-dev/protocol/automations/automationApiV3';
import {
    verifyRestrictedWorkflowClaimGrantInTx,
} from '@/app/automations/automationArmingGrant';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { WORKFLOW_PR_HEAD_UNAVAILABLE_V1, WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1, WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1, WORKFLOW_RUN_MACHINE_ENDED_V1, WORKFLOW_RUN_REQUESTER_MACHINE_ACCESS_REDUCED_V1, type WorkflowRunMachineEndCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { serializeMachinePresence } from '@/app/machines/machineSerialization';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { WorkflowRunDestinationWriteV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { canObserveLostWorkflowActionOperationV1 } from '@happier-dev/protocol/workflows';
import { WORKFLOW_RUN_WORKER_REPORT_STATES_V1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1, readKeysetCursorTextV1, readKeysetCursorTimeV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isRestrictedWorkflowStartBindingV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { BrokerRentalWorkflowRunV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { readPressedManualBrokerRentalWorkflowInTx } from '@/app/automations/manualBrokerRentalWorkflow';
import { readPressedWorkflowSignInsRefusal, storePressedWorkflowRunAssignment, type PressedWorkflowSignInsRefusal } from './pressedWorkflowRunAdmission';
import { ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT, projectAdmittedExternalActionMachineFromRow } from '@/app/auth/externalActionHandoffAdmission';
import { measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '@happier-dev/protocol/actions/externalActionLimits';
import { createWorkflowRunUsageAccumulatorV1, isTerminalWorkflowInvocationLifecycleV1, projectWorkflowBigIntV1, WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1, WorkflowSkippedReasonV1Schema, type WorkflowInvocationLifecycleV1, type WorkflowRunOriginV1, type WorkflowRunSummaryV1, type WorkflowRunLastStartedSummaryV1, type WorkflowSkippedReasonV1, type WorkflowUsageV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
export {
    resolveWorkflowOverlapAdmissionV1,
    encodeScheduleTriggerPolicyEnvelopeV1,
    decodeScheduleTriggerPolicyEnvelopeV1,
    type WorkflowOverlapAdmissionResultV1,
    type WorkflowActiveRunSnapshotV1,
    type ScheduleTriggerPolicyV1,
} from './workflowPreflightAndDedupe';
import { attributeWorkflowReviewUpdateV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { isAutomationRunPreExecutionFailureDetailCodeV1, parseAutomationRunFailureDetailStoredEnvelopeV1, validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1,
    type AutomationRunPreExecutionFailureDetailCodeV1, type AutomationRunPreExecutionFailureV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { parseAutomationRunExecutionRecipeV1, validateAutomationRunExecutionRecipeOuterV1 }
    from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { toAutomationRunExecutionInputV1Origin } from '@happier-dev/protocol/automations/automationApiV3';
import { projectAutomationAccountCurrentnessWitnessV1, sameAutomationAccountContentIdentityV1, type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { WorkflowRunListRequestV1Schema, WorkflowRunAutomationSummariesRequestV1Schema, WorkflowRunCombinedSummariesRequestV1Schema, workflowActivityDisplayRunIdsV1, WORKFLOW_ACTIVITY_TRIGGER_KINDS_V1,
    type WorkflowRunListRequestV1, type WorkflowRunSummariesResultV1, type WorkflowRunRepositorySummariesResultV1, type WorkflowRunRepositorySummariesRequestV1,
    type WorkflowRunSourceSummariesResultV1, type WorkflowRunAutomationSummariesResultV1, type WorkflowRunCombinedSummariesResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { Prisma } from "@prisma/client";
import { WorkflowDirectRunAdmissionIdV1Schema, WorkflowInvocationRecordIdSchema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { isWorkflowDraftPublicationLifecycleV1, type WorkflowInvocationFactResultV1Schema, isWorkflowInvocationInAttentionV1, WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1, WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import type { WorkflowRunExecutionAdmissionV1, WorkflowRunRecipientKeyEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { type WorkflowRunWaitConditionV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { admitWorkflowRunExecutionInTx, resolveWorkflowRunAdmissionRecipientAccountIdsInTx, resolveWorkflowRunAdmissionVisibilityInTx, storeWorkflowRunInitialKeyEnvelopesInTx, assertWorkflowDiscussionAdmissionInTx, workflowInvocationObservationRunWhere, workflowRunConsentSourceSelect, readWorkflowRunConsentFor } from "./workflowRunAccess";
import { isWorkerLeaseActive, isWorkerLeaseExpired, workerLeaseActiveWhere, workerLeaseExpiredWhere } from "@/app/workers/workerLeaseContract";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { acknowledgeEndedRunStepsInTx } from "@/app/session/personal/readState";
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { SessionManagedCreationV1Schema, type SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { WorkflowRunUpdateKindV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { ForwardWorkflowRunRevision } from '@/app/api/socket/workflowRunRevisionDispatcher';
import type { WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { submitRunAlert } from '@/app/activity/remoteAlerts/submitRunAlert';
import { applyManagedCreationScopeEndInTx, bindManagedCreationScopeRetentionInTx, endWorkflowPoolManagedCreationScopesInTx, hasOwnBrokerComputerInTx, settleHeldRunStartInTx, validateManagedCreationBirthInTx } from '@/app/machines/managed/managedCreationBirth';
import { isServerFeatureEnabledForHome, type HomeConfigSource } from "@/app/features/catalog/serverFeatureGate";
import { captureWorkflowPoolFundingInTx } from '@/app/machines/pools/machinePoolPresetMembers';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { buildMachineAdmissionFactsSelect, isMachineOwnedByAccountInTx, resolveEffectiveMachineAccessClassInTx, resolveMachineAdmissionFromFactsInTx } from '@/app/machines/machineAccess';
import { withdrawWorkflowRunTasksInTx } from '@/app/session/pending/pendingMessageService';
import { publishNextRunOfPresetComputerWakesInTx, publishQueuedAutomationRuleMachineWakesInTx, publishQueuedRunWakesInTx, publishWorkflowRunMachineWakeInTx } from './workflowRunMachineRouting';
import { occupiesAutomationRuleSlot } from '@/app/automations/automationRunClaimEligibility';
import { publishDeletedWorkflowRunsFollowWakesInTx, readWorkflowRunsFollowAudienceInTx } from '@/app/session/follow/changes';
import { readWorkflowRunFrontierContinuationsInTx } from './workflowRunFrontierContinuation';
import { workflowRunRevisionSlot } from './workflowRunRevisionSlot';

import { markAccountProjectionChanges, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { acquireWorkflowPublicationLocksInTx, acquireWorkflowRunOwnerPublicationLocksInTx, getCachedWorkflowRunRecipientsInTx } from "./acquireWorkflowPublicationLocksInTx";
import type { WorkflowPublicationScope } from "./workflowPublicationAudience";
import { invalidateRunFollowDestinationsInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { prepareWorkflowStepManagerHandoverInTx } from '@/app/session/follow/sessionManagerService';
import { markAccountChangesForSessionAccounts } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";
import { publishManagedRunWakeInTx, publishManagedContextWakeInTx } from '@/app/machines/managed/managedWake';
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { automationRunCustodyTerminalWhere, readAutomationLiveCauseRunIdsTx } from "@/app/automations/automationCrudService";
import { AUTOMATION_RUN_NON_TERMINAL_STATES, AUTOMATION_RUN_RELEASED_STATES, AUTOMATION_RUN_TERMINAL_STATES, isReleasedAutomationRunState } from "@/app/automations/automationTypes";
import { readAutomationRunsWithoutMachineInTx } from "@/app/automations/automationRunMachineLoss";
import { setRunWaitForPresetComputerInTx } from "@/app/automations/automationRunClaimEligibility";
import { emitAutomationScheduleWake } from "@/app/automations/automationScheduleWake";
import { automationRunCauseSelect, automationRunWithoutExecutionWhere, standaloneWorkflowSpendingCauseWhere, isManualObservationComparison, latestObservedManualRunQuery, latestObservedTriggerRunQuery, MANUAL_OBSERVATION_COMPARISON_PENDING, manualObservationReservationKeys, releasedObservationReservationKey } from "@/app/automations/automationPersistenceSelect";
import { decodeAutomationRunCause, isAutomationCauseRow } from "@/app/automations/automationRunCauseCodec";
import { automationRunCancellationSelect, cancelAutomationRunRowTx } from "@/app/automations/automationRunCancellation";
import { cancelCloudAutomationRunInTx } from "@/app/automations/automationCloudClaimService";
import { discardSettledWorkflowRunStartMaterialInTx, keptWorkflowRunAssignmentWhere } from "./pressedWorkflowRunAdmission";
import { applyAutomationRunTerminalEffectsTx, failAutomationRunWithoutContentInTx } from "@/app/automations/automationRunSucceeded";
import { hasAutomationRunBeenTaken, tryClaimAutomationRunInTx } from '@/app/automations/automationRunClaim';
import { allowsScheduledAutomationRunScopeMove } from '@/app/automations/automationRunPresetPlacement';
import { readRetainedAutomationRunExecutionInputForWorkflowAdmission, validateAutomationStoredContentEnvelopeOuterForMode } from "@/app/automations/automationStoredContentRead";
import { db } from "@/storage/db";
import { decodeStoredText, encodeStoredText } from "@/storage/storedContent";
import { eventRouter } from "@/app/events/eventRouter";
import { afterTx, inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, isPrismaErrorCode, prismaRuntime } from "@/storage/prisma";
import { timeWebLatencyPhase } from '@/utils/webLatencyTrace';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { artifactTeamAudiencePairKey } from '@/app/artifacts/artifactTeamAudiencePairs';
import { sqlTextSetSubquery, sqlTimestampParam, storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { updateRowsFromValuesInTx } from "@/storage/updateRowsFromValues";
import { log } from '@/utils/logging/log';
import { cleanupDeletedWorkflowRunFiles, deleteWorkflowRunsWithFilesInTx } from './workflowRunFileDeletion';

import { assertKeptWorkflowStoredEnvelopeReadable, assertWorkflowStoredEnvelopeOuterForMode, readWorkflowStoredEnvelopeMode, WorkflowStoredContentError } from "./runs/storedContent";
import { workflowInvocationAttentionWhere, workflowRunAttentionWhere, workflowRunSqlIdentifier, workflowRunFailureAt, workflowRunFailureUnseen,
    readWorkflowRunAttentionIndexInTx, workflowRunCanHaveInterruptedFailure, workflowRunAttentionSql,
    workflowRunFailureUnseenSql, workflowRunInvocationAttentionSql, workflowRunSqlEnumList, workflowRunSqlEnumValue } from "./workflowRunAttention";
import type { MachineDaemonPresenceSource } from "@/app/machines/machineDaemonPresence";
import { admitWorkflowRunLifecycleAutomationRunsTx, prepareWorkflowRunLifecyclePoolSelections, type WorkflowLifecyclePoolSelections } from "@/app/automations/automationRunLifecycleAdmission";
import {
    WorkflowRunAccessError, resolveWorkflowRunAccessInTx, readWorkflowRunKeyProjectionInTx, readWorkflowRunWithKeyProjectionInTx,
    readWorkflowRunControlAccessInTx, workflowRunAccessFactsSelect, workflowRunKeyFactsSelect,
    createWorkflowRunKeyProjectionReader,
    resolveWorkflowRunVisibilityScopesInTx, workflowRunCanEdit, type WorkflowRunAccess, type WorkflowRunAudiencePair, type WorkflowRunVisibilityScope,
} from "./workflowRunAccess";
import type { WorkflowRunRecipientCensusResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { WorkflowDiscussionRoundProgressV1 } from '@happier-dev/protocol/workflows';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from "@happier-dev/protocol/actions/externalActionApi";
import type { DiscussionRoundOutcomeV1 } from '@happier-dev/protocol/discussions/models';
import { initializeDiscussionRoundOutcomeInTx, updateDiscussionRoundOutcomeInTx } from '@/app/discussions/roundOutcome';
import { resolveDiscussionContextInTx } from '@/app/discussions/access';

type WorkflowRunState = WorkflowRunSummaryV1["state"];
type WorkflowCustodyState = "pending" | "settled";
type WorkflowLifecyclePoolInput = Readonly<{ lifecyclePoolSelections?: WorkflowLifecyclePoolSelections }>;
const MAX_DATABASE_BIGINT = 9_223_372_036_854_775_807n;
// A continuation cursor, rather than an unbounded SQL `take`, carries reads
// that need more rows. This is an internal fetch bound, not a workflow quota.
const WORKFLOW_PAGE_DATABASE_BATCH_ROWS = 128;

export class WorkflowRunServiceError extends Error {
    constructor(readonly code: AutomationRunPreExecutionFailureDetailCodeV1 | "feature_disabled" | "run_not_found" | "run_access_denied" | "visible_team_not_granted" | "data_key_not_required" | "currentness_conflict" | "ineligible_state" | "custody_pending" | "content_unavailable" | "workflow_suite_answers_too_large" | "requester_custody_unavailable" | "recipient_key_unavailable" | "waiting_for_keys" | "approval_stale" | "workflow_requester_confirmation_required" | "home_sign_in_address_missing" | PressedWorkflowSignInsRefusal | typeof WORKFLOW_PR_HEAD_UNAVAILABLE_V1,
        readonly preExecutionFailure?: AutomationRunPreExecutionFailureV1,
        readonly details?: Readonly<{ reason: typeof WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1 }>) {
        super(code);
        this.name = "WorkflowRunServiceError";
    }
}

class RefusedManualBrokerWorkflowStart extends WorkflowRunServiceError {
    constructor(readonly rental: Parameters<typeof endRefusedManagedWorkflowRunStart>[0]) {
        super('currentness_conflict');
    }
}

async function withWorkflowRunAccess<T>(body: () => Promise<T>): Promise<T> {
    try { return await body(); }
    catch (error) {
        if (error instanceof WorkflowRunAccessError) throw new WorkflowRunServiceError(error.code);
        throw error;
    }
}

async function resolveWorkflowRunAccessTx(tx: Tx, input: Readonly<{ actorAccountId: string; runId: string; authentication?: SessionAccessAuthentication }>): Promise<WorkflowRunAccess> {
    return withWorkflowRunAccess(async () => {
        const access = await resolveWorkflowRunAccessInTx(tx, input);
        if (!access) throw new WorkflowRunServiceError("run_not_found");
        return access;
    });
}

const workflowRunProjectionSelect = {
    ...automationRunCauseSelect,
    id: true,
    accountId: true,
    managedCreationId: true,
    starterOrigin: true,
    sourceArtifactId: true,
    visibleTeamId: true,
    originKind: true,
    automationId: true,
    automationScopeCaptured: true,
    automationScopeSessionId: true,
    admittedPresetPlacement: true,
    ...workflowResultRecipientSelect,
    resultRecipientEnvelope: true,
    state: true,
    errorCode: true,
    revision: true,
    attempt: true,
    claimedAt: true,
    claimedByMachineId: true,
    cloudJobKind: true,
    workflowCustodyState: true,
    workflowHasCleanup: true,
    workflowOnStop: true,
    originDeliveryAckRevision: true,
    replyHandoffState: true,
    attentionSeenFailureAt: true,
    createdAt: true,
    updatedAt: true,
    finishedAt: true,
    assignments: { orderBy: { priority: "asc" as const }, take: 1, select: { machineId: true } },
    workflowInvocations: { where: { parentRecordId: null, memberOrdinal: 0n }, take: 1, select: { id: true } },
    _count: { select: { workflowInvocations: { where: { lifecycle: "waiting_for_review" } } } },
} satisfies Prisma.AutomationRunSelect;
const workflowRunListSelect = {
    // Read the large snapshot first so SQLite can reuse its overflow pages for later columns.
    workflowAcceptedSnapshotEnvelope: true,
    ...workflowRunProjectionSelect,
    startedAt: true,
    detachedOwnerCurrentness: true,
} satisfies Prisma.AutomationRunSelect;
const workflowRunTransitionRowSelect = {
    ...workflowRunProjectionSelect,
    observationReservationKey: true,
    workflowCheckpointEnvelope: true,
    workflowCheckpointEnvelopeBytes: true,
    resultEnvelope: true,
    resultEnvelopeBytes: true,
} satisfies Prisma.AutomationRunSelect;
const workflowRunSelect = {
    ...workflowRunListSelect,
    workflowCheckpointEnvelope: true,
    workflowCheckpointEnvelopeBytes: true,
    executionInputEnvelope: true,
    observationReservationKey: true,
    resultEnvelope: true,
    resultEnvelopeBytes: true,
    scheduledAt: true,
    finishedAt: true,
} satisfies Prisma.AutomationRunSelect;

/** A selector's Prisma payload with the persisted text columns narrowed to the Workflow Run domain values. */
type NarrowedWorkflowRunRow<S extends Prisma.AutomationRunSelect> = Omit<
    Prisma.AutomationRunGetPayload<{ select: S }>,
    "state"
> & {
    state: WorkflowRunState;
};
type WorkflowRunProjectionRow = NarrowedWorkflowRunRow<typeof workflowRunProjectionSelect>;
type WorkflowRunRow = Omit<WorkflowRunProjectionRow, "workflowOnStop"> & {
    workflowOnStop?: WorkflowRunProjectionRow["workflowOnStop"]; failedStepAt?: Date; invocationAttentionRequired: boolean; frontierContinuationAvailable?: boolean; hasFailedSteps?: boolean };
type WorkflowRunListRow = NarrowedWorkflowRunRow<typeof workflowRunListSelect>;
type WorkflowRunListCapturedRow = Omit<WorkflowRunListRow, "workflowAcceptedSnapshotEnvelope">
    & { workflowAcceptedSnapshotEnvelope?: string | null; workflowDisplaySummaryEnvelope?: string | null; repositoryWorkflowLookupKey?: string | null;
        failedStepAt?: Date; invocationAttentionRequired: boolean; frontierContinuationAvailable?: boolean };
type WorkflowRunTransitionRow = NarrowedWorkflowRunRow<typeof workflowRunTransitionRowSelect>;
type WorkflowRunFullRow = NarrowedWorkflowRunRow<typeof workflowRunSelect>;

export function deriveWorkflowRunAvailability(input: Readonly<{
    state: WorkflowRunState;
    workflowCustodyState: WorkflowCustodyState | null;
    hasExecution: boolean;
    frontierContinuationAvailable?: boolean;
    pendingStop?: boolean;
}>): WorkflowRunSummaryV1["availability"] {
    const { state, workflowCustodyState, hasExecution } = input;
    const terminal = AUTOMATION_RUN_TERMINAL_STATES.some((candidate) => candidate === state);
    const pause = workflowCustodyState === "pending"
        && (state === "queued" || state === "claimed" || state === "running" || state === "waiting_for_review" && hasExecution);
    const resumeBoundary = state === "paused" || state === "interrupted" && input.frontierContinuationAvailable === true;
    const restoreWorkspace = state === "interrupted" && hasExecution;
    const cancel = (!terminal && workflowCustodyState === "pending") || (terminal && input.pendingStop === true);
    const disabledReasons: WorkflowRunSummaryV1["availability"]["disabledReasons"] = [];
    if (!pause) disabledReasons.push({ operation: "pause", code: terminal ? "run_terminal" : "ineligible_state" });
    if (!resumeBoundary) disabledReasons.push({ operation: "resume_boundary", code: "ineligible_state" });
    if (!restoreWorkspace) disabledReasons.push({ operation: "restore_workspace", code: hasExecution ? "ineligible_state" : "execution_not_admitted" });
    if (!cancel) disabledReasons.push({ operation: "cancel", code: terminal ? "run_terminal" : "custody_settled" });
    if (!hasExecution) disabledReasons.push({ operation: "inspect_execution", code: "execution_not_admitted" });
    return {
        pause,
        resumeBoundary,
        restoreWorkspace,
        cancel,
        inspectExecution: hasExecution,
        disabledReasons,
    };
}

function availability(row: WorkflowRunRow): WorkflowRunSummaryV1["availability"] {
    return deriveWorkflowRunAvailability({
        state: row.state as WorkflowRunState,
        workflowCustodyState: row.workflowCustodyState,
        hasExecution: row.workflowInvocations.length > 0,
        frontierContinuationAvailable: row.frontierContinuationAvailable,
        pendingStop: readWorkflowRunOnStop(row.workflowOnStop) !== undefined,
    });
}

export function projectWorkflowRunSummary(row: WorkflowRunRow, viewerAccountId: string = row.accountId): WorkflowRunSummaryV1 {
    return projectRun(row, viewerAccountId);
}

function projectRun(row: WorkflowRunRow, viewerAccountId: string = row.accountId): WorkflowRunSummaryV1 {
    // Null until a computer is assigned: skipped times, hosted jobs, and Runs still waiting for a cloud computer or failed before it existed.
    const machineId = row.assignments[0]?.machineId ?? null;
    const state = row.state as WorkflowRunState;
    const starterOrigin = WorkflowStarterOriginV1Schema.safeParse(row.starterOrigin);
    const failureUnseen = workflowRunFailureUnseen(row, viewerAccountId);
    const interruptedFailureAt = state === "interrupted" ? workflowRunFailureAt(row, viewerAccountId) : undefined;
    const invocationAttentionRequired = state !== 'cancelled' && row.invocationAttentionRequired;
    const origin: WorkflowRunOriginV1 = row.originKind === "automation" && row.automationId
        ? { kind: "automation", automationId: row.automationId,
            ...(row.originSessionId !== null ? { originSessionId: row.originSessionId } : {}),
            cause: decodeAutomationRunCause(row) ?? undefined,
        }
        : { kind: "direct", ...(row.originSessionId !== null ? { originSessionId: row.originSessionId } : {}) };
    const isScheduleDate = origin.kind === "automation" && origin.cause?.kind === "trigger" && origin.cause.triggerKind === "schedule";
    const recipient = viewerAccountId === row.accountId ? workflowResultRecipient(row) : null;
    return {
        ...(recipient === null ? {} : { resultRecipientSessionId: recipient, resultOutstanding: hasOutstandingWorkflowResult(row) }),
        id: row.id,
        sourceArtifactId: row.sourceArtifactId,
        ...(starterOrigin.success ? { starterOrigin: starterOrigin.data } : {}),
        ownerAccountId: row.accountId,
        visibleTeamId: row.visibleTeamId,
        attentionRequired: failureUnseen || invocationAttentionRequired,
        failureUnseen,
        ...(interruptedFailureAt ? { interruptedFailureAt: interruptedFailureAt.toISOString() } : {}),
        invocationAttentionRequired,
        attentionSeenFailureAt: row.accountId === viewerAccountId ? row.attentionSeenFailureAt?.toISOString() ?? null : null,
        heldCount: state === "cancelled" ? 0 : row._count.workflowInvocations,
        origin,
        ...(origin.kind === "automation" && row.automationScopeCaptured
            ? { automationScopeSessionId: row.automationScopeSessionId } : {}),
        state,
        ...(isScheduleDate && viewerAccountId === row.accountId && (state === "queued" || state === "failed")
            ? { moveScopeEligible: allowsScheduledAutomationRunScopeMove(row) } : {}),
        ...(state === "cancelled" && isScheduleDate ? { wasTaken: hasAutomationRunBeenTaken(row) } : {}),
        ...(row.hasFailedSteps ? { hasFailedSteps: true as const } : {}),
        ...(state === "skipped" && row.errorCode !== null && WorkflowSkippedReasonV1Schema.safeParse(row.errorCode).success
            ? { skippedReason: row.errorCode as WorkflowSkippedReasonV1 }
            : {}),
        ...(row.errorCode !== null ? { errorCode: row.errorCode } : {}),
        revision: row.revision,
        machineId,
        workflowCustodyState: row.workflowCustodyState,
        ...(typeof row.workflowHasCleanup === "boolean" ? { hasCleanup: row.workflowHasCleanup } : {}),
        originDeliveryAckRevision: row.originDeliveryAckRevision,
        ...(state === "succeeded" && row.replyHandoffState === "blocked" && row.accountId === viewerAccountId
            ? { answerUndelivered: true as const } : {}),
        availability: availability(row),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        // Every Run row select carries the terminal-transition instant (`workflowRunProjectionSelect`).
        finishedAt: row.finishedAt?.toISOString() ?? null,
    };
}

const mixedRunOutcomeCandidates = [
    { state: "succeeded" },
    { state: "skipped", errorCode: "no_work" },
] as const;
const failedStepLifecycle = "failed";

function workflowRunHasFailedStepsSql(runIdColumn: "id" | "runId" = "id"): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    const eligible = mixedRunOutcomeCandidates.map(candidate => {
        const state = prismaRuntime.sql`r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", candidate.state)}`;
        return "errorCode" in candidate
            ? prismaRuntime.sql`(${state} AND r.${id("errorCode")} = ${candidate.errorCode})`
            : state;
    });
    return prismaRuntime.sql`CASE WHEN ${prismaRuntime.join(eligible, " OR ")}
        THEN CASE WHEN EXISTS (
            SELECT 1 FROM ${id("WorkflowRunInvocation")} i
            WHERE i.${id("runId")} = r.${id(runIdColumn)}
                AND i.${id("lifecycle")} = ${workflowRunSqlEnumValue("WorkflowInvocationLifecycle", failedStepLifecycle)}
        ) THEN 1 ELSE 0 END ELSE 0 END`;
}

async function readRunsWithFailedStepsInTx(tx: Tx, rows: readonly Pick<WorkflowRunProjectionRow, "id" | "state" | "errorCode">[]) {
    const ids = rows.filter(row => mixedRunOutcomeCandidates.some(candidate =>
        candidate.state === row.state && (!("errorCode" in candidate) || candidate.errorCode === row.errorCode)))
        .map(row => row.id);
    if (ids.length === 0) return new Set<string>();
    const mixed = await tx.automationRun.findMany({
        where: { id: { in: ids }, workflowInvocations: { some: { lifecycle: failedStepLifecycle } } },
        select: { id: true },
    });
    return new Set(mixed.map(row => row.id));
}

async function projectRunInTx(tx: Tx, row: NarrowedWorkflowRunRow<typeof workflowRunProjectionSelect>, viewerAccountId: string = row.accountId,
    attention?: ReadonlySet<string>): Promise<WorkflowRunSummaryV1> {
    const indexed = attention === undefined || workflowRunCanHaveInterruptedFailure(row, viewerAccountId)
        ? await readWorkflowRunAttentionIndexInTx(tx, [row], viewerAccountId) : undefined;
    const invocationAttentionRequired = (attention ?? indexed?.attentionIds)?.has(row.id) ?? false;
    const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, [row]);
    const failedSteps = await readRunsWithFailedStepsInTx(tx, [row]);
    return projectRun({ ...row, invocationAttentionRequired, failedStepAt: indexed?.failedStepTimes.get(row.id),
        frontierContinuationAvailable: continuation.has(row.id), hasFailedSteps: failedSteps.has(row.id) }, viewerAccountId);
}

async function loadAccountModeTx(tx: Tx, accountId: string, runId?: string): Promise<"plain" | "e2ee"> {
    if (runId) await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: [runId] });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content");
    if (fence.status !== "ready") {
        throw new WorkflowRunServiceError("content_unavailable");
    }
    return fence.account.currentness.encryptionMode;
}

async function readAccountModeTx(tx: Tx, accountId: string): Promise<"plain" | "e2ee"> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!account) throw new WorkflowRunServiceError("content_unavailable");
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== "ready") throw new WorkflowRunServiceError("content_unavailable");
    return currentness.currentness.encryptionMode;
}

async function loadCurrentWorkflowAccountModeTx(
    tx: Tx,
    accountId: string,
    supplied: AutomationAccountCurrentnessWitnessV1,
    runId: string,
    discussionId?: string,
    publicationScope?: Pick<WorkflowPublicationScope, "includeWatchers" | "includeFollowDestinations" | "includeManagedWakes">,
): Promise<"plain" | "e2ee"> {
    await acquireWorkflowPublicationLocksInTx(tx, {
        accountId,
        runIds: [runId],
        ...(discussionId ? { discussionId } : {}),
        ...publicationScope,
    });
    return await assertCurrentWorkflowAccountModeTx(tx, accountId, supplied);
}

async function assertCurrentWorkflowAccountModeTx(
    tx: Tx,
    accountId: string,
    supplied: AutomationAccountCurrentnessWitnessV1,
): Promise<"plain" | "e2ee"> {
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content");
    if (fence.status !== "ready") throw new WorkflowRunServiceError("content_unavailable");
    const current = projectAutomationAccountCurrentnessWitnessV1({
        mode: fence.account.currentness.encryptionMode,
        version: fence.account.version,
        contentKeyFingerprint: fence.account.contentKeyFingerprint,
    });
    if (!current || !sameAutomationAccountContentIdentityV1(supplied, current)) {
        throw new WorkflowRunServiceError("currentness_conflict");
    }
    return current.mode;
}

type OriginDeliverySignal = Readonly<{
    state: string;
    originSessionId: string | null;
    resultRecipientSessionId: string | null;
    revision: number;
    originDeliveryAckRevision: number | null;
    attention: boolean;
    invocationAttention?: boolean;
}>;

const ORIGIN_DELIVERY_SIGNAL_ROW_SELECT = {
    accountId: true,
    state: true,
    ...workflowResultRecipientSelect,
    revision: true,
    originDeliveryAckRevision: true,
    finishedAt: true,
    attentionSeenFailureAt: true,
} satisfies Prisma.AutomationRunSelect;

type OriginDeliverySignalRow = Prisma.AutomationRunGetPayload<{ select: typeof ORIGIN_DELIVERY_SIGNAL_ROW_SELECT }>;

async function resolveOriginDeliverySignalFromRowTx(
    tx: Tx,
    accountId: string,
    runId: string,
    row: OriginDeliverySignalRow,
): Promise<OriginDeliverySignal> {
    let invocationAttention: boolean | undefined;
    let attention = false;
    if (row.state !== "cancelled") {
        if (workflowRunFailureUnseen(row, accountId)) {
            attention = true;
        } else {
            const held = await tx.workflowRunInvocation.findFirst({
                where: { runId, ...workflowInvocationAttentionWhere() },
                select: { id: true },
            });
            invocationAttention = held !== null;
            attention = invocationAttention;
        }
    }
    return {
        state: row.state,
        originSessionId: row.originSessionId,
        resultRecipientSessionId: row.resultRecipientSessionId,
        revision: row.revision,
        originDeliveryAckRevision: row.originDeliveryAckRevision,
        attention,
        ...(invocationAttention !== undefined ? { invocationAttention } : {}),
    };
}

async function readOriginDeliverySignalTx(tx: Tx, accountId: string, runId: string): Promise<OriginDeliverySignal | null> {
    const row = await tx.automationRun.findFirst({ where: { id: runId, accountId }, select: ORIGIN_DELIVERY_SIGNAL_ROW_SELECT });
    if (!row) return null;
    return resolveOriginDeliverySignalFromRowTx(tx, accountId, runId, row);
}

async function publishWorkflowDeliveryInTx(tx: Tx, input: Readonly<{
    accountId: string; runId: string; revision: number; sessionId: string; wake: boolean;
}>) {
    await markAccountChangesForSessionAccounts({ tx, sessionId: input.sessionId, accountIds: [input.accountId],
        hint: { kind: "workflow-run-delivery", runId: input.runId, revision: input.revision, usageAccountingChanged: false } });
    if (input.wake) await publishManagedContextWakeInTx(tx, { runId: input.runId, originSessionId: input.sessionId });
}

async function reconcileWorkflowRunAttentionAndHintTx(
    tx: Tx,
    accountId: string,
    runId: string,
    before: OriginDeliverySignal | null,
    inputDeliverable = false,
    prefetchedAfter?: OriginDeliverySignal | null,
): Promise<OriginDeliverySignal | null> {
    if (!before) return prefetchedAfter ?? null;
    let after = prefetchedAfter !== undefined ? prefetchedAfter : await readOriginDeliverySignalTx(tx, accountId, runId);
    if (!after) return null;
    const attentionChanged = before.attention !== after.attention;
    // Child writers hold the parent control lock. Ordinary facts stay row-local;
    // only membership changes need a new revision for the existing delivery ack.
    // Allocation/control/review transactions already advance that same revision.
    if (attentionChanged && before.revision === after.revision) {
        const changed = await tx.automationRun.updateMany({
            where: { id: runId, accountId, revision: after.revision },
            data: { revision: { increment: 1 } },
        });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        after = { ...after, revision: after.revision + 1 };
    }
    if (!after.originSessionId) return after;
    const hasNewWorkerOutcome = after.state !== before.state
        && WORKFLOW_RUN_WORKER_REPORT_STATES_V1.some(state => state === after.state);
    const wakes = new Map<string, boolean>();
    if (inputDeliverable || (after.originDeliveryAckRevision !== null && attentionChanged && !hasNewWorkerOutcome)) {
        wakes.set(after.originSessionId, inputDeliverable);
    }
    const recipient = workflowDeliveryRecipient(after);
    if (recipient && after.originDeliveryAckRevision !== null && hasNewWorkerOutcome) wakes.set(recipient, true);
    for (const [sessionId, wake] of wakes) {
        await publishWorkflowDeliveryInTx(tx, { accountId, runId, revision: after.revision, sessionId, wake });
    }
    return after;
}

const workflowRunSummaryTargetSelect = { sourceArtifactId: true, automationId: true, originKind: true } satisfies Prisma.AutomationRunSelect;
const workflowRunMutationRowSelect = {
    ...workflowRunSummaryTargetSelect,
    ...ORIGIN_DELIVERY_SIGNAL_ROW_SELECT,
    errorCode: true,
    causeKind: true,
    workflowCustodyState: true,
    managedCreationId: true,
    claimedByMachineId: true,
    visibleTeamId: true,
    triggerId: true,
    causeTriggerKind: true,
} satisfies Prisma.AutomationRunSelect;
type WorkflowRunMutationRow = Prisma.AutomationRunGetPayload<{ select: typeof workflowRunMutationRowSelect }>;

function workflowRunSummaryTarget(run: Prisma.AutomationRunGetPayload<{ select: typeof workflowRunSummaryTargetSelect }>) {
    return { sourceArtifactId: run.sourceArtifactId, automationId: run.originKind === "automation" ? run.automationId : null };
}

function publishWorkflowRunChangeTx(tx: Tx, accountIds: readonly string[], runId: string,
    impact?: Omit<WorkflowRunChangeHintV1, "previousCursor">) {
    return markAccountProjectionChanges(tx, "account", new Map([[`workflow-run:${runId}`, accountIds]]),
        impact === undefined ? undefined : { workflowRun: { ...impact, previousCursor: null } });
}

async function markWorkflowRunChangedTx(
    tx: Tx,
    accountId: string,
    runId: string,
    deliveryBefore?: OriginDeliverySignal | null,
    inputDeliverable = false,
    invocationChange?: Readonly<{ summaryChanged: boolean; attentionChanged: boolean }>,
    options?: Readonly<{
        prefetchedRun?: WorkflowRunMutationRow | null;
        prefetchedDeliveryAfter?: OriginDeliverySignal | null;
        skipLifecycleAdmission?: boolean;
        lifecyclePoolSelections?: WorkflowLifecyclePoolSelections;
        onDeliveryReconciled?: (signal: OriginDeliverySignal | null) => void;
    }>,
): Promise<AccountChangePublication> {
    const run = options?.prefetchedRun !== undefined
        ? options.prefetchedRun
        : await tx.automationRun.findUnique({ where: { id: runId }, select: workflowRunMutationRowSelect });
    const recipients = run && run.workflowCustodyState !== null
        ? (getCachedWorkflowRunRecipientsInTx(tx, run)
            ?? await resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, run))
        : [];
    const cursors = await publishWorkflowRunChangeTx(tx, [accountId, ...recipients], runId, run === null ? undefined : {
        summary: invocationChange?.summaryChanged === false ? null : {
            ...workflowRunSummaryTarget(run),
            ...(run.causeTriggerKind === 'pluginEvent' && run.triggerId ? { triggerId: run.triggerId } : {}),
        },
        attentionChanged: invocationChange?.attentionChanged ?? true,
    });
    const ownerCursor = cursors.find(cursor => cursor.accountId === accountId);
    if (!ownerCursor) throw new Error("Workflow owner is missing from its publication audience");
    let finalDelivery: OriginDeliverySignal | null | undefined;
    if (deliveryBefore !== undefined) {
        const deliveryAfter = options?.prefetchedDeliveryAfter !== undefined
            ? options.prefetchedDeliveryAfter
            : run !== null && run.accountId === accountId
                ? await resolveOriginDeliverySignalFromRowTx(tx, accountId, runId, run)
                : null;
        finalDelivery = await reconcileWorkflowRunAttentionAndHintTx(tx, accountId, runId, deliveryBefore, inputDeliverable, deliveryAfter);
        options?.onDeliveryReconciled?.(finalDelivery);
    }
    const isTerminal = run !== null && AUTOMATION_RUN_TERMINAL_STATES.some(state => state === run.state);
    // Lifecycle watchers can only fire when the Run is terminal or has active attention.
    if (run !== null && run.workflowCustodyState !== null && !options?.skipLifecycleAdmission
        && (isTerminal || finalDelivery === undefined || finalDelivery === null || finalDelivery.attention)) {
        await admitWorkflowRunLifecycleAutomationRunsTx(tx, runId, undefined, options?.lifecyclePoolSelections);
    }
    const isReleased = run !== null && isReleasedAutomationRunState(run.state);
    // Interruption releases the computer to the preset's retention policy.
    if (run?.workflowCustodyState !== null && isReleased) {
        const endedAt = (run.finishedAt ?? new Date()).getTime();
        await applyManagedCreationScopeEndInTx(tx, { managedId: run.managedCreationId, accountId,
            source: { kind: 'run', source: { kind: 'workflow_run', runId } }, endedAt,
            cancelled: run.state === 'cancelled', failedBeforeStart: run.state === 'failed' && run.claimedByMachineId === null });
        await endWorkflowPoolManagedCreationScopesInTx(tx, { runId, accountId, rootManagedId: run.managedCreationId, endedAt });
    }
    if (run?.workflowCustodyState !== null && isTerminal) {
        await invalidateRunFollowDestinationsInTx(tx, { kind: 'workflow_run', runId });
    }
    // The end of an Automation's Run does this for every kind of Run. A stopped one keeps the next waiting until its computer has ended it.
    if (run?.managedCreationId && isReleased && (run.state === 'interrupted' || run.originKind !== 'automation'
        || run.state === 'cancelled' && run.workflowCustodyState === 'settled')) {
        await publishNextRunOfPresetComputerWakesInTx(tx, { accountId, runIds: [runId], cursor: ownerCursor });
    }
    return ownerCursor;
}

/** What the computer of a Run reports to the person when the Run comes to this state. */
const REPORTED_WORKFLOW_RUN_STATES: Partial<Record<WorkflowRunState, WorkflowRunUpdateKindV1>> = {
    succeeded: 'completed', failed: 'failed', outcome_uncertain: 'outcome_uncertain', interrupted: 'interrupted', paused: 'paused',
};

/** A Restricted computer may not read the person's devices, so this Home tells them. Every other computer does it itself. */
async function tellPersonForRestrictedMachineInTx(tx: Tx, params: Parameters<typeof submitRunAlert>[0] & Readonly<{ machineId: string }>): Promise<void> {
    const machine = await tx.machine.findUnique({ where: { id: params.machineId }, select: { accessClass: true } });
    if (machine?.accessClass !== 'restricted') return;
    afterTx(tx, () => { void submitRunAlert(params); });
}

/** Says on a waiting Run why no computer was made for it, or takes that back. A Run that moved on keeps its own state. */
export async function setQueuedWorkflowRunWaitInTx(tx: Tx, params: Readonly<{
    accountId: string; runId: string; revision: number; errorCode: typeof WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 | null;
}>): Promise<boolean> {
    const changed = await tx.automationRun.updateMany({
        where: { id: params.runId, accountId: params.accountId, revision: params.revision, state: "queued",
            claimedByMachineId: null, assignments: { none: {} } },
        data: { errorCode: params.errorCode, revision: { increment: 1 } },
    });
    if (changed.count !== 1) return false;
    await markWorkflowRunChangedTx(tx, params.accountId, params.runId, undefined, false,
        { summaryChanged: true, attentionChanged: false }, { skipLifecycleAdmission: true });
    return true;
}

export type AdmitWorkflowRunInput = Readonly<{
    accountId: string;
    /** The verified start this Run belongs to; the seal of an encrypted person's Run key names this exact Run. */
    signedStart?: Readonly<{
        runId: string;
        accountId: string;
        machineId: string;
        installationId: string;
        custodianAccountId: string;
        fullRequesterStart: boolean;
    }>;
    /** Exact Home-verified start and the requester's optional installation seal from the signed admit request. */
    pressedWorkflowStart?: ExternalActionExecutionAuthorizationV1;
    brokerRental?: BrokerRentalWorkflowRunV1;
    workflowRunProviderSignIns?: WorkflowRunProviderSignInsV1;
    requireOwnedAdmission?: boolean;
    managedCreation?: SessionManagedCreationV1;
    heldCreation?: Readonly<{ managedId: string; creationRequestId: string }>;
    subjectIndex?: WorkflowRunTriageSubjectIndexV1;
    runId: string;
    observationComparison?: "compare" | "bypass";
    origin: Extract<WorkflowRunOriginV1, { kind: "direct" }>;
    machineId: string;
    acceptedEnvelope: string;
    /** Row display summary sealed with the snapshot; absent from writers that predate it. */
    displayEnvelope?: string;
    hasCleanup?: boolean;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    sourceArtifactId?: string | null;
    repositoryWorkflowLookupKey?: string;
    starterOrigin?: WorkflowStarterOriginV1;
    visibleTeamId?: string | null;
    executionAdmission?: WorkflowRunExecutionAdmissionV1;
    authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
    recipientKeyEnvelopes?: readonly WorkflowRunRecipientKeyEnvelopeV1[];
    resultDelivery?: Readonly<{ kind: "originating_session" | "originating_discussion" }>;
    discussionTargetSessionIds?: readonly string[];
    discussionAuthentication?: SessionAccessAuthentication;
    discussionRoundPattern?: DiscussionRoundOutcomeV1['pattern'];
}>;

/** The display summary shares the snapshot's mode and Run binding; only its outer form is visible here. */
function assertWorkflowDisplaySummaryEnvelopeForMode(params: Readonly<{ accountId: string; runId: string; displayEnvelope?: string }>,
    mode: "plain" | "e2ee"): void {
    if (params.displayEnvelope === undefined) return;
    assertWorkflowStoredEnvelopeOuterForMode({ raw: params.displayEnvelope, mode,
        binding: { v: 1, purpose: "display_summary", accountId: params.accountId, runId: params.runId } });
}

function isExactWorkflowAdmission(row: WorkflowRunFullRow, params: AdmitWorkflowRunInput): boolean {
    const sameOrigin = row.originSessionId === (params.origin.originSessionId ?? null)
        && (params.brokerRental
            ? row.originKind === 'automation' && row.automationId !== null && row.causeKind === 'manual'
                && params.brokerRental.operationId === params.runId
            : row.originKind === 'direct' && row.automationId === null);
    const sameDelivery = params.resultDelivery?.kind !== 'originating_session'
        ? row.originDeliveryAckRevision === null
        : row.originDeliveryAckRevision !== null;
    return row.workflowCustodyState !== null
        && row.managedCreationId === (params.brokerRental?.managedId ?? params.managedCreation?.managedId ?? null)
        && row.sourceArtifactId === (params.sourceArtifactId ?? null)
        && (params.visibleTeamId === undefined || row.visibleTeamId === params.visibleTeamId)
        && isManualObservationComparison(row.observationReservationKey) === (params.observationComparison === "compare")
        && row.workflowAcceptedSnapshotEnvelope === params.acceptedEnvelope
        && row.assignments[0]?.machineId === params.machineId
        && sameOrigin
        && sameDelivery;
}

/** Rejoining immutable admission never substitutes a newly generated Run key. */
async function assertWorkflowRunAdmissionKeysUnchangedTx(tx: Tx, accountId: string, runId: string,
    mode: "plain" | "e2ee", recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[]): Promise<void> {
    if (mode === "plain") {
        if (recipientKeyEnvelopes.length > 0) throw new WorkflowRunServiceError("data_key_not_required");
        return;
    }
    const census = await withWorkflowRunAccess(() => readWorkflowRunKeyProjectionInTx(tx, { actorAccountId: accountId, runId }));
    const owner = recipientKeyEnvelopes.find((envelope) => envelope.recipientAccountId === accountId);
    if (!owner || !census.dataEncryptionKey) throw new WorkflowRunServiceError("content_unavailable");
    const recipient = census.recipients.find((candidate) => candidate.recipientAccountId === accountId);
    if (owner.encryptedDataKey !== census.dataEncryptionKey
        || owner.recipientContentPublicKeyFingerprint !== recipient?.contentPublicKeyFingerprint) {
        throw new WorkflowRunServiceError("currentness_conflict");
    }
}

async function resolveEditableWorkflowRunAccessTx(tx: Tx, input: Readonly<{ actorAccountId: string; runId: string; authentication?: SessionAccessAuthentication }>) {
    const access = await resolveWorkflowRunAccessTx(tx, input);
    if (!workflowRunCanEdit(access.level)) throw new WorkflowRunServiceError("run_access_denied");
    return access;
}

export async function admitWorkflowRunTx(tx: Tx, params: AdmitWorkflowRunInput, homeEnv?: HomeConfigSource["env"]): Promise<{ kind: "created" | "existing"; run: WorkflowRunSummaryV1 }> {
        if (params.managedCreation !== undefined && !SessionManagedCreationV1Schema.safeParse(params.managedCreation).success) {
            throw new WorkflowRunServiceError('invalid_input');
        }
        if (!WorkflowDirectRunAdmissionIdV1Schema.safeParse(params.runId).success) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const discussionOrigin = params.origin.discussion;
        const executionAdmission = params.executionAdmission;
        const seedSource = executionAdmission?.kind === "replay" ? executionAdmission : executionAdmission?.seed;
        if (executionAdmission && (discussionOrigin || params.resultDelivery)) {
            throw new WorkflowRunServiceError("run_access_denied");
        }
        if (params.resultDelivery?.kind === 'originating_discussion' && !discussionOrigin
            || params.discussionTargetSessionIds !== undefined && !discussionOrigin) throw new WorkflowRunServiceError('invalid_input');
        if (params.discussionRoundPattern && (!discussionOrigin || params.resultDelivery?.kind !== 'originating_discussion')) {
            throw new WorkflowRunServiceError('invalid_input');
        }
        if (discussionOrigin) await withWorkflowRunAccess(() => assertWorkflowDiscussionAdmissionInTx(tx, {
            accountId: params.accountId, origin: discussionOrigin, targetSessionIds: params.discussionTargetSessionIds ?? [],
            authentication: params.discussionAuthentication, publishes: params.resultDelivery?.kind === 'originating_discussion',
        }));
        await withWorkflowRunAccess(() => acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId, runIds: seedSource ? [params.runId, seedSource.seededFromRunId] : [params.runId],
            machineIds: [params.machineId],
            ...(params.discussionRoundPattern && discussionOrigin ? { discussionId: discussionOrigin.discussion.discussionId } : {}),
            sessionIds: params.origin.originSessionId ? [params.origin.originSessionId] : [],
            ...(!executionAdmission ? { admission: { runId: params.runId, sourceArtifactId: params.sourceArtifactId ?? null, authentication: params.authentication,
                artifactAuthentication: params.artifactAuthentication,
                ...(params.visibleTeamId === undefined ? {} : { visibleTeamId: params.visibleTeamId }) } } : {}),
        }));
        const { signedStart, pressedWorkflowStart, workflowRunProviderSignIns, subjectIndex } = params;
        const pressed = pressedWorkflowStart?.binding;
        if (pressedWorkflowStart && (!pressed || !isRestrictedWorkflowStartBindingV1(pressed)
            || pressed.accountId !== params.accountId || pressed.machineId !== params.machineId
            || pressed.workflowRequesterConfirmation?.runId !== params.runId
            || params.managedCreation || params.heldCreation
            || pressedWorkflowStart.invocationTransportKey || pressedWorkflowStart.installationRecipient
            || pressedWorkflowStart.scmRefineSession || pressedWorkflowStart.providerDescribeCodec
            || pressedWorkflowStart.managedFiniteWake
            || params.accountCurrentness.mode === 'e2ee' && !pressedWorkflowStart.requesterAccountContext)
            || params.brokerRental && (!pressed || params.origin.originSessionId || params.origin.discussion)
            || workflowRunProviderSignIns && (!pressed || pressed.accountEncryptionMode !== 'plain'
                || params.accountCurrentness.mode !== 'plain')) {
            throw new WorkflowRunServiceError('run_access_denied');
        }
        if (workflowRunProviderSignIns) {
            const refusal = readPressedWorkflowSignInsRefusal();
            if (refusal) throw new WorkflowRunServiceError(refusal);
        }
        if (signedStart && (signedStart.runId !== params.runId
            || signedStart.accountId !== params.accountId || signedStart.machineId !== params.machineId)) {
            throw new WorkflowRunServiceError('invalid_input');
        }
        const existing = await tx.automationRun.findUnique({
            where: { id: params.runId }, select: { ...workflowRunSelect, subjectKind: true, subjectKey: true },
        });
        if (existing) {
            if (existing.accountId !== params.accountId) throw new WorkflowRunServiceError("currentness_conflict");
            if (params.managedCreation && params.managedCreation.homeId !== await readCurrentServerIdentityId(process.env, tx)) {
                throw new WorkflowRunServiceError('run_access_denied');
            }
            if (existing.subjectKind !== (subjectIndex?.subjectKind ?? null) || existing.subjectKey !== (subjectIndex?.subjectKey ?? null)
                || !isExactWorkflowAdmission(existing as WorkflowRunFullRow, params)) throw new WorkflowRunServiceError("currentness_conflict");
            const mode = await assertCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness);
            assertWorkflowStoredEnvelopeOuterForMode({ raw: existing.workflowAcceptedSnapshotEnvelope!, mode, binding: { v: 1, purpose: "accepted_snapshot", accountId: params.accountId, runId: params.runId } });
            await assertWorkflowRunAdmissionKeysUnchangedTx(tx, params.accountId, params.runId, mode, params.recipientKeyEnvelopes ?? []);
            return { kind: "existing", run: await projectRunInTx(tx, existing as WorkflowRunProjectionRow, params.accountId) };
        }
        if (!await isServerFeatureEnabledForHome("workflows", { tx, env: homeEnv })) {
            throw new WorkflowRunServiceError("feature_disabled");
        }
        const mode = await assertCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness);
        const managedBirth = params.managedCreation ? await validateManagedCreationBirthInTx(tx, {
            accountId: params.accountId, birth: params.managedCreation, executionMachineId: params.machineId, workflowRunId: params.runId,
        }) : undefined;
        if (managedBirth === false) throw new WorkflowRunServiceError('run_access_denied');
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.acceptedEnvelope, mode, binding: { v: 1, purpose: "accepted_snapshot", accountId: params.accountId, runId: params.runId } });
        assertWorkflowDisplaySummaryEnvelopeForMode(params, mode);
        const machine = pressed ? null : await tx.machine.findUnique({ where: { id: params.machineId },
            select: withMachineContentSelect(buildMachineAdmissionFactsSelect(params.accountId)) }).then(decodeMachineStoredContent);
        if (params.requireOwnedAdmission && machine && machine.accountId !== params.accountId) {
            throw new WorkflowRunServiceError('workflow_requester_confirmation_required');
        }
        if (machine?.accessClass === 'restricted' && !params.heldCreation) {
            throw new WorkflowRunServiceError('workflow_requester_confirmation_required');
        }
        const readAdmittedMachine = async () => {
            if (pressed) {
                const installed = await tx.machine.findUnique({ where: { id: params.machineId },
                    select: ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT }).then(decodeMachineStoredContent);
                return projectAdmittedExternalActionMachineFromRow(installed, pressed, params.machineId, pressed.installationId);
            }
            const admitted = await resolveMachineAdmissionFromFactsInTx(tx, machine,
                { actorAccountId: params.accountId, machineId: params.machineId, purpose: 'workflow',
                    ...(signedStart?.fullRequesterStart ? { requesterStart: { kind: 'signed' as const, placement: 'full' as const,
                            installationId: signedStart.installationId, custodianAccountId: signedStart.custodianAccountId } } : {}),
                });
            return admitted.kind === 'admitted' && admitted.availability === 'available' ? admitted : null;
        };
        const admission = await readAdmittedMachine();
        if (!admission) throw new WorkflowRunServiceError("target_unavailable");
        if (params.origin.originSessionId) {
            const session = await tx.session.findFirst({ where: { id: params.origin.originSessionId, accountId: params.accountId }, select: { id: true } });
            if (!session) throw new WorkflowRunServiceError("invalid_input");
        } else if (params.resultDelivery?.kind === 'originating_session') {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const visibilityInput = {
            actorAccountId: params.accountId, sourceArtifactId: params.sourceArtifactId ?? null,
            authentication: params.authentication, artifactAuthentication: params.artifactAuthentication,
            ...(params.visibleTeamId === undefined ? {} : { visibleTeamId: params.visibleTeamId }),
        };
        const visibleTeamId = await withWorkflowRunAccess(() => executionAdmission
            ? admitWorkflowRunExecutionInTx(tx, { ...visibilityInput, runId: params.runId, encryptionMode: mode, executionAdmission })
            : resolveWorkflowRunAdmissionVisibilityInTx(tx, visibilityInput));
        if ((machine?.managedResource || params.heldCreation)
            && !await settleHeldRunStartInTx(tx, params.machineId, params.runId, params.heldCreation)) {
            throw new WorkflowRunServiceError('currentness_conflict');
        }
        const rentalAdmission = params.brokerRental && pressed ? await readPressedManualBrokerRentalWorkflowInTx(tx, {
            rental: params.brokerRental, runId: params.runId, accountId: params.accountId, machineId: params.machineId,
            installationId: pressed.installationId, homeId: pressed.serverIdentityId,
        }) : null;
        if (params.brokerRental && pressed && rentalAdmission?.kind === 'refused') {
            throw new RefusedManualBrokerWorkflowStart({ managedId: params.brokerRental.managedId, runId: params.runId,
                accountId: params.accountId, homeId: pressed.serverIdentityId, publisherMachineId: params.machineId,
                manualBrokerRental: true });
        }
        if (params.brokerRental && !rentalAdmission) throw new WorkflowRunServiceError('currentness_conflict');
        const rentalWorkflow = rentalAdmission?.kind === 'current' ? rentalAdmission.workflow : undefined;
        const opened = mode === 'plain' ? openWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId: params.accountId, runId: params.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(params.acceptedEnvelope),
        }) : undefined;
        const accepted = opened?.kind === 'available' ? opened.content : undefined;
        const poolPlacement = accepted?.workspaceTarget?.newSessionPlacement;
        const driveReach = accepted?.authorization.machineDriveReach?.kind;
        const canAddComputer = accepted && accepted.authorization.principal.kind !== 'api'
            && driveReach !== 'machines' && driveReach !== 'own_machine';
        const workflowPoolFunding = poolPlacement?.kind === 'pool' && canAddComputer ? await captureWorkflowPoolFundingInTx(tx,
            { accountId: params.accountId, authentication: params.authentication }, poolPlacement) : undefined;
        const now = new Date();
        const { assignments: _omitAssignments, workflowInvocations: _omitInvocations, _count: _omitCount, ...workflowRunCreateScalarSelect } = workflowRunSelect;
        const createdScalarRow = await tx.automationRun.create({
                data: {
                    id: params.runId,
                    accountId: params.accountId,
                    linkedAccountId: params.accountId,
                    managedCreationId: params.brokerRental?.managedId ?? params.managedCreation?.managedId ?? null,
                    sourceArtifactId: params.sourceArtifactId ?? null,
                    repositoryWorkflowLookupKey: params.sourceArtifactId == null ? params.repositoryWorkflowLookupKey : undefined,
                    starterOrigin: params.starterOrigin,
                    visibleTeamId,
                    originKind: rentalWorkflow ? "automation" : "direct",
                    automationId: rentalWorkflow?.automationId ?? null,
                    ...(rentalWorkflow ? { automationScopeCaptured: true, causeInvokedByOwner: true } : {}),
                    originSessionId: params.origin.originSessionId ?? null,
                    originDiscussionId: params.origin.discussion?.discussion.discussionId ?? null,
                    causeKind: rentalWorkflow ? "manual" : null,
                    causeOccurredAt: rentalWorkflow ? now : null,
                    state: "queued",
                    scheduledAt: now,
                    dueAt: now,
                    ...subjectIndex,
                    ...(workflowPoolFunding ? { admittedPresetPlacement: { workflowPoolFunding } } : {}),
                    workflowAcceptedSnapshotEnvelope: params.acceptedEnvelope,
                    workflowDisplaySummaryEnvelope: params.displayEnvelope ?? null,
                    workflowHasCleanup: params.hasCleanup ?? null,
                    workflowCheckpointEnvelope: null,
                    workflowCustodyState: "pending",
                    ...(params.observationComparison === "compare"
                        ? { observationReservationKey: MANUAL_OBSERVATION_COMPARISON_PENDING } : {}),
                    originDeliveryAckRevision: params.resultDelivery?.kind === 'originating_session' ? 0 : null,
                    assignments: { create: { machineId: params.machineId, priority: 0,
                        admittedMachineInstallationId: admission.installationId, admittedMachineRole: admission.role,
                        ...(pressedWorkflowStart ? { restrictedRunGrant: storePressedWorkflowRunAssignment(pressedWorkflowStart, {
                            runId: params.runId, accountId: params.accountId, machineId: params.machineId,
                            installationId: pressedWorkflowStart.binding.installationId,
                            custodianAccountId: pressedWorkflowStart.binding.custodianAccountId,
                        }, workflowRunProviderSignIns) } : {}) } },
                },
                select: workflowRunCreateScalarSelect,
            });
        const row = {
            ...createdScalarRow,
            assignments: [{ machineId: params.machineId }],
            workflowInvocations: [] as { id: string }[],
            _count: { workflowInvocations: 0 },
        } as WorkflowRunFullRow;
        if (managedBirth) await bindManagedCreationScopeRetentionInTx(tx, managedBirth, { kind: 'run', source: { kind: 'workflow_run', runId: params.runId } });
        await withWorkflowRunAccess(() => storeWorkflowRunInitialKeyEnvelopesInTx(tx, {
            actorAccountId: params.accountId, runId: params.runId, sourceArtifactId: params.sourceArtifactId ?? null,
            visibleTeamId, encryptionMode: mode, recipientKeyEnvelopes: params.recipientKeyEnvelopes ?? [],
        }));
        if (params.discussionRoundPattern && discussionOrigin) await initializeDiscussionRoundOutcomeInTx(tx, {
            discussionId: discussionOrigin.discussion.discussionId, runId: params.runId, pattern: params.discussionRoundPattern,
        });
        const cursor = await markWorkflowRunChangedTx(tx, params.accountId, params.runId, undefined, false, undefined, {
            prefetchedRun: row,
            skipLifecycleAdmission: true,
        });
        if (machine?.managedResource) {
            row.errorCode = await setRunWaitForPresetComputerInTx(tx, row);
            await publishManagedRunWakeInTx(tx, { accountId: params.accountId, runId: params.runId, cursor, prefetchedRun: row });
        }
        await publishWorkflowRunMachineWakeInTx(tx, { accountId: params.accountId,
            run: row, cursor, admittedTargets: [{ ...admission, pressedStart: Boolean(pressedWorkflowStart) }] });
        return {
            kind: "created",
            run: projectRun({
                ...(row as WorkflowRunProjectionRow),
                invocationAttentionRequired: false,
                frontierContinuationAvailable: false,
            }, params.accountId),
        };
}

async function findUnsettledWorkflowInvocationInTx(tx: Tx, runId: string, reconciledTerminalInvocationIds: readonly string[] = []) {
    const fixedBindings = WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1.length + 2;
    const maxInline = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings });
    if (reconciledTerminalInvocationIds.length <= maxInline) {
        return await tx.workflowRunInvocation.findFirst({ where: {
            runId, lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] },
            ...(reconciledTerminalInvocationIds.length > 0 ? { id: { notIn: [...reconciledTerminalInvocationIds] } } : {}),
        }, select: { id: true } });
    }
    const reconciled = new Set(reconciledTerminalInvocationIds);
    let afterSequence: bigint | undefined;
    for (;;) {
        const batch = await tx.workflowRunInvocation.findMany({
            where: {
                runId,
                lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] },
                ...(afterSequence === undefined ? {} : { sequence: { gt: afterSequence } }),
            },
            orderBy: { sequence: "asc" },
            take: WORKFLOW_PAGE_DATABASE_BATCH_ROWS,
            select: { id: true, sequence: true },
        });
        for (const row of batch) {
            if (!reconciled.has(row.id)) return { id: row.id };
        }
        if (batch.length < WORKFLOW_PAGE_DATABASE_BATCH_ROWS) return null;
        afterSequence = batch.at(-1)!.sequence;
    }
}

/** Installation authority can report only this non-content terminal refusal. */
export async function recordWorkflowRequesterCustodyUnavailable(input: Readonly<{
    runId: string; machineId: string; installationId: string;
}> & WorkflowLifecyclePoolInput): Promise<void> {
    await inTx(async tx => {
        const current = await tx.automationRun.findFirst({ where: { id: input.runId,
            workflowCustodyState: 'pending', state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
            assignments: { some: { machineId: input.machineId,
                admittedMachineInstallationId: input.installationId } },
        }, select: { accountId: true, state: true, claimedByMachineId: true, revision: true,
            executionInputEnvelope: true, startedAt: true, causeTriggerKind: true, triggerId: true, createdAt: true } });
        if (!current) return;
        if (current.claimedByMachineId !== null && current.claimedByMachineId !== input.machineId) return;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: current.accountId, runIds: [input.runId] });
        const rotations = current.causeTriggerKind === 'schedule' && current.triggerId !== null
            ? (await readRecoveryRotatedScheduleSignInsInTx(tx, [current.triggerId])).get(current.triggerId) : undefined;
        const signInEnded = (machineId: string): boolean => {
            const endedAt = rotations?.get(machineId);
            return endedAt !== undefined && endedAt >= current.createdAt;
        };
        const recoveryRotation = signInEnded(input.machineId);
        if (recoveryRotation && current.state === 'queued') {
            // A stale wake from this installation cannot settle a Run whose other placement can still take it.
            const assignments = await tx.automationRunAssignment.findMany({ where: { runId: input.runId }, select: { machineId: true } });
            if (assignments.some(({ machineId }) => !signInEnded(machineId))) return;
        }
        const now = new Date();
        let previousState = current.state;
        if (previousState === 'queued') {
            // Select through the incumbent claim CAS and settle in this same transaction;
            // no live lease, claim receipt, or Run content leaves this refusal boundary.
            const selected = await tryClaimAutomationRunInTx({ tx, runId: input.runId, previousState,
                expectedRunRevision: current.revision, executionInputEnvelope: current.executionInputEnvelope,
                now, machineId: input.machineId, leaseExpiresAt: now });
            if (selected.count !== 1) return;
            previousState = 'claimed';
        } else if (current.claimedByMachineId !== input.machineId) return;
        const deliveryBefore = await readOriginDeliverySignalTx(tx, current.accountId, input.runId);
        const accessReduced = current.startedAt !== null && await resolveEffectiveMachineAccessClassInTx(tx, {
            machineId: input.machineId, actorAccountId: current.accountId,
        }) === 'restricted';
        const errorCode = recoveryRotation ? RECOVERY_ROTATED_SCHEDULE_REASON
            : accessReduced ? WORKFLOW_RUN_REQUESTER_MACHINE_ACCESS_REDUCED_V1 : 'requester_custody_unavailable';
        const unsettled = await findUnsettledWorkflowInvocationInTx(tx, input.runId);
        const result = await failAutomationRunWithoutContentInTx({ tx, accountId: current.accountId, runId: input.runId,
            previousState: previousState as WorkflowRunState,
            where: { claimedByMachineId: input.machineId, workflowCustodyState: 'pending', assignments: { some: {
                machineId: input.machineId, admittedMachineInstallationId: input.installationId,
            } } }, errorCode, settleWorkflowCustody: unsettled === null, now });
        if (!result.changed) return;
        await markWorkflowRunChangedTx(tx, current.accountId, input.runId, deliveryBefore, false, undefined,
            { lifecyclePoolSelections: input.lifecyclePoolSelections });
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'workflow-requester-custody-refusal' });
}

/** An exact active claim may report a private start refusal or permanently unreadable Workflow content. */
export async function failUninitializedWorkflowRunForPrivateRefusal(input: Readonly<{
    accountId: string; runId: string; machineId: string; installationId: string;
    attempt: number; accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}> & (Readonly<{ errorCode: 'waiting_for_keys' | 'content_unavailable' | 'history_not_readable' | 'workspace_conflict' }> | Readonly<{
    /** The Restricted computer that holds this Run refused its start. Nobody else can tell the person. */
    errorCode: string; restrictedMachine: true; keptStart?: true; terminalState?: 'skipped';
}>) & WorkflowLifecyclePoolInput): Promise<boolean> {
    try {
        return await inTx(async tx => {
            const mode = await loadCurrentWorkflowAccountModeTx(tx, input.accountId, input.accountCurrentness, input.runId);
            const keptStart = 'keptStart' in input && input.keptStart === true;
            const restricted = 'restrictedMachine' in input;
            const unreadable = !restricted && (input.errorCode === 'content_unavailable' || input.errorCode === 'history_not_readable');
            const requiresEncryption = restricted || input.errorCode === 'waiting_for_keys' || input.errorCode === 'history_not_readable';
            if (requiresEncryption && mode !== "e2ee" && !keptStart) return false;
            const now = new Date();
            const claimWhere = {
                id: input.runId, accountId: input.accountId, workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: restricted ? undefined : { not: null },
                claimedByMachineId: input.machineId, attempt: input.attempt, leaseExpiresAt: workerLeaseActiveWhere(now),
                assignments: { some: { machineId: input.machineId, admittedMachineInstallationId: input.installationId,
                    ...(keptStart ? keptWorkflowRunAssignmentWhere() : {}),
                } },
            } satisfies Prisma.AutomationRunWhereInput;
            const begunWhere = {
                ...workflowInputAdmissionWhere({ ...input, parentAttempt: input.attempt }),
                ...claimWhere,
                OR: [
                    { workflowCheckpointEnvelope: { not: null } },
                    { workflowInvocations: { some: { parentRecordId: null, sequence: 0n, memberOrdinal: 0n, attempt: 0n } } },
                ],
                // The full publisher check admits an unbound legacy assignment only for a same-Account machine.
                assignments: { some: { machineId: input.machineId, OR: [
                    { admittedMachineInstallationId: input.installationId },
                    { admittedMachineInstallationId: null },
                ] } },
            } satisfies Prisma.AutomationRunWhereInput;
            const begun = unreadable && mode === 'e2ee'
                ? await tx.automationRun.findFirst({ where: begunWhere, select: { state: true, revision: true } })
                : null;
            const deliveryBefore = await readOriginDeliverySignalTx(tx, input.accountId, input.runId);
            const result = await failAutomationRunWithoutContentInTx({ tx, accountId: input.accountId, runId: input.runId,
                previousState: begun?.state ?? 'claimed', errorCode: input.errorCode,
                settleWorkflowCustody: !begun || await findUnsettledWorkflowInvocationInTx(tx, input.runId) === null, now,
                ...(restricted && input.terminalState ? { state: input.terminalState }
                    : restricted || unreadable || !requiresEncryption ? { tellPerson: true } : {}),
                where: begun ? { ...begunWhere, revision: begun.revision }
                    : { ...automationRunWithoutExecutionWhere, ...claimWhere },
            });
            if (result.changed && begun && result.run === null) {
                afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: 'run.finished', accountId: input.accountId,
                    runId: input.runId, outcome: 'failed', occurredAt: now.getTime() }));
            }
            if (result.changed) await markWorkflowRunChangedTx(tx, input.accountId, input.runId, deliveryBefore, false, undefined,
                { lifecyclePoolSelections: input.lifecyclePoolSelections });
            return result.changed;
        }, { isolationLevel: 'ReadCommitted', transactionClass: 'workflow-missing-key-refusal' });
    } catch (error) {
        if (error instanceof WorkflowRunServiceError && (error.code === 'content_unavailable' || error.code === 'currentness_conflict')) {
            return false;
        }
        throw error;
    }
}

export async function admitWorkflowRun(params: AdmitWorkflowRunInput, homeEnv?: HomeConfigSource["env"]): Promise<{ kind: "created" | "existing"; run: WorkflowRunSummaryV1 }> {
    const admit = (transactionClass: 'workflow-admit-run' | 'workflow-admit-run-rejoin') =>
        // Ordered publication locks and mode/control/row predicates fence admission and replay.
        inTx(tx => admitWorkflowRunTx(tx, params, homeEnv), { isolationLevel: 'ReadCommitted', transactionClass });
    try {
        return await admit('workflow-admit-run').catch(error => {
            if (!isPrismaErrorCode(error, 'P2002')) throw error;
            return admit('workflow-admit-run-rejoin');
        });
    } catch (error) {
        if (!(error instanceof RefusedManualBrokerWorkflowStart)) throw error;
        // The refusal stands either way; without this the rental ends at its paid time.
        await endRefusedManagedWorkflowRunStart(error.rental).catch((cleanupError: unknown) => {
            log({ module: 'workflows', level: 'warn', runId: params.runId,
                errorName: cleanupError instanceof Error ? cleanupError.name : 'unknown' },
            'Could not end the rental for a refused Workflow start');
        });
        throw error;
    }
}

/** A definitive first-start refusal ends the computer the acquisition dedicated to this Run. */
export async function endRefusedManagedWorkflowRunStart(input: Readonly<{
    accountId: string; runId: string; homeId: string; managedId: string; publisherMachineId: string; manualBrokerRental?: true;
}>): Promise<void> {
    await inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: input.accountId, runIds: [input.runId],
            machineIds: [input.publisherMachineId] });
        if (await tx.automationRun.findUnique({ where: { id: input.runId }, select: { id: true } })) return;
        await applyManagedCreationScopeEndInTx(tx, {
            managedId: input.managedId, accountId: input.accountId,
            source: { kind: 'run', source: { kind: 'workflow_run', runId: input.runId } }, endedAt: Date.now(),
            refusedStart: input,
        });
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'workflow-end-refused-start' });
}

/** Publishes an Automation-origin Workflow Run summary change to its owner. */
export async function publishOwnedAutomationWorkflowRunSummaryChangeTx(tx: Tx, params: Readonly<{
    accountId: string;
    runId: string;
    automationId: string;
    sourceArtifactId: string | null;
}>): Promise<void> {
    const cursors = await publishWorkflowRunChangeTx(tx, [params.accountId], params.runId, {
        summary: { sourceArtifactId: params.sourceArtifactId, automationId: params.automationId },
        attentionChanged: true,
    });
    if (!cursors.some(cursor => cursor.accountId === params.accountId)) {
        throw new Error("Workflow owner is missing from its publication audience");
    }
}

async function verifyWorkflowPrivateFirstStartInTx(tx: Tx, input: Readonly<{
    accountId: string;
    runId: string;
    machineId: string;
    restrictedRunGrant?: AutomationV3WorkerClaimRequest["restrictedRunGrant"];
}>, now: Date, operation: "snapshot" | "initialize"): Promise<string | undefined> {
    const { restrictedRunGrant: grant } = input;
    if (!grant) return undefined;
    if (grant.accountId !== input.accountId || grant.runId !== input.runId
        || grant.machineId !== input.machineId
        || !await verifyRestrictedWorkflowClaimGrantInTx(tx, { grant, now, firstAttempt: operation })) {
        throw new WorkflowRunServiceError("run_access_denied");
    }
    return grant.installationId;
}

type WorkflowTriggerAdmissionClaim = Readonly<{
    accountId: string; runId: string; machineId: string; parentAttempt: number;
    expectedRevision: number; occurrenceKey: string;
    restrictedRunGrant?: AutomationV3WorkerClaimRequest["restrictedRunGrant"];
}>;

/** Allows a private executor to open just the hold belonging to its exact claim. */
export async function readPrivateWorkflowTriggerAdmission(input: WorkflowTriggerAdmissionClaim) {
    return inReadSnapshot(async tx => {
        const now = new Date();
        const installationId = await verifyWorkflowPrivateFirstStartInTx(tx, input, now, "snapshot");
        if (!installationId) throw new WorkflowRunServiceError("run_access_denied");
        const run = await tx.automationRun.findFirst({ where: {
            id: input.runId, accountId: input.accountId, originKind: "automation",
            causeTriggerKind: "pluginEvent", occurrenceKey: input.occurrenceKey,
            state: "claimed", revision: input.expectedRevision, attempt: input.parentAttempt,
            claimedByMachineId: input.machineId, leaseExpiresAt: workerLeaseActiveWhere(now),
            assignments: { some: { machineId: input.machineId, admittedMachineInstallationId: installationId } },
            workflowAcceptedSnapshotEnvelope: null,
        }, select: { workflowInvocations: { where: { id: workflowAdmissionReviewIdV1(input.runId) }, select: invocationSelect } } });
        if (!run) throw new WorkflowRunServiceError("currentness_conflict");
        const row = run.workflowInvocations[0];
        return { invocation: row ? { index: projectInvocation(row), contentEnvelope: row.contentEnvelope } : null };
    }, { transactionClass: "workflow-read-private-trigger-admission" });
}

/**
 * Records the trigger claim decision and its immutable review operand together. There is
 * no accepted workflow program, checkpoint, or execution root at this point.
 */
export async function recordWorkflowTriggerAdmission(input: WorkflowTriggerAdmissionClaim & Readonly<{
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}> & (Readonly<{
    contentEnvelope: string;
    decision: "admitted" | "waiting_for_review";
    recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
}> | Readonly<{ decision: typeof WORKFLOW_PR_HEAD_UNAVAILABLE_V1 }>) & WorkflowLifecyclePoolInput) {
    return inTx(async (tx) => {
        const mode = await loadCurrentWorkflowAccountModeTx(tx, input.accountId, input.accountCurrentness, input.runId);
        const now = new Date();
        const installationId = await verifyWorkflowPrivateFirstStartInTx(tx, input, now, "snapshot");
        const where = {
            id: input.runId, accountId: input.accountId, originKind: "automation",
            causeTriggerKind: "pluginEvent", occurrenceKey: input.occurrenceKey,
            state: "claimed", revision: input.expectedRevision, attempt: input.parentAttempt,
            claimedByMachineId: input.machineId, leaseExpiresAt: workerLeaseActiveWhere(now),
            assignments: { some: { machineId: input.machineId,
                ...(installationId ? { admittedMachineInstallationId: installationId } : {}) } }, workflowCustodyState: "pending",
            workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null,
            workflowInvocations: { none: {} },
        } satisfies Prisma.AutomationRunWhereInput;
        if (input.decision === WORKFLOW_PR_HEAD_UNAVAILABLE_V1) {
            if (!installationId) throw new WorkflowRunServiceError("run_access_denied");
            const refused = await failAutomationRunWithoutContentInTx({ tx, accountId: input.accountId,
                runId: input.runId, previousState: "claimed", where, errorCode: input.decision, settleWorkflowCustody: true, now });
            if (!refused.changed) throw new WorkflowRunServiceError("currentness_conflict");
            await markWorkflowRunChangedTx(tx, input.accountId, input.runId, undefined, false, undefined, {
                lifecyclePoolSelections: input.lifecyclePoolSelections,
            });
            return { revision: input.expectedRevision + 1 };
        }
        const id = workflowAdmissionReviewIdV1(input.runId);
        const slot = WORKFLOW_ADMISSION_REVIEW_SLOT_V1;
        const park = input.decision === "waiting_for_review";
        assertWorkflowStoredEnvelopeOuterForMode({ raw: input.contentEnvelope, mode, binding: {
            v: 1, purpose: "invocation_progress", accountId: input.accountId, runId: input.runId, recordId: id, ...slot,
        } });
        const changed = await tx.automationRun.updateMany({
            where,
            data: {
                revision: { increment: 1 }, updatedAt: now,
                ...(park ? { state: "waiting_for_review", claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null } : {}),
            },
        });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        const run = await tx.automationRun.findUniqueOrThrow({ where: { id: input.runId },
            select: { sourceArtifactId: true, visibleTeamId: true } });
        await withWorkflowRunAccess(() => storeWorkflowRunInitialKeyEnvelopesInTx(tx, {
            actorAccountId: input.accountId, runId: input.runId, ...run,
            encryptionMode: mode, recipientKeyEnvelopes: input.recipientKeyEnvelopes,
        }));
        await tx.workflowRunInvocation.create({ data: {
            id, runId: input.runId, parentRecordId: slot.parentRecordId,
            sequence: BigInt(slot.sequence), memberOrdinal: BigInt(slot.memberOrdinal), attempt: BigInt(slot.attempt),
            lifecycle: park ? "waiting_for_review" : "completed", contentEnvelope: input.contentEnvelope,
        } });
        if (park) await tellPersonForRestrictedMachineInTx(tx, {
            accountId: input.accountId, runId: input.runId, machineId: input.machineId, updateKind: "review_required",
            review: { invocationId: id, attempt: slot.attempt },
        });
        await markWorkflowRunChangedTx(tx, input.accountId, input.runId, undefined, false, undefined, {
            lifecyclePoolSelections: input.lifecyclePoolSelections,
        });
        return { revision: input.expectedRevision + 1 };
    }, { isolationLevel: "ReadCommitted", transactionClass: "workflow-hold-trigger-admission" });
}

/** Freezes resolved Automation inputs once, before any root or effect is admitted. */
export async function resolveAutomationWorkflowAcceptedSnapshot(params: Readonly<{
    accountId: string; runId: string; automationId: string; machineId: string;
    expectedAttempt: number; expectedRevision: number;
    definitionEnvelope: string; acceptedEnvelope: string; displayEnvelope?: string; hasCleanup?: boolean;
    originSessionId?: string;
    resultDelivery?: AdmitWorkflowRunInput["resultDelivery"];
    sourceArtifactId?: string | null;
    repositoryWorkflowLookupKey?: string;
    starterOrigin?: WorkflowStarterOriginV1;
    visibleTeamId?: string | null;
    authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
    recipientKeyEnvelopes?: readonly WorkflowRunRecipientKeyEnvelopeV1[];
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    restrictedRunGrant?: AutomationV3WorkerClaimRequest["restrictedRunGrant"];
    keptStartInstallationId?: string;
}> & WorkflowLifecyclePoolInput) {
    if (!Number.isSafeInteger(params.expectedAttempt) || params.expectedAttempt < 0) throw new WorkflowRunServiceError("invalid_input");
    const grant = params.restrictedRunGrant;
    if (grant && (grant.accountId !== params.accountId || grant.runId !== params.runId
        || grant.automationId !== params.automationId || grant.machineId !== params.machineId)) throw new WorkflowRunServiceError("run_access_denied");
    return await inTx(async (tx) => {
        // Only unresolved snapshots have a prospective audience. Rejoin keeps
        // the frozen Team even when current grants require a new choice.
        const unresolved = await tx.automationRun.findFirst({ where: {
            id: params.runId, accountId: params.accountId, workflowAcceptedSnapshotEnvelope: null,
        }, select: { id: true, sourceArtifactId: true, ...workflowRunConsentSourceSelect } });
        // A computer that holds only this Run may name the Workflow the Run was made for, and no other one.
        if ((grant || params.keptStartInstallationId !== undefined)
            && unresolved && params.sourceArtifactId != null && params.sourceArtifactId !== unresolved.sourceArtifactId) {
            throw new WorkflowRunServiceError("run_access_denied");
        }
        const consentFor = unresolved ? readWorkflowRunConsentFor(unresolved) : null;
        if (unresolved) await withWorkflowRunAccess(() => acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId, runIds: [params.runId],
            admission: { sourceArtifactId: params.sourceArtifactId ?? null, authentication: params.authentication,
                artifactAuthentication: params.artifactAuthentication, consentFor,
                ...(params.visibleTeamId === undefined ? {} : { visibleTeamId: params.visibleTeamId }) },
        }));
        const now = new Date();
        const installationId = params.keptStartInstallationId ?? await verifyWorkflowPrivateFirstStartInTx(tx, params, now, "snapshot");
        const restriction = installationId ? {
            state: "claimed" as const,
            leaseExpiresAt: { gt: now },
        } : {};
        const assignment = { machineId: params.machineId,
            ...(installationId ? { admittedMachineInstallationId: installationId } : {}) };
        const mode = unresolved
            ? await assertCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness)
            : await loadCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness, params.runId);
        const predecessor = readRetainedAutomationRunExecutionInputForWorkflowAdmission({ raw: params.definitionEnvelope, mode });
        const contributedRecipe = readFrozenContributedAutomationRecipe(params.definitionEnvelope);
        const adopting = predecessor !== null || contributedRecipe !== undefined;
        const bridgeEnvelope = contributedRecipe ? createCanonicalJsonSigningInput(contributedRecipe.template) : undefined;
        if (contributedRecipe) {
            if (grant) throw new WorkflowRunServiceError("run_access_denied");
            const validated = validateAutomationRunExecutionRecipeOuterV1({
                recipe: contributedRecipe, accountCurrentness: params.accountCurrentness,
            });
            if (validated.kind !== "available") throw new WorkflowRunServiceError("content_unavailable");
        } else if (predecessor === null) {
            const definitionOuter = validateAutomationStoredContentEnvelopeOuterForMode({
                raw: params.definitionEnvelope, mode,
            });
            if (definitionOuter.kind !== "available") throw new WorkflowRunServiceError(definitionOuter.kind === "modeMismatch" ? "content_unavailable" : "invalid_input");
        } else if (params.originSessionId !== undefined || params.resultDelivery !== undefined
            || params.sourceArtifactId != null || params.visibleTeamId != null) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.acceptedEnvelope, mode, binding: { v: 1, purpose: "accepted_snapshot", accountId: params.accountId, runId: params.runId } });
        assertWorkflowDisplaySummaryEnvelopeForMode(params, mode);
        const current = await tx.automationRun.findFirst({ where: {
            id: params.runId,
            accountId: params.accountId,
            originKind: "automation",
            automationId: params.automationId,
            claimedByMachineId: params.machineId,
            attempt: params.expectedAttempt,
            ...(adopting ? { OR: [
                { workflowCustodyState: "pending" },
                { workflowCustodyState: null, ...automationRunWithoutExecutionWhere, state: "claimed" },
            ] } : { workflowCustodyState: "pending" }),
            workflowCheckpointEnvelope: null,
            ...restriction,
            assignments: { some: assignment },
        }, select: workflowRunSelect });
        if (!current || (current.executionInputEnvelope !== params.definitionEnvelope
            && !(bridgeEnvelope !== undefined && current.executionInputEnvelope === bridgeEnvelope
                && current.workflowAcceptedSnapshotEnvelope === params.acceptedEnvelope))) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const cause = decodeAutomationRunCause(current);
        if (contributedRecipe && (!cause || cause.kind === "manual")) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        if (predecessor) {
            const origin = cause === null ? null : toAutomationRunExecutionInputV1Origin(cause);
            if (origin === null || createCanonicalJsonSigningInput(origin) !== createCanonicalJsonSigningInput(predecessor.origin)) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
        }
        const originSessionId = params.originSessionId ?? null;
        if (current.workflowAcceptedSnapshotEnvelope !== null) {
            if (current.revision === params.expectedRevision + 1 && current.sourceArtifactId === (params.sourceArtifactId ?? null)
                && (params.visibleTeamId === undefined || current.visibleTeamId === params.visibleTeamId)
                && current.originSessionId === originSessionId
                && (params.resultDelivery === undefined ? current.originDeliveryAckRevision === null : current.originDeliveryAckRevision !== null)
                && current.workflowAcceptedSnapshotEnvelope === params.acceptedEnvelope) {
                await assertWorkflowRunAdmissionKeysUnchangedTx(tx, params.accountId, params.runId, mode, params.recipientKeyEnvelopes ?? []);
                return {
                    disposition: "existing" as const,
                    acceptedEnvelope: current.workflowAcceptedSnapshotEnvelope,
                    run: await projectRunInTx(tx, current as WorkflowRunProjectionRow, params.accountId),
                };
            }
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const automation = await tx.automation.findFirst({ where: { id: params.automationId, accountId: params.accountId },
            select: { scopeSessionId: true } });
        // The admitted lifecycle source is independent of the habit's Session lifetime.
        const lifecycleSourceSessionId = cause?.kind === "trigger" && cause.triggerKind === "sessionLifecycle"
            ? cause.evidence.sourceSessionId : null;
        if (!automation || (!predecessor && (lifecycleSourceSessionId ?? automation.scopeSessionId) !== originSessionId)) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        if (originSessionId !== null) {
            const session = await tx.session.findFirst({ where: { id: originSessionId, accountId: params.accountId }, select: { id: true } });
            if (!session) throw new WorkflowRunServiceError("invalid_input");
        } else if (params.resultDelivery !== undefined) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const visibleTeamId = await withWorkflowRunAccess(() => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: params.accountId, sourceArtifactId: params.sourceArtifactId ?? null,
            authentication: params.authentication, artifactAuthentication: params.artifactAuthentication, consentFor,
            ...(params.visibleTeamId === undefined ? {} : { visibleTeamId: params.visibleTeamId }),
        }));
        const changed = await tx.automationRun.updateMany({ where: {
            id: params.runId,
            accountId: params.accountId,
            revision: params.expectedRevision,
            originKind: "automation",
            automationId: params.automationId,
            automation: { is: { accountId: params.accountId,
                ...(predecessor || lifecycleSourceSessionId !== null ? {} : { scopeSessionId: originSessionId }) } },
            claimedByMachineId: params.machineId,
            attempt: params.expectedAttempt,
            ...(adopting ? { ...automationRunWithoutExecutionWhere, state: "claimed", workflowCustodyState: null } : { workflowCustodyState: "pending" }),
            workflowAcceptedSnapshotEnvelope: null,
            workflowCheckpointEnvelope: null,
            executionInputEnvelope: params.definitionEnvelope,
            ...restriction,
            assignments: { some: assignment },
        }, data: { workflowAcceptedSnapshotEnvelope: params.acceptedEnvelope,
            // The original input is now in the accepted snapshot. Keep the pending claim readable by older workers.
            ...(bridgeEnvelope === undefined ? {} : { executionInputEnvelope: bridgeEnvelope }),
            workflowDisplaySummaryEnvelope: params.displayEnvelope ?? null, workflowHasCleanup: params.hasCleanup ?? null, workflowCustodyState: "pending", originSessionId,
            originDeliveryAckRevision: params.resultDelivery ? 0 : null,
            sourceArtifactId: params.sourceArtifactId ?? null,
            repositoryWorkflowLookupKey: params.sourceArtifactId == null ? params.repositoryWorkflowLookupKey : undefined,
            starterOrigin: params.starterOrigin,
            visibleTeamId, revision: { increment: 1 } } });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        // Until the snapshot is bound, another eligible computer can reclaim the Run.
        await tx.automationRunAssignment.deleteMany({
            where: { runId: params.runId, machineId: { not: params.machineId } },
        });
        await withWorkflowRunAccess(() => storeWorkflowRunInitialKeyEnvelopesInTx(tx, {
            actorAccountId: params.accountId, runId: params.runId, sourceArtifactId: params.sourceArtifactId ?? null,
            visibleTeamId, encryptionMode: mode, recipientKeyEnvelopes: params.recipientKeyEnvelopes ?? [],
        }));
        // The worker's first read after resolution needs only this committed key
        // projection: the checkpoint, result and root are still absent.
        const { run: row, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId },
            where => tx.automationRun.findUnique({ where, select: { ...workflowRunSelect, ...workflowRunKeyFactsSelect } })));
        await markWorkflowRunChangedTx(tx, params.accountId, params.runId, undefined, false, undefined, {
            prefetchedRun: row as WorkflowRunMutationRow,
            lifecyclePoolSelections: params.lifecyclePoolSelections,
        });
        return {
            disposition: "created" as const,
            acceptedEnvelope: row.workflowAcceptedSnapshotEnvelope!,
            run: await projectRunInTx(tx, row as WorkflowRunProjectionRow, params.accountId),
            keyCensus,
        };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-resolve-automation-accepted-snapshot",
    });
}

function validateWorkflowDestinationWrites(params: Readonly<{
    accountId: string; runId: string;
    mode: 'plain' | 'e2ee';
    writes: readonly WorkflowRunDestinationWriteV1[];
}>) {
    const ordinals = new Set<number>();
    for (const { ordinal, contentEnvelope } of params.writes) {
        if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal > 0x7fffffff || ordinals.has(ordinal)) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        ordinals.add(ordinal);
        assertWorkflowStoredEnvelopeOuterForMode({ raw: contentEnvelope, mode: params.mode,
            binding: { v: 1, purpose: "run_destination", accountId: params.accountId, runId: params.runId, ordinal } });
    }
}

export async function writeWorkflowDestinationsInTx(tx: Tx, rootRecordId: string, writes: readonly WorkflowRunDestinationWriteV1[]) {
    if (writes.length === 1) {
        const [write] = writes;
        await tx.workflowRunDestination.upsert({
            where: { rootRecordId_ordinal: { rootRecordId, ordinal: write.ordinal } },
            create: { rootRecordId, ...write },
            update: { contentEnvelope: write.contentEnvelope },
        });
        return;
    }
    // The caller has fenced publication and won the root revision CAS.
    // Replace only the named ordinals before the transaction exposes the new root.
    for (const rows of portableQueryChunks({ values: writes, bindingsPerValue: 3 })) {
        await tx.workflowRunDestination.deleteMany({
            where: { rootRecordId, ordinal: { in: rows.map(row => row.ordinal) } },
        });
        await tx.workflowRunDestination.createMany({ data: rows.map(row => ({ rootRecordId, ...row })) });
    }
}

/** Account conversion replaces the retained destination bytes under the invocation CAS. */
export async function rewriteWorkflowDestinationsInTx(tx: Tx, rows: readonly (WorkflowRunDestinationWriteV1 & {
    rootRecordId: string; sourceContentEnvelope: string;
})[]): Promise<boolean> {
    return updateRowsFromValuesInTx(tx, {
        table: "WorkflowRunDestination",
        matchTypes: { ordinal: "bigint" },
        rows: rows.map(row => ({
            where: { rootRecordId: row.rootRecordId, ordinal: row.ordinal, contentEnvelope: row.sourceContentEnvelope },
            set: { contentEnvelope: row.contentEnvelope },
        })),
    });
}

export async function initializeWorkflowRunExecution(params: Readonly<{
    accountId: string; runId: string; machineId: string; parentAttempt: number; expectedRevision: number;
    checkpointEnvelope: string; rootInvocation: Readonly<{ id: string; contentEnvelope: string; destinationWrites?: readonly WorkflowRunDestinationWriteV1[] }>;
    /** A worker that starts at once opens its root running instead of following up with a running transition. */
    rootLifecycle?: "running";
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    restrictedRunGrant?: AutomationV3WorkerClaimRequest["restrictedRunGrant"];
}>) {
    const grant = params.restrictedRunGrant;
    if (grant && (grant.accountId !== params.accountId || grant.runId !== params.runId
        || grant.machineId !== params.machineId)) {
        throw new WorkflowRunServiceError("run_access_denied");
    }
    return await inTx(async (tx) => {
        if (!WorkflowInvocationRecordIdSchema.safeParse(params.rootInvocation.id).success || !Number.isSafeInteger(params.parentAttempt) || params.parentAttempt < 0) throw new WorkflowRunServiceError("invalid_input");
        const mode = await loadCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness, params.runId);
        const installationId = await verifyWorkflowPrivateFirstStartInTx(tx, params, new Date(), "initialize");
        const assignment = { machineId: params.machineId,
            ...(installationId ? { admittedMachineInstallationId: installationId } : {}) };
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: params.runId } });
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.rootInvocation.contentEnvelope, mode, binding: { v: 1, purpose: "invocation_progress", accountId: params.accountId, runId: params.runId, recordId: params.rootInvocation.id, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" } });
        const destinationWrites = params.rootInvocation.destinationWrites ?? [];
        validateWorkflowDestinationWrites({ ...params, mode, writes: destinationWrites });
        const existing = await tx.automationRun.findFirst({
            where: { id: params.runId, accountId: params.accountId, claimedByMachineId: params.machineId, attempt: params.parentAttempt,
                assignments: { some: assignment }, workflowCustodyState: { not: null }, workflowAcceptedSnapshotEnvelope: { not: null } },
            select: { ...workflowRunSelect, workflowInvocations: { where: { parentRecordId: null, memberOrdinal: 0n }, take: 2, select: invocationSelect } },
        });
        if (existing && existing.workflowCheckpointEnvelope !== null) {
            const roots = existing.workflowInvocations as InvocationRow[];
            if ((!installationId || (existing.state === "running" && existing.revision === params.expectedRevision + 1
                    && roots[0]?.lifecycle === (params.rootLifecycle ?? "pending")))
                && roots.length === 1
                && roots[0]!.id === params.rootInvocation.id
                && roots[0]!.contentEnvelope === params.rootInvocation.contentEnvelope
                && decodeStoredText(existing.workflowCheckpointEnvelope, existing.workflowCheckpointEnvelopeBytes) === params.checkpointEnvelope) {
                if (installationId || destinationWrites.length) {
                    const storedRows = await tx.workflowRunDestination.findMany({
                        where: { rootRecordId: roots[0]!.id }, select: { ordinal: true, contentEnvelope: true },
                    });
                    const expected = new Map(destinationWrites.map(write => [write.ordinal, write.contentEnvelope]));
                    if (storedRows.length !== expected.size
                        || storedRows.some(write => expected.get(write.ordinal) !== write.contentEnvelope)) {
                        throw new WorkflowRunServiceError("currentness_conflict");
                    }
                }
                return { run: await projectRunInTx(tx, existing as WorkflowRunProjectionRow, params.accountId), initialization: "existing" as const,
                    rootInvocation: { index: projectInvocation(roots[0]!), contentEnvelope: roots[0]!.contentEnvelope } };
            }
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        if (!existing
            || existing.revision !== params.expectedRevision
            || (existing.state !== "claimed" && (installationId || (existing.state !== "queued" && existing.state !== "running")))
            || existing.workflowCustodyState !== "pending"
            || existing.workflowInvocations.length !== 0) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        if (await tx.workflowRunInvocation.findUnique({ where: { id: params.rootInvocation.id }, select: { id: true } })) throw new WorkflowRunServiceError("currentness_conflict");
        const root = await tx.workflowRunInvocation.create({ data: { id: params.rootInvocation.id, runId: params.runId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n, attempt: 0n, lifecycle: params.rootLifecycle ?? "pending", contentEnvelope: params.rootInvocation.contentEnvelope }, select: invocationSelect }) as InvocationRow;
        if (destinationWrites.length) {
            const destinationRows = destinationWrites.map(write => ({ rootRecordId: root.id, ...write }));
            for (const chunk of portableQueryChunks({ values: destinationRows, bindingsPerValue: 3 })) {
                await tx.workflowRunDestination.createMany({ data: [...chunk] });
            }
        }
        const storedCheckpoint = encodeStoredText(params.checkpointEnvelope);
        const now = new Date();
        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: params.parentAttempt,
                revision: params.expectedRevision,
                ...(installationId ? { state: "claimed", leaseExpiresAt: { gt: now },
                    assignments: { some: assignment }, workflowAcceptedSnapshotEnvelope: { not: null } }
                    : { state: { in: ["queued", "claimed", "running"] } }),
                workflowCustodyState: "pending",
                workflowCheckpointEnvelope: null,
            },
            data: { workflowCheckpointEnvelope: storedCheckpoint.value, workflowCheckpointEnvelopeBytes: storedCheckpoint.bytes, state: "running", startedAt: now, updatedAt: now, revision: { increment: 1 } },
        });
        if (updated.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        const parent = {
            ...existing,
            workflowCheckpointEnvelope: storedCheckpoint.value,
            workflowCheckpointEnvelopeBytes: storedCheckpoint.bytes,
            state: "running" as const,
            startedAt: now,
            updatedAt: now,
            revision: existing.revision + 1,
            workflowInvocations: [{ id: root.id }],
            _count: { workflowInvocations: 0 },
        } as WorkflowRunFullRow;
        await markWorkflowRunChangedTx(tx, params.accountId, params.runId, undefined, false, undefined, {
            prefetchedRun: parent,
            skipLifecycleAdmission: true,
        });
        afterTx(tx, () => log({ event: 'workflow_run_phase', runId: params.runId,
            phase: 'run_initialization', timestamp: new Date().toISOString() }));
        // The executor opens this root as its starting row instead of reading it back.
        return { run: await projectRunInTx(tx, parent as WorkflowRunProjectionRow, params.accountId, new Set<string>()), initialization: "created" as const,
            rootInvocation: { index: projectInvocation(root), contentEnvelope: root.contentEnvelope } };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-initialize-run-execution",
    });
}

export async function admitWorkflowInvocations(params: Readonly<{
    accountId: string; runId: string; machineId: string; parentAttempt: number; expectedRevision: number; checkpointEnvelope: string;
    invocations: readonly Readonly<{
        id: string; sequence: bigint; parentRecordId: string; memberOrdinal: bigint;
        lifecycle?: "pending" | "waiting_for_capacity" | "running" | "admitting" | "skipped"; contentEnvelope: string;
        replaces?: Readonly<{ id: string; attempt: bigint; contentRevision: bigint }>;
    }>[];
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    cancelCleanup?: true;
}>) {
    if (params.invocations.length === 0 || !Number.isSafeInteger(params.parentAttempt) || params.parentAttempt < 0) throw new WorkflowRunServiceError("invalid_input");
    return await inTx(async (tx) => {
        const invocationIds = params.invocations.map((invocation) => invocation.id);
        if (new Set(invocationIds).size !== invocationIds.length) throw new WorkflowRunServiceError("invalid_input");
        if (new Set(params.invocations.map((item) => JSON.stringify([item.parentRecordId, item.memberOrdinal.toString()]))).size !== params.invocations.length) throw new WorkflowRunServiceError("invalid_input");
        for (const invocation of params.invocations) {
            if (!WorkflowInvocationRecordIdSchema.safeParse(invocation.id).success
                || invocation.sequence < 0n || invocation.sequence > MAX_DATABASE_BIGINT
                || invocation.memberOrdinal < 0n || invocation.memberOrdinal > MAX_DATABASE_BIGINT) {
                throw new WorkflowRunServiceError("invalid_input");
            }
            if (invocation.replaces && (!WorkflowInvocationRecordIdSchema.safeParse(invocation.replaces.id).success
                || invocation.lifecycle === "running" || invocation.lifecycle === "admitting" || invocation.lifecycle === "skipped"
                || invocation.replaces.id === invocation.id || invocation.replaces.attempt < 0n
                || invocation.replaces.attempt >= MAX_DATABASE_BIGINT || invocation.replaces.contentRevision < 0n
                || invocation.replaces.contentRevision >= MAX_DATABASE_BIGINT)) throw new WorkflowRunServiceError("invalid_input");
        }
        const inputDeliverable = params.invocations.some(invocation => invocation.lifecycle === "admitting");
        const publishesChange = params.invocations.some(invocation => invocation.replaces
            || invocation.lifecycle === "waiting_for_capacity" || invocation.lifecycle === "running");
        const mode = await loadCurrentWorkflowAccountModeTx(
            tx, params.accountId, params.accountCurrentness, params.runId, undefined,
            { includeWatchers: false, includeFollowDestinations: false, includeManagedWakes: inputDeliverable },
        );
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: params.runId } });
        for (const invocation of params.invocations) {
            assertWorkflowStoredEnvelopeOuterForMode({
                raw: invocation.contentEnvelope,
                mode,
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: params.accountId,
                    runId: params.runId,
                    recordId: invocation.id,
                    sequence: invocation.sequence.toString(),
                    parentRecordId: invocation.parentRecordId,
                    memberOrdinal: invocation.memberOrdinal.toString(),
                    attempt: (invocation.replaces ? invocation.replaces.attempt + 1n : 0n).toString(),
                },
            });
        }
        const current = await tx.automationRun.findFirst({
            where: { id: params.runId, accountId: params.accountId, claimedByMachineId: params.machineId, attempt: params.parentAttempt, assignments: { some: { machineId: params.machineId } }, workflowCustodyState: "pending", workflowCheckpointEnvelope: { not: null } },
            select: { ...workflowRunMutationRowSelect, workflowCheckpointEnvelope: true, workflowCheckpointEnvelopeBytes: true },
        });
        if (!current) throw new WorkflowRunServiceError("currentness_conflict");
        const existingRows: InvocationRow[] = [];
        for (const idChunk of portableQueryChunks({ values: invocationIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            existingRows.push(...await tx.workflowRunInvocation.findMany({ where: { id: { in: [...idChunk] } }, select: invocationSelect }) as InvocationRow[]);
        }
        if (existingRows.length > 0) {
            const byId = new Map(existingRows.map((row) => [row.id, row]));
            const replaceIds = params.invocations.flatMap((item) => item.replaces ? [item.replaces.id] : []);
            const previousRows: InvocationRow[] = [];
            for (const idChunk of portableQueryChunks({ values: replaceIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                previousRows.push(...await tx.workflowRunInvocation.findMany({ where: { runId: params.runId,
                    id: { in: [...idChunk] } }, select: invocationSelect }) as InvocationRow[]);
            }
            const previousById = new Map(previousRows.map((row) => [row.id, row]));
            const exact = existingRows.length === params.invocations.length
                && current.revision === params.expectedRevision + 1
                && decodeStoredText(current.workflowCheckpointEnvelope, current.workflowCheckpointEnvelopeBytes) === params.checkpointEnvelope
                && params.invocations.every((invocation) => {
                    const row = byId.get(invocation.id);
                    return row?.runId === params.runId
                        && row.parentRecordId === invocation.parentRecordId
                        && row.sequence === invocation.sequence
                        && row.memberOrdinal === invocation.memberOrdinal
                        && row.attempt === (invocation.replaces ? invocation.replaces.attempt + 1n : 0n)
                        && row.contentRevision === 0n
                        && row.lifecycle === (invocation.lifecycle ?? "pending")
                        && row.contentEnvelope === invocation.contentEnvelope
                        && (!invocation.replaces || (() => {
                            const previous = previousById.get(invocation.replaces.id);
                            return previous?.parentRecordId === invocation.parentRecordId
                                && previous.memberOrdinal === invocation.memberOrdinal
                                && previous.attempt === invocation.replaces.attempt
                                && previous.contentRevision === invocation.replaces.contentRevision + 1n
                                && previous.lifecycle === "superseded";
                        })());
                });
            if (!exact) throw new WorkflowRunServiceError("currentness_conflict");
            return {
                invocations: params.invocations.map((invocation) => projectInvocation(byId.get(invocation.id)!)),
                parentRevision: current.revision,
                disposition: "existing" as const,
            };
        }
        if (current.revision !== params.expectedRevision) throw new WorkflowRunServiceError("currentness_conflict");
        const parentIds = [...new Set(params.invocations.map((item) => item.parentRecordId))];
        const newSlots = params.invocations.filter((invocation) => !invocation.replaces);
        const id = workflowRunSqlIdentifier;
        let validParents = 0;
        let occupiedSlots = 0;
        let maxSequenceRaw: number | bigint | null = null;
        if (parentIds.length + newSlots.length * 2 + 3 <= portableQueryMaxChunkSize({ bindingsPerValue: 1 })) {
            const occupiedSlotsSql = newSlots.length === 0
                ? prismaRuntime.sql`0`
                : prismaRuntime.sql`(SELECT COUNT(*) FROM ${id("WorkflowRunInvocation")} WHERE ${id("runId")} = ${params.runId} AND (${prismaRuntime.join(
                    newSlots.map((invocation) => prismaRuntime.sql`(${id("parentRecordId")} = ${invocation.parentRecordId} AND ${id("memberOrdinal")} = ${invocation.memberOrdinal})`),
                    " OR ",
                )}))`;
            const [admissionChecks] = await tx.$queryRaw<Array<{
                validParents: number | bigint;
                occupiedSlots: number | bigint;
                maxSequence: number | bigint | null;
            }>>(prismaRuntime.sql`
                SELECT
                    (SELECT COUNT(*) FROM ${id("WorkflowRunInvocation")} WHERE ${id("runId")} = ${params.runId} AND ${id("id")} IN (${prismaRuntime.join(parentIds)})) AS ${id("validParents")},
                    ${occupiedSlotsSql} AS ${id("occupiedSlots")},
                    (SELECT MAX(${id("sequence")}) FROM ${id("WorkflowRunInvocation")} WHERE ${id("runId")} = ${params.runId} AND ${id("sequence")} < ${BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence)}) AS ${id("maxSequence")}
            `);
            validParents = Number(admissionChecks?.validParents ?? 0);
            occupiedSlots = Number(admissionChecks?.occupiedSlots ?? 0);
            maxSequenceRaw = admissionChecks?.maxSequence ?? null;
        } else {
            for (const parentChunk of portableQueryChunks({ values: parentIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                validParents += await tx.workflowRunInvocation.count({
                    where: { runId: params.runId, id: { in: [...parentChunk] } },
                });
            }
            for (const slotChunk of portableQueryChunks({ values: newSlots, bindingsPerValue: 2, fixedBindings: 2 })) {
                const [slotCheck] = await tx.$queryRaw<Array<{ occupiedSlots: number | bigint }>>(prismaRuntime.sql`
                    SELECT COUNT(*) AS ${id("occupiedSlots")} FROM ${id("WorkflowRunInvocation")}
                    WHERE ${id("runId")} = ${params.runId} AND (${prismaRuntime.join(
                        slotChunk.map((invocation) => prismaRuntime.sql`(${id("parentRecordId")} = ${invocation.parentRecordId} AND ${id("memberOrdinal")} = ${invocation.memberOrdinal})`),
                        " OR ",
                    )})`);
                occupiedSlots += Number(slotCheck?.occupiedSlots ?? 0);
                if (occupiedSlots !== 0) break;
            }
            const maxRow = await tx.workflowRunInvocation.aggregate({
                where: { runId: params.runId, sequence: { lt: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence) } },
                _max: { sequence: true },
            });
            maxSequenceRaw = maxRow._max.sequence;
        }
        if (validParents !== parentIds.length) throw new WorkflowRunServiceError("invalid_input");
        if (occupiedSlots !== 0) throw new WorkflowRunServiceError("currentness_conflict");
        const replacements = params.invocations.filter((invocation) => invocation.replaces !== undefined);
        const replaceableLifecycle: Prisma.WorkflowRunInvocationWhereInput["lifecycle"] = { in: ["waiting_for_review", "failed"] };
        if (replacements.length > 0) {
            const previousRows: InvocationSlotKey[] = [];
            for (const chunk of portableQueryChunks({ values: replacements, bindingsPerValue: 7, fixedBindings: 2 })) {
                previousRows.push(...await tx.workflowRunInvocation.findMany({
                    where: {
                        runId: params.runId,
                        OR: chunk.map((invocation) => ({
                            id: invocation.replaces!.id,
                            parentRecordId: invocation.parentRecordId,
                            memberOrdinal: invocation.memberOrdinal,
                            attempt: invocation.replaces!.attempt,
                            contentRevision: invocation.replaces!.contentRevision,
                            lifecycle: replaceableLifecycle,
                        })),
                    },
                    select: { parentRecordId: true, memberOrdinal: true, attempt: true },
                }));
            }
            if (previousRows.length !== replacements.length) throw new WorkflowRunServiceError("currentness_conflict");
            await assertCurrentWorkflowInvocationsBatchTx(tx, params.runId, previousRows);
        }
        const maxSequence = maxSequenceRaw === null || maxSequenceRaw === undefined
            ? -1n
            : BigInt(maxSequenceRaw);
        const nextSequence = maxSequence + 1n;
        if (params.invocations.some((invocation, index) => invocation.sequence !== nextSequence + BigInt(index))) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        // Fresh admitting rows preserve attention. With no origin Session, only
        // a batch that publishes a Run change needs to read it.
        const deliveryBefore = (publishesChange || (inputDeliverable && current.originSessionId !== null))
            ? await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, current)
            : null;
        const storedCheckpoint = encodeStoredText(params.checkpointEnvelope);
        const changed = await tx.automationRun.updateMany({ where: { ...workflowInputAdmissionWhere({ ...params, allowCancelCleanup: true }), revision: params.expectedRevision }, data: { workflowCheckpointEnvelope: storedCheckpoint.value, workflowCheckpointEnvelopeBytes: storedCheckpoint.bytes, revision: { increment: 1 } } });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        for (const chunk of portableQueryChunks({ values: replacements, bindingsPerValue: 7, fixedBindings: 4 })) {
            const superseded = await tx.workflowRunInvocation.updateMany({
                where: {
                    runId: params.runId,
                    OR: chunk.map((invocation) => ({
                        id: invocation.replaces!.id,
                        parentRecordId: invocation.parentRecordId,
                        memberOrdinal: invocation.memberOrdinal,
                        attempt: invocation.replaces!.attempt,
                        contentRevision: invocation.replaces!.contentRevision,
                        lifecycle: replaceableLifecycle,
                    })),
                },
                data: { lifecycle: "superseded", contentRevision: { increment: 1 } },
            });
            if (superseded.count !== chunk.length) throw new WorkflowRunServiceError("currentness_conflict");
        }
        const now = new Date();
        const created: InvocationRow[] = params.invocations.map((invocation) => ({
            id: invocation.id,
            runId: params.runId,
            sequence: invocation.sequence,
            parentRecordId: invocation.parentRecordId,
            memberOrdinal: invocation.memberOrdinal,
            attempt: invocation.replaces ? invocation.replaces.attempt + 1n : 0n,
            contentRevision: 0n,
            lifecycle: invocation.lifecycle ?? "pending",
            waitDateOnly: null,
            contentEnvelope: invocation.contentEnvelope,
            createdAt: now,
            updatedAt: now,
        }));
        for (const chunk of portableQueryChunks({ values: created, bindingsPerValue: 12 })) {
            await tx.workflowRunInvocation.createMany({ data: [...chunk] });
        }
        // Pending allocation is recovery state. A running structure or a
        // capacity/review change is immediately visible. Direct `admitting`
        // keeps the exact input-deliverable Session hint and wake.
        if (publishesChange) {
            const summaryOrAttentionChanged = replacements.length > 0
                || created.some((row) => row.lifecycle === "waiting_for_capacity"
                    || isWorkflowInvocationInAttentionV1(row));
            await markWorkflowRunChangedTx(tx, params.accountId, params.runId, deliveryBefore, inputDeliverable, {
                summaryChanged: summaryOrAttentionChanged,
                attentionChanged: summaryOrAttentionChanged,
            }, {
                prefetchedRun: { ...current, revision: params.expectedRevision + 1 },
                skipLifecycleAdmission: true,
            });
        } else if (deliveryBefore) {
            await reconcileWorkflowRunAttentionAndHintTx(
                tx, params.accountId, params.runId, deliveryBefore, true,
                { ...deliveryBefore, revision: params.expectedRevision + 1 },
            );
        }
        return { invocations: created.map(projectInvocation), parentRevision: params.expectedRevision + 1, disposition: "created" as const };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-admit-invocations",
    });
}

function acceptedWorkflowRunWhere(accountId: string): Prisma.AutomationRunWhereInput {
    return { accountId, workflowCustodyState: { not: null }, workflowAcceptedSnapshotEnvelope: { not: null } };
}

/** Workflow identity in shared AutomationRun storage, without disclosing content. */
export function workflowRunIdentityWhere(params: Readonly<{ accountId: string; runId: string }>): Prisma.AutomationRunWhereInput {
    return { id: params.runId, ...acceptedWorkflowRunWhere(params.accountId) };
}

export async function isTerminalWorkflowReturnForOriginInTx(tx: Tx, input: Readonly<{
    accountId: string; workflowRunId: string; sessionId: string;
}>): Promise<boolean> {
    return await tx.automationRun.findFirst({
        where: { ...workflowRunIdentityWhere({ accountId: input.accountId, runId: input.workflowRunId }),
            originSessionId: input.sessionId, state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] } },
        select: { id: true },
    }) !== null;
}

/** Projects existence only for Sessions already admitted to the Account's runtime snapshot. */
export async function readWorkflowOriginSessionBindingsInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionIds: readonly string[] }>,
): Promise<ReadonlySet<string>> {
    const rows = await tx.session.findMany({
        where: { id: { in: [...params.sessionIds] }, accountId: params.accountId,
            originatedWorkflowRuns: { some: acceptedWorkflowRunWhere(params.accountId) } },
        select: { id: true },
    });
    const bound = new Set(rows.map(row => row.id));
    // A Session a result was handed to reads its deliveries too, though it never started a Workflow.
    const others = params.sessionIds.filter(id => !bound.has(id));
    const received = others.length === 0 ? [] : await tx.automationRun.findMany({
        where: { ...acceptedWorkflowRunWhere(params.accountId), resultRecipientSessionId: { in: others } },
        distinct: ["resultRecipientSessionId"], select: { resultRecipientSessionId: true },
    });
    for (const { resultRecipientSessionId } of received) if (resultRecipientSessionId) bound.add(resultRecipientSessionId);
    return bound;
}

/** Projects the context admitted for this live Run and verified Machine installation. */
export async function resolveAssignedWorkflowRunCredentialContext(input: Readonly<{
    accountId: string;
    installationId: string;
    workflowRunId: string;
}>) {
    const run = await db.automationRun.findFirst({
        where: {
            ...workflowRunIdentityWhere({ accountId: input.accountId, runId: input.workflowRunId }),
            state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
            assignments: { some: { admittedMachineInstallationId: input.installationId } },
        },
        select: { originSessionId: true, visibleTeamId: true },
    });
    return run ? { ok: true as const, ...run } : { ok: false as const, code: 'run_not_found' as const };
}

/** Control observes only the Run token and, when requested, the original root. */
export async function getWorkflowRunControl(params: Readonly<{ accountId: string; runId: string; projection: 'control' | 'revision'; authentication?: SessionAccessAuthentication }>) {
    return inReadSnapshot(async tx => {
        const { run: parent, ownerAccountId, encryptionMode } = await withWorkflowRunAccess(() => readWorkflowRunControlAccessInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, requireAcceptedSnapshot: true, authentication: params.authentication },
            where => tx.automationRun.findUnique({ where, select: { state: true, revision: true, ...workflowRunAccessFactsSelect } })));
        const run = { state: parent.state, revision: parent.revision };
        if (params.projection === 'revision') return { run };
        const root = await tx.workflowRunInvocation.findFirst({ where: { runId: params.runId,
            parentRecordId: null, sequence: 0n, memberOrdinal: 0n, attempt: 0n }, select: invocationSelect });
        return { run, rootProgress: projectWorkflowInvocationProgress(root, { runId: params.runId, ownerAccountId, encryptionMode }) };
    }, { transactionClass: 'workflow-get-run-control' });
}

const preExecutionFailureSelect = {
    state: true, automationId: true, errorCode: true, errorMessage: true, workflowAcceptedSnapshotEnvelope: true,
} satisfies Prisma.AutomationRunSelect;

function refuseExactPreExecutionFailure(
    row: Prisma.AutomationRunGetPayload<{ select: typeof preExecutionFailureSelect }>,
    keyCensus: Pick<WorkflowRunRecipientCensusResponseV1, 'ownerAccountId' | 'encryptionMode'>,
    accountId: string,
) {
    // Exact owner reads return the admitted failure detail independently of the list projection.
    if (accountId !== keyCensus.ownerAccountId || row.state !== 'failed'
        || row.workflowAcceptedSnapshotEnvelope !== null || row.automationId === null) return;
    if (row.errorCode === 'recipient_key_unavailable' || row.errorCode === WORKFLOW_PR_HEAD_UNAVAILABLE_V1
        || row.errorCode === 'home_sign_in_address_missing') {
        throw new WorkflowRunServiceError(row.errorCode);
    }
    if (!isAutomationRunPreExecutionFailureDetailCodeV1(row.errorCode)) return;
    const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(row.errorMessage);
    const validEnvelope = envelope !== null && validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1({
        mode: keyCensus.encryptionMode, envelope,
    }).kind === 'available';
    throw new WorkflowRunServiceError(row.errorCode, {
        automationId: row.automationId, envelope: validEnvelope ? row.errorMessage : null,
    });
}

async function readPlainWorkflowRunUsageSummaryInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; runId: string }>,
): Promise<WorkflowUsageV1 | undefined> {
    const usageAccumulator = createWorkflowRunUsageAccumulatorV1();
    let pageAfterSequence: bigint | null = null;
    let pageAfterId: string | null = null;
    for (;;) {
        const rows: ReadonlyArray<Readonly<{
            id: string;
            sequence: bigint;
            parentRecordId: string | null;
            memberOrdinal: bigint;
            attempt: bigint;
            contentEnvelope: string;
        }>> = await tx.workflowRunInvocation.findMany({
            where: { NOT: workflowRunRevisionSlot,
                runId: params.runId,
                ...(pageAfterSequence !== null && pageAfterId
                    ? { OR: [{ sequence: { gt: pageAfterSequence } }, { sequence: pageAfterSequence, id: { gt: pageAfterId } }] }
                    : {}),
            },
            orderBy: [{ sequence: "asc" }, { id: "asc" }],
            take: WORKFLOW_PAGE_DATABASE_BATCH_ROWS + 1,
            select: { id: true, sequence: true, parentRecordId: true, memberOrdinal: true, attempt: true, contentEnvelope: true },
        });
        const candidates = rows.slice(0, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
        for (const row of candidates) {
            const envelope = parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope);
            if (!envelope) return undefined;
            const opened = openWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: params.accountId,
                    runId: params.runId,
                    recordId: row.id,
                    sequence: row.sequence.toString(),
                    parentRecordId: row.parentRecordId,
                    memberOrdinal: row.memberOrdinal.toString(),
                    attempt: row.attempt.toString(),
                },
                envelope,
            });
            if (opened.kind !== "available") return undefined;
            usageAccumulator.add(opened.content);
        }
        if (rows.length <= WORKFLOW_PAGE_DATABASE_BATCH_ROWS) break;
        const last = candidates.at(-1);
        if (!last) break;
        pageAfterSequence = last.sequence;
        pageAfterId = last.id;
    }
    return usageAccumulator.read();
}

export async function getWorkflowRun(params: Readonly<{
    accountId: string; runId: string; includeUsage?: boolean; retainedHistory?: true;
    authentication?: SessionAccessAuthentication; forPressedRunner?: boolean;
}>) {
    return await inReadSnapshot(async (tx) => {
        const { run: row, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication, retainedHistory: params.retainedHistory },
            where => tx.automationRun.findUnique({ where, select: { ...workflowRunSelect, workflowDisplaySummaryEnvelope: true, errorMessage: true, ...workflowRunKeyFactsSelect } })));
        const mode = keyCensus.encryptionMode;
        if (row.workflowAcceptedSnapshotEnvelope === null) {
            refuseExactPreExecutionFailure(row, keyCensus, params.accountId);
            if (row.errorCode === "requester_custody_unavailable") throw new WorkflowRunServiceError(row.errorCode);
            throw new WorkflowRunServiceError(row.workflowCustodyState === "pending" ? "custody_pending" : "content_unavailable");
        }
        const checkpointEnvelope = decodeStoredText(row.workflowCheckpointEnvelope, row.workflowCheckpointEnvelopeBytes);
        const resultEnvelope = decodeStoredText(row.resultEnvelope, row.resultEnvelopeBytes);
        assertKeptWorkflowStoredEnvelopeReadable({ raw: row.workflowAcceptedSnapshotEnvelope, mode, binding: { v: 1, purpose: "accepted_snapshot", accountId: keyCensus.ownerAccountId, runId: params.runId } });
        if (checkpointEnvelope !== null) assertKeptWorkflowStoredEnvelopeReadable({ raw: checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: keyCensus.ownerAccountId, runId: params.runId } });
        if (resultEnvelope !== null) assertKeptWorkflowStoredEnvelopeReadable({ raw: resultEnvelope, mode, binding: { v: 1, purpose: "final_result", accountId: keyCensus.ownerAccountId, runId: params.runId } });
        const hasInvocations = row.workflowInvocations.length > 0;
        const progress = hasInvocations || workflowRunCanHaveInterruptedFailure(row, params.accountId)
            ? await readWorkflowRunProjectionProgressInTx(tx, [row], "held", params.accountId)
            : {
                attentionIds: new Set<string>(),
                failedStepTimes: new Map<string, Date>(),
                rootsByRunId: new Map<string, WorkflowRootProjectionRow>(),
                heldByRunId: new Map<string, InvocationRow>(),
                approvalHoldsByRunId: new Map<string, InvocationRow[]>(),
            };
        const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, [row]);
        const usageSummary = params.includeUsage === true && mode === "plain" && hasInvocations
            ? await readPlainWorkflowRunUsageSummaryInTx(tx, { accountId: keyCensus.ownerAccountId, runId: params.runId })
            : undefined;
        const failedSteps = await readRunsWithFailedStepsInTx(tx, [row]);
        const runBase = projectRun({
            ...(row as WorkflowRunProjectionRow),
            hasFailedSteps: failedSteps.has(row.id),
            failedStepAt: progress.failedStepTimes.get(row.id),
            invocationAttentionRequired: progress.attentionIds.has(row.id),
            frontierContinuationAvailable: continuation.has(row.id),
        }, params.accountId);
        const run = usageSummary === undefined ? runBase : { ...runBase, usageSummary };
        const pressedTeam = params.forPressedRunner && keyCensus.visibleTeamId
            ? await tx.team.findFirst({ where: { id: keyCensus.visibleTeamId, archivedAt: null },
                select: { sessionCreationPolicy: true } })
            : undefined;
        const displayEnvelope = run.starterOrigin ? row.workflowDisplaySummaryEnvelope : null;
        if (displayEnvelope !== null) assertKeptWorkflowStoredEnvelopeReadable({ raw: displayEnvelope, mode, binding: { v: 1, purpose: "display_summary", accountId: keyCensus.ownerAccountId, runId: params.runId } });
        return { run, managedCreationId: row.managedCreationId, acceptedEnvelope: row.workflowAcceptedSnapshotEnvelope, checkpointEnvelope, resultEnvelope, keyCensus,
            ...(isManualObservationComparison(row.observationReservationKey) ? { compareObservation: true as const } : {}),
            ...(displayEnvelope === null ? {} : { displayEnvelope }),
            ...(pressedTeam !== undefined ? { pressedTeamPolicy: pressedTeam?.sessionCreationPolicy ?? null } : {}),
            rootProgress: projectWorkflowInvocationProgress(progress.rootsByRunId.get(row.id), keyCensus),
            heldProgress: projectWorkflowHeldProgress(progress.heldByRunId.get(row.id), progress.approvalHoldsByRunId.get(row.id) ?? [], keyCensus) };
    }, { transactionClass: "workflow-get-run" });
}

/** Acknowledge only the owner's exact presented failure, without advancing operational revision or lifecycle. */
export async function setWorkflowRunReadState(params: Readonly<{ accountId: string; runId: string; revision: number; failedAt: string; authentication?: SessionAccessAuthentication }>) {
    return inTx(async tx => {
        const access = await resolveWorkflowRunAccessTx(tx, { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication });
        if (access.ownerAccountId !== params.accountId) throw new WorkflowRunServiceError('run_access_denied');
        await acquireWorkflowRunOwnerPublicationLocksInTx(tx, params);
        const row = await tx.automationRun.findFirst({ where: workflowRunIdentityWhere(params),
            select: { id: true, ...workflowRunSummaryTargetSelect, ...ORIGIN_DELIVERY_SIGNAL_ROW_SELECT, updatedAt: true } });
        if (!row) throw new WorkflowRunServiceError('run_not_found');
        const index = workflowRunCanHaveInterruptedFailure(row, params.accountId)
            ? await readWorkflowRunAttentionIndexInTx(tx, [row], params.accountId) : null;
        const observation = { ...row, failedStepAt: index?.failedStepTimes.get(row.id) };
        const failedAt = workflowRunFailureAt(observation, params.accountId);
        if (!failedAt || failedAt.toISOString() !== params.failedAt) {
            throw new WorkflowRunServiceError('currentness_conflict');
        }
        if (!workflowRunFailureUnseen(observation, params.accountId) && row.attentionSeenFailureAt !== null) {
            return { runId: params.runId, attentionSeenFailureAt: row.attentionSeenFailureAt.toISOString() };
        }
        if (row.revision !== params.revision) throw new WorkflowRunServiceError('currentness_conflict');
        const readAt = row.state === "failed" ? failedAt : new Date(Math.max(Date.now(), failedAt.getTime()));
        const changed = await tx.automationRun.updateMany({
            where: { ...workflowRunIdentityWhere(params), state: row.state, revision: params.revision, finishedAt: row.finishedAt },
            data: { attentionSeenFailureAt: readAt, updatedAt: row.updatedAt },
        });
        if (changed.count !== 1) throw new WorkflowRunServiceError('currentness_conflict');
        await acknowledgeEndedRunStepsInTx(tx, {
            accountId: params.accountId, runId: params.runId, failedAt,
            authentication: params.authentication ?? backgroundDeliveryAuthentication(),
        });
        // Use the notice publication; acknowledging a failure has no operational lifecycle effects.
        await publishWorkflowRunChangeTx(tx, [params.accountId], params.runId, {
            summary: workflowRunSummaryTarget(row), attentionChanged: true,
        });
        return { runId: params.runId, attentionSeenFailureAt: readAt.toISOString() };
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'workflow-run-read-state' });
}

type PageOptions = Readonly<{ cursor?: string; limit?: number; pageByteLimit: number }>;

const ORIGIN_INPUT_CANDIDATE_LIFECYCLES = ["admitting", "cancel_requested"] as const;

/** Origin runtimes reconcile committed snapshots, including inputs whose control closed while offline. */
export async function pullWorkflowRunOriginDelivery(params: PageOptions & Readonly<{ accountId: string; originSessionId: string }>) {
    if (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit <= 0)) throw new WorkflowRunServiceError("invalid_input");
    const queryKey = JSON.stringify({ accountId: params.accountId, originSessionId: params.originSessionId, selector: "workflow_origin_delivery_v1" });
    const decoded = params.cursor ? decodeKeysetCursorV1(params.cursor, queryKey) : null;
    const afterDate = decoded?.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
    if (params.cursor && (!afterDate || !afterId)) throw new WorkflowRunServiceError("invalid_input");
    type DeliverySnapshot = { run: WorkflowRunSummaryV1; acceptedEnvelope: string; checkpointEnvelope: string | null; resultEnvelope: string | null; invocations: never[]; hasOriginInputCandidates: boolean; recipientSessionId?: string | null; recipientEnvelope?: string | null };
    const cursorFor = (snapshot: DeliverySnapshot) => encodeKeysetCursorV1({ queryKey, parts: [snapshot.run.createdAt, snapshot.run.id] });
    return await inReadSnapshot(async (tx) => {
        const session = await tx.session.findFirst({ where: { id: params.originSessionId, accountId: params.accountId, archivedAt: null }, select: { id: true } });
        if (!session) throw new WorkflowRunServiceError("run_not_found");
        const mode = await readAccountModeTx(tx, params.accountId);
        const wanted = params.limit ?? Number.POSITIVE_INFINITY;
        let pageAfterDate = afterDate;
        let pageAfterId = afterId;
        let collected: DeliverySnapshot[] = [];
        let collectedBytes = 2;
        for (;;) {
            const batchSize = Math.min(wanted - collected.length, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
            const pendingDelivery = {
                originDeliveryAckRevision: { not: null },
                revision: { gt: tx.automationRun.fields.originDeliveryAckRevision },
            } satisfies Prisma.AutomationRunWhereInput;
            const readArm = (arm: Prisma.AutomationRunWhereInput) => tx.automationRun.findMany({
                where: {
                    ...acceptedWorkflowRunWhere(params.accountId),
                    AND: [arm, ...(pageAfterDate && pageAfterId ? [{ OR: [
                        { createdAt: { lt: new Date(pageAfterDate) } }, { createdAt: new Date(pageAfterDate), id: { lt: pageAfterId } },
                    ] }] : [])],
                },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: batchSize + 1,
                select: { ...workflowRunSelect, workflowInvocations: { where: { lifecycle: { in: [...ORIGIN_INPUT_CANDIDATE_LIFECYCLES] } }, take: 1, select: { id: true } } },
            }) as Promise<WorkflowRunFullRow[]>;
            // Each arm can use its Session index. Merge the two bounded reads into one cursor order.
            const origins = await readArm({ originSessionId: params.originSessionId, OR: [
                { ...workflowDeliveryResultConditions.origin, ...pendingDelivery },
                { workflowInvocations: { some: { lifecycle: { in: [...ORIGIN_INPUT_CANDIDATE_LIFECYCLES] } } } },
            ] });
            const successors = await readArm({ resultRecipientSessionId: params.originSessionId, originSessionId: { not: null },
                ...workflowDeliveryResultConditions.successor, ...pendingDelivery });
            const rows = [...origins, ...successors].sort(compareWorkflowRunListOrder);
            const candidates = rows.slice(0, batchSize);
            const { attentionIds, failedStepTimes } = await readWorkflowRunAttentionIndexInTx(tx, candidates, params.accountId);
            const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, candidates);
            const failedSteps = await readRunsWithFailedStepsInTx(tx, candidates);
            const batchHasMore = rows.length > batchSize;
            const snapshots: DeliverySnapshot[] = candidates.map(row => {
                const recipient = workflowDeliveryRecipient(row);
                const isRecipient = recipient === params.originSessionId;
                const checkpointEnvelope = decodeStoredText(row.workflowCheckpointEnvelope, row.workflowCheckpointEnvelopeBytes);
                const resultEnvelope = isRecipient ? decodeStoredText(row.resultEnvelope, row.resultEnvelopeBytes) : null;
                assertWorkflowStoredEnvelopeOuterForMode({ raw: row.workflowAcceptedSnapshotEnvelope!, mode, binding: { v: 1, purpose: "accepted_snapshot", accountId: params.accountId, runId: row.id } });
                if (checkpointEnvelope !== null) assertWorkflowStoredEnvelopeOuterForMode({ raw: checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: row.id } });
                if (resultEnvelope !== null) assertWorkflowStoredEnvelopeOuterForMode({ raw: resultEnvelope, mode, binding: { v: 1, purpose: "final_result", accountId: params.accountId, runId: row.id } });
                // Candidate progress uses the existing byte-paged invocation owner, so even
                // a Run with many valid parallel inputs never exceeds a grouped snapshot page.
                return { run: projectRun({ ...row, failedStepAt: failedStepTimes.get(row.id), invocationAttentionRequired: attentionIds.has(row.id), frontierContinuationAvailable: continuation.has(row.id), hasFailedSteps: failedSteps.has(row.id) }, params.accountId), acceptedEnvelope: row.workflowAcceptedSnapshotEnvelope!, checkpointEnvelope, resultEnvelope, invocations: [],
                    hasOriginInputCandidates: row.originSessionId === params.originSessionId && row.workflowInvocations.length > 0,
                    ...(row.resultRecipientSessionId !== null ? { recipientSessionId: isRecipient ? recipient : null,
                        recipientEnvelope: isRecipient ? row.resultRecipientEnvelope : null } : {}) };
            });
            const bounded = appendBoundedPage({
                existing: collected, existingBytes: collectedBytes, candidates: snapshots,
                byteLimit: params.pageByteLimit, serializeMembers: snapshot => [JSON.stringify(snapshot)],
                emptyPage: nextCursor => ({ runs: [], nextCursor: nextCursor ?? null }), nextCursorFor: cursorFor,
                hasMoreAfter: index => index < snapshots.length - 1 || batchHasMore,
            });
            collected = bounded.rows;
            collectedBytes = bounded.bytes;
            if (bounded.shortened || collected.length >= wanted || !batchHasMore) {
                const last = collected.at(-1);
                return { runs: collected, nextCursor: (bounded.shortened || batchHasMore) && last ? cursorFor(last) : null };
            }
            const last = candidates[candidates.length - 1]!;
            pageAfterDate = last.createdAt.toISOString();
            pageAfterId = last.id;
        }
    }, { transactionClass: "workflow-pull-run-origin-delivery" });
}

/** Return still-owed results in the transaction that removes their assigned Session. */
export async function restoreWorkflowResultsForDeletedSessionInTx(tx: Tx, accountId: string, sessionId: string) {
    const terminalStates = [...AUTOMATION_RUN_TERMINAL_STATES];
    const where = {
        accountId, resultRecipientSessionId: sessionId,
        OR: [
            { state: { notIn: terminalStates } },
            { revision: { gt: tx.automationRun.fields.originDeliveryAckRevision } },
        ],
    } satisfies Prisma.AutomationRunWhereInput;
    const runs = await tx.automationRun.findMany({ where, select: {
        id: true,
    } });
    for (const candidate of runs) {
        const updated = await tx.automationRun.updateMany({
            where: { ...where, id: candidate.id },
            data: { resultRecipientSessionId: null, resultRecipientEnvelope: null },
        });
        if (updated.count !== 1) continue;
        // If settlement raced the selection, publish the revision held by this write.
        const run = await tx.automationRun.findUniqueOrThrow({ where: { id: candidate.id }, select: {
            id: true, originSessionId: true, state: true, revision: true,
        } });
        if (!run.originSessionId || !terminalStates.some(state => state === run.state)) continue;
        const origin = await tx.session.findFirst({ where: { id: run.originSessionId, accountId, archivedAt: null }, select: { id: true } });
        if (origin) await publishWorkflowDeliveryInTx(tx, { accountId, runId: run.id, revision: run.revision, sessionId: origin.id, wake: true });
    }
}

/** Move the Workflow result using the recipient observed by the caller. */
export async function handoverWorkflowRunResult(params: Readonly<{
    accountId: string; runId: string; recipientSessionId: string; expectedRecipientSessionId: string;
    recipientEnvelope: string | null; authentication: SessionAccessAuthentication;
}>) {
    const { accountId, runId, recipientSessionId, expectedRecipientSessionId, recipientEnvelope, authentication } = params;
    return await inTx(async tx => {
        const handOverStepManagers = await prepareWorkflowStepManagerHandoverInTx(tx, params);
        const mode = await loadAccountModeTx(tx, accountId);
        const account = await tx.account.findUnique({ where: { id: accountId }, select: { status: true } });
        if (account?.status !== 'active') throw new WorkflowRunServiceError("run_access_denied");
        const row = await tx.automationRun.findFirst({
            where: { ...acceptedWorkflowRunWhere(accountId), id: runId },
            select: { ...workflowResultRecipientSelect, originDeliveryAckRevision: true, state: true, revision: true,
                updatedAt: true, workflowAcceptedSnapshotEnvelope: true },
        });
        if (!row) throw new WorkflowRunServiceError("run_not_found");
        const originSessionId = row.originSessionId;
        if (!originSessionId || row.originDeliveryAckRevision === null) throw new WorkflowRunServiceError("ineligible_state");
        const sessionIds = [...new Set([originSessionId, recipientSessionId])];
        const owned = await tx.session.findMany({ where: { accountId, id: { in: sessionIds } },
            select: { id: true, archivedAt: true, encryptionMode: true } });
        const recipient = owned.find(session => session.id === recipientSessionId);
        if (!recipient || owned.length !== sessionIds.length) throw new WorkflowRunServiceError("run_access_denied");
        if (recipient.archivedAt !== null) throw new WorkflowRunServiceError("ineligible_state");
        const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, { accountId, sessionIds, authentication });
        if (sessionIds.some(id => access.get(id)?.capabilities.readTranscript !== true || access.get(id)?.capabilities.submitAgentInput !== true)) {
            throw new WorkflowRunServiceError("run_access_denied");
        }
        if (originSessionId !== recipientSessionId && !(await mayInjectSessionContextInTx(tx, {
            configuringAccountId: accountId, sourceSessionId: originSessionId, destinationSessionId: recipientSessionId, authentication,
        })).ok) throw new WorkflowRunServiceError("run_access_denied");
        if (workflowResultRecipient(row) !== expectedRecipientSessionId) throw new WorkflowRunServiceError("currentness_conflict");
        if (!hasOutstandingWorkflowResult(row)) throw new WorkflowRunServiceError("ineligible_state");
        if (mode === "plain") {
            const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode,
                binding: { v: 1, purpose: "accepted_snapshot", accountId, runId },
                envelope: parseWorkflowStoredContentEnvelopeV1(row.workflowAcceptedSnapshotEnvelope),
            });
            if (snapshot.kind !== "available") throw new WorkflowRunServiceError("content_unavailable");
            if (workflowResultFollowsRunV1(snapshot.content)) throw new WorkflowRunServiceError("ineligible_state");
        }
        const returningToOrigin = recipientSessionId === originSessionId;
        if (!returningToOrigin && mode === "e2ee" && recipient.encryptionMode !== "e2ee") {
            throw new WorkflowRunServiceError("content_unavailable", undefined, { reason: WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1 });
        }
        if (returningToOrigin !== (recipientEnvelope === null)) throw new WorkflowRunServiceError("invalid_input");
        if (recipientEnvelope !== null) {
            const binding = { v: 1, purpose: "result_recipient", accountId, runId } as const;
            if (mode === "plain") {
                const opened = openWorkflowResultRecipientStoredEnvelopeV1({ mode, binding,
                    envelope: parseWorkflowStoredContentEnvelopeV1(recipientEnvelope) });
                if (opened.kind !== "available" || opened.recipientSessionId !== recipientSessionId) throw new WorkflowRunServiceError("invalid_input");
            } else {
                assertWorkflowStoredEnvelopeOuterForMode({ raw: recipientEnvelope, mode, binding });
            }
        }
        if (recipientSessionId === expectedRecipientSessionId) return { runId, recipientSessionId };
        const updated = await tx.automationRun.updateMany({
            where: { ...workflowRunIdentityWhere(params), ...workflowResultRecipientWhere(expectedRecipientSessionId),
                revision: row.revision, originDeliveryAckRevision: row.originDeliveryAckRevision },
            data: { resultRecipientSessionId: returningToOrigin ? null : recipientSessionId, resultRecipientEnvelope: recipientEnvelope, updatedAt: row.updatedAt },
        });
        if (updated.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        if (!returningToOrigin) await clearScopedWorkflowOriginReportsInTx(tx, { sessionId: originSessionId, name: runId });
        const stepRefusal = await handOverStepManagers();
        if (stepRefusal?.error === "manager_forbidden") throw new WorkflowRunServiceError("run_access_denied");
        if (stepRefusal?.error === "manager_cycle") throw new WorkflowRunServiceError("ineligible_state");
        if (stepRefusal?.error === "manager_cas_conflict") throw new WorkflowRunServiceError("currentness_conflict");
        await publishWorkflowRunChangeTx(tx, [accountId], runId);
        if (AUTOMATION_RUN_TERMINAL_STATES.some(state => state === row.state)) {
            await publishWorkflowDeliveryInTx(tx, { accountId, runId, revision: row.revision, sessionId: recipientSessionId, wake: true });
        }
        return { runId, recipientSessionId };
    }, { transactionClass: "workflow-handover-result" });
}

/** Acknowledgement suppresses the current recipient's composed snapshot. */
export async function ackWorkflowRunOriginDelivery(params: Readonly<{ accountId: string; runId: string; recipientSessionId: string; revision: number }>) {
    if (!Number.isSafeInteger(params.revision) || params.revision < 0) throw new WorkflowRunServiceError("invalid_input");
    return await inTx(tx => ackWorkflowRunOriginDeliveryInTx(tx, params), { transactionClass: "workflow-ack-run-origin-delivery" });
}

/** The scoped report route supplies a validated revision and owns its transaction. */
export async function ackWorkflowRunOriginDeliveryInTx(tx: Tx, params: Parameters<typeof ackWorkflowRunOriginDelivery>[0]) {
    await loadAccountModeTx(tx, params.accountId);
    // Preserve the timestamp under the same Run lock used by custody settlement.
    await acquireWorkflowRunOwnerPublicationLocksInTx(tx, params);
    const row = await tx.automationRun.findFirst({
        where: workflowRunIdentityWhere(params),
        select: { ...workflowRunSummaryTargetSelect, ...workflowResultRecipientSelect, state: true, revision: true, originDeliveryAckRevision: true, updatedAt: true },
    });
    if (!row) throw new WorkflowRunServiceError("run_not_found");
    if (workflowDeliveryRecipient(row) !== params.recipientSessionId) throw new WorkflowRunServiceError("currentness_conflict");
    const session = await tx.session.findFirst({ where: { id: params.recipientSessionId, accountId: params.accountId, archivedAt: null }, select: { id: true } });
    if (!session) throw new WorkflowRunServiceError("run_not_found");
    if (row.originDeliveryAckRevision === null || params.revision > row.revision) throw new WorkflowRunServiceError("invalid_input");
    if (params.revision <= row.originDeliveryAckRevision) {
        return { acknowledgedRevision: row.originDeliveryAckRevision };
    }
    const updated = await tx.automationRun.updateMany({
        where: { ...workflowRunIdentityWhere(params), state: row.state, originSessionId: row.originSessionId,
            resultRecipientSessionId: row.resultRecipientSessionId, revision: { gte: params.revision }, originDeliveryAckRevision: { lt: params.revision } },
        data: { originDeliveryAckRevision: params.revision, updatedAt: row.updatedAt },
    });
    if (updated.count === 1) {
        if (params.revision === row.revision && WORKFLOW_RUN_WORKER_REPORT_STATES_V1.some(state => state === row.state)) {
            await publishWorkflowRunChangeTx(tx, [params.accountId], params.runId, {
                summary: workflowRunSummaryTarget(row), attentionChanged: false, originDeliveryAckOnly: true,
            });
        }
        return { acknowledgedRevision: params.revision };
    }
    const current = await tx.automationRun.findUniqueOrThrow({ where: { id: params.runId },
        select: { ...workflowResultRecipientSelect, state: true, originDeliveryAckRevision: true } });
    if (workflowDeliveryRecipient(current) !== params.recipientSessionId
        || current.originDeliveryAckRevision === null || current.originDeliveryAckRevision < params.revision) {
        throw new WorkflowRunServiceError("currentness_conflict");
    }
    return { acknowledgedRevision: current.originDeliveryAckRevision! };
}

/**
 * Appends rows while measuring the complete response shape. The empty-page
 * measurement supplies the exact wrapper, cursor, and external Action framing
 * bytes. Each row contributes exactly its serialized members — one per page
 * collection it appears in (for example a Run array element and its
 * `"runId":envelope` sidecar member) plus one separator per member after the
 * first row — so a 24 MB page does not require repeatedly serializing its
 * growing prefix.
 */
export function appendBoundedPage<T>(params: Readonly<{
    existing: readonly T[];
    existingBytes: number;
    candidates: readonly T[];
    byteLimit: number;
    serializeMembers: (row: T) => readonly string[];
    emptyPage: (nextCursor?: string) => unknown;
    nextCursorFor: (row: T) => string;
    hasMoreAfter: (candidateIndex: number) => boolean;
    measurePage?: (page: unknown) => number;
    reduceOversizedFirstRow?: (row: T) => T;
}>): { rows: T[]; bytes: number; shortened: boolean } {
    const { existing, existingBytes, candidates, byteLimit } = params;
    if (!Number.isSafeInteger(byteLimit) || byteLimit <= 0) throw new WorkflowRunServiceError("invalid_input");
    const kept = [...existing];
    let bytes = existingBytes;
    const measurePage = params.measurePage ?? measureExternalActionResultResponseEnvelopeUtf8BytesV1;
    const measureRow = (row: T) => {
        const members = params.serializeMembers(row);
        let rowBytes = kept.length === 0 ? 0 : members.length;
        for (const member of members) rowBytes += Buffer.byteLength(member, "utf8");
        return rowBytes;
    };
    for (const [candidateIndex, candidate] of candidates.entries()) {
        let row = candidate;
        let rowBytes = measureRow(row);
        const nextCursor = params.hasMoreAfter(candidateIndex) ? params.nextCursorFor(row) : undefined;
        const pageOverheadBytes = measurePage(params.emptyPage(nextCursor)) - 2;
        if (bytes + rowBytes + pageOverheadBytes > byteLimit) {
            if (kept.length > 0) return { rows: kept, bytes, shortened: true };
            if (params.reduceOversizedFirstRow) {
                row = params.reduceOversizedFirstRow(candidate);
                if (row !== candidate) rowBytes = measureRow(row);
            }
            if (bytes + rowBytes + pageOverheadBytes > byteLimit) throw new WorkflowRunServiceError("content_unavailable");
        }
        kept.push(row);
        bytes += rowBytes;
    }
    return { rows: kept, bytes, shortened: false };
}

/** Direct Runs have one frozen Machine. An Automation's candidates become a placement on claim. */
function workflowRunPlacedWhere(machineId: string) {
    return { OR: [{ originKind: "direct" }, { claimedByMachineId: machineId }] } satisfies Prisma.AutomationRunWhereInput;
}

function workflowRunPlacementWhere(machineId: string): Prisma.AutomationRunWhereInput {
    return { assignments: { some: { machineId } }, ...workflowRunPlacedWhere(machineId) };
}

/** List only active foreign Runs placed on the exact Machine this Account owns. */
export async function listMachineControlWorkflowRuns(params: PageOptions & Readonly<{ accountId: string; machineId?: string }>) {
    const { accountId, machineId } = params;
    if (!machineId) throw new WorkflowRunServiceError("invalid_input");
    const queryKey = JSON.stringify({ projection: "machine_control", accountId, machineId });
    const decoded = params.cursor ? decodeKeysetCursorV1(params.cursor, queryKey) : null;
    const afterDate = decoded?.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
    if (params.cursor && (!afterDate || !afterId)) throw new WorkflowRunServiceError("invalid_input");
    const empty = { projection: "machine_control" as const, runs: [], metadataByRunId: {}, machineRuns: [] };
    return inReadSnapshot(async tx => {
        if (!await isMachineOwnedByAccountInTx(tx, { actorAccountId: accountId, machineId })) return empty;
        const limit = Math.min(params.limit ?? WORKFLOW_PAGE_DATABASE_BATCH_ROWS, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
        const select = { id: true, accountId: true, createdAt: true, state: true } as const;
        const sql = prismaRuntime.sql;
        // Test the exact placement before opening a candidate's later Run fields.
        const rows = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
            ? await tx.$queryRaw<Array<Prisma.AutomationRunGetPayload<{ select: typeof select }>>>(sql`
                SELECT r.id, r.accountId, r.createdAt, r.state
                FROM AutomationRun candidate INDEXED BY AutomationRun_state_dueAt_idx
                CROSS JOIN AutomationRunAssignment a ON a.runId = candidate.id AND a.machineId = ${machineId}
                CROSS JOIN AutomationRun r ON r.rowid = candidate.rowid
                WHERE candidate.state IN (${prismaRuntime.join(AUTOMATION_RUN_NON_TERMINAL_STATES)})
                    AND r.accountId <> ${accountId} AND (r.originKind = 'direct' OR r.claimedByMachineId = ${machineId})
                    ${afterDate && afterId ? sql`AND (r.createdAt < ${new Date(afterDate)}
                        OR (r.createdAt = ${new Date(afterDate)} AND r.id < ${afterId}))` : prismaRuntime.empty}
                ORDER BY r.createdAt DESC, r.id DESC
                LIMIT ${limit + 1}`)
            : (await tx.automationRunAssignment.findMany({
                where: { machineId, run: {
                    ...workflowRunPlacedWhere(machineId),
                    accountId: { not: accountId },
                    state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                    ...(afterDate && afterId ? { AND: [{ OR: [
                        { createdAt: { lt: new Date(afterDate) } },
                        { createdAt: new Date(afterDate), id: { lt: afterId } },
                    ] }] } : {}),
                } },
                select: { run: { select } },
                orderBy: [{ run: { createdAt: "desc" } }, { run: { id: "desc" } }],
                take: limit + 1,
            })).map(({ run }) => run);
        const cursorFor = (row: typeof rows[number]) =>
            encodeKeysetCursorV1({ queryKey, parts: [row.createdAt.toISOString(), row.id] });
        const project = (row: typeof rows[number]) =>
            ({ id: row.id, ownerAccountId: row.accountId, createdAt: row.createdAt.toISOString(), state: row.state });
        const page = appendBoundedPage({
            existing: [], existingBytes: 2, candidates: rows.slice(0, limit), byteLimit: params.pageByteLimit,
            serializeMembers: row => [JSON.stringify(project(row))], emptyPage: nextCursor => ({ ...empty, nextCursor }),
            nextCursorFor: cursorFor, hasMoreAfter: index => index + 1 < rows.length,
        });
        const last = page.rows.at(-1);
        return { ...empty, machineRuns: page.rows.map(project),
            ...(last && page.rows.length < rows.length ? { nextCursor: cursorFor(last) } : {}) };
    }, { transactionClass: "workflow-list-runs" });
}

/** Discover frozen Run audiences and resolve them with the requested current trigger audience. */
async function readWorkflowRunCandidateVisibilityInTx(tx: Tx, accountId: string, filters: readonly Prisma.AutomationRunWhereInput[],
    triggerAudience?: WorkflowRunAudiencePair, authentication?: SessionAccessAuthentication, exactRunSelection = false,
    includeEditAccess = false) {
    const pairs = new Map<string, WorkflowRunAudiencePair>();
    if (triggerAudience) {
        pairs.set(artifactTeamAudiencePairKey(triggerAudience.sourceArtifactId, triggerAudience.visibleTeamId), triggerAudience);
    }
    const readPairs = async (sources?: readonly string[]) => {
        for (const where of filters) {
            const candidates = await tx.automationRun.groupBy({
                by: ["sourceArtifactId", "visibleTeamId"],
                where: { AND: [where, {
                    accountId: { not: accountId },
                    sourceArtifactId: sources === undefined ? { not: null } : { in: [...sources] },
                    visibleTeamId: { not: null },
                }] },
            });
            for (const { sourceArtifactId, visibleTeamId } of candidates) {
                if (sourceArtifactId && visibleTeamId) {
                    pairs.set(artifactTeamAudiencePairKey(sourceArtifactId, visibleTeamId), { sourceArtifactId, visibleTeamId });
                }
            }
        }
    };
    const { sql, dialect } = storageSql();
    // Exact IDs already narrow the Run read by primary key. Other providers keep the existing query plan.
    if (exactRunSelection || dialect !== "sqlite") {
        await readPairs();
        return withWorkflowRunAccess(() => resolveWorkflowRunVisibilityScopesInTx(tx, {
            actorAccountId: accountId, candidatePairs: [...pairs.values()], authentication, includeEditAccess,
        }));
    }
    return withWorkflowRunAccess(() => resolveWorkflowRunVisibilityScopesInTx(tx, {
        actorAccountId: accountId, authentication, includeEditAccess,
        readCandidatePairsInTx: async teamIds => {
            const teams = sqlTextSetSubquery(dialect, teamIds, "utf8mb4_bin");
            // Prisma cannot correlate a frozen Run audience with these source relationships.
            // Find possible sources through their Team indexes; the resolver still admits each exact pair.
            const sources = await tx.$queryRaw<{ sourceArtifactId: string }[]>(sql.sql`
                WITH audience AS (
                    SELECT "id" AS "sourceArtifactId", "ownerTeamId" AS "teamId"
                    FROM "Artifact" WHERE "ownerTeamId" IN (${teams})
                    UNION ALL
                    SELECT "artifactId", "teamId" FROM "ArtifactGrant" WHERE "teamId" IN (${teams})
                )
                SELECT DISTINCT "sourceArtifactId" FROM audience
                WHERE EXISTS (
                    SELECT 1 FROM "AutomationRun" AS r INDEXED BY "AutomationRun_source_created_id_idx"
                    WHERE r."sourceArtifactId" = audience."sourceArtifactId"
                      AND r."visibleTeamId" = audience."teamId" AND r."accountId" <> ${accountId}
                )
            `);
            // Leave half the bound parameters for each Run filter's own selectors.
            for (const chunk of portableQueryChunks({
                values: sources.map(source => source.sourceArtifactId), bindingsPerValue: 2, fixedBindings: 6,
            })) {
                await readPairs(chunk);
            }
            return [...pairs.values()];
        },
    }));
}

function workflowRunVisibilityWhere(accountId: string,
    visibility: Awaited<ReturnType<typeof resolveWorkflowRunVisibilityScopesInTx>>): Prisma.AutomationRunWhereInput {
    const sourcesByTeam = new Map<string, string[]>();
    for (const { sourceArtifactId, visibleTeamIds } of visibility) {
        for (const teamId of visibleTeamIds) {
            const sources = sourcesByTeam.get(teamId);
            if (sources) sources.push(sourceArtifactId);
            else sourcesByTeam.set(teamId, [sourceArtifactId]);
        }
    }
    return { OR: [
        { accountId },
        ...[...sourcesByTeam].map(([visibleTeamId, sources]) => ({ visibleTeamId, sourceArtifactId: { in: sources } })),
    ] };
}

/** SQL adaptation of `workflowActivityDisplayRunIdsV1`: only terminal Runs with `finishedAt` or activity-eligible lifecycle triggers produce Events. */
function workflowRunActivityWhere(): Prisma.AutomationRunWhereInput {
    return {
        OR: [
            { state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] }, finishedAt: { not: null } },
            { originKind: "automation", causeKind: "trigger", causeTriggerKind: { in: [...WORKFLOW_ACTIVITY_TRIGGER_KINDS_V1] } },
        ],
    };
}

type WorkflowRunListTimeField = "createdAt" | "finishedAt";

function compareWorkflowRunListOrder(
    a: { createdAt: Date; finishedAt: Date | null; id: string },
    b: { createdAt: Date; finishedAt: Date | null; id: string },
    timeField: WorkflowRunListTimeField = "createdAt",
): number {
    const aTime = a[timeField]?.getTime() ?? -Infinity;
    const bTime = b[timeField]?.getTime() ?? -Infinity;
    return (aTime === bTime ? 0 : bTime - aTime) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export async function listWorkflowRuns(params: PageOptions & Readonly<{
    accountId: string; runId?: string; origin?: "automation" | "direct"; states?: readonly WorkflowRunState[]; attention?: "required";
    order?: WorkflowRunListRequestV1["order"];
    starter?: WorkflowRunListRequestV1['starter'];
    occurrenceKey?: WorkflowRunListRequestV1['occurrenceKey'];
    occurrences?: WorkflowRunListRequestV1['occurrences'];
    starterOrigin?: WorkflowStarterOriginV1;
    subjectIndex?: WorkflowRunTriageSubjectIndexV1;
    runIds?: readonly string[];
    addressedSummaries?: true;
    invocationProvenance?: readonly Readonly<{ runId: string; invocationRecordIds: readonly string[] }>[];
    includeActiveWaits?: WorkflowRunListRequestV1['includeActiveWaits'];
    includeAnsweredReviews?: WorkflowRunListRequestV1['includeAnsweredReviews'];
    includeAssignmentLinks?: WorkflowRunListRequestV1['includeAssignmentLinks'];
    includeTriggerDispositions?: WorkflowRunListRequestV1['includeTriggerDispositions'];
    originSessionId?: string; workSessionId?: string; originDiscussionId?: string; targetSessionId?: string; underSessionId?: string; automationId?: string; triggerId?: string; machineId?: string; sourceArtifactId?: string;
    sourceArtifactIds?: readonly string[];
    repositoryWorkflowLookupKeys?: readonly string[];
    projection?: "membership" | "activity";
    activeOrPendingCustody?: true;
    retainedHistory?: true;
    authentication?: SessionAccessAuthentication;
}>) {
    if (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit <= 0)) throw new WorkflowRunServiceError("invalid_input");
    const membershipOnly = params.projection === "membership";
    const activity = params.projection === "activity";
    const publicSelection = membershipOnly || activity;
    const addressed = params.addressedSummaries === true;
    /** A missing pair marks a Run that has yet to produce content or settled without it. A null snapshot slot preserves a content read refusal. */
    function shipsAcceptedEnvelope(row: Readonly<{
        workflowAcceptedSnapshotEnvelope: string | null; workflowDisplaySummaryEnvelope: string | null; noPrivateContent: boolean;
    }>): boolean {
        return addressed && !row.noPrivateContent && (row.workflowDisplaySummaryEnvelope === null || row.workflowAcceptedSnapshotEnvelope !== null);
    }
    const includeHeld = !addressed && !publicSelection && (params.attention === "required" || params.runId !== undefined || params.runIds !== undefined);
    const includeInvocationProgress = addressed || params.includeActiveWaits || params.invocationProvenance || params.includeAnsweredReviews;
    const { subjectIndex: subject } = params;
    if (publicSelection || params.order !== undefined || params.repositoryWorkflowLookupKeys !== undefined
        || params.occurrences !== undefined || params.occurrenceKey !== undefined || params.includeAssignmentLinks) {
        const { accountId: _accountId, pageByteLimit: _pageByteLimit, subjectIndex: _subjectIndex,
            activeOrPendingCustody: _activeOrPendingCustody, authentication: _authentication, retainedHistory: _retainedHistory, ...request } = params;
        if (!WorkflowRunListRequestV1Schema.safeParse(request).success) throw new WorkflowRunServiceError("invalid_input");
    }
    // The exact-Run selection is part of the cursor binding like every other
    // filter, so a cursor minted for a collection page cannot be replayed as
    // an exact read or vice versa. The lookup itself stays the lean list
    // projection with exact opaque accepted/root sidecars, uniform keyset
    // pagination. Exact-ID and attention pages include the same held projection as detail.
    // Destinations remain private; the Action owner filters opened snapshots.
    // Bind its selection to the same storage cursor to reject cross-filter replay.
    const sourceArtifactIds = params.sourceArtifactIds === undefined ? undefined
        : params.sourceArtifactId === undefined ? [...new Set(params.sourceArtifactIds)].sort()
            : params.sourceArtifactIds.includes(params.sourceArtifactId) ? [params.sourceArtifactId] : [];
    const repositoryWorkflowLookupKeys = params.repositoryWorkflowLookupKeys?.slice().sort();
    const occurrenceSelection = params.occurrences ?? (params.automationId && params.occurrenceKey
        ? [{ automationId: params.automationId, occurrenceKey: params.occurrenceKey }] : undefined);
    const occurrencePairs = occurrenceSelection === undefined ? undefined : [...new Map(occurrenceSelection.map(pair =>
        [JSON.stringify([pair.automationId, pair.occurrenceKey]), pair] as const)).entries()]
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, pair]) => pair);
    const repositoryRequiresSettledCustody = params.states?.every(state =>
        AUTOMATION_RUN_TERMINAL_STATES.some(terminal => terminal === state)) ?? true;
    const finishOrder = params.order === "finished_at";
    const timeField = finishOrder ? "finishedAt" : "createdAt";
    const orderBy: Prisma.AutomationRunOrderByWithRelationInput[] = [
        finishOrder ? { finishedAt: { sort: "desc", nulls: "last" } } : { createdAt: "desc" },
        { id: "desc" },
    ];
    const queryKey = JSON.stringify({ accountId: params.accountId, sourceArtifactId: params.sourceArtifactId ?? null,
        ...(finishOrder ? { order: params.order } : {}),
        ...(sourceArtifactIds === undefined ? {} : { sourceArtifactIds: computeCanonicalDomainSeparatedDigest("workflow-run-list-sources-v1", sourceArtifactIds) }),
        ...(repositoryWorkflowLookupKeys === undefined ? {} : { repositoryWorkflowLookupKeys:
            computeCanonicalDomainSeparatedDigest("workflow-run-list-repository-sources-v1", repositoryWorkflowLookupKeys) }),
        runId: params.runId ?? null,
        runIds: params.runIds ? [...params.runIds].sort() : null, invocationProvenance: params.invocationProvenance ?? null,
        ...(addressed ? { addressedSummaries: true } : {}),
        origin: params.origin ?? null, states: [...(params.states ?? [])].sort(), attention: params.attention ?? null, originSessionId: params.originSessionId ?? null, targetSessionId: params.targetSessionId ?? null, underSessionId: params.underSessionId ?? null, automationId: params.occurrenceKey ? null : params.automationId ?? null, machineId: params.machineId ?? null,
        ...(params.workSessionId === undefined ? {} : { workSessionId: params.workSessionId }),
        ...(params.triggerId ? { triggerId: params.triggerId } : {}),
        ...(occurrencePairs === undefined ? {} : { occurrences:
            computeCanonicalDomainSeparatedDigest("workflow-run-list-occurrences-v1",
                occurrencePairs.flatMap(({ automationId, occurrenceKey }) => [automationId, occurrenceKey])) }),
        ...(params.starter ? { starter: params.starter } : {}),
        ...(params.starterOrigin === undefined ? {} : { starterOrigin: params.starterOrigin }),
        ...(params.includeActiveWaits ? { includeActiveWaits: true } : {}),
        ...(params.includeAnsweredReviews ? { includeAnsweredReviews: true } : {}),
        ...(params.includeAssignmentLinks ? { includeAssignmentLinks: true } : {}),
        ...(subject ? { subjectKey: subject.subjectKey } : {}),
        ...(params.originDiscussionId ? { originDiscussionId: params.originDiscussionId } : {}),
        ...(params.activeOrPendingCustody ? { activeOrPendingCustody: true } : {}),
        ...(params.retainedHistory ? { retainedHistory: true } : {}),
        ...(publicSelection ? { projection: params.projection } : {}) });
    const decoded = params.cursor ? decodeKeysetCursorV1(params.cursor, queryKey) : null;
    const afterDate = decoded?.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
    if (params.cursor && (afterDate === null || !afterId || (!finishOrder && !afterDate)
        || (finishOrder && afterDate !== "" && !Number.isFinite(Date.parse(afterDate))))) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    // A terminal Run with an unknown finish sorts after every dated Run.
    const cursorTime = (row: Pick<WorkflowRunListCapturedRow, "createdAt" | "finishedAt">): string =>
        row[timeField]?.toISOString() ?? "";
    const nextCursorFor = (row: Pick<WorkflowRunListCapturedRow, "id" | "createdAt" | "finishedAt">): string =>
        encodeKeysetCursorV1({ queryKey, parts: [cursorTime(row), row.id] });
    const afterRun = (time: string | null, id: string | null): Prisma.AutomationRunWhereInput[] => {
        if (time === null || id === null) return [];
        if (time === "") return [{ finishedAt: null, id: { lt: id } }];
        const date = new Date(time);
        return [{ OR: [
            { [timeField]: { lt: date } },
            { [timeField]: date, id: { lt: id } },
            ...(finishOrder ? [{ finishedAt: null }] : []),
        ] }];
    };
    const accountId = params.accountId;
    // A repository source has no Artifact or frozen Team audience.
    const ownerOnly = params.starter === "current_account" || repositoryWorkflowLookupKeys !== undefined;
    const sourceWhere = sourceArtifactIds === undefined
        ? (params.sourceArtifactId ? { sourceArtifactId: params.sourceArtifactId } : {})
        : { sourceArtifactId: { in: sourceArtifactIds } };
    const selectedSourceIds = sourceArtifactIds ?? (params.sourceArtifactId ? [params.sourceArtifactId] : undefined);
    const custodyConditions: Prisma.AutomationRunWhereInput[] = params.activeOrPendingCustody ? [{ OR: [
        { state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
        { workflowCustodyState: "pending" },
    ] }] : [];
    const filters = (pageAfterDate: string | null, pageAfterId: string | null) => ({
        ...sourceWhere,
        ...(repositoryWorkflowLookupKeys === undefined ? {} : {
            repositoryWorkflowLookupKey: { in: repositoryWorkflowLookupKeys },
            ...(repositoryRequiresSettledCustody ? { workflowCustodyState: "settled" } : {}),
        }),
        ...subject,
        ...(params.starterOrigin === undefined ? {} : { starterOrigin: params.starterOrigin }),
        ...(params.runId ? { id: params.runId } : {}),
        ...(params.origin ? { originKind: params.origin } : {}),
        ...(params.states ? { state: { in: [...params.states] } } : {}),
        ...(params.originSessionId ? { originSessionId: params.originSessionId } : {}),
        ...(params.originDiscussionId ? { originDiscussionId: params.originDiscussionId } : {}),
        ...(params.automationId && !params.occurrenceKey ? { automationId: params.automationId } : {}),
        ...(params.machineId ? { assignments: { some: { machineId: params.machineId } } } : {}),
        AND: [
            ...(params.triggerId ? [{ OR: [
                { triggerId: params.triggerId },
                { accountId, triggerId: null, cloudJobKind: "data_view_run",
                    subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: params.triggerId },
            ] }] : []),
            { OR: [
                { workflowCustodyState: { not: null } },
                { accountId, cloudJobKind: "data_view_run", workflowCustodyState: null },
            ] },
            ...(params.runIds ? [{ id: { in: [...params.runIds] } }] : []),
            ...(params.attention === "required" ? [workflowRunAttentionWhere(accountId)] : []),
            ...(activity ? [workflowRunActivityWhere()] : []),
            ...custodyConditions,
            ...afterRun(pageAfterDate, pageAfterId),
        ],
    } satisfies Prisma.AutomationRunWhereInput);
    const workArms = params.workSessionId === undefined ? [{}] : workflowResultRecipientArms(params.workSessionId);
    const occurrenceArms: Prisma.AutomationRunWhereInput[] = occurrencePairs === undefined ? [{}]
        : Array.from({ length: Math.ceil(occurrencePairs.length / WORKFLOW_PAGE_DATABASE_BATCH_ROWS) }, (_, index) => {
            const start = index * WORKFLOW_PAGE_DATABASE_BATCH_ROWS;
            return { OR: occurrencePairs.slice(start, start + WORKFLOW_PAGE_DATABASE_BATCH_ROWS) };
        });
    const selectionArms = workArms.flatMap(work => occurrenceArms.map(occurrence => ({ ...work, ...occurrence })));
    const exactAttention = params.attention === "required";
    const readVisibility = (tx: Tx, triggerAudience?: WorkflowRunAudiencePair) => {
        if (ownerOnly || selectedSourceIds?.length === 0) return [];
        return selectedSourceIds !== undefined && params.runId === undefined && params.runIds === undefined
            ? withWorkflowRunAccess(() => resolveWorkflowRunVisibilityScopesInTx(tx, { actorAccountId: accountId, sourceArtifactIds: selectedSourceIds,
                authentication: params.authentication, includeEditAccess: exactAttention }))
            : readWorkflowRunCandidateVisibilityInTx(tx, accountId, selectionArms.map(arm => ({ ...filters(afterDate, afterId), ...arm })),
                triggerAudience, params.authentication, params.runId !== undefined || params.runIds !== undefined || occurrencePairs !== undefined,
                exactAttention);
    };
    const captureBatch = async (tx: Tx, callerScope: Prisma.AutomationRunWhereInput,
        readPageKeys: ReturnType<typeof createWorkflowRunKeyProjectionReader> | null,
        pageAfterDate: string | null, pageAfterId: string | null, remaining: number) => {
        const batchSize = Math.min(remaining, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
        const scanSize = exactAttention ? WORKFLOW_PAGE_DATABASE_BATCH_ROWS : batchSize;
        const { AND: pageConditions, ...where } = filters(pageAfterDate, pageAfterId);
        const select = { ...workflowRunListSelect, workflowAcceptedSnapshotEnvelope: addressed, workflowDisplaySummaryEnvelope: !membershipOnly,
            repositoryWorkflowLookupKey: repositoryWorkflowLookupKeys !== undefined };
        const readArm = async (arm: Prisma.AutomationRunWhereInput): Promise<WorkflowRunListCapturedRow[]> => {
            const page = { where: { ...where, ...arm, AND: [...pageConditions, callerScope] }, orderBy, take: scanSize + 1 };
            if (!finishOrder || getDbProviderFromEnv(process.env, "postgres") !== "postgres") {
                return tx.automationRun.findMany({ ...page, select }) as Promise<WorkflowRunListCapturedRow[]>;
            }
            // Apply the limit before Prisma reads related data. Both reads share the admitted snapshot.
            const keys = await tx.automationRun.findMany({ ...page, select: { id: true, finishedAt: true } });
            if (keys.length === 0) return [];
            const rows = await tx.automationRun.findMany({ where: { id: { in: keys.map(key => key.id) } }, select });
            const byId = new Map(rows.map(row => [row.id, row as WorkflowRunListCapturedRow]));
            return keys.map(key => byId.get(key.id)!);
        };
        // Merge disjoint Work indexes or occurrence chunks in the requested cursor order.
        const rows = selectionArms.length === 1 ? await readArm(selectionArms[0]!)
            : (await Promise.all(selectionArms.map(readArm))).flat().sort((a, b) => compareWorkflowRunListOrder(a, b, timeField));
        const scanned = rows.slice(0, scanSize);
        const index = await readWorkflowRunAttentionIndexInTx(tx, scanned.filter(row => row.workflowCustodyState !== null), accountId);
        // These query rows belong to this batch. Attach list facts before projecting the answer.
        for (const row of scanned) row.failedStepAt = index.failedStepTimes.get(row.id);
        const matches = exactAttention ? scanned.filter(row => workflowRunFailureUnseen(row, accountId)
            || row.state !== "cancelled" && index.attentionIds.has(row.id)) : scanned;
        const batch = matches.slice(0, batchSize);
        const retained = addressed || params.includeAnsweredReviews
            ? await readAddressedWorkflowRunProgressInTx(tx, batch.map(row => row.id), params.pageByteLimit,
                addressed ? undefined : "completed")
            : null;
        const batchRows = retained === null ? batch : batch.slice(0, retained.runCount);
        const failedSteps = await readRunsWithFailedStepsInTx(tx, batchRows);
        const pageRows = batchRows.map(row => Object.assign(row, { hasFailedSteps: failedSteps.has(row.id) }));
        const displayIds = activity ? workflowActivityDisplayRunIdsV1(pageRows.map(row =>
            projectRun(Object.assign(row, { invocationAttentionRequired: false }), params.accountId))) : null;
        // Hosted View observations share the public list and cursor without Workflow custody or keys.
        const workflowRows = pageRows.filter(row => row.workflowCustodyState !== null);
        const isPrivateRow = (row: WorkflowRunListCapturedRow) => row.workflowCustodyState !== null
            && (displayIds === null || displayIds.has(row.id));
        const privateRows = workflowRows.filter(isPrivateRow);
        const candidateIds = new Set(workflowRows.map(row => row.id));
        const selectedReferences = params.invocationProvenance?.filter(ref => candidateIds.has(ref.runId)
            && ref.invocationRecordIds.length > 0) ?? [];
        const activeRunIds = params.includeActiveWaits
            ? workflowRows.filter(row => !AUTOMATION_RUN_TERMINAL_STATES.some(state => state === row.state)).map(row => row.id) : [];
        const progress = await readWorkflowRunProjectionProgressInTx(tx, workflowRows,
            publicSelection || addressed ? "membership" : includeHeld ? "held" : "root", accountId, index);
        const selectedInvocations = retained?.invocations ?? await readSelectedWorkflowRunInvocationsInTx(tx, selectedReferences, activeRunIds);
        const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, workflowRows);
        const pageKeys = readPageKeys && privateRows.length > 0
            ? await withWorkflowRunAccess(() => readPageKeys(tx, privateRows)) : null;
        const handoffRunIds = params.includeAssignmentLinks && pageKeys
            ? privateRows.filter(row => row.state === "succeeded" && row.workflowDisplaySummaryEnvelope != null
                && pageKeys.has(row.id)).map(row => row.id) : [];
        const assignmentResults = handoffRunIds.length === 0 ? new Map<string, string | null>()
            : new Map((await tx.automationRun.findMany({
                where: { id: { in: handoffRunIds } },
                select: { id: true, resultEnvelope: true, resultEnvelopeBytes: true },
            })).map(row => [row.id, decodeStoredText(row.resultEnvelope, row.resultEnvelopeBytes)] as const));
        return { candidateRows: pageRows, ...progress, selectedInvocations, incompleteRunIds: retained?.incompleteRunIds, continuation, pageKeys, assignmentResults,
            bodyBudgetShortened: batchRows.length < batch.length,
            batchHasMore: rows.length > scanned.length || matches.length > batchRows.length,
            scanLast: scanned.at(-1) };
    };
    // Exact page bytes depend on validation. Capture request visibility once,
    // then acquire further SQL pages under the same admitted authority while
    // retaining validation and response-byte accounting outside the snapshot.
    const wanted = params.limit ?? (params.runIds ? params.runIds.length : WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
    const page = await captureReadSnapshot({
        capture: async tx => {
            if (params.includeActiveWaits && params.originDiscussionId !== undefined) {
                if (!params.authentication || !await resolveDiscussionContextInTx(tx, {
                    discussionId: params.originDiscussionId, accountId, authentication: params.authentication,
                })) throw new WorkflowRunServiceError("run_not_found");
            }
            if (params.workSessionId !== undefined) {
                if (!params.authentication) throw new WorkflowRunServiceError("run_access_denied");
                const session = await assertSessionCapabilityInTx({ tx, accountId, sessionId: params.workSessionId,
                    capability: "readTranscript", authentication: params.authentication });
                if (!session.ok) throw new WorkflowRunServiceError("run_access_denied");
            }
            // Public membership consumes the captured access scope, not private key readiness.
            const readPageKeys = membershipOnly ? null : createWorkflowRunKeyProjectionReader(accountId, ownerOnly ? "caller" : "audience", params.authentication, params.retainedHistory);
            const dispositionTriggerId = params.includeTriggerDispositions && !publicSelection ? params.triggerId : undefined;
            const triggerAudience = dispositionTriggerId !== undefined && !ownerOnly && selectedSourceIds?.length !== 0
                ? await readSharedWorkflowTriggerAudienceInTx(tx, { accountId, triggerId: dispositionTriggerId,
                    automationId: params.automationId, sourceArtifactIds: selectedSourceIds })
                : null;
            const visibility = await readVisibility(tx, triggerAudience ?? undefined);
            // Unseen failures are private to the Run owner. A shared review is personal attention only for an editor.
            const visibleRuns = exactAttention ? visibility.filter(scope => scope.canEditRun) : visibility;
            const callerScope = visibleRuns.length === 0 ? { accountId } : workflowRunVisibilityWhere(accountId, visibleRuns);
            const visibleTriggerAudience = triggerAudience && visibility.some(scope => scope.sourceArtifactId === triggerAudience.sourceArtifactId
                && scope.visibleTeamIds.includes(triggerAudience.visibleTeamId)) ? triggerAudience : undefined;
            const batch = await captureBatch(tx, callerScope, readPageKeys, afterDate, afterId, wanted);
            const triggerDispositions = dispositionTriggerId !== undefined
                ? await listAutomationTriggerDispositionsInSnapshot(tx, { accountId, triggerId: dispositionTriggerId,
                    automationId: params.automationId, occurrenceKey: params.occurrenceKey, machineId: params.machineId, visibleTriggerAudience,
                    visibleRunScope: workflowSummaryVisibilitySql(accountId, visibility) })
                : undefined;
            return { callerScope, readPageKeys, batch, triggerDispositions };
        },
        materialize: async ({ callerScope, readPageKeys, batch: firstBatch, triggerDispositions }) => {
            let pageAfterDate = afterDate;
            let pageAfterId = afterId;
            let collected: Array<WorkflowRunListCapturedRow & { hasFailedSteps: boolean; workflowAcceptedSnapshotEnvelope: string | null; workflowDisplaySummaryEnvelope: string | null; noPrivateContent: boolean;
                keyCensus: WorkflowRunRecipientCensusResponseV1 | null;
                invocationProgress: Array<{ index: ReturnType<typeof projectInvocation>; contentEnvelope: string }> | null;
                heldProgress: ReturnType<typeof projectWorkflowHeldProgress>;
                rootProgress: ReturnType<typeof projectWorkflowInvocationProgress>;
                assignmentResult: string | null }> = [];
            // Account once for the bounded sidecar as a sibling JSON member of this page.
            const dispositionBytes = triggerDispositions === undefined ? 0
                : Buffer.byteLength(JSON.stringify({ triggerDispositions }), 'utf8') - 1;
            let collectedBytes = 2 + dispositionBytes;
            let captured = firstBatch;
            for (;;) {
                const { candidateRows, rootsByRunId, heldByRunId, approvalHoldsByRunId, selectedInvocations, incompleteRunIds, attentionIds, continuation, pageKeys, assignmentResults, bodyBudgetShortened, batchHasMore, scanLast } = captured;
                if (bodyBudgetShortened && candidateRows.length === 0 && collected.length === 0) {
                    throw new WorkflowRunServiceError("content_unavailable");
                }
                const bounded = await timeWebLatencyPhase('workflow.list.materialize', () => {
                    const invocationRowsByRunId = new Map<string, InvocationRow[]>();
                    for (const invocation of selectedInvocations) {
                        const rows = invocationRowsByRunId.get(invocation.runId);
                        if (rows) rows.push(invocation);
                        else invocationRowsByRunId.set(invocation.runId, [invocation]);
                    }
                    const candidates = candidateRows.map((candidate) => {
                        const keyCensus = pageKeys?.get(candidate.id);
                        if (membershipOnly || (activity && !keyCensus) || candidate.workflowCustodyState === null) return Object.assign(candidate, {
                            frontierContinuationAvailable: continuation.has(candidate.id), invocationAttentionRequired: attentionIds.has(candidate.id),
                            workflowAcceptedSnapshotEnvelope: null, workflowDisplaySummaryEnvelope: null, noPrivateContent: candidate.workflowCustodyState === null,
                            keyCensus: null, rootProgress: null, heldProgress: null, invocationProgress: [], assignmentResult: null });
                        if (!keyCensus) throw new WorkflowRunServiceError("run_not_found");
                        const root = rootsByRunId.get(candidate.id);
                        const rootProgress = projectWorkflowInvocationProgress(root, keyCensus);
                        const invocationProgress = incompleteRunIds?.has(candidate.id) ? null : (invocationRowsByRunId.get(candidate.id) ?? []).flatMap(row => {
                            const progress = projectWorkflowInvocationProgress(row, keyCensus);
                            if (!progress && addressed) throw new WorkflowRunServiceError("content_unavailable");
                            return progress ? [progress] : [];
                        });
                        const heldProgress = projectWorkflowHeldProgress(heldByRunId.get(candidate.id), approvalHoldsByRunId.get(candidate.id) ?? [], keyCensus);
                        // Check the persisted facts before validating present envelopes. A malformed envelope must still produce a refusal.
                        const pendingBeforeSeal = candidate.workflowCustodyState === "pending"
                            && (candidate.state === "queued" || candidate.state === "claimed");
                        const settledBeforeContent = candidate.originKind === "automation" && candidate.startedAt === null
                            && candidate.workflowCustodyState === "settled";
                        const noPrivateContent = addressed && (pendingBeforeSeal || settledBeforeContent)
                            && candidate.workflowAcceptedSnapshotEnvelope == null && candidate.workflowDisplaySummaryEnvelope == null;
                        const readable = (raw: string | null, purpose: "accepted_snapshot" | "display_summary" | "final_result") => {
                            if (raw === null) return null;
                            try {
                                assertWorkflowStoredEnvelopeOuterForMode({ raw, mode: keyCensus.encryptionMode,
                                    binding: { v: 1, purpose, accountId: keyCensus.ownerAccountId, runId: candidate.id } });
                                return raw;
                            } catch (error) {
                                if (!(error instanceof WorkflowStoredContentError)) throw error;
                                if (addressed) throw new WorkflowRunServiceError("content_unavailable");
                                return null;
                            }
                        };
                        return Object.assign(candidate, {
                            assignmentResult: readable(assignmentResults.get(candidate.id) ?? null, "final_result"),
                            workflowAcceptedSnapshotEnvelope: addressed
                                ? readable(candidate.workflowAcceptedSnapshotEnvelope ?? null, "accepted_snapshot") : null,
                            workflowDisplaySummaryEnvelope: readable(addressed && candidate.starterOrigin === null
                                ? null : candidate.workflowDisplaySummaryEnvelope ?? null, "display_summary"),
                            noPrivateContent, invocationAttentionRequired: attentionIds.has(candidate.id),
                            frontierContinuationAvailable: continuation.has(candidate.id), keyCensus, rootProgress, invocationProgress, heldProgress,
                        });
                    });
                    const bounded = appendBoundedPage<(typeof collected)[number]>({
                        existing: collected,
                        existingBytes: collectedBytes,
                        candidates,
                        byteLimit: params.pageByteLimit,
                        reduceOversizedFirstRow: params.includeAssignmentLinks || (params.includeAnsweredReviews && !addressed)
                            ? row => ({
                                ...row, assignmentResult: null,
                                ...(params.includeAnsweredReviews && !addressed && row.invocationProgress?.length ? { invocationProgress: null } : {}),
                            }) : undefined,
                        // Count each Run and every sidecar member emitted for it.
                        serializeMembers: (row) => !row.keyCensus ? [
                            JSON.stringify(projectRun(row as WorkflowRunRow, params.accountId)),
                            ...(row.repositoryWorkflowLookupKey == null ? [] : [`${JSON.stringify(row.id)}:${JSON.stringify(row.repositoryWorkflowLookupKey)}`]),
                        ] : [
                            JSON.stringify(projectRun(row as WorkflowRunRow, params.accountId)),
                            ...(shipsAcceptedEnvelope(row) ? [`${JSON.stringify(row.id)}:${JSON.stringify(row.workflowAcceptedSnapshotEnvelope)}`] : []),
                            ...(row.workflowDisplaySummaryEnvelope !== null ? [`${JSON.stringify(row.id)}:${JSON.stringify(row.workflowDisplaySummaryEnvelope)}`] : []),
                            `${JSON.stringify(row.id)}:${JSON.stringify(row.keyCensus)}`,
                            ...(row.assignmentResult === null ? [] : [`${JSON.stringify(row.id)}:${JSON.stringify(row.assignmentResult)}`]),
                            ...(activity ? [] : [`${JSON.stringify(row.id)}:${JSON.stringify(row.rootProgress)}`]),
                            ...(includeHeld ? [`${JSON.stringify(row.id)}:${JSON.stringify(row.heldProgress)}`] : []),
                            ...(includeInvocationProgress ? [`${JSON.stringify(row.id)}:${JSON.stringify(row.invocationProgress)}`] : []),
                        ],
                        emptyPage: (nextCursor) => ({ ...(publicSelection ? { projection: params.projection } : {}),
                            runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {},
                            ...(repositoryWorkflowLookupKeys === undefined ? {} : { repositoryWorkflowLookupKeyByRunId: {} }),
                            ...(includeHeld ? { heldProgressByRunId: {} } : {}),
                            ...(params.includeAssignmentLinks ? { assignmentResultEnvelopesByRunId: {} } : {}),
                            ...(includeInvocationProgress ? { invocationProgressByRunId: {} } : {}), ...(nextCursor ? { nextCursor } : {}) }),
                        nextCursorFor,
                        hasMoreAfter: (candidateIndex) => candidateIndex < candidates.length - 1 || batchHasMore,
                    });
                    return bounded;
                }, 'workflow-list-runs');
                if (bounded.shortened) return { ...bounded, hasMore: true, triggerDispositions };
                collected = bounded.rows;
                collectedBytes = bounded.bytes;
                if (collected.length >= wanted || !batchHasMore || bodyBudgetShortened) return { rows: collected, hasMore: batchHasMore, triggerDispositions };
                if (!scanLast) return { rows: collected, hasMore: false, triggerDispositions };
                pageAfterDate = cursorTime(scanLast);
                pageAfterId = scanLast.id;
                captured = await inReadSnapshot(tx => captureBatch(tx, callerScope, readPageKeys, pageAfterDate, pageAfterId, wanted - collected.length),
                    { transactionClass: "workflow-list-runs" });
            }
        },
    }, { transactionClass: "workflow-list-runs" });
    const last = page.rows.at(-1);
    const displayEnvelopes = page.rows.flatMap(row => row.workflowDisplaySummaryEnvelope !== null ? [[row.id, row.workflowDisplaySummaryEnvelope] as const] : []);
    const workflowRows = page.rows.filter(row => row.workflowCustodyState !== null);
    const assignmentResults = page.rows.flatMap(row => row.assignmentResult === null ? [] : [[row.id, row.assignmentResult] as const]);
    return {
        ...(assignmentResults.length === 0 ? {} : { assignmentResultEnvelopesByRunId: Object.fromEntries(assignmentResults) }),
        ...(publicSelection ? { projection: params.projection } : {}),
        runs: page.rows.map(row => projectRun(row as WorkflowRunRow, params.accountId)),
        ...(repositoryWorkflowLookupKeys === undefined ? {} : { repositoryWorkflowLookupKeyByRunId: Object.fromEntries(
            page.rows.flatMap(row => row.repositoryWorkflowLookupKey == null ? [] : [[row.id, row.repositoryWorkflowLookupKey] as const]),
        ) }),
        ...(page.triggerDispositions === undefined ? {} : { triggerDispositions: page.triggerDispositions }),
        acceptedEnvelopesByRunId: Object.fromEntries(page.rows.flatMap((row) => row.keyCensus && shipsAcceptedEnvelope(row) ? [[row.id, row.workflowAcceptedSnapshotEnvelope] as const] : [])),
        ...(displayEnvelopes.length > 0 ? { displayEnvelopesByRunId: Object.fromEntries(displayEnvelopes) } : {}),
        keyCensusByRunId: Object.fromEntries(page.rows.flatMap(row => row.keyCensus ? [[row.id, row.keyCensus] as const] : [])),
        rootProgressByRunId: Object.fromEntries(publicSelection ? [] : workflowRows.map(row => [row.id, row.rootProgress])),
        ...(includeHeld || params.attention === "required"
            ? { heldProgressByRunId: Object.fromEntries(membershipOnly ? [] : workflowRows.map(row => [row.id, row.heldProgress])) } : {}),
        ...(includeInvocationProgress
            ? { invocationProgressByRunId: Object.fromEntries(workflowRows.map(row => [row.id, row.invocationProgress])) } : {}),
        ...(page.hasMore && last ? { nextCursor: nextCursorFor(last) } : {}),
    };
}

/** SQL adapts the same canonical owner-or-frozen-Team audience as collection reads. */
function workflowSummaryVisibilitySql(accountId: string, scopes: Awaited<ReturnType<typeof resolveWorkflowRunVisibilityScopesInTx>>) {
    const id = workflowRunSqlIdentifier;
    const pairs = scopes.flatMap(scope => scope.visibleTeamIds.map(teamId => ({ s: scope.sourceArtifactId, t: teamId })));
    if (pairs.length === 0) return prismaRuntime.sql`r.${id("accountId")} = ${accountId}`;
    const pairsJson = JSON.stringify(pairs);
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const sharedSemiJoin = provider === "postgres" || provider === "pglite"
        ? prismaRuntime.sql`EXISTS (SELECT 1 FROM jsonb_to_recordset(CAST(${pairsJson} AS jsonb)) AS scope(s text, t text)
            WHERE r.${id("sourceArtifactId")} = scope.s AND r.${id("visibleTeamId")} = scope.t)`
        : provider === "mysql"
            ? prismaRuntime.sql`EXISTS (SELECT 1 FROM JSON_TABLE(${pairsJson}, '$[*]' COLUMNS (s VARCHAR(191) PATH '$.s', t VARCHAR(191) PATH '$.t')) scope
                WHERE r.${id("sourceArtifactId")} = scope.s COLLATE utf8mb4_unicode_ci AND r.${id("visibleTeamId")} = scope.t COLLATE utf8mb4_unicode_ci)`
            : prismaRuntime.sql`EXISTS (SELECT 1 FROM json_each(${pairsJson}) scope
                WHERE r.${id("sourceArtifactId")} = json_extract(scope.value, '$.s') AND r.${id("visibleTeamId")} = json_extract(scope.value, '$.t'))`;
    return prismaRuntime.sql`(r.${id("accountId")} = ${accountId} OR ${sharedSemiJoin})`;
}

const CHECK_READING_LOOKS_PER_TRIGGER = 30;

type CheckReadingCandidate = Readonly<{
    runId: string;
    startedAt: Date | bigint | number | string;
    triggerId: string;
    recordId: string | null;
    automationId: string | null;
    readingJson: string | null;
    sealedReadingJson: string | null;
}>;

function queryCheckReadingCandidatesInTx(tx: Tx, input: Readonly<{
    accountId: string; triggerIds: readonly string[]; visibility: Prisma.Sql;
    limit: number; before?: { startedAt: Date; runId: string };
}>) {
    const { sql, identifier: id, dialect } = storageSql();
    const eventPayload = sql.sql`e.${id("payload")}`;
    const extractEventField = (key: "reading" | "sealedReading") => {
        if (dialect === "postgres") return sql.sql`CAST(${eventPayload} -> CAST(${key} AS text) AS TEXT)`;
        const path = `$.${key}`;
        return dialect === "mysql" ? sql.sql`CAST(JSON_EXTRACT(${eventPayload}, ${path}) AS CHAR)`
            : sql.sql`json_extract(${eventPayload}, ${path})`;
    };
    const readingJson = extractEventField("reading");
    const sealedReadingJson = extractEventField("sealedReading");
    const before = input.before && sqlTimestampParam(sql, dialect, input.before.startedAt);
    const cursorFilter = before && input.before
        ? sql.sql`AND (r.${id("startedAt")} < ${before}
            OR (r.${id("startedAt")} = ${before} AND r.${id("id")} < ${input.before.runId}))`
        : sql.empty;
    const triggerSet = sqlTextSetSubquery(dialect, input.triggerIds, "utf8mb4_unicode_ci");
    return tx.$queryRaw<CheckReadingCandidate[]>(sql.sql`
        WITH check_runs AS (
            SELECT ${id("id")}, ${id("triggerId")}
            FROM ${id("AutomationRun")}
            WHERE ${id("triggerId")} IN (${triggerSet})
            UNION ALL
            SELECT ${id("id")}, ${id("subjectKey")} AS ${id("triggerId")}
            FROM ${id("AutomationRun")}
            WHERE ${id("accountId")} = ${input.accountId} AND ${id("subjectKind")} = ${AUTOMATION_CHECK_NOW_SUBJECT_KIND}
                AND ${id("triggerId")} IS NULL AND ${id("subjectKey")} IN (${triggerSet})
        ), ranked AS (
            SELECT r.${id("id")} AS ${id("runId")}, c.${id("triggerId")}, i.${id("id")} AS ${id("recordId")},
                r.${id("startedAt")}, r.${id("automationId")}, ${readingJson} AS ${id("readingJson")},
                ${sealedReadingJson} AS ${id("sealedReadingJson")},
                ROW_NUMBER() OVER (PARTITION BY c.${id("triggerId")} ORDER BY r.${id("startedAt")} DESC, r.${id("id")} DESC) AS ${id("ordinal")}
            FROM check_runs c
            JOIN ${id("AutomationRun")} r ON r.${id("id")} = c.${id("id")}
            LEFT JOIN ${id("WorkflowRunInvocation")} i ON i.${id("runId")} = r.${id("id")}
                AND i.${id("sequence")} = 0 AND i.${id("parentRecordId")} IS NULL
                AND i.${id("memberOrdinal")} = 0 AND i.${id("attempt")} = 0
                AND r.${id("workflowCustodyState")} IS NOT NULL
            LEFT JOIN ${id("AutomationRunEvent")} e ON r.${id("accountId")} = ${input.accountId}
                AND e.${id("id")} = (
                    SELECT e.${id("id")} FROM ${id("AutomationRunEvent")} e
                    WHERE e.${id("runId")} = r.${id("id")}
                        AND e.${id("type")} IN (${hostedAlertObservationEvent}, ${hostedAlertReadingEvent})
                        AND ${readingJson} IS NOT NULL
                    ORDER BY e.${id("ts")} DESC, e.${id("id")} DESC LIMIT 1
                )
            WHERE r.${id("originKind")} = ${"automation"} AND r.${id("startedAt")} IS NOT NULL
                AND ${input.visibility}
                ${cursorFilter}
                AND (e.${id("id")} IS NOT NULL OR (i.${id("id")} IS NOT NULL
                    AND r.${id("state")} IN (${workflowRunSqlEnumList("AutomationRunState", AUTOMATION_RUN_TERMINAL_STATES)})))
        )
        SELECT ${id("runId")}, ${id("triggerId")}, ${id("recordId")}, ${id("automationId")},
            ${id("readingJson")}, ${id("sealedReadingJson")}, ${id("startedAt")}
        FROM ranked WHERE ${id("ordinal")} <= ${input.limit}
        ORDER BY ${id("triggerId")}, ${id("ordinal")}
    `);
}

function readCheckReadingEventJson(raw: unknown): unknown {
    if (typeof raw !== "string") return undefined;
    try { return JSON.parse(raw); }
    catch (error) {
        if (error instanceof SyntaxError) return undefined;
        throw error;
    }
}

function projectHostedCheckReading(candidate: CheckReadingCandidate): WorkflowRunReadingEntryV1 | undefined {
    const { runId, automationId, readingJson, sealedReadingJson } = candidate;
    if (readingJson === null) return undefined;
    const reading = WorkflowCheckReadingV1Schema.safeParse(readCheckReadingEventJson(readingJson)).data;
    if (!reading) return undefined;
    if (sealedReadingJson === null) return { runId, reading };
    const open = projectBrokerDataViewReadingV1(reading, "e2ee");
    const sealedReading = BrokerDataViewSealedReadingV1Schema.safeParse(readCheckReadingEventJson(sealedReadingJson)).data;
    return automationId && sealedReading ? { runId, automationId, reading: open, sealedReading } : { runId, reading: open };
}

function projectMachineCheckReading(row: InvocationRow, keyCensus: WorkflowRunRecipientCensusResponseV1): WorkflowRunReadingEntryV1 | undefined {
    const runId = row.runId;
    if (keyCensus.encryptionMode === "e2ee") {
        const root = projectWorkflowInvocationProgress(row, keyCensus);
        return root ? { runId, keyCensus, rootProgress: { index: root.index, contentEnvelope: root.contentEnvelope } } : undefined;
    }
    const index = projectInvocation(row);
    const envelope = parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope);
    if (!envelope) return undefined;
    const opened = openWorkflowProgressStoredEnvelopeV1({
        mode: "plain",
        binding: { v: 1, purpose: "invocation_progress", accountId: keyCensus.ownerAccountId, runId,
            recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
            memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        envelope,
    });
    const reading = opened.kind === "available" ? opened.content.checkReading : undefined;
    return reading ? { runId, reading } : undefined;
}

export async function readWorkflowRunReadings(input: Readonly<{
    accountId: string; triggerIds: readonly string[]; authentication?: SessionAccessAuthentication;
    page?: WorkflowRunReadingsRequestV1["page"];
}>): Promise<WorkflowRunReadingsResultV1> {
    const triggerIds = [...new Set(input.triggerIds)];
    if (triggerIds.length === 0) return { readingsByTriggerId: {} };
    const { accountId, authentication, page } = input;
    const queryKey = JSON.stringify({ projection: "check_readings", accountId, triggerId: triggerIds[0] });
    let before: { startedAt: Date; runId: string } | undefined;
    if (page?.cursor) {
        const decoded = decodeKeysetCursorV1(page.cursor, queryKey);
        const startedAtMs = decoded.status === "ok" ? readKeysetCursorTimeV1(decoded.parts[0]) : null;
        const runId = decoded.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
        const startedAt = new Date(startedAtMs ?? NaN);
        if (!runId || !Number.isFinite(startedAt.getTime())) throw new WorkflowRunServiceError("invalid_input");
        before = { startedAt, runId };
    }
    return inReadSnapshot(async tx => {
        const filters = portableQueryChunks({ values: triggerIds, bindingsPerValue: 2, fixedBindings: 6 }).map(ids => ({
            originKind: "automation", triggerId: { in: [...ids] }, workflowCustodyState: { not: null },
        }));
        const scopes = await readWorkflowRunCandidateVisibilityInTx(tx, accountId, filters, undefined, authentication);
        const rows = await queryCheckReadingCandidatesInTx(tx, {
            accountId, triggerIds, visibility: workflowSummaryVisibilitySql(accountId, scopes),
            limit: CHECK_READING_LOOKS_PER_TRIGGER + (page ? 1 : 0),
            ...(before ? { before } : {}),
        });
        const hasMore = page !== undefined && rows.length > CHECK_READING_LOOKS_PER_TRIGGER;
        const candidates = hasMore ? rows.slice(0, CHECK_READING_LOOKS_PER_TRIGGER) : rows;
        const machineCandidates = candidates.filter(row => row.readingJson === null && row.recordId !== null);
        const roots = new Map<string, InvocationRow>();
        const readingAccessFacts = { id: true, ...workflowRunAccessFactsSelect, workflowAcceptedSnapshotEnvelope: true } as const;
        const facts: Array<Prisma.AutomationRunGetPayload<{ select: typeof readingAccessFacts }>> = [];
        for (const chunk of portableQueryChunks({ values: machineCandidates, bindingsPerValue: 1, fixedBindings: 2 })) {
            facts.push(...await tx.automationRun.findMany({
                where: { id: { in: chunk.map(row => row.runId) } },
                select: readingAccessFacts,
            }));
            const rows = await tx.workflowRunInvocation.findMany({
                where: { id: { in: chunk.flatMap(row => row.recordId ? [row.recordId] : []) } }, select: invocationSelect,
            });
            for (const row of rows) roots.set(row.runId, row);
        }
        const readKeys = createWorkflowRunKeyProjectionReader(accountId, "caller", authentication, true);
        const keys = await withWorkflowRunAccess(() => readKeys(tx, facts));
        const grouped = new Map<string, WorkflowRunReadingEntryV1[]>();
        for (const candidate of candidates) {
            const { runId, triggerId } = candidate;
            const keyCensus = keys.get(runId);
            const root = roots.get(runId);
            const entry = projectHostedCheckReading(candidate)
                ?? (root && keyCensus ? projectMachineCheckReading(root, keyCensus) : undefined);
            if (!entry) continue;
            const group = grouped.get(triggerId);
            if (group) group.push(entry);
            else grouped.set(triggerId, [entry]);
        }
        const last = hasMore ? candidates.at(-1) : undefined;
        const nextCursor = last && encodeKeysetCursorV1({ queryKey, parts: [storedDateTimestamp(last.startedAt), last.runId] });
        return { readingsByTriggerId: Object.fromEntries(grouped), ...(page && { page: nextCursor ? { nextCursor } : {} }) };
    }, { transactionClass: "workflow-read-check-readings" });
}

type SourceSummaryReadParams = Readonly<{ accountId: string; authentication?: SessionAccessAuthentication; sourceArtifactIds: readonly string[]; recent: number; pageByteLimit: number }>;
type AutomationSummaryReadParams = Readonly<{ accountId: string; authentication?: SessionAccessAuthentication; automationIds: readonly string[]; pageByteLimit: number }>;
type CombinedSummaryReadParams = SourceSummaryReadParams & Readonly<{ automationIds: readonly string[] }>;
export type WorkflowRunTriggerSummaryReadParams = Readonly<{
    accountId: string; triggerIds: readonly string[]; sourceArtifactIds: readonly string[]; pageByteLimit: number;
    authentication?: SessionAccessAuthentication;
    /** Source Trigger keys may summarize several actor-owned consent Triggers. */
    actualTriggerIdsByTriggerId?: ReadonlyMap<string, readonly string[]>;
}>;
export type WorkflowRunTriggerSummariesResult = Readonly<{
    triggerSummaries: readonly Readonly<{ triggerId: string; lastRun: WorkflowRunLastStartedSummaryV1 | null }>[];
    remainingTriggerIds: readonly string[];
}>;
type RepositorySummaryReadParams = Readonly<WorkflowRunRepositorySummariesRequestV1 & {
    accountId: string; authentication?: SessionAccessAuthentication; pageByteLimit: number;
}>;
type SummaryReadParams = SourceSummaryReadParams | AutomationSummaryReadParams | CombinedSummaryReadParams | RepositorySummaryReadParams;
type VisibilityPredicateSql = ReturnType<typeof workflowSummaryVisibilitySql>;
type SourceSummaryRow = {
    sourceArtifactId: string; runId: string; state: WorkflowRunState;
    workflowCustodyState: WorkflowCustodyState;
    canEdit: bigint | number; actionableReview: bigint | number;
    failureUnseen: bigint | number; invocationAttentionRequired: bigint | number; hasFailedSteps: bigint | number;
    createdAt: Date | bigint | number; startedAt: Date | bigint | number | null; finishedAt: Date | bigint | number | null;
    ordinal: bigint | number; startedOrdinal: bigint | number; needsYouCount: bigint | number; needsYouRunId: string;
    lastSuccessfulRunId: string | null;
};
type TriggerableStatusRow = {
    selectionId: string; runId: string; state: WorkflowRunState; workflowCustodyState: WorkflowCustodyState;
    createdAt: Date | bigint | number; startedAt: Date | bigint | number;
    failureUnseen: bigint | number; invocationAttentionRequired: bigint | number; hasFailedSteps: bigint | number;
};

/** Both summary selections retain the same input-order, exact response-byte continuation policy. */
function workflowSummaryPage<Summary, Page>(params: Readonly<{
    ids: readonly string[]; pageByteLimit: number;
    summarize: (id: string) => Summary;
    page: (summaries: Summary[], remainingIds: string[]) => Page;
}>): Page {
    const emptyEnvelopeBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(params.page([], []));
    const idBytes = params.ids.map(id => Buffer.byteLength(JSON.stringify(id), "utf8"));
    let remainingBytes = idBytes.reduce((total, size) => total + size, 0) + Math.max(0, idBytes.length - 1);
    let summariesBytes = 0;
    const summaries: Summary[] = [];
    for (const [index, id] of params.ids.entries()) {
        const summary = params.summarize(id);
        const summaryBytes = Buffer.byteLength(JSON.stringify(summary), "utf8");
        const nextSummariesBytes = summariesBytes + summaryBytes + (summaries.length > 0 ? 1 : 0);
        const remainingCountBefore = params.ids.length - index;
        const nextRemainingBytes = remainingCountBefore <= 1 ? 0 : remainingBytes - idBytes[index]! - 1;
        if (emptyEnvelopeBytes + nextSummariesBytes + nextRemainingBytes > params.pageByteLimit) {
            if (summaries.length === 0) throw new WorkflowRunServiceError("content_unavailable");
            const page = params.page(summaries, params.ids.slice(index));
            if (measureExternalActionResultResponseEnvelopeUtf8BytesV1(page) > params.pageByteLimit) throw new WorkflowRunServiceError("content_unavailable");
            return page;
        }
        summaries.push(summary);
        summariesBytes = nextSummariesBytes;
        remainingBytes = nextRemainingBytes;
    }
    const page = params.page(summaries, []);
    if (measureExternalActionResultResponseEnvelopeUtf8BytesV1(page) > params.pageByteLimit) {
        throw new WorkflowRunServiceError("content_unavailable");
    }
    return page;
}

async function querySourceSummaryRowsInTx(tx: Tx, params: Readonly<{
    accountId: string; sourceArtifactIds: readonly string[]; recent: number; visibility: VisibilityPredicateSql;
    scopes: readonly WorkflowRunVisibilityScope[];
}>): Promise<SourceSummaryRow[]> {
    const id = workflowRunSqlIdentifier;
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const editable = workflowSummaryVisibilitySql(params.accountId, params.scopes.filter(scope => scope.canEditRun));
    const failureUnseen = workflowRunFailureUnseenSql(params.accountId);
    const invocationAttention = workflowRunInvocationAttentionSql();
    const sourceFilter = provider === "postgres" || provider === "pglite"
        ? prismaRuntime.sql`r.${id("sourceArtifactId")} = ANY(${[...params.sourceArtifactIds]}::text[])`
        : provider === "mysql"
            ? prismaRuntime.sql`r.${id("sourceArtifactId")} IN (SELECT selected.id COLLATE utf8mb4_unicode_ci FROM JSON_TABLE(${JSON.stringify(params.sourceArtifactIds)}, '$[*]' COLUMNS (id VARCHAR(191) PATH '$')) selected)`
            : prismaRuntime.sql`r.${id("sourceArtifactId")} IN (SELECT value FROM json_each(${JSON.stringify(params.sourceArtifactIds)}))`;
    return await tx.$queryRaw<SourceSummaryRow[]>(prismaRuntime.sql`
        WITH facts AS (
            SELECT r.${id("sourceArtifactId")} AS ${id("sourceArtifactId")}, r.${id("id")} AS ${id("runId")},
                r.${id("state")} AS ${id("state")}, r.${id("createdAt")} AS ${id("createdAt")},
                r.${id("startedAt")} AS ${id("startedAt")}, r.${id("finishedAt")} AS ${id("finishedAt")},
                r.${id("workflowCustodyState")} AS ${id("workflowCustodyState")}, r.${id("errorCode")} AS ${id("errorCode")},
                CASE WHEN ${failureUnseen} THEN 1 ELSE 0 END AS ${id("failureUnseen")},
                CASE WHEN ${invocationAttention} THEN 1 ELSE 0 END AS ${id("invocationAttentionRequired")},
                CASE WHEN ${editable} THEN 1 ELSE 0 END AS ${id("canEdit")},
                CASE WHEN r.${id("state")} = 'succeeded' THEN r.${id("id")} END AS ${id("successfulRunId")}
            FROM ${id("AutomationRun")} r
            WHERE ${params.visibility} AND ${sourceFilter}
                AND r.${id("workflowCustodyState")} IS NOT NULL
        ), scored AS (
            SELECT facts.*,
                CASE WHEN ${id("canEdit")} = 1 THEN ${id("invocationAttentionRequired")} ELSE 0 END AS ${id("actionableReview")}
            FROM facts
        ), ranked AS (
            SELECT scored.*,
                ROW_NUMBER() OVER (PARTITION BY ${id("sourceArtifactId")} ORDER BY ${id("createdAt")} DESC, ${id("runId")} DESC) AS ordinal,
                ROW_NUMBER() OVER (PARTITION BY ${id("sourceArtifactId")} ORDER BY CASE WHEN ${id("startedAt")} IS NULL THEN 1 ELSE 0 END, ${id("startedAt")} DESC, ${id("runId")} DESC) AS ${id("startedOrdinal")},
                SUM(${id("actionableReview")}) OVER (PARTITION BY ${id("sourceArtifactId")}) AS ${id("needsYouCount")},
                FIRST_VALUE(${id("runId")}) OVER (PARTITION BY ${id("sourceArtifactId")} ORDER BY ${id("actionableReview")} DESC, ${id("createdAt")} DESC, ${id("runId")} DESC) AS ${id("needsYouRunId")},
                FIRST_VALUE(${id("successfulRunId")}) OVER (
                    PARTITION BY ${id("sourceArtifactId")}
                    ORDER BY CASE WHEN ${id("successfulRunId")} IS NULL THEN 1 ELSE 0 END, ${id("createdAt")} DESC, ${id("runId")} DESC
                ) AS ${id("lastSuccessfulRunId")}
            FROM scored
        ) SELECT r.*, ${workflowRunHasFailedStepsSql("runId")} AS ${id("hasFailedSteps")}
            FROM ranked r WHERE ordinal <= ${params.recent}
            OR (${id("startedOrdinal")} = 1 AND ${id("startedAt")} IS NOT NULL)
            ORDER BY ${id("sourceArtifactId")}, ordinal`);
}

function buildSourceSummarizer(rows: readonly SourceSummaryRow[], recentLimit: number) {
    const bySource = new Map<string, SourceSummaryRow[]>();
    for (const row of rows) {
        const group = bySource.get(row.sourceArtifactId) ?? [];
        group.push(row);
        bySource.set(row.sourceArtifactId, group);
    }
    const timestamp = (value: Date | bigint | number) => (value instanceof Date ? value : new Date(Number(value))).toISOString();
    const projectRecent = (row: SourceSummaryRow) => ({ runId: row.runId, state: row.state,
        ...(Number(row.hasFailedSteps) === 1 ? { hasFailedSteps: true as const } : {}),
        workflowCustodyState: row.workflowCustodyState,
        attentionRequired: Number(row.failureUnseen) === 1 || Number(row.actionableReview) === 1,
        failureUnseen: Number(row.failureUnseen) === 1, invocationAttentionRequired: Number(row.invocationAttentionRequired) === 1 });
    return (sourceArtifactId: string): WorkflowRunSourceSummariesResultV1["summaries"][number] => {
        const recent = bySource.get(sourceArtifactId) ?? [];
        const first = recent[0];
        const lastStarted = recent.find(row => Number(row.startedOrdinal) === 1 && row.startedAt !== null);
        const needsYouCount = Number(first?.needsYouCount ?? 0);
        if (!Number.isSafeInteger(needsYouCount) || needsYouCount < 0) throw new WorkflowRunServiceError("content_unavailable");
        return {
            sourceArtifactId,
            lastRun: lastStarted && lastStarted.startedAt !== null ? { ...projectRecent(lastStarted),
                canEdit: Number(lastStarted.canEdit) === 1,
                createdAt: timestamp(lastStarted.createdAt), startedAt: timestamp(lastStarted.startedAt),
                finishedAt: lastStarted.finishedAt === null ? null : timestamp(lastStarted.finishedAt) } : null,
            recent: recent.filter(row => Number(row.ordinal) <= recentLimit).map(projectRecent),
            ...(first?.lastSuccessfulRunId == null ? {} : { lastSuccessfulRunId: first.lastSuccessfulRunId }),
            needsYouCount, needsYouRunId: needsYouCount > 0 && first ? first.needsYouRunId : null,
        };
    };
}

async function readWorkflowAutomationSummaryVisibilityInTx(tx: Tx, accountId: string,
    automationIds: readonly string[], sourceArtifactIds: readonly string[] = [], authentication?: SessionAccessAuthentication) {
    const selections = [
        ...automationIds.map(id => ({ id, kind: "automation" as const })),
        ...sourceArtifactIds.map(id => ({ id, kind: "source" as const })),
    ];
    const filters = portableQueryChunks({ values: selections, bindingsPerValue: 2, fixedBindings: 6 }).map(chunk => {
        const automations: string[] = [];
        const sources: string[] = [];
        for (const selection of chunk) {
            (selection.kind === "automation" ? automations : sources).push(selection.id);
        }
        const alternatives: Prisma.AutomationRunWhereInput[] = [];
        if (automations.length) alternatives.push({ automationId: { in: automations }, originKind: "automation", startedAt: { not: null } });
        if (sources.length) alternatives.push({ sourceArtifactId: { in: sources }, workflowCustodyState: { not: null } });
        return { OR: alternatives };
    });
    const scopes = await readWorkflowRunCandidateVisibilityInTx(tx, accountId, filters, undefined, authentication, false, sourceArtifactIds.length > 0);
    return { scopes, visibility: workflowSummaryVisibilitySql(accountId, scopes) };
}

async function queryLatestTriggerableRowsInTx(tx: Tx, params: Readonly<{
    accountId: string; groupingColumn: "triggerId" | "automationId"; actualIds: readonly string[]; visibility: VisibilityPredicateSql;
}>): Promise<TriggerableStatusRow[]> {
    const id = workflowRunSqlIdentifier;
    const failureUnseen = workflowRunFailureUnseenSql(params.accountId);
    const invocationAttention = workflowRunInvocationAttentionSql();
    const failedSteps = workflowRunHasFailedStepsSql();
    const rows: TriggerableStatusRow[] = [];
    for (const chunk of portableQueryChunks({ values: params.actualIds, bindingsPerValue: 1,
        fixedBindings: params.visibility.values.length + failureUnseen.values.length + invocationAttention.values.length + failedSteps.values.length + 1 })) {
        rows.push(...await tx.$queryRaw<TriggerableStatusRow[]>(prismaRuntime.sql`
        WITH ranked AS (
            SELECT r.${id(params.groupingColumn)} AS ${id("selectionId")}, r.${id("id")} AS ${id("runId")},
                ROW_NUMBER() OVER (PARTITION BY r.${id(params.groupingColumn)} ORDER BY r.${id("startedAt")} DESC, r.${id("id")} DESC) AS ordinal
            FROM ${id("AutomationRun")} r
            WHERE ${params.visibility} AND r.${id(params.groupingColumn)} IN (${prismaRuntime.join([...chunk])})
                AND r.${id("originKind")} = ${"automation"}
                AND r.${id("startedAt")} IS NOT NULL
        ) SELECT ranked.${id("selectionId")} AS ${id("selectionId")}, r.${id("id")} AS ${id("runId")},
            r.${id("state")} AS ${id("state")}, r.${id("workflowCustodyState")} AS ${id("workflowCustodyState")},
            r.${id("createdAt")} AS ${id("createdAt")}, r.${id("startedAt")} AS ${id("startedAt")},
            CASE WHEN ${failureUnseen} THEN 1 ELSE 0 END AS ${id("failureUnseen")},
            CASE WHEN ${invocationAttention} THEN 1 ELSE 0 END AS ${id("invocationAttentionRequired")},
            ${failedSteps} AS ${id("hasFailedSteps")}
        FROM ranked JOIN ${id("AutomationRun")} r ON r.${id("id")} = ranked.${id("runId")}
        WHERE ranked.ordinal = 1`));
    }
    return rows;
}

function buildTriggerableLastRunProjector(rows: readonly TriggerableStatusRow[], actualIdsFor: (selectionId: string) => readonly string[]) {
    const bySelection = new Map(rows.map(row => [row.selectionId, row]));
    return (selectionId: string): WorkflowRunLastStartedSummaryV1 | null => {
        let row: TriggerableStatusRow | undefined;
        for (const actualId of actualIdsFor(selectionId)) {
            const candidate = bySelection.get(actualId);
            if (candidate && (!row || Number(candidate.startedAt) > Number(row.startedAt)
                || Number(candidate.startedAt) === Number(row.startedAt) && candidate.runId > row.runId)) row = candidate;
        }
        return row ? { id: row.runId, state: row.state,
            ...(Number(row.hasFailedSteps) === 1 ? { hasFailedSteps: true as const } : {}),
            workflowCustodyState: row.workflowCustodyState, attentionRequired: Number(row.failureUnseen) === 1 || Number(row.invocationAttentionRequired) === 1,
            failureUnseen: Number(row.failureUnseen) === 1, invocationAttentionRequired: Number(row.invocationAttentionRequired) === 1,
            createdAt: (row.createdAt instanceof Date ? row.createdAt : new Date(Number(row.createdAt))).toISOString(),
            startedAt: (row.startedAt instanceof Date ? row.startedAt : new Date(Number(row.startedAt))).toISOString() } : null;
    };
}

async function summarizeRepositoryWorkflowRuns(params: RepositorySummaryReadParams): Promise<WorkflowRunRepositorySummariesResultV1> {
    const { accountId, repositoryWorkflowLookupKeys, repositoryPredecessorKeys, pageByteLimit } = params;
    if (!Number.isSafeInteger(pageByteLimit) || pageByteLimit <= 0) throw new WorkflowRunServiceError("invalid_input");
    if (repositoryWorkflowLookupKeys.length === 0) return { repositorySummaries: [], remainingRepositoryWorkflowLookupKeys: [] };
    type LastRun = NonNullable<WorkflowRunRepositorySummariesResultV1["repositorySummaries"][number]["lastRun"]>;
    type Candidate = LastRun & { lookupKey: string; createdAt: Date | bigint | number };
    const allKeys = new Set(repositoryWorkflowLookupKeys);
    for (const key of repositoryWorkflowLookupKeys) {
        for (const predecessor of repositoryPredecessorKeys?.[key] ?? []) allKeys.add(predecessor);
    }
    const keyChunks = portableQueryChunks({ values: [...allKeys], bindingsPerValue: 1, fixedBindings: 1 });
    const lastRuns = await inReadSnapshot(async tx => {
        const id = workflowRunSqlIdentifier;
        // A repository source has no Artifact or frozen Team audience.
        const visibility = workflowSummaryVisibilitySql(accountId, []);
        const mysql = getDbProviderFromEnv(process.env, "postgres") === "mysql";
        const lastRuns = new Map<string, Candidate>();
        for (const keys of keyChunks) {
            const requested = mysql
                ? prismaRuntime.sql`SELECT CONVERT(lookup_key USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM JSON_TABLE(${JSON.stringify(keys)}, '$[*]' COLUMNS (lookup_key VARCHAR(64) PATH '$')) input_keys`
                : prismaRuntime.sql`VALUES ${prismaRuntime.join(keys.map(key => prismaRuntime.sql`(${key})`))}`;
            const rows = await tx.$queryRaw<Candidate[]>`
                WITH requested(lookup_key) AS (${requested})
                SELECT requested.lookup_key AS ${id("lookupKey")}, winner.${id("id")} AS ${id("runId")},
                    winner.${id("state")}, winner.${id("errorCode")}, winner.${id("createdAt")}
                FROM requested
                JOIN ${id("AutomationRun")} winner ON winner.${id("id")} = (
                    SELECT r.${id("id")} FROM ${id("AutomationRun")} r
                    WHERE ${visibility} AND r.${id("repositoryWorkflowLookupKey")} = requested.lookup_key
                        AND r.${id("workflowCustodyState")} = 'settled'
                    ORDER BY r.${id("createdAt")} DESC, r.${id("id")} DESC LIMIT 1
                )
            `;
            for (const row of rows) lastRuns.set(row.lookupKey, row);
        }
        return lastRuns;
    }, { transactionClass: "workflow-summarize-runs", singleStatementRead: keyChunks.length === 1 });
    return workflowSummaryPage({ ids: repositoryWorkflowLookupKeys, pageByteLimit,
        summarize: repositoryWorkflowLookupKey => {
            let winner = lastRuns.get(repositoryWorkflowLookupKey);
            for (const predecessor of repositoryPredecessorKeys?.[repositoryWorkflowLookupKey] ?? []) {
                const candidate = lastRuns.get(predecessor);
                if (candidate && (!winner || Number(candidate.createdAt) > Number(winner.createdAt)
                    || Number(candidate.createdAt) === Number(winner.createdAt) && candidate.runId > winner.runId)) winner = candidate;
            }
            return { repositoryWorkflowLookupKey,
                lastRun: winner ? { runId: winner.runId, state: winner.state, errorCode: winner.errorCode } : null };
        },
        page: (repositorySummaries, remainingRepositoryWorkflowLookupKeys) => ({ repositorySummaries, remainingRepositoryWorkflowLookupKeys }),
    });
}

/** One indexed summary owner; selectors do not load accepted/private content or issue per-card queries. */
export function summarizeWorkflowRuns(params: SourceSummaryReadParams): Promise<WorkflowRunSourceSummariesResultV1>;
export function summarizeWorkflowRuns(params: AutomationSummaryReadParams): Promise<WorkflowRunAutomationSummariesResultV1>;
export function summarizeWorkflowRuns(params: CombinedSummaryReadParams): Promise<WorkflowRunCombinedSummariesResultV1>;
export function summarizeWorkflowRuns(params: WorkflowRunTriggerSummaryReadParams): Promise<WorkflowRunTriggerSummariesResult>;
export function summarizeWorkflowRuns(params: RepositorySummaryReadParams): Promise<WorkflowRunRepositorySummariesResultV1>;
export function summarizeWorkflowRuns(params: SummaryReadParams): Promise<WorkflowRunSummariesResultV1>;
export async function summarizeWorkflowRuns(params: SummaryReadParams | WorkflowRunTriggerSummaryReadParams): Promise<WorkflowRunSummariesResultV1 | WorkflowRunTriggerSummariesResult> {
    if ("repositoryWorkflowLookupKeys" in params) return await summarizeRepositoryWorkflowRuns(params);
    if ("triggerIds" in params) return await summarizeLatestTriggerableRuns(params);
    if ("sourceArtifactIds" in params && "automationIds" in params) return await summarizeCombinedWorkflowRuns(params);
    if ("automationIds" in params) return await summarizeLatestTriggerableRuns(params);
    if (!Number.isSafeInteger(params.recent) || params.recent <= 0
        || !Number.isSafeInteger(params.pageByteLimit) || params.pageByteLimit <= 0
        || new Set(params.sourceArtifactIds).size !== params.sourceArtifactIds.length) throw new WorkflowRunServiceError("invalid_input");
    if (params.sourceArtifactIds.length === 0) return { summaries: [], remainingSourceArtifactIds: [] };
    const rows = await inReadSnapshot(async (tx) => {
        // The SQL adapter consumes the canonical source visibility decision;
        // it does not load content or issue per-card queries.
        const scopes = await withWorkflowRunAccess(() => resolveWorkflowRunVisibilityScopesInTx(tx, {
            actorAccountId: params.accountId, sourceArtifactIds: params.sourceArtifactIds, authentication: params.authentication,
            includeEditAccess: true,
        }));
        const visibility = workflowSummaryVisibilitySql(params.accountId, scopes);
        return await querySourceSummaryRowsInTx(tx, {
            accountId: params.accountId, sourceArtifactIds: params.sourceArtifactIds, recent: params.recent, visibility, scopes,
        });
    }, { transactionClass: "workflow-summarize-runs" });
    const summarize = buildSourceSummarizer(rows, params.recent);
    return workflowSummaryPage({ ids: params.sourceArtifactIds, pageByteLimit: params.pageByteLimit,
        summarize, page: (summaries, remainingSourceArtifactIds) => ({ summaries, remainingSourceArtifactIds }),
    });
}

/** Internal automation-list projection: one visibility snapshot and zero byte-limit paging loops. */
export async function readAutomationLastRunAtById(
    accountId: string,
    automationIds: readonly string[],
): Promise<Map<string, number | null>> {
    const uniqueIds = [...new Set(automationIds)];
    const result = new Map<string, number | null>();
    if (uniqueIds.length === 0) return result;
    const rows = await inReadSnapshot(async (tx) => {
        const { visibility } = await readWorkflowAutomationSummaryVisibilityInTx(tx, accountId, uniqueIds);
        return await queryLatestTriggerableRowsInTx(tx, {
            accountId,
            groupingColumn: "automationId",
            actualIds: uniqueIds,
            visibility,
        });
    }, { transactionClass: "workflow-summarize-runs" });
    const projectLastRun = buildTriggerableLastRunProjector(rows, id => [id]);
    for (const automationId of uniqueIds) {
        const lastRun = projectLastRun(automationId);
        result.set(automationId, lastRun ? Date.parse(lastRun.startedAt) : null);
    }
    return result;
}

async function summarizeCombinedWorkflowRuns(params: CombinedSummaryReadParams): Promise<WorkflowRunCombinedSummariesResultV1> {
    const { accountId, pageByteLimit, authentication, ...request } = params;
    if (!WorkflowRunCombinedSummariesRequestV1Schema.safeParse(request).success
        || !Number.isSafeInteger(pageByteLimit) || pageByteLimit <= 0) throw new WorkflowRunServiceError("invalid_input");
    if (params.sourceArtifactIds.length === 0 && params.automationIds.length === 0) {
        return { summaries: [], remainingSourceArtifactIds: [], automationSummaries: [], remainingAutomationIds: [] };
    }
    const actualAutomationIds = [...new Set(params.automationIds)];
    return await captureReadSnapshot({
        capture: async tx => {
            const { scopes, visibility } = await readWorkflowAutomationSummaryVisibilityInTx(tx, accountId, actualAutomationIds, params.sourceArtifactIds, authentication);
            const sourceRows = params.sourceArtifactIds.length === 0
                ? []
                : await querySourceSummaryRowsInTx(tx, {
                    accountId, sourceArtifactIds: params.sourceArtifactIds, recent: params.recent, visibility, scopes,
                });
            const automationRows = actualAutomationIds.length === 0
                ? []
                : await queryLatestTriggerableRowsInTx(tx, {
                    accountId, groupingColumn: "automationId", actualIds: actualAutomationIds, visibility,
                });
            return { sourceRows, automationRows };
        },
        materialize: async captured => await timeWebLatencyPhase("workflow.summaries.materialize", () => {
            const summarizeSource = buildSourceSummarizer(captured.sourceRows, params.recent);
            const lastAutomationRun = buildTriggerableLastRunProjector(captured.automationRows, id => [id]);
            const emptyEnvelopeBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1({
                summaries: [],
                remainingSourceArtifactIds: [],
                automationSummaries: [],
                remainingAutomationIds: [],
            });
            const sourceIdBytes = params.sourceArtifactIds.map(id => Buffer.byteLength(JSON.stringify(id), "utf8"));
            let remainingSourceBytes = sourceIdBytes.reduce((total, size) => total + size, 0) + Math.max(0, sourceIdBytes.length - 1);
            const automationIdBytes = params.automationIds.map(id => Buffer.byteLength(JSON.stringify(id), "utf8"));
            let remainingAutomationBytes = automationIdBytes.reduce((total, size) => total + size, 0) + Math.max(0, automationIdBytes.length - 1);

            const summaries: WorkflowRunSourceSummariesResultV1["summaries"][number][] = [];
            let summariesBytes = 0;
            let sourceConsumedCount = 0;
            for (const [index, sourceArtifactId] of params.sourceArtifactIds.entries()) {
                const summary = summarizeSource(sourceArtifactId);
                const summaryBytes = Buffer.byteLength(JSON.stringify(summary), "utf8");
                const nextSummariesBytes = summariesBytes + summaryBytes + (summaries.length > 0 ? 1 : 0);
                const remainingCountBefore = params.sourceArtifactIds.length - index;
                const nextRemainingSourceBytes = remainingCountBefore <= 1 ? 0 : remainingSourceBytes - sourceIdBytes[index]! - 1;
                if (emptyEnvelopeBytes + nextSummariesBytes + nextRemainingSourceBytes + remainingAutomationBytes > pageByteLimit) break;
                summaries.push(summary);
                summariesBytes = nextSummariesBytes;
                remainingSourceBytes = nextRemainingSourceBytes;
                sourceConsumedCount = index + 1;
            }
            const remainingSourceArtifactIds = params.sourceArtifactIds.slice(sourceConsumedCount);

            const automationSummaries: WorkflowRunAutomationSummariesResultV1["automationSummaries"][number][] = [];
            let automationSummariesBytes = 0;
            let automationConsumedCount = 0;
            for (const [index, automationId] of params.automationIds.entries()) {
                const summary = { automationId, lastRun: lastAutomationRun(automationId) };
                const summaryBytes = Buffer.byteLength(JSON.stringify(summary), "utf8");
                const nextAutomationSummariesBytes = automationSummariesBytes + summaryBytes + (automationSummaries.length > 0 ? 1 : 0);
                const remainingCountBefore = params.automationIds.length - index;
                const nextRemainingAutomationBytes = remainingCountBefore <= 1 ? 0 : remainingAutomationBytes - automationIdBytes[index]! - 1;
                if (emptyEnvelopeBytes + summariesBytes + remainingSourceBytes + nextAutomationSummariesBytes + nextRemainingAutomationBytes > pageByteLimit) break;
                automationSummaries.push(summary);
                automationSummariesBytes = nextAutomationSummariesBytes;
                remainingAutomationBytes = nextRemainingAutomationBytes;
                automationConsumedCount = index + 1;
            }
            const remainingAutomationIds = params.automationIds.slice(automationConsumedCount);

            const page: WorkflowRunCombinedSummariesResultV1 = {
                summaries, remainingSourceArtifactIds, automationSummaries, remainingAutomationIds,
            };
            if (summaries.length + automationSummaries.length === 0
                || measureExternalActionResultResponseEnvelopeUtf8BytesV1(page) > pageByteLimit) {
                throw new WorkflowRunServiceError("content_unavailable");
            }
            return page;
        }, "workflow-summarize-runs"),
    }, { transactionClass: "workflow-summarize-runs" });
}

/** Latest actually started Run per selected Automation or Trigger; ids filter visibility and never grant it. */
function summarizeLatestTriggerableRuns(params: AutomationSummaryReadParams): Promise<WorkflowRunAutomationSummariesResultV1>;
function summarizeLatestTriggerableRuns(params: WorkflowRunTriggerSummaryReadParams): Promise<WorkflowRunTriggerSummariesResult>;
async function summarizeLatestTriggerableRuns(params: AutomationSummaryReadParams | WorkflowRunTriggerSummaryReadParams)
    : Promise<WorkflowRunAutomationSummariesResultV1 | WorkflowRunTriggerSummariesResult> {
    const { accountId, pageByteLimit } = params;
    const byTrigger = "triggerIds" in params;
    if (!byTrigger) {
        const { accountId: _accountId, pageByteLimit: _pageByteLimit, authentication: _authentication, ...request } = params;
        if (!WorkflowRunAutomationSummariesRequestV1Schema.safeParse(request).success) throw new WorkflowRunServiceError("invalid_input");
    }
    if (!Number.isSafeInteger(pageByteLimit) || pageByteLimit <= 0) throw new WorkflowRunServiceError("invalid_input");
    const selectedIds = byTrigger ? params.triggerIds : params.automationIds;
    if (selectedIds.length === 0) return byTrigger
        ? { triggerSummaries: [], remainingTriggerIds: [] }
        : { automationSummaries: [], remainingAutomationIds: [] };
    const actualIdsFor = (selectionId: string): readonly string[] => byTrigger
        ? params.actualTriggerIdsByTriggerId?.get(selectionId) ?? [selectionId] : [selectionId];
    const actualIds = [...new Set(selectedIds.flatMap(selectionId => [...actualIdsFor(selectionId)]))];
    const groupingColumn = byTrigger ? "triggerId" : "automationId";
    return await captureReadSnapshot({
        capture: async tx => {
            const visibility = byTrigger
                ? workflowSummaryVisibilitySql(accountId, await withWorkflowRunAccess(() => resolveWorkflowRunVisibilityScopesInTx(tx, {
                    actorAccountId: accountId, sourceArtifactIds: params.sourceArtifactIds, authentication: params.authentication,
                })))
                : (await readWorkflowAutomationSummaryVisibilityInTx(tx, accountId, actualIds, undefined, params.authentication)).visibility;
            const rows = await queryLatestTriggerableRowsInTx(tx, { accountId, groupingColumn, actualIds, visibility });
            return { rows };
        },
        materialize: async captured => await timeWebLatencyPhase("workflow.summaries.materialize", () => {
            const lastRun = buildTriggerableLastRunProjector(captured.rows, actualIdsFor);
            return byTrigger
                ? workflowSummaryPage({ ids: selectedIds, pageByteLimit,
                    summarize: triggerId => ({ triggerId, lastRun: lastRun(triggerId) }),
                    page: (triggerSummaries, remainingTriggerIds) => ({ triggerSummaries, remainingTriggerIds }) })
                : workflowSummaryPage({ ids: selectedIds, pageByteLimit,
                    summarize: automationId => ({ automationId, lastRun: lastRun(automationId) }),
                    page: (automationSummaries, remainingAutomationIds) => ({ automationSummaries, remainingAutomationIds }) });
        }, "workflow-summarize-runs"),
    }, { transactionClass: "workflow-summarize-runs" });
}

/**
 * Returns only exact-machine Runs whose persisted custody still requires the
 * existing worker startup/reconnect owner. This is a targeted indexed read,
 * not a claim, interpreter, history scan, or private-content disclosure.
 */
export async function listWorkflowRunsForRecovery(params: PageOptions & Readonly<{
    accountId: string;
    machineId: string;
    runId?: string;
}>) {
    if (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit <= 0)) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const queryKey = JSON.stringify({ machineId: params.machineId, selector: "workflow_recovery_v1", ...(params.runId ? { runId: params.runId } : {}) });
    const decoded = params.cursor ? decodeKeysetCursorV1(params.cursor, queryKey) : null;
    const afterDate = decoded?.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
    if (params.cursor && (!afterDate || !afterId)) throw new WorkflowRunServiceError("invalid_input");
    const page = await inReadSnapshot(async (tx) => {
        await readAccountModeTx(tx, params.accountId);
        const wanted = params.limit ?? Number.POSITIVE_INFINITY;
        let pageAfterDate = afterDate;
        let pageAfterId = afterId;
        let collected: WorkflowRunRow[] = [];
        let collectedBytes = 2;
        for (;;) {
            const batchSize = Math.min(wanted - collected.length, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
            const rows = await tx.automationRun.findMany({
                where: {
                    accountId: params.accountId,
                    workflowCustodyState: { not: null },
                    ...(params.runId ? { id: params.runId } : {}),
                    assignments: { some: { machineId: params.machineId } },
                    OR: [
                        {
                            state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] },
                            workflowCustodyState: "pending",
                        },
                        {
                            state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                            workflowCustodyState: "pending",
                            OR: [
                                { workflowHasCleanup: null },
                                { workflowHasCleanup: false },
                                { workflowInvocations: { none: { parentRecordId: null, lifecycle: "cancel_requested" } } },
                            ],
                            workflowInvocations: { some: { OR: [
                                { lifecycle: "cancel_requested" },
                                // Root/child facts commit before parent custody.
                                // Keep cancellation reachable if the final parent
                                // write failed after every active row settled.
                                { parentRecordId: null, lifecycle: "cancelled" },
                            ] } },
                        },
                        {
                            // Child settlement and root publication are separate
                            // writes. Retain interrupted custody after the final
                            // child leaves the active index so projection can heal.
                            state: "interrupted",
                            workflowCustodyState: "pending",
                            OR: [
                                { workflowHasCleanup: null },
                                { workflowHasCleanup: false },
                                { workflowInvocations: { none: { parentRecordId: null, lifecycle: "cancel_requested" } } },
                            ],
                        },
                    ],
                    ...(pageAfterDate && pageAfterId ? {
                        AND: [{ OR: [
                            { createdAt: { lt: new Date(pageAfterDate) } },
                            { createdAt: new Date(pageAfterDate), id: { lt: pageAfterId } },
                        ] }],
                    } : {}),
                },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take: batchSize + 1,
                select: workflowRunProjectionSelect,
            }) as WorkflowRunProjectionRow[];
            const batchRows = rows.slice(0, batchSize);
            const { attentionIds, failedStepTimes } = await readWorkflowRunAttentionIndexInTx(tx, batchRows, params.accountId);
            const continuation = await readWorkflowRunFrontierContinuationsInTx(tx, batchRows);
            const candidates = batchRows.map(row => ({ ...row, failedStepAt: failedStepTimes.get(row.id), invocationAttentionRequired: attentionIds.has(row.id), frontierContinuationAvailable: continuation.has(row.id) }));
            const batchHasMore = rows.length > batchSize;
            const bounded = appendBoundedPage({
                existing: collected,
                existingBytes: collectedBytes,
                candidates,
                byteLimit: params.pageByteLimit,
                serializeMembers: (row) => [JSON.stringify({ run: projectRun(row), parentAttempt: row.attempt })],
                emptyPage: (nextCursor) => ({ candidates: [], ...(nextCursor ? { nextCursor } : {}) }),
                nextCursorFor: (row) => encodeKeysetCursorV1({ queryKey, parts: [row.createdAt.toISOString(), row.id] }),
                hasMoreAfter: (candidateIndex) => candidateIndex < candidates.length - 1 || batchHasMore,
                measurePage: (page) => Buffer.byteLength(JSON.stringify(page), "utf8"),
            });
            if (bounded.shortened) return { ...bounded, hasMore: true };
            collected = bounded.rows;
            collectedBytes = bounded.bytes;
            if (collected.length >= wanted || !batchHasMore) return { rows: collected, hasMore: batchHasMore };
            const last = candidates.at(-1);
            if (!last) return { rows: collected, hasMore: true };
            pageAfterDate = last.createdAt.toISOString();
            pageAfterId = last.id;
        }
    }, { transactionClass: "workflow-list-runs-for-recovery" });
    const last = page.rows.at(-1);
    return {
        candidates: page.rows.map((row) => ({
            run: projectRun(row),
            parentAttempt: row.attempt,
        })),
        ...(page.hasMore && last
            ? { nextCursor: encodeKeysetCursorV1({ queryKey, parts: [last.createdAt.toISOString(), last.id] }) }
            : {}),
    };
}

export const invocationSelect = { id: true, runId: true, sequence: true, parentRecordId: true, memberOrdinal: true, attempt: true, contentRevision: true, lifecycle: true, waitDateOnly: true, contentEnvelope: true, createdAt: true, updatedAt: true } as const;
export type InvocationRow = Prisma.WorkflowRunInvocationGetPayload<{ select: typeof invocationSelect }>;

export async function submitWorkflowRunRevision(
    params: WorkflowRunRevisionSubmissionV1 & Readonly<{
        editorAccountId: string;
        authentication?: SessionAccessAuthentication;
    }>,
    forward: ForwardWorkflowRunRevision | undefined,
): Promise<WorkflowRunUpdateResultV1> {
    const { editorAccountId, authentication, runId, requestId, revisionRecord } = params;
    const claim = await inReadSnapshot(async tx => {
        const access = await resolveEditableWorkflowRunAccessTx(tx, { actorAccountId: editorAccountId, runId, authentication });
        if (revisionRecord.id !== workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId)) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const run = await tx.automationRun.findUniqueOrThrow({ where: { id: runId }, select: {
            state: true, attempt: true, leaseExpiresAt: true,
            claimedByMachine: { select: { id: true, accountId: true, installationId: true } },
        } });
        if (AUTOMATION_RUN_TERMINAL_STATES.some(state => state === run.state)) throw new WorkflowRunServiceError("ineligible_state");
        const machine = run.claimedByMachine;
        if (!forward || (run.state !== "running" && run.state !== "claimed")
            || !machine?.installationId || !isWorkerLeaseActive(run.leaseExpiresAt, new Date())) return null;
        const assignment = await tx.automationRunAssignment.findUnique({
            where: { runId_machineId: { runId, machineId: machine.id } },
            select: { admittedMachineInstallationId: true },
        });
        if (assignment?.admittedMachineInstallationId !== machine.installationId) return null;
        const mode = await readAccountModeTx(tx, access.ownerAccountId);
        assertWorkflowStoredEnvelopeOuterForMode({ raw: revisionRecord.contentEnvelope, mode,
            binding: { v: 1, purpose: "run_revision", accountId: access.ownerAccountId, runId,
                recordId: revisionRecord.id, revision: revisionRecord.revision } });
        return { accountId: machine.accountId, attempt: run.attempt,
            target: { machineId: machine.id, installationId: machine.installationId } };
    }, { transactionClass: "workflow-submit-run-revision" });
    if (!claim || !forward) return { kind: "coordinator_unavailable" };
    return forward(claim.accountId, { editorAccountId, editedAtMs: Date.now(), runId, requestId, revisionRecord, attempt: claim.attempt, target: claim.target });
}

export async function readWorkflowRunRevision(params: Readonly<{
    accountId: string; runId: string; authentication?: SessionAccessAuthentication;
}> & (Readonly<{ recordId: string }> | WorkflowRunRevisionRangeV1)) {
    return await inReadSnapshot(async tx => {
        const { run, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication },
            where => tx.automationRun.findUnique({ where, select: { revision: true, ...preExecutionFailureSelect, ...workflowRunKeyFactsSelect } })));
        refuseExactPreExecutionFailure(run, keyCensus, params.accountId);
        const rows = await tx.workflowRunInvocation.findMany({
            where: { ...workflowRunRevisionSlot, runId: params.runId,
                ...('recordId' in params ? { id: params.recordId }
                    : { attempt: { gt: BigInt(params.afterRevision), lte: BigInt(params.throughRevision) } }) },
            orderBy: { attempt: "asc" },
            select: { id: true, attempt: true, contentEnvelope: true },
        });
        const revisionRecords = rows.map(row => {
            const revision = Number(row.attempt);
            assertKeptWorkflowStoredEnvelopeReadable({ raw: row.contentEnvelope, mode: keyCensus.encryptionMode,
                binding: { v: 1, purpose: "run_revision", accountId: keyCensus.ownerAccountId, runId: params.runId,
                    recordId: row.id, revision } });
            return { id: row.id, revision, contentEnvelope: row.contentEnvelope };
        });
        return 'recordId' in params ? { revisionRecord: revisionRecords[0] ?? null } : { revisionRecords };
    }, { transactionClass: "workflow-read-run-revision" });
}

/** Cap the opaque payload loaded for one admitted batch using the page's existing byte budget. */
async function readAddressedWorkflowRunProgressInTx(
    tx: Tx, runIds: readonly string[], pageByteLimit: number, lifecycle?: WorkflowInvocationLifecycleV1,
) {
    const incompleteRunIds = new Set<string>();
    if (runIds.length === 0) return { runCount: 0, invocations: [], incompleteRunIds };
    const { sql, identifier, textBytes } = storageSql();
    const runId = identifier("runId");
    const sizes = await tx.$queryRaw<Array<{ runId: string; bytes: bigint | number }>>(sql.sql`
        SELECT ${runId}, SUM(${textBytes("contentEnvelope")}) AS ${identifier("bytes")}
        FROM ${identifier("WorkflowRunInvocation")}
        WHERE ${runId} IN (${sql.join(runIds)})
        ${lifecycle === undefined ? sql.sql`` : sql.sql`AND ${identifier("lifecycle")} = ${workflowRunSqlEnumValue("WorkflowInvocationLifecycle", lifecycle)}`}
          AND (${identifier("parentRecordId")} IS NOT NULL OR ${identifier("memberOrdinal")} <> ${workflowRunRevisionSlot.memberOrdinal})
        GROUP BY ${runId}
    `);
    const bytesByRun = new Map(sizes.map(row => [row.runId, Number(row.bytes)]));
    let remaining = pageByteLimit;
    let runCount = 0;
    const readRunIds: string[] = [];
    for (const id of runIds) {
        const bytes = bytesByRun.get(id) ?? 0;
        // An optional review sidecar larger than an entire page cannot fit
        // on a later page. Keep the Run and let the cursor pass it.
        if (lifecycle !== undefined && bytes > pageByteLimit) {
            incompleteRunIds.add(id);
            runCount++;
            continue;
        }
        remaining -= bytes;
        if (remaining < 0) break;
        readRunIds.push(id);
        runCount++;
    }
    const invocations = readRunIds.length === 0 ? [] : await tx.workflowRunInvocation.findMany({
        where: { runId: { in: readRunIds }, ...(lifecycle === undefined ? {} : { lifecycle }), NOT: workflowRunRevisionSlot }, select: invocationSelect,
    });
    return { runCount, invocations, incompleteRunIds };
}

/** Read exact provenance and parked reviews for the admitted page. */
async function readSelectedWorkflowRunInvocationsInTx(
    tx: Tx,
    references: readonly Readonly<{ runId: string; invocationRecordIds: readonly string[] }>[],
    activeRunIds: readonly string[],
): Promise<InvocationRow[]> {
    const idsByRun = new Map<string, Set<string>>();
    for (const { runId, invocationRecordIds } of references) {
        const ids = idsByRun.get(runId) ?? new Set<string>();
        for (const id of invocationRecordIds) ids.add(id);
        idsByRun.set(runId, ids);
    }
    const selections: Array<{ bindings: number; where: Prisma.WorkflowRunInvocationWhereInput }> = [];
    for (const [runId, ids] of idsByRun) {
        // Each exact-run arm binds the run ID and reserves Prisma's paging operands.
        for (const chunk of portableQueryChunks({ values: [...ids], bindingsPerValue: 1, fixedBindings: 3 })) {
            selections.push({ bindings: chunk.length + 1, where: { runId, id: { in: [...chunk] } } });
        }
    }
    if (activeRunIds.length > 0) selections.push({ bindings: activeRunIds.length + 1,
        where: { runId: { in: [...activeRunIds] }, lifecycle: "waiting_for_review" } });
    const byId = new Map<string, InvocationRow>();
    for (const batch of portableQueryChunks({ values: selections, bindingsPerValue: selection => selection.bindings, fixedBindings: 2 })) {
        const rows = await tx.workflowRunInvocation.findMany({ where: { OR: batch.map(selection => selection.where), NOT: workflowRunRevisionSlot }, select: invocationSelect });
        for (const row of rows) byId.set(row.id, row);
    }
    return [...byId.values()];
}

export function projectInvocation(row: Omit<InvocationRow, "contentEnvelope">) {
    return { id: row.id, runId: row.runId, sequence: projectWorkflowBigIntV1(row.sequence), parentRecordId: row.parentRecordId, memberOrdinal: projectWorkflowBigIntV1(row.memberOrdinal), attempt: projectWorkflowBigIntV1(row.attempt), contentRevision: projectWorkflowBigIntV1(row.contentRevision), lifecycle: row.lifecycle as WorkflowInvocationLifecycleV1, ...(row.waitDateOnly === true ? { waitDateOnly: true as const } : {}), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

type WorkflowRootProjectionRow = InvocationRow & { destinationEnvelopes?: string[] };

async function readWorkflowDestinationEnvelopesByRootInTx(tx: Tx, rootIds: string[]) {
    const byRoot = new Map<string, string[]>();
    if (rootIds.length === 0) return byRoot;
    const rows = await tx.workflowRunDestination.findMany({
        where: { rootRecordId: { in: rootIds } }, select: { rootRecordId: true, contentEnvelope: true },
        orderBy: [{ rootRecordId: "asc" }, { ordinal: "asc" }],
    });
    for (const row of rows) {
        const envelopes = byRoot.get(row.rootRecordId);
        if (envelopes) envelopes.push(row.contentEnvelope);
        else byRoot.set(row.rootRecordId, [row.contentEnvelope]);
    }
    return byRoot;
}

/** Read roots and held candidates in one body query after the existing attention index read. */
async function readWorkflowRunProjectionProgressInTx(tx: Tx, rows: readonly WorkflowRunProjectionRow[],
    detail: "membership" | "root" | "held", viewerAccountId: string,
    prefetched?: Awaited<ReturnType<typeof readWorkflowRunAttentionIndexInTx>>) {
    const runIds = rows.map(row => row.id);
    const { attentionIds, failedStepTimes, holdIndex } = prefetched ?? await readWorkflowRunAttentionIndexInTx(tx, rows, viewerAccountId);
    const rootsByRunId = new Map<string, WorkflowRootProjectionRow>();
    const heldByRunId = new Map<string, InvocationRow>();
    const approvalHoldsByRunId = new Map<string, InvocationRow[]>();
    if (detail === "membership" || runIds.length === 0) return { attentionIds, failedStepTimes, rootsByRunId, heldByRunId, approvalHoldsByRunId };

    const root = { parentRecordId: null, sequence: 0n, memberOrdinal: 0n, attempt: 0n };
    const rootWhere = { runId: { in: runIds }, ...root };
    const holds: Prisma.WorkflowRunInvocationWhereInput[] = [];
    const reviews = new Map<string, bigint>();
    const approvals = new Set<string>();
    const cancelled = new Set(rows.filter(row => row.state === "cancelled").map(row => row.id));
    const selected = new Set(runIds);
    for (const entry of detail === "held" ? holdIndex : []) {
        if (!selected.has(entry.runId) || cancelled.has(entry.runId)) continue;
        if (entry.lifecycle === "waiting_for_review") {
            reviews.set(entry.runId, entry.sequence);
            holds.push({ runId: entry.runId, sequence: entry.sequence, lifecycle: "waiting_for_review" });
        }
        if (entry.lifecycle === "waiting_for_approval") approvals.add(entry.runId);
    }
    // Reviews take precedence. The Home can select live approval candidates,
    // while only the authorized reader can open them and identify child permissions.
    for (const runId of reviews.keys()) approvals.delete(runId);
    if (approvals.size > 0) holds.push({ runId: { in: [...approvals] }, lifecycle: "waiting_for_approval" });
    const invocations = await tx.workflowRunInvocation.findMany({
        where: holds.length === 0 ? rootWhere : { OR: [rootWhere, ...holds] }, select: invocationSelect,
        ...(approvals.size > 0 ? { orderBy: { sequence: "asc" } } : {}),
    });
    for (const invocation of invocations) {
        const { runId, sequence, lifecycle } = invocation;
        if (sequence === root.sequence && invocation.parentRecordId === root.parentRecordId
            && invocation.memberOrdinal === root.memberOrdinal && invocation.attempt === root.attempt) {
            rootsByRunId.set(runId, invocation);
        }
        if (lifecycle === "waiting_for_review" && reviews.get(runId) === sequence) heldByRunId.set(runId, invocation);
        if (lifecycle === "waiting_for_approval" && approvals.has(runId)) {
            const candidates = approvalHoldsByRunId.get(runId);
            if (candidates) candidates.push(invocation);
            else approvalHoldsByRunId.set(runId, [invocation]);
        }
    }
    const destinations = await readWorkflowDestinationEnvelopesByRootInTx(tx, [...rootsByRunId.values()].map(row => row.id));
    for (const row of rootsByRunId.values()) row.destinationEnvelopes = destinations.get(row.id);
    return { attentionIds, failedStepTimes, rootsByRunId, heldByRunId, approvalHoldsByRunId };
}

function projectWorkflowHeldProgress(review: InvocationRow | null | undefined, approvalHolds: readonly InvocationRow[],
    census: WorkflowRunRecipientCensusResponseV1) {
    if (review) return projectWorkflowInvocationProgress(review, census);
    if (approvalHolds.length === 0) return null;
    return approvalHolds.flatMap(row => {
        const fact = projectWorkflowInvocationProgress(row, census);
        return fact ? [fact] : [];
    });
}

/** Exact detail and paged summaries forward the same bound, sealed invocation fact. */
function projectWorkflowInvocationProgress(
    row: WorkflowRootProjectionRow | null | undefined,
    census: Pick<WorkflowRunRecipientCensusResponseV1, "runId" | "ownerAccountId" | "encryptionMode">,
) {
    if (!row) return null;
    const index = projectInvocation(row);
    try {
        assertWorkflowStoredEnvelopeOuterForMode({ raw: row.contentEnvelope, allowReviewUpdateAttribution: true, mode: census.encryptionMode,
            binding: { v: 1, purpose: "invocation_progress", accountId: census.ownerAccountId, runId: census.runId,
                recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt } });
        return { index, contentEnvelope: row.contentEnvelope,
            ...(row.destinationEnvelopes ? { destinationEnvelopes: row.destinationEnvelopes } : {}) };
    } catch (error) {
        if (!(error instanceof WorkflowStoredContentError)) throw error;
        return null;
    }
}

async function isCurrentWorkflowInvocationTx(tx: Tx, row: Pick<InvocationRow, "runId" | "parentRecordId" | "memberOrdinal" | "attempt">): Promise<boolean> {
    const newer = await tx.workflowRunInvocation.findFirst({
        where: { runId: row.runId, parentRecordId: row.parentRecordId, memberOrdinal: row.memberOrdinal, attempt: { gt: row.attempt } },
        select: { id: true },
    });
    return newer === null;
}

async function assertCurrentWorkflowInvocationTx(tx: Tx, row: InvocationRow): Promise<void> {
    if (!await isCurrentWorkflowInvocationTx(tx, row)) throw new WorkflowRunServiceError("currentness_conflict");
}

type InvocationSlotKey = Pick<InvocationRow, "parentRecordId" | "memberOrdinal" | "attempt">;

async function assertCurrentWorkflowInvocationsBatchTx(tx: Tx, runId: string, rows: readonly InvocationSlotKey[]): Promise<void> {
    if (rows.length === 0) return;
    for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 3, fixedBindings: 2 })) {
        const newer = await tx.workflowRunInvocation.findFirst({
            where: {
                runId,
                OR: chunk.map((row) => ({
                    parentRecordId: row.parentRecordId,
                    memberOrdinal: row.memberOrdinal,
                    attempt: { gt: row.attempt },
                })),
            },
            select: { id: true },
        });
        if (newer !== null) throw new WorkflowRunServiceError("currentness_conflict");
    }
}

/** Structural running ancestors do not prevent parking; only exact current custody does. */
async function assertWorkflowReviewParkableTx(tx: Tx, runId: string): Promise<boolean> {
    let afterSequence: bigint | undefined;
    let held = false;
    let attention = false;
    for (;;) {
        const rows = await tx.workflowRunInvocation.findMany({
            where: { runId, lifecycle: { in: ["waiting_for_review", "admitting", "waiting_for_approval", "cancel_requested"] },
                ...(afterSequence === undefined ? {} : { sequence: { gt: afterSequence } }) },
            orderBy: { sequence: "asc" }, take: WORKFLOW_PAGE_DATABASE_BATCH_ROWS,
            select: { id: true, sequence: true, parentRecordId: true, memberOrdinal: true, attempt: true, lifecycle: true, waitDateOnly: true },
        });
        const supersededRows = rows.length === 0
            ? []
            : await tx.workflowRunInvocation.findMany({
                where: {
                    runId,
                    OR: rows.map((row) => ({
                        parentRecordId: row.parentRecordId,
                        memberOrdinal: row.memberOrdinal,
                        attempt: { gt: row.attempt },
                    })),
                },
                select: { parentRecordId: true, memberOrdinal: true, attempt: true },
            });
        const maxSupersededAttemptBySlot = new Map<string, bigint>();
        for (const newer of supersededRows) {
            const slotKey = `${newer.parentRecordId ?? ""}:${newer.memberOrdinal.toString()}`;
            const previousMax = maxSupersededAttemptBySlot.get(slotKey);
            if (previousMax === undefined || newer.attempt > previousMax) {
                maxSupersededAttemptBySlot.set(slotKey, newer.attempt);
            }
        }
        for (const row of rows) {
            const maxSuperseded = maxSupersededAttemptBySlot.get(`${row.parentRecordId ?? ""}:${row.memberOrdinal.toString()}`);
            if (maxSuperseded !== undefined && maxSuperseded > row.attempt) continue;
            if (row.lifecycle !== "waiting_for_review") throw new WorkflowRunServiceError("currentness_conflict");
            held = true;
            attention ||= isWorkflowInvocationInAttentionV1(row);
        }
        if (rows.length < WORKFLOW_PAGE_DATABASE_BATCH_ROWS) break;
        afterSequence = rows.at(-1)!.sequence;
    }
    if (!held) throw new WorkflowRunServiceError("currentness_conflict");
    return attention;
}

type WorkflowReviewMutationInput = Readonly<{
    accountId: string; runId: string; invocationId: string; invocationAttempt: bigint;
    artifactAuthentication?: SessionAccessAuthentication;
    expectedContentRevision: bigint; contentEnvelope: string;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}> & WorkflowLifecyclePoolInput;

/** Account review writes share the exact parent lock used by parking and controls. */
async function loadWorkflowReviewMutationTx(tx: Tx, input: WorkflowReviewMutationInput) {
    if (input.invocationAttempt < 0n || input.invocationAttempt > MAX_DATABASE_BIGINT
        || input.expectedContentRevision < 0n || input.expectedContentRevision > MAX_DATABASE_BIGINT) throw new WorkflowRunServiceError("invalid_input");
    const access = await resolveEditableWorkflowRunAccessTx(tx, { actorAccountId: input.accountId, runId: input.runId, authentication: input.artifactAuthentication });
    const ownerAccountId = access.ownerAccountId;
    const mode = await loadCurrentWorkflowAccountModeTx(tx, ownerAccountId, input.accountCurrentness, input.runId);
    const row = await tx.workflowRunInvocation.findFirst({ where: { id: input.invocationId, runId: input.runId,
        attempt: input.invocationAttempt, contentRevision: input.expectedContentRevision },
        select: { ...invocationSelect, waitEndsAt: true } });
    if (!row) throw new WorkflowRunServiceError("currentness_conflict");
    const triggerAdmission = isWorkflowAdmissionReviewInvocationV1(row);
    const run = await tx.automationRun.findFirst({ where: {
        id: input.runId, accountId: ownerAccountId,
        ...(triggerAdmission ? {} : { workflowAcceptedSnapshotEnvelope: { not: null } }),
        workflowCustodyState: "pending", state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
    }, select: workflowRunSelect });
    if (!run) throw new WorkflowRunServiceError("currentness_conflict");
    await assertCurrentWorkflowInvocationTx(tx, row);
    assertWorkflowStoredEnvelopeOuterForMode({ raw: input.contentEnvelope, mode, binding: {
        v: 1, purpose: "invocation_progress", accountId: ownerAccountId, runId: input.runId, recordId: row.id,
        sequence: row.sequence.toString(), parentRecordId: row.parentRecordId, memberOrdinal: row.memberOrdinal.toString(), attempt: row.attempt.toString(),
    } });
    const rowInAttention = isWorkflowInvocationInAttentionV1(row);
    const deliveryBefore = run.state !== "cancelled" && rowInAttention
        ? {
            state: run.state,
            originSessionId: run.originSessionId,
            resultRecipientSessionId: run.resultRecipientSessionId,
            revision: run.revision,
            originDeliveryAckRevision: run.originDeliveryAckRevision,
            attention: true,
            invocationAttention: true,
        }
        : await resolveOriginDeliverySignalFromRowTx(tx, ownerAccountId, input.runId, run);
    return { ownerAccountId, run, row, deliveryBefore, triggerAdmission, actionApproval: isWorkflowActionApprovalInvocationV1(row) };
}

/** Publication replaces one private draft without releasing its leaf or contending on the parent revision. */
export async function publishWorkflowInvocationDraft(input: WorkflowReviewMutationInput) {
    return inTx(async (tx) => {
        const current = await loadWorkflowReviewMutationTx(tx, input);
        if (current.triggerAdmission || current.actionApproval || current.row.waitDateOnly === true
            || !isWorkflowDraftPublicationLifecycleV1(current.row.lifecycle as WorkflowInvocationLifecycleV1)) throw new WorkflowRunServiceError("ineligible_state");
        if (current.row.contentEnvelope === input.contentEnvelope) return { invocation: { index: projectInvocation(current.row),
            contentEnvelope: current.row.contentEnvelope }, parentRevision: current.run.revision };
        const now = new Date();
        const changed = await tx.workflowRunInvocation.updateMany({ where: { id: current.row.id, runId: input.runId,
            attempt: input.invocationAttempt, lifecycle: current.row.lifecycle, contentRevision: input.expectedContentRevision },
            data: { contentEnvelope: input.contentEnvelope, contentRevision: { increment: 1 }, updatedAt: now } });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        const row: InvocationRow = {
            ...current.row,
            contentEnvelope: input.contentEnvelope,
            contentRevision: current.row.contentRevision + 1n,
            updatedAt: now,
        };
        await markWorkflowRunChangedTx(tx, current.ownerAccountId, input.runId, current.deliveryBefore, false, {
            summaryChanged: false, attentionChanged: isWorkflowInvocationInAttentionV1(row),
        }, {
            prefetchedRun: current.run,
            lifecyclePoolSelections: input.lifecyclePoolSelections,
            prefetchedDeliveryAfter: current.deliveryBefore,
        });
        return { invocation: { index: projectInvocation(row), contentEnvelope: row.contentEnvelope }, parentRevision: current.run.revision };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-publish-invocation-draft",
    });
}

type WorkflowInvocationReviewSettlement = Readonly<{
    ownerAccountId: string; row: Omit<InvocationRow, "contentEnvelope">; run: WorkflowRunFullRow; deliveryBefore: OriginDeliverySignal;
}>;

async function settleWorkflowInvocationReviewTx(
    tx: Tx, current: WorkflowInvocationReviewSettlement,
    nextLifecycle: "waiting_for_review" | "completed" | "failed" | "skipped", contentEnvelope: string | undefined, now: Date,
    lifecyclePoolSelections?: WorkflowLifecyclePoolSelections,
) {
    const wake = current.run.state === "waiting_for_review";
    const parentChanged = await tx.automationRun.updateMany({ where: { id: current.run.id, accountId: current.ownerAccountId,
        revision: current.run.revision, state: current.run.state, workflowCustodyState: "pending" },
        data: { revision: { increment: 1 }, updatedAt: now, ...(wake ? { state: "queued", claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null } : {}) } });
    if (parentChanged.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
    const changed = await tx.workflowRunInvocation.updateMany({ where: { id: current.row.id, runId: current.run.id,
        attempt: current.row.attempt, lifecycle: "waiting_for_review", contentRevision: current.row.contentRevision },
        data: { lifecycle: nextLifecycle,
            ...(contentEnvelope === undefined ? {} : { contentEnvelope }), contentRevision: { increment: 1 }, updatedAt: now } });
    if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
    const row = {
        ...current.row,
        lifecycle: nextLifecycle,
        contentRevision: current.row.contentRevision + 1n,
        updatedAt: now,
    };
    const run: WorkflowRunFullRow = {
        ...current.run,
        state: wake ? "queued" : current.run.state,
        ...(wake ? { claimedByMachineId: null } : {}),
        revision: current.run.revision + 1,
        updatedAt: now,
        _count: {
            ...current.run._count,
            workflowInvocations: nextLifecycle === "waiting_for_review"
                ? current.run._count.workflowInvocations
                : Math.max(0, current.run._count.workflowInvocations - 1),
        },
    };
    let reconciledDelivery = null as OriginDeliverySignal | null;
    const cursor = await markWorkflowRunChangedTx(tx, current.ownerAccountId, current.run.id, current.deliveryBefore, false, undefined, {
        prefetchedRun: run,
        lifecyclePoolSelections: lifecyclePoolSelections,
        ...(nextLifecycle === "waiting_for_review"
            ? {
                prefetchedDeliveryAfter: {
                    state: run.state,
                    originSessionId: run.originSessionId,
                    resultRecipientSessionId: run.resultRecipientSessionId,
                    revision: run.revision,
                    originDeliveryAckRevision: run.originDeliveryAckRevision,
                    attention: true,
                    invocationAttention: true,
                },
            }
            : {}),
        onDeliveryReconciled: (signal) => { reconciledDelivery = signal; },
    });
    if (wake) await publishManagedRunWakeInTx(tx, { accountId: current.ownerAccountId, runId: current.run.id, cursor });
    const live = current.run.state === "claimed" || current.run.state === "running" || current.run.state === "pause_requested";
    const machineId = run.assignments[0]?.machineId;
    if (machineId && (wake || live)) await publishWorkflowRunMachineWakeInTx(tx, {
        accountId: current.ownerAccountId, run, cursor,
        ...(live ? { workflowControl: "review_resolved" } : {}),
    });
    return { row, run, reconciledDelivery: reconciledDelivery as OriginDeliverySignal | null };
}

/** Completes an admitted review with the shared Run access, envelope and invocation CAS owner. */
export async function completeWorkflowInvocationReview(input: WorkflowReviewMutationInput & Readonly<{
    mode: "use_result" | "generate" | "withdraw"; lifecycle?: "failed";
    updateRequestId?: string; authentication?: TeamOperationAuthenticationContext;
}>) {
    const result = await inTx(async (tx) => {
        const current = await loadWorkflowReviewMutationTx(tx, input);
        if (current.row.lifecycle !== "waiting_for_review") throw new WorkflowRunServiceError("currentness_conflict");
        if (current.row.waitDateOnly === true) throw new WorkflowRunServiceError("ineligible_state");
        if ((input.updateRequestId !== undefined || input.lifecycle === "failed") && (input.mode !== "use_result"
            || current.triggerAdmission || current.actionApproval || current.row.parentRecordId === null)) throw new WorkflowRunServiceError("invalid_input");
        if (input.lifecycle === "failed" && input.updateRequestId !== undefined) throw new WorkflowRunServiceError("invalid_input");
        const now = new Date();
        if (current.row.waitEndsAt !== null && current.row.waitEndsAt <= now) {
            await settleWorkflowInvocationReviewTx(tx, current, "skipped", undefined, now, input.lifecyclePoolSelections);
            return null;
        }
        const approvedTriggerAdmission = current.triggerAdmission;
        if (approvedTriggerAdmission) {
            if (input.authentication?.authenticationAuthority !== "present_user") throw new WorkflowRunServiceError("run_access_denied");
            // The answer is kept in the content, so a completion that leaves it unchanged carries none.
            if (input.mode !== "use_result" || input.contentEnvelope === current.row.contentEnvelope
                || current.run.state !== "waiting_for_review") throw new WorkflowRunServiceError("invalid_input");
        }
        if (current.actionApproval) {
            if (input.accountId !== current.ownerAccountId || input.authentication?.authenticationAuthority !== "present_user") {
                throw new WorkflowRunServiceError("run_access_denied");
            }
            if (input.mode !== "use_result") throw new WorkflowRunServiceError("invalid_input");
        }
        const contentEnvelope = input.updateRequestId === undefined ? input.contentEnvelope
            : attributeWorkflowReviewUpdateV1(input.contentEnvelope, {
                requestId: input.updateRequestId, editorAccountId: input.accountId, editedAtMs: now.getTime(),
            });
        const { run, row, reconciledDelivery } = await settleWorkflowInvocationReviewTx(tx, current,
            input.mode === "generate" ? "waiting_for_review" : input.lifecycle ?? "completed", contentEnvelope, now, input.lifecyclePoolSelections);
        const invocationAttention = reconciledDelivery?.invocationAttention === undefined
            ? undefined
            : reconciledDelivery.invocationAttention ? new Set([input.runId]) : new Set<string>();
        return { run: await projectRunInTx(tx, run, input.accountId, invocationAttention), invocation: { index: projectInvocation(row), contentEnvelope },
            disposition: input.mode === "generate" ? "generation_requested" as const : "completed" as const };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-complete-invocation-review",
    });
    // The date settlement is durable even though the arriving answer was refused.
    if (!result) throw new WorkflowRunServiceError("ineligible_state");
    return result;
}

type WorkflowDatedWait = Readonly<{
    id: string; runId: string; accountId: string; attempt: bigint; contentRevision: bigint; waitEndsAt: Date;
}>;

/** Probe the deadline index first. A join can reorder the scan and sort all matches after SQLite ANALYZE. */
export async function readWorkflowInvocationWaitSchedule(take: number): Promise<WorkflowDatedWait[]> {
    const id = workflowRunSqlIdentifier;
    return db.$queryRaw<WorkflowDatedWait[]>(prismaRuntime.sql`
        SELECT i.${id("id")}, i.${id("runId")}, i.${id("attempt")}, i.${id("contentRevision")}, i.${id("waitEndsAt")},
            (SELECT owner.${id("accountId")} FROM ${id("AutomationRun")} owner
                WHERE owner.${id("id")} = i.${id("runId")}) AS ${id("accountId")}
        FROM ${id("WorkflowRunInvocation")} i
        WHERE i.${id("lifecycle")} = ${workflowRunSqlEnumValue("WorkflowInvocationLifecycle", "waiting_for_review")}
            AND i.${id("waitEndsAt")} IS NOT NULL
            AND EXISTS (SELECT 1 FROM ${id("AutomationRun")} r
                WHERE r.${id("id")} = i.${id("runId")}
                    AND r.${id("workflowAcceptedSnapshotEnvelope")} IS NOT NULL
                    AND r.${id("workflowCustodyState")} = ${workflowRunSqlEnumValue("WorkflowRunCustodyState", "pending")}
                    AND r.${id("state")} NOT IN (${workflowRunSqlEnumList("AutomationRunState", AUTOMATION_RUN_TERMINAL_STATES)}))
            AND NOT EXISTS (SELECT 1 FROM ${id("WorkflowRunInvocation")} newer
                WHERE newer.${id("runId")} = i.${id("runId")}
                    AND newer.${id("parentRecordId")} = i.${id("parentRecordId")}
                    AND newer.${id("memberOrdinal")} = i.${id("memberOrdinal")}
                    AND newer.${id("attempt")} > i.${id("attempt")})
        ORDER BY i.${id("waitEndsAt")} ASC LIMIT ${take}
    `);
}

export async function expireWorkflowInvocationWait(
    candidate: WorkflowDatedWait, now: Date,
): Promise<boolean> {
    try {
        return await inTx(async (tx) => {
            const ownerAccountId = candidate.accountId;
            await acquireWorkflowPublicationLocksInTx(tx, { accountId: ownerAccountId, runIds: [candidate.runId] });
            const { contentEnvelope: _, ...expirySelect } = invocationSelect;
            const row = await tx.workflowRunInvocation.findFirst({
                where: { id: candidate.id, runId: candidate.runId, attempt: candidate.attempt,
                    contentRevision: candidate.contentRevision, lifecycle: "waiting_for_review", waitEndsAt: { lte: now } },
                select: expirySelect,
            });
            if (!row) return false;
            const run = await tx.automationRun.findFirst({ where: {
                id: row.runId, accountId: ownerAccountId, workflowAcceptedSnapshotEnvelope: { not: null }, workflowCustodyState: "pending",
                state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
            }, select: workflowRunSelect });
            if (!run || !await isCurrentWorkflowInvocationTx(tx, row)) return false;
            const deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, ownerAccountId, row.runId, run);
            await settleWorkflowInvocationReviewTx(tx, { ownerAccountId, run, row, deliveryBefore }, "skipped", undefined, now);
            return true;
        }, { isolationLevel: "ReadCommitted", transactionClass: "workflow-expire-invocation-wait" });
    } catch (error) {
        if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") return false;
        throw error;
    }
}

/**
 * Pages invocation history or newest direct-member attempts. The internal
 * storage-only `progressEnvelopes` flag adds the private
 * `progressEnvelopesByInvocationId` sidecar for exactly the page's rows so the
 * Action host can open only selected scope/round rows or aggregate Run usage;
 * its members count
 * against the same response-byte boundary and it is part of the cursor binding.
 */
export async function listWorkflowRunInvocations(params: PageOptions & Readonly<{ accountId: string; runId: string; retainedHistory?: true; authentication?: SessionAccessAuthentication; invocationId?: string; invocationIds?: readonly string[]; knownContentRevisions?: Readonly<Record<string, string>>; knownProgressRevisions?: Readonly<Record<string, string>>; parentRecordId?: string | null; parentRecordIds?: readonly string[]; memberOrdinal?: string; lifecycles?: readonly WorkflowInvocationLifecycleV1[]; progressEnvelopes?: true }>) {
    if (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit <= 0)) throw new WorkflowRunServiceError("invalid_input");
    const exactSelection = params.invocationId !== undefined || params.invocationIds !== undefined;
    if (params.knownContentRevisions !== undefined && (exactSelection || params.parentRecordId !== undefined
        || params.parentRecordIds !== undefined || params.memberOrdinal !== undefined || params.lifecycles !== undefined)) throw new WorkflowRunServiceError("invalid_input");
    const knownRevisions = params.knownContentRevisions === undefined ? undefined
        : Object.entries(params.knownContentRevisions).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
            .map(([id, contentRevision]) => ({ id, contentRevision }));
    if (exactSelection && (params.invocationId === "" || (params.invocationIds !== undefined
        && (params.invocationId !== undefined || params.invocationIds.length === 0 || params.invocationIds.some(id => !id)))
        || params.parentRecordId !== undefined || params.parentRecordIds !== undefined
        || params.memberOrdinal !== undefined || params.lifecycles !== undefined)) throw new WorkflowRunServiceError("invalid_input");
    if (params.parentRecordIds !== undefined && (params.parentRecordIds.length === 0 || params.parentRecordId !== undefined
        || params.memberOrdinal !== undefined || params.parentRecordIds.some(id => !id))) throw new WorkflowRunServiceError("invalid_input");
    if (params.memberOrdinal !== undefined && (params.parentRecordId === undefined
        || !/^(0|[1-9][0-9]*)$/.test(params.memberOrdinal) || BigInt(params.memberOrdinal) > MAX_DATABASE_BIGINT)) throw new WorkflowRunServiceError("invalid_input");
    const queryKey = JSON.stringify({ runId: params.runId, parentRecordId: params.parentRecordId ?? null, lifecycles: [...(params.lifecycles ?? [])].sort(),
        ...(params.parentRecordId === null ? { rootOnly: true } : {}),
        ...(params.invocationId !== undefined ? { invocationId: params.invocationId } : {}),
        ...(params.invocationIds !== undefined ? { invocationIds: [...new Set(params.invocationIds)].sort() } : {}),
        ...(params.parentRecordIds !== undefined ? { parentRecordIds: [...new Set(params.parentRecordIds)].sort() } : {}),
        ...(params.memberOrdinal !== undefined ? { memberOrdinal: params.memberOrdinal } : {}),
        ...(knownRevisions === undefined ? {} : { knownContentRevisions: knownRevisions }),
        ...(params.retainedHistory ? { retainedHistory: true } : {}),
        ...(params.progressEnvelopes ? { progressEnvelopes: true } : {}) });
    const decoded = params.cursor ? decodeKeysetCursorV1(params.cursor, queryKey) : null;
    const afterSequence = decoded?.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
    const afterId = decoded?.status === "ok" ? readKeysetCursorIdV1(decoded.parts[1]) : null;
    if (params.cursor && (!afterSequence || !afterId || !/^(0|[1-9][0-9]*)$/.test(afterSequence) || BigInt(afterSequence) > MAX_DATABASE_BIGINT)) throw new WorkflowRunServiceError("invalid_input");
    return await inReadSnapshot(async (tx) => {
        const { run, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication, retainedHistory: params.retainedHistory },
            where => tx.automationRun.findUnique({ where, select: { revision: true, ...preExecutionFailureSelect, ...workflowRunKeyFactsSelect } })));
        if (params.progressEnvelopes || exactSelection) refuseExactPreExecutionFailure(run, keyCensus, params.accountId);
        const mode = keyCensus.encryptionMode;
        // Both history and newest-member windows disclose the same admitted
        // progress sidecar and spend the same exact response-byte budget.
        const discloseProgressEnvelope = (row: InvocationRow): [string, string] => {
            assertKeptWorkflowStoredEnvelopeReadable({ raw: row.contentEnvelope, allowReviewUpdateAttribution: true, mode, binding: { v: 1, purpose: "invocation_progress", accountId: keyCensus.ownerAccountId, runId: params.runId, recordId: row.id, sequence: row.sequence.toString(), parentRecordId: row.parentRecordId, memberOrdinal: row.memberOrdinal.toString(), attempt: row.attempt.toString() } });
            return [row.id, row.contentEnvelope];
        };
        const isKnownProgress = (row: Pick<InvocationRow, "id" | "contentRevision">) =>
            params.knownProgressRevisions?.[row.id] === row.contentRevision.toString();
        const selectContentEnvelopeDirectly = params.progressEnvelopes === true && params.knownProgressRevisions === undefined;
        const hydrateMissingProgressEnvelopesInTx = async (rows: readonly InvocationRow[]): Promise<InvocationRow[]> => {
            if (!params.progressEnvelopes || params.knownProgressRevisions === undefined || rows.length === 0) {
                return [...rows];
            }
            const unknownIds = rows.filter(row => !isKnownProgress(row)).map(row => row.id);
            if (unknownIds.length === 0) return [...rows];
            const envelopeById = new Map<string, string>();
            for (const idChunk of portableQueryChunks({ values: unknownIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                const hydrated = await tx.workflowRunInvocation.findMany({
                    where: { runId: params.runId, id: { in: [...idChunk] } },
                    select: { id: true, contentEnvelope: true },
                });
                for (const item of hydrated) envelopeById.set(item.id, item.contentEnvelope);
            }
            return rows.map(row => envelopeById.has(row.id) ? { ...row, contentEnvelope: envelopeById.get(row.id)! } : row);
        };
        const invocationPage = (rows: readonly InvocationRow[], nextCursor?: string) => ({
            invocations: rows.map(projectInvocation),
            ...(params.progressEnvelopes ? { progressEnvelopesByInvocationId: Object.fromEntries(rows
                .filter(row => !isKnownProgress(row))
                .map(discloseProgressEnvelope)) } : {}),
            ...(nextCursor ? { nextCursor } : {}),
            parentRevision: run.revision, keyCensus,
        });
        const serializeMembers = (row: InvocationRow) => params.progressEnvelopes && !isKnownProgress(row)
            ? [JSON.stringify(projectInvocation(row)), `${JSON.stringify(row.id)}:${JSON.stringify(row.contentEnvelope)}`]
            : [JSON.stringify(projectInvocation(row))];
        if (params.parentRecordId !== undefined && params.memberOrdinal !== undefined) {
            const row = await readCurrentWorkflowRunInvocationRowInTx(tx, { runId: params.runId,
                parentRecordId: params.parentRecordId, memberOrdinal: BigInt(params.memberOrdinal) });
            const candidates = row && !isWorkflowRunRevisionRecordV1(row)
                && (afterSequence === null || row.memberOrdinal > BigInt(afterSequence))
                && (!params.lifecycles || params.lifecycles.includes(row.lifecycle)) ? [row] : [];
            const page = appendBoundedPage({ existing: [], existingBytes: 2, candidates,
                byteLimit: params.pageByteLimit, serializeMembers, emptyPage: () => invocationPage([]),
                nextCursorFor: () => "", hasMoreAfter: () => false });
            return invocationPage(page.rows);
        }
        if (params.parentRecordId !== undefined) {
            const wanted = params.limit ?? Number.POSITIVE_INFINITY;
            let pageAfterOrdinal = afterSequence === null ? null : BigInt(afterSequence);
            let collected: InvocationRow[] = [];
            let collectedBytes = 2;
            for (;;) {
                // The public limit bounds returned newest attempts, not the
                // number of logical slots inspected before lifecycle filtering.
                const batchSize = params.lifecycles
                    ? WORKFLOW_PAGE_DATABASE_BATCH_ROWS
                    : Math.min(wanted - collected.length, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
                const slots = await tx.workflowRunInvocation.groupBy({
                by: ["memberOrdinal"],
                where: {
                    runId: params.runId,
                    parentRecordId: params.parentRecordId,
                    NOT: workflowRunRevisionSlot,
                    ...(params.lifecycles ? { lifecycle: { in: [...params.lifecycles] } } : {}),
                    ...(pageAfterOrdinal === null ? {} : { memberOrdinal: { gt: pageAfterOrdinal } }),
                },
                _max: { attempt: true },
                orderBy: { memberOrdinal: "asc" },
                take: batchSize + 1,
                });
                const examined = slots.slice(0, batchSize);
                const examinedOrdinals = examined.map((slot) => slot.memberOrdinal);
                // Without a lifecycle filter, `slots` already holds the overall max attempt per ordinal.
                const overallNewest = examinedOrdinals.length === 0
                    ? []
                    : params.lifecycles
                        ? await tx.workflowRunInvocation.groupBy({
                            by: ["memberOrdinal"],
                            where: {
                                runId: params.runId,
                                parentRecordId: params.parentRecordId,
                                memberOrdinal: { in: examinedOrdinals },
                            },
                            _max: { attempt: true },
                        })
                        : examined;
                const overallAttemptByOrdinal = new Map(overallNewest.map((slot) => [slot.memberOrdinal.toString(), slot._max.attempt]));
                const newestSelectors = examined.flatMap((slot) => {
                    if (slot._max.attempt === null
                        || overallAttemptByOrdinal.get(slot.memberOrdinal.toString()) !== slot._max.attempt) return [];
                    return [{ memberOrdinal: slot.memberOrdinal, attempt: slot._max.attempt }];
                });
                const newestRows = newestSelectors.length === 0 ? [] : await tx.workflowRunInvocation.findMany({
                where: {
                    runId: params.runId,
                    parentRecordId: params.parentRecordId,
                    OR: newestSelectors,
                },
                orderBy: [{ memberOrdinal: "asc" }, { id: "asc" }],
                select: { ...invocationSelect, contentEnvelope: selectContentEnvelopeDirectly },
                }) as InvocationRow[];
                const remaining = wanted - collected.length;
                const candidates = await hydrateMissingProgressEnvelopesInTx(newestRows.slice(0, remaining));
                const batchHasMore = slots.length > batchSize || newestRows.length > candidates.length;
                const bounded = appendBoundedPage({
                    existing: collected,
                    existingBytes: collectedBytes,
                    candidates,
                    byteLimit: params.pageByteLimit,
                    serializeMembers,
                    emptyPage: (nextCursor) => invocationPage([], nextCursor),
                    nextCursorFor: (row) => encodeKeysetCursorV1({ queryKey, parts: [row.memberOrdinal.toString(), row.id] }),
                    hasMoreAfter: (candidateIndex) => candidateIndex < candidates.length - 1 || batchHasMore,
                });
                if (bounded.shortened) {
                    const last = bounded.rows.at(-1);
                    return invocationPage(bounded.rows, last ? encodeKeysetCursorV1({ queryKey, parts: [last.memberOrdinal.toString(), last.id] }) : undefined);
                }
                collected = bounded.rows;
                collectedBytes = bounded.bytes;
                const lastExamined = examined.at(-1);
                if (collected.length >= wanted) {
                    const last = collected.at(-1);
                    return invocationPage(collected, batchHasMore && last ? encodeKeysetCursorV1({ queryKey, parts: [last.memberOrdinal.toString(), last.id] }) : undefined);
                }
                if (!batchHasMore) return invocationPage(collected);
                if (!lastExamined) return invocationPage(collected);
                pageAfterOrdinal = lastExamined.memberOrdinal;
            }
        }
        const wanted = params.limit ?? Number.POSITIVE_INFINITY;
        let pageAfterSequence = afterSequence === null ? null : BigInt(afterSequence);
        let pageAfterId = afterId;
        let collected: InvocationRow[] = [];
        let collectedBytes = 2;
        const id = workflowRunSqlIdentifier;
        const provider = getDbProviderFromEnv(process.env, "postgres");
        // Bind the retained index once as JSON, rather than one SQL parameter
        // per historical record. Exclude matching revisions before keyset
        // paging; only returned records may acquire private progress bodies.
        const knownJson = JSON.stringify(knownRevisions ?? []);
        const changedRecords = !knownRevisions || knownRevisions.length === 0 ? undefined
            : provider === "postgres" || provider === "pglite"
                // An uncorrelated set lets PostgreSQL hash the known inventory
                // once, rather than scan it again for every retained row.
                ? prismaRuntime.sql`(${id("WorkflowRunInvocation")}.${id("id")}, CAST(${id("WorkflowRunInvocation")}.${id("contentRevision")} AS TEXT))
                    NOT IN (SELECT known.id, known."contentRevision"
                        FROM jsonb_to_recordset(CAST(${knownJson} AS jsonb)) AS known(id text, "contentRevision" text))`
                : provider === "mysql"
                    ? prismaRuntime.sql`NOT EXISTS (SELECT 1 FROM JSON_TABLE(${knownJson}, '$[*]' COLUMNS (id VARCHAR(191) PATH '$.id', revision TEXT PATH '$.contentRevision')) known
                        WHERE known.id = ${id("WorkflowRunInvocation")}.${id("id")} COLLATE utf8mb4_unicode_ci
                            AND known.revision = CAST(${id("WorkflowRunInvocation")}.${id("contentRevision")} AS CHAR))`
                    // Globally unique ids drive PK probes; the outer query scopes the Run.
                    : prismaRuntime.sql`${id("WorkflowRunInvocation")}.${id("id")} NOT IN (
                        SELECT retained.${id("id")} FROM json_each(${knownJson}) known
                        JOIN ${id("WorkflowRunInvocation")} retained
                            ON retained.${id("id")} = json_extract(known.value, '$.id')
                            AND CAST(retained.${id("contentRevision")} AS TEXT) = json_extract(known.value, '$.contentRevision'))`;
        const selection = params.invocationIds ?? params.parentRecordIds;
        const selectedColumn = id(params.invocationIds === undefined ? "parentRecordId" : "id");
        const selectedRecords = selection === undefined ? undefined
            : provider === "postgres" || provider === "pglite"
                ? prismaRuntime.sql`${selectedColumn} = ANY(${[...selection]}::text[])`
                : provider === "mysql"
                    ? prismaRuntime.sql`${selectedColumn} IN (SELECT selected.id COLLATE utf8mb4_unicode_ci FROM JSON_TABLE(${JSON.stringify(selection)}, '$[*]' COLUMNS (id VARCHAR(191) PATH '$')) selected)`
                    : prismaRuntime.sql`${selectedColumn} IN (SELECT value FROM json_each(${JSON.stringify(selection)}))`;
        for (;;) {
            const batchSize = Math.min(wanted - collected.length, WORKFLOW_PAGE_DATABASE_BATCH_ROWS);
            // Both set selectors read physical history, including retries.
            // Bind the caller-sized set
            // once: 35k short ids fit the HTTP budget but exceed PostgreSQL's
            // 32767 bind parameters. Only the bounded page ids acquire bodies.
            const selectedIds = selectedRecords === undefined && changedRecords === undefined ? undefined : await tx.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
                    SELECT ${id("id")} FROM ${id("WorkflowRunInvocation")}
                    WHERE ${id("runId")} = ${params.runId}
                    AND (${id("parentRecordId")} IS NOT NULL OR ${id("memberOrdinal")} <> ${workflowRunRevisionSlot.memberOrdinal})
                    ${selectedRecords === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND ${selectedRecords}`}
                    ${changedRecords === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND ${changedRecords}`}
                    ${params.lifecycles
                        ? provider === "postgres" || provider === "pglite"
                            ? prismaRuntime.sql`AND ${id("lifecycle")} = ANY(${[...params.lifecycles]}::"WorkflowInvocationLifecycle"[])`
                            : prismaRuntime.sql`AND ${id("lifecycle")} IN (${prismaRuntime.join([...params.lifecycles])})`
                        : prismaRuntime.empty}
                    ${pageAfterSequence !== null && pageAfterId ? prismaRuntime.sql`AND (${id("sequence")} > ${pageAfterSequence}
                        OR (${id("sequence")} = ${pageAfterSequence} AND ${id("id")} > ${pageAfterId}))` : prismaRuntime.empty}
                    ORDER BY ${id("sequence")}, ${id("id")} LIMIT ${batchSize + 1}`);
            const rows = selectedIds?.length === 0 ? [] : await tx.workflowRunInvocation.findMany({ where: {
            runId: params.runId,
            NOT: workflowRunRevisionSlot,
            ...(selectedIds === undefined ? {} : { id: { in: selectedIds.map(row => row.id) } }),
            ...(params.invocationId !== undefined ? { id: params.invocationId } : {}),
            ...(params.lifecycles ? { lifecycle: { in: [...params.lifecycles] } } : {}),
            ...(pageAfterSequence !== null && pageAfterId ? { OR: [{ sequence: { gt: pageAfterSequence } }, { sequence: pageAfterSequence, id: { gt: pageAfterId } }] } : {}),
            }, orderBy: [{ sequence: "asc" }, { id: "asc" }], take: batchSize + 1,
            select: { ...invocationSelect, contentEnvelope: selectContentEnvelopeDirectly } }) as InvocationRow[];
            const candidates = await hydrateMissingProgressEnvelopesInTx(rows.slice(0, batchSize));
            const batchHasMore = rows.length > batchSize;
            const bounded = appendBoundedPage({
                existing: collected,
                existingBytes: collectedBytes,
                candidates,
                byteLimit: params.pageByteLimit,
                serializeMembers,
                emptyPage: (nextCursor) => invocationPage([], nextCursor),
                nextCursorFor: (row) => encodeKeysetCursorV1({ queryKey, parts: [row.sequence.toString(), row.id] }),
                hasMoreAfter: (candidateIndex) => candidateIndex < candidates.length - 1 || batchHasMore,
            });
            if (bounded.shortened) {
                const last = bounded.rows.at(-1);
                return invocationPage(bounded.rows, last ? encodeKeysetCursorV1({ queryKey, parts: [last.sequence.toString(), last.id] }) : undefined);
            }
            collected = bounded.rows;
            collectedBytes = bounded.bytes;
            if (collected.length >= wanted || !batchHasMore) {
                const last = collected.at(-1);
                return invocationPage(collected, batchHasMore && last ? encodeKeysetCursorV1({ queryKey, parts: [last.sequence.toString(), last.id] }) : undefined);
            }
            const last = candidates.at(-1);
            if (!last) return invocationPage(collected);
            pageAfterSequence = last.sequence;
            pageAfterId = last.id;
        }
    }, { transactionClass: "workflow-list-run-invocations" });
}

/** One greatest-attempt query shared by current detail and exact member lists. */
export async function readCurrentWorkflowRunInvocationRowInTx(tx: Tx, params: Readonly<{
    runId: string; parentRecordId: string | null; memberOrdinal: bigint;
}>): Promise<InvocationRow | null> {
    return await tx.workflowRunInvocation.findFirst({
        where: { runId: params.runId, parentRecordId: params.parentRecordId, memberOrdinal: params.memberOrdinal },
        orderBy: [{ attempt: "desc" }, { id: "desc" }], select: invocationSelect,
    }) as InvocationRow | null;
}

export async function getWorkflowRunInvocation(params: Readonly<{ accountId: string; runId: string; invocationId: string; retainedHistory?: true; authentication?: SessionAccessAuthentication }>) {
    return await inReadSnapshot(async (tx) => {
        const { run, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication, retainedHistory: params.retainedHistory },
            where => tx.automationRun.findUnique({ where, select: { revision: true, ...preExecutionFailureSelect, ...workflowRunKeyFactsSelect } })));
        refuseExactPreExecutionFailure(run, keyCensus, params.accountId);
        const mode = keyCensus.encryptionMode;
        const row = await tx.workflowRunInvocation.findFirst({ where: { id: params.invocationId, runId: params.runId }, select: { ...invocationSelect, filmEnvelope: true } });
        if (!row || isWorkflowRunRevisionRecordV1(row)) throw new WorkflowRunServiceError("run_not_found");
        assertKeptWorkflowStoredEnvelopeReadable({ raw: row.contentEnvelope, allowReviewUpdateAttribution: true, mode, binding: { v: 1, purpose: "invocation_progress", accountId: keyCensus.ownerAccountId, runId: params.runId, recordId: row.id, sequence: row.sequence.toString(), parentRecordId: row.parentRecordId, memberOrdinal: row.memberOrdinal.toString(), attempt: row.attempt.toString() } });
        const destinationEnvelopes = row.parentRecordId === null
            ? (await readWorkflowDestinationEnvelopesByRootInTx(tx, [row.id])).get(row.id)
            : undefined;
        const filmEnvelope = row.filmEnvelope && readWorkflowStoredEnvelopeMode(row.filmEnvelope) === mode
            ? row.filmEnvelope : undefined;
        return { invocation: { index: projectInvocation(row), contentEnvelope: row.contentEnvelope, parentRevision: run.revision,
            ...(destinationEnvelopes ? { destinationEnvelopes } : {}), ...(filmEnvelope ? { filmEnvelope } : {}) }, keyCensus };
    }, { transactionClass: "workflow-get-run-invocation" });
}

/** Reads the greatest persisted attempt for one direct-member slot. */
export async function getCurrentWorkflowRunInvocation(params: Readonly<{
    accountId: string;
    runId: string;
    authentication?: SessionAccessAuthentication;
    parentRecordId: string;
    memberOrdinal: bigint;
}>) {
    if (params.memberOrdinal < 0n || params.memberOrdinal > MAX_DATABASE_BIGINT) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    return await inReadSnapshot(async (tx) => {
        const { run, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication },
            where => tx.automationRun.findUnique({ where, select: { revision: true, ...workflowRunKeyFactsSelect } })));
        const mode = keyCensus.encryptionMode;
        const row = await readCurrentWorkflowRunInvocationRowInTx(tx, params);
        if (!row) return { invocation: null, parentRevision: run.revision, keyCensus };
        assertKeptWorkflowStoredEnvelopeReadable({
            raw: row.contentEnvelope,
            allowReviewUpdateAttribution: true,
            mode,
            binding: {
                v: 1,
                purpose: "invocation_progress",
                accountId: keyCensus.ownerAccountId,
                runId: params.runId,
                recordId: row.id,
                sequence: row.sequence.toString(),
                parentRecordId: row.parentRecordId,
                memberOrdinal: row.memberOrdinal.toString(),
                attempt: row.attempt.toString(),
            },
        });
        return { invocation: { index: projectInvocation(row), contentEnvelope: row.contentEnvelope }, parentRevision: run.revision, keyCensus };
    }, { transactionClass: "workflow-get-current-run-invocation" });
}

/** The parent predicate shared by allocation and the final input-admission fact. */
function workflowInputAdmissionWhere(params: Readonly<{
    accountId: string; runId: string; machineId: string; parentAttempt: number; allowCancelCleanup?: boolean;
}>): Prisma.AutomationRunWhereInput {
    const blockedRootLifecycles: WorkflowInvocationLifecycleV1[] = params.allowCancelCleanup
        ? ["cancelled", "outcome_uncertain"]
        : ["cancel_requested", "cancelled", "outcome_uncertain"];
    return {
        id: params.runId,
        accountId: params.accountId,
        claimedByMachineId: params.machineId,
        attempt: params.parentAttempt,
        assignments: { some: { machineId: params.machineId } },
        workflowCustodyState: "pending",
        ...(params.allowCancelCleanup ? { OR: [
            { state: { in: ["claimed" as const, "running" as const] },
                workflowInvocations: { none: { parentRecordId: null, lifecycle: "cancel_requested" as const } } },
            { state: { in: ["claimed" as const, "running" as const, "pause_requested" as const] }, workflowHasCleanup: true,
                workflowInvocations: { some: { parentRecordId: null, lifecycle: "cancel_requested" as const } } },
        ] } : { state: { in: ["claimed", "running"] } }),
        workflowInvocations: { none: {
            parentRecordId: null,
            lifecycle: { in: blockedRootLifecycles },
        } },
    };
}

type WorkflowPaidWorkClaim = Readonly<{
    runId: string;
    accountId: string;
    machineId: string;
    parentAttempt: number;
}>;

function readFrozenContributedAutomationRecipe(raw: string | null) {
    const parsed = parseAutomationRunExecutionRecipeV1(raw);
    return parsed.kind === "available" && parsed.recipe.target.kind === "contributedAction" ? parsed.recipe : undefined;
}

async function readActiveAutomaticRunForUsage(
    tx: Tx, claim: WorkflowPaidWorkClaim, purpose: "first_start" | "settlement",
) {
    const active = workflowInputAdmissionWhere(claim);
    const { state: _admissionState, workflowInvocations: _openRoot, ...assignedClaim } = active;
    const eligible = purpose === "first_start" ? {
        ...active, ...automationRunWithoutExecutionWhere, workflowCustodyState: null,
        originKind: "automation" as const, state: "claimed" as const, leaseExpiresAt: workerLeaseActiveWhere(new Date()),
    } : {
        // Indexed Stop recovery can settle a returned bill for its pending assigned attempt after lease expiry.
        ...assignedClaim, state: { in: ["claimed" as const, "running" as const, "pause_requested" as const, "cancelled" as const] },
        workflowInvocations: { some: { parentRecordId: null, lifecycle: { in: ["cancel_requested" as const, "cancelled" as const] } } },
    };
    const run = await tx.automationRun.findFirst({
        where: { causeKind: { in: ["trigger", "conversation"] }, OR: [active, eligible] },
        select: { id: true, accountId: true, originSessionId: true, workflowCustodyState: true, executionInputEnvelope: true },
    });
    if (!run || (run.workflowCustodyState === null && !readFrozenContributedAutomationRecipe(run.executionInputEnvelope))) {
        throw new WorkflowRunServiceError("run_access_denied");
    }
    return run;
}

/** Read the budget in the verified automatic claim's requester Account. */
export async function readWorkflowPaidWorkMonth(claim: WorkflowPaidWorkClaim) {
    return await inReadSnapshot(async tx => {
        const run = await readActiveAutomaticRunForUsage(tx, claim, "first_start");
        const { settledUsd } = await readSettledPaidAutomaticWorkMonthInTx(tx, { accountId: run.accountId, now: new Date() });
        return { settledUsd: serializeUsageCostUsd(settledUsd) };
    }, { transactionClass: "workflow-paid-work-month" });
}

/** The held occurrence supplies the scope. Only retained Usage is returned to its opener. */
export async function readWorkflowScheduleSpendingUsage(claim: WorkflowPaidWorkClaim & Readonly<{
    installationId: string;
    dateRange: WorkSpendingLimitDateRange;
}>): Promise<WorkflowScheduleSpendingUsageV1> {
    return await inReadSnapshot(async tx => {
        const run = await tx.automationRun.findFirst({
            where: {
                ...automationRunWithoutExecutionWhere, id: claim.runId, accountId: claim.accountId,
                state: "claimed", claimedByMachineId: claim.machineId, attempt: claim.parentAttempt,
                leaseExpiresAt: workerLeaseActiveWhere(new Date()),
                originKind: "automation", AND: [...automationRunWithoutExecutionWhere.AND, standaloneWorkflowSpendingCauseWhere],
                assignments: { some: { machineId: claim.machineId, admittedMachineInstallationId: claim.installationId } },
            },
            select: { automationId: true, triggerId: true },
        });
        if (!run?.automationId || !run.triggerId) throw new WorkflowRunServiceError("run_access_denied");

        return readStandaloneWorkflowSpendingUsageInTx(tx, {
            accountId: claim.accountId, automationId: run.automationId, triggerId: run.triggerId, dateRange: claim.dateRange,
        });
    }, { transactionClass: "workflow-scheduled-spending-usage" });
}

/** Retained Usage for an already authorized standalone Trigger. */
export async function readStandaloneWorkflowSpendingUsageInTx(tx: Tx, scope: Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    dateRange: WorkSpendingLimitDateRange;
}>): Promise<WorkflowScheduleSpendingUsageV1> {
    const start = new Date(scope.dateRange.startMs);
    const end = new Date(scope.dateRange.endMs);
    const runs = await tx.automationRun.findMany({
        where: {
            accountId: scope.accountId, automationId: scope.automationId, triggerId: scope.triggerId,
            originKind: "automation", AND: [standaloneWorkflowSpendingCauseWhere],
            createdAt: { lt: end },
            OR: [
                { createdAt: { gte: start } },
                { startedAt: { not: null }, OR: [{ finishedAt: null }, { finishedAt: { gte: start } }] },
            ],
        },
        select: { id: true },
    });
    const runIds = runs.map(({ id }) => id);
    const totals = await readWorkflowRunUsageInTx(tx, {
        accountId: scope.accountId, filters: { workflowRunIds: runIds }, dateRange: scope.dateRange,
    });
    const serializeTotal = ({ amount, bound }: WorkSpendingLimitRunUsageV1['tokens']) => ({
        amount: amount === null ? null : serializeUsageCostUsd(amount), bound,
    });
    return { runIds, reportedUsd: serializeTotal(totals.reportedUsd),
        apiEquivalentUsd: serializeTotal(totals.apiEquivalentUsd), tokens: serializeTotal(totals.tokens) };
}

/** The admitted automatic claim owns its returned bill while it drains. */
export async function settleWorkflowPaidWork(claim: WorkflowPaidWorkClaim & Readonly<{
    observation: WorkflowPaidWorkObservationV1;
}>) {
    return await inTx(async tx => {
        const run = await readActiveAutomaticRunForUsage(tx, claim, "settlement");
        const result = await recordWorkflowPaidWorkUsageInTx(tx, {
            accountId: run.accountId, workflowRunId: run.id, sessionId: run.originSessionId, machineId: claim.machineId,
            observation: claim.observation,
        });
        if (!result.ok) throw new WorkflowRunServiceError("invalid_input");
        return { eventId: result.event.id };
    }, { transactionClass: "workflow-paid-work-settlement" });
}

/** Reserve an observation on the admitted Run before handing it to an Agent. */
export async function reserveWorkflowRunObservation(params: Readonly<{
    accountId: string; runId: string; machineId: string; parentAttempt: number;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1; key: string; comparisonScope?: string;
}>): Promise<Readonly<{ reserved: boolean; runId: string }>> {
    return await inTx(async tx => {
        if (params.comparisonScope !== undefined) {
            // Different manual Run ids have no trigger row or trigger unique key.
            // Compare and reserve under the existing exclusive Account fence.
            await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, runIds: [params.runId] }, { intent: "exclusive" });
            await assertCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness);
        } else {
            await loadCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness, params.runId);
        }
        const admitted = workflowInputAdmissionWhere(params);
        const run = await tx.automationRun.findFirst({ where: admitted,
            select: { triggerId: true, causeKind: true, causeTriggerKind: true, observationReservationKey: true,
                subjectKind: true, subjectKey: true } });
        if (!run) throw new WorkflowRunServiceError("run_access_denied");
        if (params.comparisonScope !== undefined) {
            if (!isManualObservationComparison(run.observationReservationKey)) throw new WorkflowRunServiceError("run_access_denied");
            if (run.observationReservationKey !== MANUAL_OBSERVATION_COMPARISON_PENDING) return { reserved: true, runId: params.runId };

            const { prefix, key } = manualObservationReservationKeys(params.comparisonScope, params.key);
            const active = await tx.automationRun.findFirst({
                where: { accountId: params.accountId, observationReservationKey: key,
                    state: { notIn: [...AUTOMATION_RUN_RELEASED_STATES] } },
                select: { id: true },
            });
            if (active) return { reserved: false, runId: active.id };
            const lastComplete = await tx.automationRun.findFirst({
                ...latestObservedManualRunQuery(params.accountId, prefix),
                select: { id: true, observationReservationKey: true },
            });
            if (lastComplete?.observationReservationKey === key) return { reserved: false, runId: lastComplete.id };

            const updated = await tx.automationRun.updateMany({
                where: { ...admitted, observationReservationKey: MANUAL_OBSERVATION_COMPARISON_PENDING },
                data: { observationReservationKey: key },
            });
            if (updated.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
            return { reserved: true, runId: params.runId };
        }
        if (run.causeKind !== "trigger" || !run.triggerId) throw new WorkflowRunServiceError("run_access_denied");
        // An admitted Run already holds its single observation. A replay uses
        // that result and retains the original key when key derivation evolves.
        if (run.observationReservationKey !== null) return { reserved: true, runId: params.runId };
        const triggerId = run.triggerId;
        const incumbent = await tx.automationRun.findUnique({
            where: { triggerId_observationReservationKey: { triggerId, observationReservationKey: params.key } },
            select: { id: true, state: true, errorCode: true },
        });
        if (incumbent) {
            if (!isReleasedAutomationRunState(incumbent.state)) return { reserved: false, runId: incumbent.id };
            if (incumbent.state === "succeeded") {
                const latest = await tx.automationRun.findFirst({
                    ...latestObservedTriggerRunQuery({ ...run, accountId: params.accountId, triggerId }),
                    select: { id: true },
                });
                if (latest?.id === incumbent.id) return { reserved: false, runId: incumbent.id };
            }
            await tx.automationRun.updateMany({
                where: { id: incumbent.id, accountId: params.accountId, observationReservationKey: params.key },
                data: { observationReservationKey: releasedObservationReservationKey(incumbent) },
            });
        }
        try {
            const updated = await tx.automationRun.updateMany({
                where: { ...admitted, observationReservationKey: null },
                data: { observationReservationKey: params.key },
            });
            if (updated.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) {
                throw new TransactionReplayRequiredError("workflow-observation-reservation-conflict");
            }
            throw error;
        }
        return { reserved: true, runId: params.runId };
    }, { transactionClass: "workflow-reserve-observation" });
}

type WorkflowInvocationFactParams = Readonly<{
    accountId: string; runId: string; machineId: string; invocationId: string;
    invocationAttempt: bigint; expectedContentRevision: bigint; expectedLifecycle: WorkflowInvocationLifecycleV1;
    lifecycle: WorkflowInvocationLifecycleV1; contentEnvelope: string; suiteAnswerRecordingEnvelope?: string; waitEndsAt?: string; waitDateOnly?: true;
    onStop?: import('@happier-dev/protocol/workflows/workflowRunStorageV1').WorkflowRunOnStopV1 | null;
    destinationWrites?: readonly WorkflowRunDestinationWriteV1[];
    discussionRound?: WorkflowDiscussionRoundProgressV1;
    firstAdmissionParentRevision?: number;
    frontier?: Readonly<{ expectedParentRevision: number; checkpointEnvelope: string }>;
    rootProgress?: Readonly<{
        invocationId: string;
        invocationAttempt: bigint;
        expectedContentRevision: bigint;
        expectedLifecycle: WorkflowInvocationLifecycleV1;
        contentEnvelope: string;
        destinationWrites?: readonly WorkflowRunDestinationWriteV1[];
    }>;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    cancelCleanup?: true;
} & (
    | { parentAttempt: number; expectedRevision?: never; resolution?: "observed_terminal_execution" | "review_update_refusal" }
    | { expectedRevision: number; parentAttempt?: never; resolution: "observed_terminal_execution" | "root_list_progress" | "root_answer_recording" }
)> & WorkflowLifecyclePoolInput;

/** Commit the current worker fact, terminal observation, or exact root projection. */
export async function commitWorkflowInvocationFact(params: WorkflowInvocationFactParams,
    prepareLifecyclePools?: () => Promise<WorkflowLifecyclePoolSelections>): Promise<ReturnType<typeof WorkflowInvocationFactResultV1Schema.parse>> {
    const observation = params.expectedRevision !== undefined;
    const inputAdmission = !observation && params.lifecycle === "admitting";
    const onStop = params.onStop === null ? null : readWorkflowRunOnStop(params.onStop);
    if (params.onStop !== undefined && (onStop === undefined || observation || params.cancelCleanup
        || (onStop === null ? params.lifecycle !== "completed" : !inputAdmission))) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const isPreparationLifecycle = (state: WorkflowInvocationLifecycleV1) => state === "pending" || state === "admitting";
    const preparing = isPreparationLifecycle(params.expectedLifecycle) && isPreparationLifecycle(params.lifecycle);
    const enteringReview = params.expectedLifecycle === "pending" && params.lifecycle === "waiting_for_review";
    const waitEndsAt = params.waitEndsAt === undefined ? undefined : new Date(params.waitEndsAt);
    if ((waitEndsAt !== undefined && (!enteringReview || observation || !Number.isFinite(waitEndsAt.getTime())))
        || (params.waitDateOnly === true && waitEndsAt === undefined)) throw new WorkflowRunServiceError("invalid_input");
    const expectedAttention = isWorkflowInvocationInAttentionV1({ lifecycle: params.expectedLifecycle });
    const requestsAttention = isWorkflowInvocationInAttentionV1({ lifecycle: params.lifecycle, waitDateOnly: params.waitDateOnly });
    const inputDeliverable = params.expectedLifecycle !== "admitting" && params.lifecycle === "admitting";
    const terminalAnswerRecording = params.resolution === "root_answer_recording";
    const suiteAnswers = params.suiteAnswerRecordingEnvelope;
    if (suiteAnswers !== undefined && !terminalAnswerRecording) throw new WorkflowRunServiceError("invalid_input");
    const recoveredRootProgress = params.resolution === "root_list_progress";
    const reviewUpdateRefusal = params.resolution === "review_update_refusal";
    if (reviewUpdateRefusal && (observation || params.expectedLifecycle !== "completed" || params.lifecycle !== "completed"
        || params.cancelCleanup || params.discussionRound || params.destinationWrites?.length || params.onStop !== undefined)) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const rootProjection = terminalAnswerRecording || recoveredRootProgress;
    if (terminalAnswerRecording && (params.expectedLifecycle !== "completed" || params.lifecycle !== "completed"
        || params.cancelCleanup || params.discussionRound || params.destinationWrites?.length)) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    const parentCurrentness = observation ? params.expectedRevision : params.parentAttempt;
    if (typeof parentCurrentness !== "number" || !Number.isSafeInteger(parentCurrentness)
        || parentCurrentness < 0
        || params.invocationAttempt < 0n
        || params.invocationAttempt > MAX_DATABASE_BIGINT
        || params.expectedContentRevision < 0n || params.expectedContentRevision > MAX_DATABASE_BIGINT) {
        throw new WorkflowRunServiceError("invalid_input");
    }
    // Input admission can only write a claimed or running parent. For the other
    // preparation facts, the immutable parent link identifies the delivery-only path.
    const childPreparation = !inputAdmission && preparing && await db.workflowRunInvocation.findFirst({
        where: { runId: params.runId, id: params.invocationId, attempt: params.invocationAttempt, parentRecordId: { not: null } },
        select: { id: true },
    });
    const includeWatchers = expectedAttention !== requestsAttention ? true : inputAdmission || childPreparation ? false : "if_terminal";
    const lifecyclePoolSelections = prepareLifecyclePools && includeWatchers !== false
        ? await prepareLifecyclePools()
        : params.lifecyclePoolSelections;
    return await inTx(async (tx) => {
        const observedSettlement = params.lifecycle === "completed" || params.lifecycle === "failed"
            || params.lifecycle === "cancelled" || params.lifecycle === "needs_attention"
            || params.lifecycle === "waiting_for_review"
            || params.lifecycle === "outcome_uncertain" && canObserveLostWorkflowActionOperationV1(params.expectedLifecycle);
        if ((rootProjection && !observation) || (observation && (params.parentAttempt !== undefined
            || (rootProjection ? params.lifecycle !== params.expectedLifecycle
                : params.resolution !== "observed_terminal_execution" || !observedSettlement)))) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const firstAdmissionParentRevision = params.firstAdmissionParentRevision;
        if (firstAdmissionParentRevision !== undefined
            && (params.parentAttempt === undefined || params.resolution !== undefined
                || !Number.isSafeInteger(firstAdmissionParentRevision) || firstAdmissionParentRevision < 0
                || (params.lifecycle !== "admitting" && params.lifecycle !== params.expectedLifecycle))) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const frontier = params.frontier;
        if (frontier && (params.parentAttempt === undefined || (params.lifecycle !== "completed" && params.lifecycle !== "skipped")
            || params.expectedLifecycle === params.lifecycle || params.resolution !== undefined || params.discussionRound !== undefined
            || !Number.isSafeInteger(frontier.expectedParentRevision) || frontier.expectedParentRevision < 0)) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const rootProgress = params.rootProgress;
        if (rootProgress && (params.parentAttempt === undefined || params.resolution !== undefined || params.discussionRound !== undefined
            || rootProgress.invocationAttempt < 0n || rootProgress.invocationAttempt > MAX_DATABASE_BIGINT
            || rootProgress.expectedContentRevision < 0n || rootProgress.expectedContentRevision > MAX_DATABASE_BIGINT)) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const parentWhere = terminalAnswerRecording ? {
            id: params.runId, accountId: params.accountId, revision: parentCurrentness, state: "succeeded",
            claimedByMachineId: params.machineId, assignments: { some: { machineId: params.machineId } },
        } satisfies Prisma.AutomationRunWhereInput
            : observation ? workflowInvocationObservationRunWhere({ accountId: params.accountId,
            runId: params.runId, machineId: params.machineId, expectedRevision: parentCurrentness })
            : inputAdmission || reviewUpdateRefusal ? workflowInputAdmissionWhere({
                accountId: params.accountId, runId: params.runId, machineId: params.machineId,
                parentAttempt: parentCurrentness, allowCancelCleanup: inputAdmission,
            }) : {
            id: params.runId, accountId: params.accountId,
            assignments: { some: { machineId: params.machineId } }, workflowCustodyState: "pending",
            claimedByMachineId: params.machineId, attempt: params.parentAttempt,
        } satisfies Prisma.AutomationRunWhereInput;
        const invocationWhere = { id: params.invocationId, runId: params.runId, attempt: params.invocationAttempt };
        const destinationWrites = params.destinationWrites ?? [];
        const mode = await loadCurrentWorkflowAccountModeTx(
            tx, params.accountId, params.accountCurrentness, params.runId, params.discussionRound?.discussionId,
            {
                includeWatchers,
                includeFollowDestinations: "if_terminal",
                includeManagedWakes: (expectedAttention !== requestsAttention || inputDeliverable || recoveredRootProgress) ? true : "if_terminal",
            },
        );
        const run = await tx.automationRun.findFirst({ where: parentWhere, select: workflowRunMutationRowSelect });
        if (!run) throw new WorkflowRunServiceError("currentness_conflict");
        // Both this path and checkpoint edits hold the same Run publication lock.
        if (firstAdmissionParentRevision !== undefined && (run.revision !== firstAdmissionParentRevision
            || (run.state !== "claimed" && run.state !== "running"))) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        // Active interrupted Runs retain an explicit recovery choice. A terminal
        // parent instead only needs the exact stopped child fact to retire custody.
        const resolvesObservedTerminal = params.resolution === "observed_terminal_execution"
            && (observation ? observedSettlement : params.lifecycle === "completed" || params.lifecycle === "needs_attention"
                || (params.expectedLifecycle === "outcome_uncertain" && params.lifecycle === "outcome_uncertain")
                || ((params.lifecycle === "failed" || params.lifecycle === "cancelled")
                    && AUTOMATION_RUN_TERMINAL_STATES.some(state => state === run.state)));
        let current: InvocationRow | null;
        let prefetchedRootRow: InvocationRow | null | undefined;
        if (rootProgress && params.parentAttempt !== undefined && rootProgress.invocationId !== params.invocationId) {
            const batchRows = await tx.workflowRunInvocation.findMany({
                where: { runId: params.runId, id: { in: [params.invocationId, rootProgress.invocationId] } },
                select: invocationSelect,
            }) as InvocationRow[];
            current = batchRows.find((row) => row.id === params.invocationId && row.attempt === params.invocationAttempt) ?? null;
            prefetchedRootRow = batchRows.find((row) => row.id === rootProgress.invocationId && row.parentRecordId === null && row.attempt === rootProgress.invocationAttempt) ?? null;
        } else {
            current = await tx.workflowRunInvocation.findFirst({ where: invocationWhere, select: invocationSelect }) as InvocationRow | null;
        }
        const acknowledge = async (row: InvocationRow, parentRevision: number) => {
            if (params.discussionRound) await updateDiscussionRoundOutcomeInTx(tx, { ...params.discussionRound, runId: params.runId,
                settled: run.state === 'succeeded' && run.workflowCustodyState === 'settled' });
            return { ...projectInvocation(row), parentRevision };
        };
        if (!current || isWorkflowRunRevisionRecordV1(current)
            || current.contentRevision !== params.expectedContentRevision) throw new WorkflowRunServiceError("currentness_conflict");
        if (waitEndsAt !== undefined && current.parentRecordId === null) throw new WorkflowRunServiceError("invalid_input");
        if (reviewUpdateRefusal && (current.parentRecordId === null || current.waitDateOnly === true
            || isWorkflowAdmissionReviewInvocationV1(current)
            || isWorkflowActionApprovalInvocationV1(current))) throw new WorkflowRunServiceError("invalid_input");
        if (destinationWrites.length && current.parentRecordId !== null) throw new WorkflowRunServiceError("invalid_input");
        validateWorkflowDestinationWrites({ ...params, mode, writes: destinationWrites });
        if (params.discussionRound && current.parentRecordId !== null) throw new WorkflowRunServiceError('invalid_input');
        if (rootProjection && (current.parentRecordId !== null || current.sequence !== 0n
            || current.memberOrdinal !== 0n || current.attempt !== 0n)) throw new WorkflowRunServiceError("invalid_input");
        await assertCurrentWorkflowInvocationTx(tx, current);
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.contentEnvelope, mode, binding: { v: 1, purpose: "invocation_progress", accountId: params.accountId, runId: params.runId, recordId: current.id, sequence: current.sequence.toString(), parentRecordId: current.parentRecordId, memberOrdinal: current.memberOrdinal.toString(), attempt: current.attempt.toString() } });
        if (suiteAnswers !== undefined) {
            if (Buffer.byteLength(suiteAnswers, "utf8") > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) {
                throw new WorkflowRunServiceError("workflow_suite_answers_too_large");
            }
            assertWorkflowStoredEnvelopeOuterForMode({ raw: suiteAnswers, mode,
                binding: { v: 1, purpose: "invocation_film", accountId: params.accountId, runId: params.runId, recordId: current.id } });
        }
        if (frontier) assertWorkflowStoredEnvelopeOuterForMode({ raw: frontier.checkpointEnvelope, mode,
            binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: params.runId } });
        if (current.lifecycle !== params.expectedLifecycle) {
            if ((observation || params.expectedLifecycle === "outcome_uncertain")
                && resolvesObservedTerminal
                && current.lifecycle === params.lifecycle
                && destinationWrites.length === 0 && current.contentEnvelope === params.contentEnvelope) {
                return await acknowledge(current, run.revision);
            }
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        // The Suite can finish publishing its attachment even when root progress is already clear.
        if (suiteAnswers === undefined && current.lifecycle === params.lifecycle && current.contentEnvelope === params.contentEnvelope) {
            if (destinationWrites.length) throw new WorkflowRunServiceError("invalid_input");
            return await acknowledge(current, run.revision);
        }
        if (isTerminalWorkflowInvocationLifecycleV1(current.lifecycle) && !terminalAnswerRecording && !reviewUpdateRefusal
            && !(current.lifecycle === "outcome_uncertain" && resolvesObservedTerminal)) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const now = new Date();
        const lifecycle = waitEndsAt !== undefined && waitEndsAt <= now ? "skipped" : params.lifecycle;
        const waitDateOnly = params.waitDateOnly ?? current.waitDateOnly;
        const wasInAttention = isWorkflowInvocationInAttentionV1(current);
        const isInAttention = isWorkflowInvocationInAttentionV1({ lifecycle, waitDateOnly });
        const attentionTransition = wasInAttention !== isInAttention;
        const runIsCancelled = run.state === "cancelled";
        const baseDelivery = (row: WorkflowRunMutationRow, attention: boolean): OriginDeliverySignal => ({
            state: row.state,
            originSessionId: row.originSessionId,
            resultRecipientSessionId: row.resultRecipientSessionId,
            revision: row.revision,
            originDeliveryAckRevision: row.originDeliveryAckRevision,
            attention,
        });
        let deliveryBefore: OriginDeliverySignal;
        if (!attentionTransition) {
            deliveryBefore = baseDelivery(run, false);
        } else if (wasInAttention) {
            // Leaving attention: this invocation itself held attention prior to update unless cancelled.
            deliveryBefore = baseDelivery(run, !runIsCancelled);
        } else {
            deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, run);
        }
        const recordsStopAddress = onStop !== undefined && onStop !== null;
        if (onStop !== undefined) {
            if (!await isMachineOwnedByAccountInTx(tx, { actorAccountId: params.accountId, machineId: params.machineId })) {
                throw new WorkflowRunServiceError("run_access_denied");
            }
            // Lock the Run before the invocation, in the same order as Stop. Neither
            // this write nor the invocation fact authorizes work unless both commit.
            const retained = await tx.automationRun.updateMany({
                where: { ...parentWhere, revision: run.revision,
                    ...(recordsStopAddress ? { state: { in: ["claimed", "running"] } } : {}) },
                data: { workflowOnStop: onStop ?? prismaRuntime.DbNull,
                    ...(recordsStopAddress ? { revision: { increment: 1 } } : {}) },
            });
            if (retained.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        }
        const changed = await tx.workflowRunInvocation.updateMany({
            where: { id: current.id, attempt: params.invocationAttempt, lifecycle: params.expectedLifecycle, contentRevision: params.expectedContentRevision,
                ...(suiteAnswers === undefined ? {} : { filmEnvelope: null }) },
            data: { lifecycle, ...(suiteAnswers === undefined ? {} : { filmEnvelope: suiteAnswers }), ...(waitEndsAt === undefined ? {} : { waitEndsAt, waitDateOnly }), contentEnvelope: params.contentEnvelope, contentRevision: { increment: 1 }, updatedAt: now },
        });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        if (lifecycle === "waiting_for_review" && waitEndsAt !== undefined) afterTx(tx, emitAutomationScheduleWake);
        if (lifecycle === "waiting_for_review" && params.expectedLifecycle !== "waiting_for_review" && waitDateOnly !== true) {
            await tellPersonForRestrictedMachineInTx(tx, {
                accountId: params.accountId, runId: params.runId, machineId: params.machineId, updateKind: "review_required",
                review: { invocationId: current.id, attempt: current.attempt.toString() },
            });
        }
        await writeWorkflowDestinationsInTx(tx, current.id, destinationWrites);
        let frontierCommitted = false;
        if (frontier && params.parentAttempt !== undefined && current.parentRecordId
            && run.revision === frontier.expectedParentRevision && run.state === "running") {
            const checkpoint = encodeStoredText(frontier.checkpointEnvelope);
            // The row is already settled under the same parent lock. A newer
            // checkpoint, Pause or Cancel leaves only that terminal fact durable.
            const advanced = await tx.automationRun.updateMany({
                where: { ...workflowInputAdmissionWhere({ ...params, parentAttempt: params.parentAttempt }),
                    revision: frontier.expectedParentRevision,
                    AND: [{ workflowInvocations: { some: { id: current.parentRecordId, parentRecordId: null } } }],
                },
                data: { workflowCheckpointEnvelope: checkpoint.value, workflowCheckpointEnvelopeBytes: checkpoint.bytes,
                    revision: { increment: 1 } },
            });
            frontierCommitted = advanced.count === 1;
        }
        const updated: InvocationRow = {
            ...current,
            lifecycle,
            waitDateOnly,
            contentEnvelope: params.contentEnvelope,
            contentRevision: current.contentRevision + 1n,
            updatedAt: now,
        };
        const recoveredHeldStep = observation && resolvesObservedTerminal
            && current.lifecycle === "needs_attention" && lifecycle === "completed";
        const resumedRun = (recoveredRootProgress || recoveredHeldStep) && run.errorCode === "held_by_person"
            ? await resumeAfterPersonHoldInTx(tx, { ...run, id: params.runId }, now)
            : null;
        const postUpdateRun: WorkflowRunMutationRow = resumedRun
            ?? (frontierCommitted || recordsStopAddress ? { ...run, revision: run.revision + 1 } : run);
        let deliveryAfter: OriginDeliverySignal;
        if (resumedRun) {
            deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, run);
            deliveryAfter = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, resumedRun);
        } else if (!attentionTransition) {
            // Attention membership did not change; only query attention if frontierCommitted reports attentionRequired.
            deliveryAfter = frontierCommitted
                ? await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, postUpdateRun)
                : baseDelivery(postUpdateRun, false);
            if (frontierCommitted) {
                deliveryBefore = baseDelivery(run, deliveryAfter.attention);
            }
        } else if (isInAttention) {
            // Entered attention: this invocation itself holds attention after update unless cancelled.
            deliveryAfter = baseDelivery(postUpdateRun, !runIsCancelled);
        } else {
            deliveryAfter = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, postUpdateRun);
        }
        const failedStepChanged = (params.lifecycle === "failed" || current.lifecycle === "failed")
            && workflowRunCanHaveInterruptedFailure(postUpdateRun, params.accountId);
        let finalDelivery: OriginDeliverySignal | null = deliveryAfter;
        if (current.parentRecordId !== null && preparing) {
            // Preparation remains durable without refreshing every Run viewer.
            // Input delivery still owns its existing Session hint and wake.
            finalDelivery = await reconcileWorkflowRunAttentionAndHintTx(tx, params.accountId, params.runId, deliveryBefore, inputDeliverable, deliveryAfter);
        } else {
            const cursor = await markWorkflowRunChangedTx(tx, params.accountId, params.runId, deliveryBefore, inputDeliverable, {
                summaryChanged: resumedRun !== null || attentionTransition || failedStepChanged,
                attentionChanged: resumedRun !== null || wasInAttention || isInAttention || failedStepChanged,
            }, {
                prefetchedRun: postUpdateRun,
                lifecyclePoolSelections,
                prefetchedDeliveryAfter: deliveryAfter,
                skipLifecycleAdmission: resumedRun === null && !attentionTransition
                    && !AUTOMATION_RUN_TERMINAL_STATES.some(state => state === postUpdateRun.state),
                onDeliveryReconciled: (signal) => { finalDelivery = signal; },
            });
            if (resumedRun) await publishQueuedRunWakesInTx(tx, { accountId: params.accountId, run: resumedRun, cursor });
        }
        let rootProgressCommitted: ReturnType<typeof projectInvocation> | undefined;
        if (rootProgress && params.parentAttempt !== undefined && current.parentRecordId !== null) {
            const rootRow = prefetchedRootRow !== undefined
                ? prefetchedRootRow
                : await tx.workflowRunInvocation.findFirst({
                    where: { id: rootProgress.invocationId, runId: params.runId, parentRecordId: null, attempt: rootProgress.invocationAttempt },
                    select: invocationSelect,
                }) as InvocationRow | null;
            if (rootRow && !isTerminalWorkflowInvocationLifecycleV1(rootRow.lifecycle)
                && rootRow.lifecycle === rootProgress.expectedLifecycle
                && rootRow.contentRevision === rootProgress.expectedContentRevision) {
                const rootDestWrites = rootProgress.destinationWrites ?? [];
                assertWorkflowStoredEnvelopeOuterForMode({
                    raw: rootProgress.contentEnvelope,
                    mode,
                    binding: {
                        v: 1, purpose: "invocation_progress", accountId: params.accountId, runId: params.runId,
                        recordId: rootRow.id, sequence: rootRow.sequence.toString(), parentRecordId: null,
                        memberOrdinal: rootRow.memberOrdinal.toString(), attempt: rootRow.attempt.toString(),
                    },
                });
                validateWorkflowDestinationWrites({ accountId: params.accountId, runId: params.runId, mode, writes: rootDestWrites });
                const rootChanged = await tx.workflowRunInvocation.updateMany({
                    where: {
                        id: rootRow.id, attempt: rootRow.attempt,
                        lifecycle: rootProgress.expectedLifecycle, contentRevision: rootProgress.expectedContentRevision,
                    },
                    data: { contentEnvelope: rootProgress.contentEnvelope, contentRevision: { increment: 1 }, updatedAt: now },
                });
                if (rootChanged.count === 1) {
                    await writeWorkflowDestinationsInTx(tx, rootRow.id, rootDestWrites);
                    rootProgressCommitted = projectInvocation({
                        ...rootRow,
                        contentRevision: rootRow.contentRevision + 1n,
                        updatedAt: now,
                    });
                }
            }
        }
        const finalRevision = finalDelivery?.revision ?? postUpdateRun.revision;
        const signal = frontierCommitted ? finalDelivery : null;
        return {
            ...await acknowledge(updated, finalRevision),
            ...(signal ? { frontierCommitted: {
                originSessionId: signal.originSessionId, attentionRequired: signal.attention,
            } } : {}),
            ...(rootProgressCommitted ? { rootProgressCommitted } : {}),
        };
    }, {
        // Ordered publication locks fence the audience before the mode/parent
        // locks and row CAS. ReadCommitted observes cursor writes that finish
        // during acquisition instead of aborting on an unrelated publication.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-invocation-fact",
    });
}

/** The origin input-admission owner reports its authoritative withdrawal, never an inferred absence of dispatch. */
export async function recordWorkflowRunOriginInputWithdrawn(params: Readonly<{
    accountId: string; originSessionId: string; runId: string; invocationRecordId: string;
    expectedRevision: number; accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}> & WorkflowLifecyclePoolInput) {
    if (!Number.isSafeInteger(params.expectedRevision) || params.expectedRevision < 0) throw new WorkflowRunServiceError("invalid_input");
    return await inTx(async (tx) => {
        const session = await tx.session.findFirst({ where: { id: params.originSessionId, accountId: params.accountId }, select: { id: true } });
        if (!session) throw new WorkflowRunServiceError("run_not_found");
        const mode = await loadCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness, params.runId);
        const parent = await tx.automationRun.findFirst({ where: { ...workflowRunIdentityWhere(params), originSessionId: params.originSessionId }, select: workflowRunMutationRowSelect });
        if (!parent) throw new WorkflowRunServiceError("run_not_found");
        if (parent.revision !== params.expectedRevision) throw new WorkflowRunServiceError("currentness_conflict");
        const current = await tx.workflowRunInvocation.findFirst({ where: { id: params.invocationRecordId, runId: params.runId }, select: invocationSelect }) as InvocationRow | null;
        if (!current) throw new WorkflowRunServiceError("currentness_conflict");
        await assertCurrentWorkflowInvocationTx(tx, current);
        const terminal = AUTOMATION_RUN_TERMINAL_STATES.some((state) => state === parent.state);
        const paused = parent.state === "pause_requested" || parent.state === "paused";
        const cancelled = current.lifecycle === "cancel_requested" || current.lifecycle === "cancelled" || terminal;
        if (!paused && !cancelled) throw new WorkflowRunServiceError("currentness_conflict");
        const lifecycle = cancelled ? "cancelled" : "pending";
        assertWorkflowStoredEnvelopeOuterForMode({ raw: current.contentEnvelope, allowReviewUpdateAttribution: true, mode, binding: { v: 1, purpose: "invocation_progress", accountId: params.accountId, runId: params.runId, recordId: current.id, sequence: current.sequence.toString(), parentRecordId: current.parentRecordId, memberOrdinal: current.memberOrdinal.toString(), attempt: current.attempt.toString() } });
        if (current.lifecycle === lifecycle) return { index: projectInvocation(current) };
        const expectedLifecycle = ORIGIN_INPUT_CANDIDATE_LIFECYCLES.find((state) => state === current.lifecycle);
        if (!expectedLifecycle) throw new WorkflowRunServiceError("currentness_conflict");
        const deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, parent);
        const now = new Date();
        const changed = await tx.workflowRunInvocation.updateMany({ where: { id: current.id, attempt: current.attempt, lifecycle: expectedLifecycle, contentRevision: current.contentRevision }, data: { lifecycle, contentRevision: { increment: 1 }, updatedAt: now } });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        const updated: InvocationRow = {
            ...current,
            lifecycle,
            contentRevision: current.contentRevision + 1n,
            updatedAt: now,
        };
        await markWorkflowRunChangedTx(tx, params.accountId, params.runId, deliveryBefore, false, undefined, {
            prefetchedRun: parent,
            lifecyclePoolSelections: params.lifecyclePoolSelections,
        });
        return { index: projectInvocation(updated) };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-record-run-origin-input-withdrawn",
    });
}

export async function transitionWorkflowRun(params: Readonly<{ accountId: string; runId: string; machineId: string; parentAttempt: number; expectedRevision: number; state: WorkflowRunState; errorCode?: string | null; checkpointEnvelope: string; revisionRecord?: WorkflowRunRevisionRecordV1; resultEnvelope?: string | null; scopedOriginReport?: Readonly<{ content: { t: 'encrypted'; c: string }; installationId: string }>; custodyState?: WorkflowCustodyState; settleCustodyWhenClear?: true; releaseObservationReservation?: true; discussionRound?: WorkflowDiscussionRoundProgressV1; invocationTransitions?: readonly Readonly<{ id: string; expectedLifecycle: WorkflowInvocationLifecycleV1; lifecycle: WorkflowInvocationLifecycleV1; expectedContentRevision: bigint }>[]; accountCurrentness: AutomationAccountCurrentnessWitnessV1 }> & WorkflowLifecyclePoolInput) {
    return await inTx(async (tx) => {
        if (!Number.isSafeInteger(params.parentAttempt) || params.parentAttempt < 0) throw new WorkflowRunServiceError("invalid_input");
        const transitionsToTerminal = AUTOMATION_RUN_TERMINAL_STATES.some(
            (candidate) => candidate === params.state,
        );
        if ((params.settleCustodyWhenClear && (params.custodyState !== undefined || !transitionsToTerminal))
            || (params.releaseObservationReservation && !transitionsToTerminal)) {
            throw new WorkflowRunServiceError("invalid_input");
        }
        const requestedTransitions = params.invocationTransitions ?? [];
        for (const transition of requestedTransitions) {
            if (transition.expectedContentRevision < 0n || transition.expectedContentRevision > MAX_DATABASE_BIGINT) {
                throw new WorkflowRunServiceError("invalid_input");
            }
        }
        const parksForReview = params.state === "waiting_for_review";
        if (parksForReview && params.custodyState !== undefined && params.custodyState !== "pending") {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const { workflowInvocations: _omitTransitionInvocations, ...transitionRowSelectWithoutInvocations } = workflowRunTransitionRowSelect;
        const previousRow = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: params.parentAttempt,
                assignments: { some: { machineId: params.machineId } },
                revision: params.expectedRevision,
                workflowCustodyState: { not: null },
            },
            select: requestedTransitions.length > 0 ? transitionRowSelectWithoutInvocations : workflowRunTransitionRowSelect,
        });
        if (!previousRow) throw new WorkflowRunServiceError("currentness_conflict");
        const previous = (requestedTransitions.length > 0
            ? { ...previousRow, workflowInvocations: [{ id: requestedTransitions[0]!.id }] }
            : previousRow) as WorkflowRunTransitionRow;
        // A deployment writer takes its Environment lock before the Account and Run locks.
        const onStop = transitionsToTerminal ? readWorkflowRunOnStop(previous.workflowOnStop) : undefined;
        const stopped = onStop && await executeWorkflowRunOnStopInTx(tx, params.accountId, onStop);
        const mode = await loadCurrentWorkflowAccountModeTx(tx, params.accountId, params.accountCurrentness, params.runId, params.discussionRound?.discussionId);
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: params.runId } });
        if (params.resultEnvelope) assertWorkflowStoredEnvelopeOuterForMode({ raw: params.resultEnvelope, mode, binding: { v: 1, purpose: "final_result", accountId: params.accountId, runId: params.runId } });
        const revisionRecord = params.revisionRecord;
        if (revisionRecord) {
            if (params.state !== "running" || params.resultEnvelope !== undefined || params.custodyState !== undefined
                || params.settleCustodyWhenClear || params.discussionRound || requestedTransitions.length) {
                throw new WorkflowRunServiceError("invalid_input");
            }
            assertWorkflowStoredEnvelopeOuterForMode({ raw: revisionRecord.contentEnvelope, mode,
                binding: { v: 1, purpose: "run_revision", accountId: params.accountId, runId: params.runId,
                    recordId: revisionRecord.id, revision: revisionRecord.revision } });
        }
        if (revisionRecord && previous.state !== "claimed" && previous.state !== "running") {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        if (previous.workflowHasCleanup === true && params.state !== "running" && params.state !== "cancelled"
            && await tx.workflowRunInvocation.findFirst({
                where: { runId: params.runId, parentRecordId: null, lifecycle: "cancel_requested" }, select: { id: true },
            })) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        let deliveryBefore: OriginDeliverySignal;
        if (parksForReview) {
            if (previous.workflowCustodyState !== "pending" || (previous.state !== "claimed" && previous.state !== "running")) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
            const attention = await assertWorkflowReviewParkableTx(tx, params.runId);
            deliveryBefore = attention ? {
                state: previous.state,
                originSessionId: previous.originSessionId,
                resultRecipientSessionId: previous.resultRecipientSessionId,
                revision: previous.revision,
                originDeliveryAckRevision: previous.originDeliveryAckRevision,
                attention: true,
                invocationAttention: true,
            } : await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, previous);
        } else if (previous.originSessionId === null) {
            // transitionWorkflowRun always increments revision, and reconciliation has no origin Session to notify.
            deliveryBefore = {
                state: previous.state,
                originSessionId: null,
                resultRecipientSessionId: previous.resultRecipientSessionId,
                revision: previous.revision,
                originDeliveryAckRevision: previous.originDeliveryAckRevision,
                attention: false,
            };
        } else {
            deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, previous);
        }
        const reconciledTerminalInvocationIds: string[] = [];
        let allInvocationTransitionsTerminalIdempotent = true;
        let heldDelta = 0;
        if (requestedTransitions.length > 0) {
            const transitionIds = [...new Set(requestedTransitions.map((transition) => transition.id))];
            const currentRows: Array<{
                id: string;
                parentRecordId: string | null;
                memberOrdinal: bigint;
                attempt: bigint;
                contentRevision: bigint;
                lifecycle: WorkflowInvocationLifecycleV1;
            }> = [];
            for (const idChunk of portableQueryChunks({ values: transitionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                currentRows.push(...await tx.workflowRunInvocation.findMany({
                    where: { id: { in: [...idChunk] }, runId: params.runId },
                    select: { id: true, parentRecordId: true, memberOrdinal: true, attempt: true, contentRevision: true, lifecycle: true },
                }));
            }
            const currentById = new Map(currentRows.map((row) => [row.id, row]));
            const verifiedRows: InvocationSlotKey[] = [];
            for (const transition of requestedTransitions) {
                const current = currentById.get(transition.id);
                if (!current || current.lifecycle !== transition.expectedLifecycle || current.contentRevision !== transition.expectedContentRevision) {
                    throw new WorkflowRunServiceError("currentness_conflict");
                }
                const terminal = isTerminalWorkflowInvocationLifecycleV1(current.lifecycle);
                if (terminal && transition.lifecycle !== current.lifecycle) {
                    throw new WorkflowRunServiceError("currentness_conflict");
                }
                if (!terminal || transition.lifecycle !== current.lifecycle) {
                    allInvocationTransitionsTerminalIdempotent = false;
                }
                if (current.lifecycle !== transition.lifecycle) {
                    if (current.lifecycle === "waiting_for_review") heldDelta -= 1;
                    if (transition.lifecycle === "waiting_for_review") heldDelta += 1;
                }
                verifiedRows.push(current);
                if (terminal || isTerminalWorkflowInvocationLifecycleV1(transition.lifecycle)) {
                    reconciledTerminalInvocationIds.push(transition.id);
                }
            }
            await assertCurrentWorkflowInvocationsBatchTx(tx, params.runId, verifiedRows);
        }
        // A terminal worker may ask this owner to settle custody when nothing
        // remains unsettled. Live accepted inputs or review holds keep custody
        // pending for the terminal recovery owner, in this same transaction.
        const custodyState: WorkflowCustodyState | undefined = params.settleCustodyWhenClear
            ? (await findUnsettledWorkflowInvocationInTx(tx, params.runId, reconciledTerminalInvocationIds) ? undefined : "settled")
            : params.custodyState;
        if (params.custodyState === "settled") {
            if (!transitionsToTerminal) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
            const unsettled = await findUnsettledWorkflowInvocationInTx(tx, params.runId, reconciledTerminalInvocationIds);
            if (unsettled) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
        }
        const now = new Date();
        const sameTerminalCustodySettlement = transitionsToTerminal
            && previous.state === params.state
            && AUTOMATION_RUN_TERMINAL_STATES.some((candidate) => candidate === previous.state)
            && previous.workflowCustodyState === "pending"
            && custodyState === "settled"
            && decodeStoredText(previous.workflowCheckpointEnvelope, previous.workflowCheckpointEnvelopeBytes) === params.checkpointEnvelope
            && (params.resultEnvelope === undefined || decodeStoredText(previous.resultEnvelope, previous.resultEnvelopeBytes) === params.resultEnvelope)
            && allInvocationTransitionsTerminalIdempotent;
        if (AUTOMATION_RUN_TERMINAL_STATES.some((candidate) => candidate === previous.state)
            && !sameTerminalCustodySettlement) {
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const terminalAutomationState = transitionsToTerminal
            && previous.originKind === "automation"
            && !sameTerminalCustodySettlement;
        // The Run revision identifies the ending. List readers use the timestamp for custody-only updates.
        const updatedAt = sameTerminalCustodySettlement
            ? new Date(Math.max(now.getTime(), previous.updatedAt.getTime() + 1))
            : now;
        const storedCheckpoint = encodeStoredText(params.checkpointEnvelope);
        const storedResult = params.resultEnvelope === undefined ? undefined : encodeStoredText(params.resultEnvelope);
        const errorCode = previous.errorCode === WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1
            ? previous.errorCode
            : params.state === "cancelled" && previous.workflowHasCleanup === true
                ? previous.errorCode ?? params.errorCode
            : params.state === "failed" || params.state === "interrupted" || params.state === "skipped"
                ? params.errorCode
                : previous.state === "interrupted" ? null : undefined;
        const finished = !transitionsToTerminal ? {} : { finishedAt: now,
            // Only this Account answers its Run's questions, so the person who declined has seen this ending.
            ...(params.state === "failed" && isActionApprovalDeclinedErrorCode(errorCode) ? { attentionSeenFailureAt: now } : {}) };
        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: params.parentAttempt,
                assignments: { some: { machineId: params.machineId } },
                revision: params.expectedRevision,
                ...(sameTerminalCustodySettlement
                    ? { state: params.state, workflowCustodyState: "pending" as const }
                    : { state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] }, workflowCustodyState: { not: null } }),
            },
            data: sameTerminalCustodySettlement
                ? { workflowCustodyState: "settled", updatedAt }
                : {
                    state: params.state,
                    ...(errorCode !== undefined ? { errorCode } : {}),
                    ...(params.releaseObservationReservation ? {
                        // Retain the manual admission choice without retaining its reading.
                        observationReservationKey: isManualObservationComparison(previous.observationReservationKey)
                            ? MANUAL_OBSERVATION_COMPARISON_PENDING : null,
                    } : {}),
                    workflowCheckpointEnvelope: storedCheckpoint.value,
                    workflowCheckpointEnvelopeBytes: storedCheckpoint.bytes,
                    ...(storedResult !== undefined ? { resultEnvelope: storedResult.value, resultEnvelopeBytes: storedResult.bytes } : {}),
                    ...(custodyState ? { workflowCustodyState: custodyState } : {}),
                    revision: { increment: 1 },
                    updatedAt: now,
                    ...(parksForReview ? { workflowCustodyState: "pending", claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null } : {}),
                    ...finished,
                },
        });
        if (updated.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        if (params.scopedOriginReport && mode === 'e2ee' && transitionsToTerminal && !sameTerminalCustodySettlement
            && previous.originSessionId && previous.resultRecipientSessionId === null && previous.originDeliveryAckRevision !== null) {
            await keepScopedWorkflowOriginReportInTx(tx, {
                accountId: params.accountId, machineId: params.machineId, installationId: params.scopedOriginReport.installationId,
                sessionId: previous.originSessionId, runId: params.runId, revision: previous.revision + 1,
                content: params.scopedOriginReport.content,
            });
        }
        if (revisionRecord) {
            const previousEdit = await tx.workflowRunInvocation.findFirst({
                where: { ...workflowRunRevisionSlot, runId: params.runId },
                orderBy: { attempt: "desc" }, select: { attempt: true },
            });
            if (BigInt(revisionRecord.revision) !== (previousEdit?.attempt ?? 0n) + 1n) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
            const last = await tx.workflowRunInvocation.aggregate({
                where: { runId: params.runId, sequence: { lt: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence) } },
                _max: { sequence: true },
            });
            if (last._max.sequence === null) throw new WorkflowRunServiceError("currentness_conflict");
            await tx.workflowRunInvocation.create({ data: {
                id: revisionRecord.id, runId: params.runId, ...workflowRunRevisionSlot,
                sequence: last._max.sequence + 1n, attempt: BigInt(revisionRecord.revision),
                lifecycle: "completed", contentEnvelope: revisionRecord.contentEnvelope,
            } });
        }
        if (!terminalAutomationState && (sameTerminalCustodySettlement || custodyState === "settled")) {
            await discardSettledWorkflowRunStartMaterialInTx(tx, [params.runId]);
        }
        if (!sameTerminalCustodySettlement) {
            const changingTransitions = requestedTransitions.filter((transition) => transition.lifecycle !== transition.expectedLifecycle);
            if (new Set(changingTransitions.map((transition) => transition.id)).size !== changingTransitions.length) {
                throw new WorkflowRunServiceError("currentness_conflict");
            }
            const transitionsByTarget = new Map<WorkflowInvocationLifecycleV1, typeof changingTransitions>();
            for (const transition of changingTransitions) {
                const group = transitionsByTarget.get(transition.lifecycle);
                if (group) group.push(transition);
                else transitionsByTarget.set(transition.lifecycle, [transition]);
            }
            for (const [targetLifecycle, group] of transitionsByTarget) {
                for (const chunk of portableQueryChunks({ values: group, bindingsPerValue: 3, fixedBindings: 4 })) {
                    const changed = await tx.workflowRunInvocation.updateMany({
                        where: {
                            runId: params.runId,
                            OR: chunk.map((transition) => ({
                                id: transition.id,
                                lifecycle: transition.expectedLifecycle,
                                contentRevision: transition.expectedContentRevision,
                            })),
                        },
                        data: { lifecycle: targetLifecycle, contentRevision: { increment: 1 }, updatedAt: now },
                    });
                    if (changed.count !== chunk.length) throw new WorkflowRunServiceError("currentness_conflict");
                }
            }
        }
        if (params.state !== previous.state) {
            // The schedule goes on with its next time.
            if (params.state === "interrupted" && previous.causeTriggerKind === "schedule") afterTx(tx, emitAutomationScheduleWake);
            const updateKind = REPORTED_WORKFLOW_RUN_STATES[params.state];
            // The person who declined knows how the Run ended.
            if (updateKind && !(params.state === "failed" && isActionApprovalDeclinedErrorCode(errorCode))) {
                await tellPersonForRestrictedMachineInTx(tx, { accountId: params.accountId, runId: params.runId, machineId: params.machineId, updateKind });
            }
        }
        if (terminalAutomationState) {
            await applyAutomationRunTerminalEffectsTx({
                tx,
                accountId: params.accountId,
                runId: params.runId,
                previousState: previous.state,
                state: params.state as "succeeded" | "failed" | "cancelled" | "outcome_uncertain" | "skipped",
                now,
                prepareWorkflowReplyHandoff: params.state === "succeeded",
                eventPayload: { machineId: params.machineId },
            });
        } else if (transitionsToTerminal && !sameTerminalCustodySettlement && params.state !== "skipped") {
            afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: "run.finished", accountId: params.accountId, runId: params.runId,
                outcome: params.state as "succeeded" | "failed" | "cancelled" | "outcome_uncertain", occurredAt: now.getTime() }));
        }
        const row: WorkflowRunProjectionRow = terminalAutomationState
            ? await tx.automationRun.findUniqueOrThrow({ where: { id: params.runId }, select: workflowRunProjectionSelect }) as WorkflowRunProjectionRow
            : {
                ...previous,
                state: sameTerminalCustodySettlement ? previous.state : params.state,
                errorCode: sameTerminalCustodySettlement
                    ? previous.errorCode
                    : errorCode !== undefined ? errorCode : previous.errorCode,
                ...(sameTerminalCustodySettlement
                    ? { workflowCustodyState: "settled" as const }
                    : {
                        workflowCustodyState: parksForReview ? "pending" as const : custodyState ?? previous.workflowCustodyState,
                        ...(parksForReview ? { claimedByMachineId: null } : {}),
                        ...finished,
                    }),
                revision: sameTerminalCustodySettlement ? previous.revision : previous.revision + 1,
                updatedAt,
                _count: {
                    ...previous._count,
                    workflowInvocations: Math.max(0, previous._count.workflowInvocations + (sameTerminalCustodySettlement ? 0 : heldDelta)),
                },
            };
        if (params.discussionRound) await updateDiscussionRoundOutcomeInTx(tx, { ...params.discussionRound, runId: params.runId,
            settled: row.state === 'succeeded' && row.workflowCustodyState === 'settled' });
        let reconciledDelivery = null as OriginDeliverySignal | null;
        // WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1 is a strict superset of WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1:
        // when custody is settled, findUnsettledWorkflowInvocationInTx already proved zero attention invocations remain.
        const prefetchedDeliveryAfter: OriginDeliverySignal | undefined = custodyState === "settled"
            ? {
                state: row.state,
                originSessionId: row.originSessionId,
                resultRecipientSessionId: row.resultRecipientSessionId,
                revision: row.revision,
                originDeliveryAckRevision: row.originDeliveryAckRevision,
                attention: row.state !== "cancelled" && workflowRunFailureUnseen(row, params.accountId),
                invocationAttention: false,
            }
            : undefined;
        const cursor = await markWorkflowRunChangedTx(tx, params.accountId, params.runId, deliveryBefore, false, undefined, {
            prefetchedRun: row,
            lifecyclePoolSelections: params.lifecyclePoolSelections,
            ...(prefetchedDeliveryAfter !== undefined ? { prefetchedDeliveryAfter } : {}),
            onDeliveryReconciled: (signal) => { reconciledDelivery = signal; },
        });
        if (!terminalAutomationState && row.automationId !== null
            && occupiesAutomationRuleSlot(previous.state, previous.workflowCustodyState)
            && !occupiesAutomationRuleSlot(row.state, row.workflowCustodyState)) {
            await publishQueuedAutomationRuleMachineWakesInTx(tx, { accountId: params.accountId, automationId: row.automationId, cursor });
        }
        const invocationAttention = reconciledDelivery?.invocationAttention === undefined
            ? undefined
            : reconciledDelivery.invocationAttention ? new Set([params.runId]) : new Set<string>();
        if (stopped && stopped.status !== "unconfirmed") {
            const settled = await clearWorkflowRunOnStopInTx(tx, { runId: params.runId, accountId: params.accountId, onStop });
            if (settled) return settled;
        }
        return await projectRunInTx(tx, row, params.accountId, invocationAttention);
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-transition-run",
    });
}

type WorkflowBoundaryTransition = Readonly<{
    eligibleStates: readonly WorkflowRunState[];
    state: WorkflowRunState;
    clearClaim?: boolean;
    recordResume?: boolean;
    beforeRoot?: boolean;
}>;

const WORKFLOW_BOUNDARY_RESUME_TRANSITION: WorkflowBoundaryTransition = {
    eligibleStates: ["paused", "interrupted"], state: "queued", clearClaim: true, recordResume: true,
};

async function applyWorkflowBoundaryTransitionInTx(tx: Tx, current: WorkflowRunFullRow,
    transition: WorkflowBoundaryTransition, now: Date): Promise<WorkflowRunFullRow | null> {
    const changed = await tx.automationRun.updateMany({ where: {
        id: current.id,
        accountId: current.accountId,
        revision: current.revision,
        workflowCustodyState: { not: null },
        state: { in: [...transition.eligibleStates] },
        workflowInvocations: { none: { parentRecordId: null, lifecycle: "cancel_requested" } },
    }, data: {
        state: transition.state,
        ...(current.state === "interrupted" ? { errorCode: null } : {}),
        revision: { increment: 1 },
        updatedAt: now,
        workflowResumeRequestedRevision: transition.recordResume ? current.revision + 1 : null,
        ...(transition.clearClaim ? { claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null } : {}),
    } });
    if (changed.count !== 1) return null;
    return {
        ...current,
        state: transition.state,
        ...(current.state === "interrupted" ? { errorCode: null } : {}),
        ...(transition.state === "queued" ? { errorCode: current.managedCreationId === null ? null : await setRunWaitForPresetComputerInTx(tx, current) } : {}),
        revision: current.revision + 1,
        updatedAt: now,
        ...(transition.clearClaim ? { claimedByMachineId: null } : {}),
    };
}

async function resumeAfterPersonHoldInTx(tx: Tx, run: WorkflowRunMutationRow & { id: string }, now: Date) {
    // Recovery has settled an invocation. Use the same frontier eligibility and
    // claim transition as the person's Continue, including its Stop fence.
    const eligible = await readWorkflowRunFrontierContinuationsInTx(tx, [run]);
    if (!eligible.has(run.id)) return null;
    const current = await tx.automationRun.findFirst({
        where: { id: run.id, accountId: run.accountId, revision: run.revision }, select: workflowRunSelect,
    }) as WorkflowRunFullRow | null;
    return current ? await applyWorkflowBoundaryTransitionInTx(tx, current, WORKFLOW_BOUNDARY_RESUME_TRANSITION, now) : null;
}

async function controlWorkflowRun(params: Readonly<{
    accountId: string; runId: string; expectedRevision: number;
    authentication?: SessionAccessAuthentication;
    transitions: readonly WorkflowBoundaryTransition[];
}> & WorkflowLifecyclePoolInput) {
    return await inTx(async (tx) => {
        if (!Number.isSafeInteger(params.expectedRevision) || params.expectedRevision < 0) throw new WorkflowRunServiceError("invalid_input");
        const access = await resolveEditableWorkflowRunAccessTx(tx, { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication });
        const ownerAccountId = access.ownerAccountId;
        await loadAccountModeTx(tx, ownerAccountId, params.runId);
        const current = await tx.automationRun.findFirst({ where: { id: params.runId, accountId: ownerAccountId }, select: workflowRunSelect }) as WorkflowRunFullRow | null;
        if (!current) throw new WorkflowRunServiceError("run_not_found");
        if (current.revision !== params.expectedRevision) throw new WorkflowRunServiceError("currentness_conflict");
        const controls = deriveWorkflowRunAvailability({ state: current.state, workflowCustodyState: current.workflowCustodyState,
            hasExecution: current.workflowInvocations.length > 0 });
        const continuation = params.transitions.some(transition => transition.recordResume)
            ? await readWorkflowRunFrontierContinuationsInTx(tx, [current]) : new Set<string>();
        const transitions = params.transitions.filter(transition => transition.eligibleStates.some(state => state === current.state)
            && (transition.state !== "paused" || controls.pause)
            && (!transition.beforeRoot || current.workflowCheckpointEnvelope === null)
            && (!transition.recordResume || current.state !== "interrupted" || continuation.has(current.id)));
        if (transitions.length === 0) throw new WorkflowRunServiceError("ineligible_state");
        const deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, ownerAccountId, params.runId, current);
        const now = new Date();
        let row: WorkflowRunFullRow | null = null;
        for (const transition of transitions) {
            row = await applyWorkflowBoundaryTransitionInTx(tx, current, transition, now);
            if (row) break;
        }
        if (!row) throw new WorkflowRunServiceError("currentness_conflict");
        let reconciledDelivery = null as OriginDeliverySignal | null;
        const cursor = await markWorkflowRunChangedTx(tx, ownerAccountId, params.runId, deliveryBefore, false, undefined, {
            prefetchedRun: row,
            lifecyclePoolSelections: params.lifecyclePoolSelections,
            onDeliveryReconciled: (signal) => { reconciledDelivery = signal; },
        });
        if (row.state === "queued") {
            await publishQueuedRunWakesInTx(tx, { accountId: ownerAccountId, run: row, cursor });
        }
        const invocationAttention = reconciledDelivery?.invocationAttention === undefined
            ? undefined
            : reconciledDelivery.invocationAttention ? new Set([params.runId]) : new Set<string>();
        return await projectRunInTx(tx, row as WorkflowRunProjectionRow, params.accountId, invocationAttention);
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-control-run",
    });
}

export async function pauseWorkflowRun(params: Readonly<{ accountId: string; runId: string; expectedRevision: number; authentication?: SessionAccessAuthentication }> & WorkflowLifecyclePoolInput) {
    const run = await controlWorkflowRun({ ...params, transitions: [
        { eligibleStates: ["queued", "waiting_for_review"], state: "paused", clearClaim: true },
        // Its computer has taken it, but nothing of it has begun that could be finished first.
        { eligibleStates: ["claimed"], state: "paused", clearClaim: true, beforeRoot: true },
        { eligibleStates: ["claimed", "running"], state: "pause_requested" },
    ] });
    return { run, intent: "pause_requested" as const };
}

export async function resumeWorkflowRunBoundary(params: Readonly<{ accountId: string; runId: string; expectedRevision: number; authentication?: SessionAccessAuthentication }> & WorkflowLifecyclePoolInput) {
    const run = await controlWorkflowRun({ ...params, transitions: [WORKFLOW_BOUNDARY_RESUME_TRANSITION] });
    return { run, intent: "resumed" as const };
}

/**
 * Home took these steps' tasks back before anybody had them. When every other open record only holds such steps, nothing
 * of the stopped Run runs anywhere, so it doesn't have to wait for its computer.
 */
async function settleNeverStartedInvocationsInTx(tx: Tx, runId: string, neverStarted: readonly string[]): Promise<boolean> {
    const open = await tx.workflowRunInvocation.findMany({ where: { runId, lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] } },
        select: { id: true, parentRecordId: true, lifecycle: true } });
    const settled = new Set([...neverStarted, ...open.map(record => record.parentRecordId)]);
    if (!open.every(record => record.lifecycle === "cancel_requested" && settled.has(record.id))) return false;
    await tx.workflowRunInvocation.updateMany({ where: { runId, lifecycle: "cancel_requested" },
        data: { lifecycle: "cancelled", contentRevision: { increment: 1 } } });
    return true;
}

export async function cancelWorkflowRunTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        runId: string;
        expectedRevision: number;
        /** Callers already holding the Run locks record placement/automation cancellation only. */
        accountEncryptionMode?: "plain" | "e2ee";
        stopAuthentication?: DeploymentAuthentication;
        cause?: "permanent_target_loss" | typeof WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1;
        /** Why its Machine is lost for good, when more is known than that. */
        machineEndCode?: WorkflowRunMachineEndCodeV1;
        machineId?: string;
        lifecyclePoolSelections?: WorkflowLifecyclePoolSelections;
        allowStopAgain?: boolean;
        /** Ignore a delayed offline publication after this Machine reconnected. */
        whenOffline?: true;
    }>,
) {
    const current = await tx.automationRun.findFirst({
        where: {
            id: params.runId,
            accountId: params.accountId,
            ...(params.machineId ? params.whenOffline
                ? { assignments: { some: { machineId: params.machineId } } }
                : workflowRunPlacementWhere(params.machineId) : {}),
            // Stop targets the same Run across claim/progress writes. Unlike
            // replacement/recovery, it does not depend on the viewed content.
            revision: { gte: params.expectedRevision },
            OR: [
                { state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
                ...(!params.cause && !params.machineId ? [
                    { state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] }, workflowOnStop: { not: prismaRuntime.DbNull } },
                    {
                        state: 'failed' as const, claimedByMachineId: null, managedCreationId: { not: null },
                        assignments: { none: {} },
                    },
                ] : []),
            ],
        },
        select: {
            ...workflowRunProjectionSelect,
            ...automationRunCancellationSelect,
            scheduledAt: true,
            startedAt: true,
            cloudJobKind: true,
            leaseExpiresAt: true,
            workflowInvocations: { where: { parentRecordId: null, memberOrdinal: 0n }, take: 1, select: { id: true, lifecycle: true } },
        },
    });
    if (!current) throw new WorkflowRunServiceError("currentness_conflict");
    // This Stop reads the Run before it holds the Run's locks, so the Run can move on in between. Stop it where it is
    // now: the replay checks access and the Run's state again. Callers that already hold the locks keep their refusal.
    const progressedError = () => params.accountEncryptionMode === undefined
        ? new TransactionReplayRequiredError("workflow-stop-progress")
        : new WorkflowRunServiceError("currentness_conflict");
    const onStop = readWorkflowRunOnStop(current.workflowOnStop);
    // Acquire the Environment through the serving writer before this cancellation takes Account and Run locks.
    const withdraw = async () => {
        const result = params.accountEncryptionMode === undefined && onStop
            ? await executeWorkflowRunOnStopInTx(tx, params.accountId, onStop, params.stopAuthentication) : undefined;
        const mode = params.accountEncryptionMode ?? await loadAccountModeTx(tx, params.accountId, params.runId);
        return { result, mode };
    };
    const finish = async <T extends Readonly<{ row: WorkflowRunProjectionRow; intent: "cancelled" | "cancel_requested" }>>(
        stopped: T, result: Awaited<ReturnType<typeof executeWorkflowRunOnStopInTx>> | undefined,
    ) => {
        const settledRun = result && (result.status === "confirmed" || (result.status === "refused" && stopped.intent === "cancelled"))
            ? await clearWorkflowRunOnStopInTx(tx, { ...params, onStop }) : null;
        return { ...stopped, onStop: result, settledRun };
    };
    if (AUTOMATION_RUN_TERMINAL_STATES.some(state => state === current.state) && onStop) {
        const { result } = await withdraw();
        return await finish({ row: current, intent: "cancelled" as const }, result);
    }
    if (current.state === 'cancelled') throw new WorkflowRunServiceError("currentness_conflict");
    if (current.state === 'failed') {
        if (params.accountEncryptionMode === undefined) await loadAccountModeTx(tx, params.accountId, params.runId);
        const ended = await applyManagedCreationScopeEndInTx(tx, {
            managedId: current.managedCreationId, accountId: params.accountId, endedAt: Date.now(),
            source: { kind: 'run', source: { kind: 'workflow_run', runId: current.id } }, cancelled: true, onlyWorkflowBirth: true,
        });
        if (!ended) throw new WorkflowRunServiceError("currentness_conflict");
        return await finish({ row: current, intent: "cancelled" as const }, undefined);
    }
    if (current.cloudJobKind === 'workflow_template') {
        const { result } = await withdraw();
        const cancelled = await cancelCloudAutomationRunInTx(tx, {
            runId: params.runId, accountId: params.accountId, now: new Date(),
        });
        if (!cancelled) throw new WorkflowRunServiceError("currentness_conflict");
        const row = await tx.automationRun.findUniqueOrThrow({
            where: { id: params.runId }, select: workflowRunProjectionSelect,
        });
        return await finish({ row, intent: "cancelled" as const }, result);
    }
    if (current.cloudJobKind !== null) throw new WorkflowRunServiceError("target_unavailable");
    if (current.workflowCustodyState === null) {
        if (!isAutomationCauseRow(current)) throw new WorkflowRunServiceError("currentness_conflict");
        const { result, mode } = await withdraw();
        const cancelled = await cancelAutomationRunRowTx({
            tx, accountId: params.accountId, previousRun: current,
            accountEncryptionMode: mode,
            presentUserCancellation: params.cause !== "permanent_target_loss",
            stoppedByMachineOwner: params.cause === WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1,
            progressedError,
        });
        if (!cancelled) throw new WorkflowRunServiceError("currentness_conflict");
        if (cancelled.state === 'cancelled') await applyManagedCreationScopeEndInTx(tx, {
            managedId: current.managedCreationId, accountId: params.accountId, endedAt: Date.now(),
            source: { kind: 'run', source: { kind: 'workflow_run', runId: current.id } }, cancelled: true, onlyWorkflowBirth: true,
        });
        return await finish({ row: { ...current, ...cancelled }, intent: "cancelled" as const }, result);
    }
    const deliveryBefore = await resolveOriginDeliverySignalFromRowTx(tx, params.accountId, params.runId, current);
    const beforeRootAdmission = current.workflowInvocations.length === 0
        && (
            current.state === "queued"
            || current.state === "claimed"
            || current.state === "pause_requested"
        );
    const immediate = beforeRootAdmission || current.state === "paused" || current.state === "waiting_for_review";
    const permanentTargetLoss = params.cause === "permanent_target_loss";
    const now = new Date();
    const root = current.workflowInvocations[0];
    const machineId = current.assignments[0]?.machineId;
    const mayHaveCleanup = current.workflowHasCleanup === true && root !== undefined && !permanentTargetLoss;
    const expiredClaim = !immediate && !permanentTargetLoss && isWorkerLeaseExpired(current.leaseExpiresAt, now);
    const needsAnotherClaim = immediate || expiredClaim || current.state === "interrupted";
    // The Home deletes the computer it had made for only this Run, whether that computer hears of the Stop or not.
    const hasOwnComputer = !permanentTargetLoss && await hasOwnBrokerComputerInTx(tx, current);
    const onPresetComputer = root !== undefined && !permanentTargetLoss && current.managedCreationId !== null
        && machineId !== undefined && await tx.managedMachine.count({
            where: { id: current.managedCreationId, enrolledMachineId: machineId },
        }) > 0;
    const machine = (mayHaveCleanup || onPresetComputer) && machineId ? await tx.machine.findUnique({ where: { id: machineId },
        select: { active: true, lastActiveAt: true, installationId: true, revokedAt: true, replacedByMachineId: true } }) : null;
    const machineOnline = machine !== null && classifyMachineAvailabilityState(machine) === "available"
        && isMachineReachableV1({ machine: serializeMachinePresence(machine), nowMs: now.getTime() });
    const cleanupOnline = mayHaveCleanup && machineOnline;
    const cleanupOffline = mayHaveCleanup && !machineOnline;
    // Nobody there can hear the Stop. On a computer a Preset made, a Run that waited for that would hold the Preset's place
    // as long as that computer stays away.
    const machineOffline = cleanupOffline || onPresetComputer && machine !== null && !machineOnline;
    if (params.whenOffline && (machineId !== params.machineId || !machineOffline || root?.lifecycle !== "cancel_requested")) {
        return await finish({ row: current, intent: "cancel_requested" as const }, undefined);
    }
    const { result } = await withdraw();
    if (cleanupOnline && root.lifecycle === "cancel_requested") {
        if (onStop) {
            const locked = await tx.automationRun.findUniqueOrThrow({ where: { id: params.runId },
                select: { revision: true, workflowOnStop: true } });
            if (locked.revision !== current.revision || !isDeepStrictEqual(readWorkflowRunOnStop(locked.workflowOnStop), onStop)) {
                throw new TransactionReplayRequiredError("workflow-on-stop-address-changed");
            }
        }
        // A retry can carry the revision from before Stop. It still gets the
        // current receipt, while a press using that receipt can stop live cleanup.
        if (params.allowStopAgain && params.expectedRevision === current.revision) {
            const { seq } = await tx.account.findUniqueOrThrow({ where: { id: params.accountId }, select: { seq: true } });
            await publishWorkflowRunMachineWakeInTx(tx, {
                accountId: params.accountId, run: current, cursor: { resolveCursor: () => seq },
                workflowControl: "cancel_requested", stopAgain: true,
            });
        }
        return await finish({ row: current, intent: "cancel_requested" as const }, result);
    }
    const requeueCleanup = cleanupOnline && needsAnotherClaim;
    // Offline Stop ends authored work immediately. Preserve any active physical
    // input custody for the same recovery path as ordinary expired Stop.
    const settlesCustody = !cleanupOnline && (immediate || permanentTargetLoss);
    const settlesNow = settlesCustody || machineOffline || (!cleanupOnline && (expiredClaim || hasOwnComputer));
    const failedBeforeMachineLoss = permanentTargetLoss && current.state === "interrupted" && current.errorCode === "command_failed";
    const endedInvocationLifecycle = permanentTargetLoss && !immediate ? "outcome_uncertain" as const : "cancelled" as const;
    const terminalState = failedBeforeMachineLoss ? "failed" as const : endedInvocationLifecycle;
    const changed = await tx.automationRun.updateMany({
        where: {
            id: params.runId,
            accountId: params.accountId,
            revision: current.revision,
            state: {
                equals: current.state,
                notIn: [...AUTOMATION_RUN_TERMINAL_STATES],
            },
            // Heartbeats renew without changing revision. Do not close a
            // concurrently renewed incumbent on an expired read.
            ...(expiredClaim ? { leaseExpiresAt: workerLeaseExpiredWhere(now) } : {}),
        },
        data: {
            state: settlesNow ? terminalState : requeueCleanup ? "queued" : current.state,
            ...(requeueCleanup ? { claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null } : {}),
            ...(permanentTargetLoss ? { errorCode: failedBeforeMachineLoss ? current.errorCode
                : params.machineEndCode ?? WORKFLOW_RUN_MACHINE_ENDED_V1 }
                : cleanupOffline ? { errorCode: WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1 }
                : params.cause === WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1
                ? { errorCode: params.cause }
                : settlesNow && current.state === "interrupted" && current.errorCode !== WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1
                    || settlesNow && current.errorCode === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1
                    ? { errorCode: null } : {}),
            revision: { increment: 1 },
            workflowResumeRequestedRevision: null,
            ...(settlesNow ? {
                finishedAt: now,
            } : {}),
            ...(settlesCustody ? { workflowCustodyState: "settled" } : {}),
        },
    });
    if (changed.count !== 1) throw progressedError();
    await tx.workflowRunInvocation.updateMany({
        where: {
            runId: params.runId,
            lifecycle: { in: settlesCustody
                ? ["pending", "waiting_for_capacity", "admitting", "running", "waiting_for_approval", "needs_attention", "cancel_requested"]
                : ["pending", "waiting_for_capacity", "admitting", "running", "waiting_for_approval", "needs_attention"] },
        },
        data: {
            lifecycle: settlesCustody
                ? endedInvocationLifecycle
                : "cancel_requested",
            contentRevision: { increment: 1 },
        },
    });
    if (!settlesNow) {
        await endWorkflowPoolManagedCreationScopesInTx(tx, { runId: current.id, accountId: params.accountId,
            rootManagedId: current.managedCreationId, endedAt: now.getTime(), pendingOnly: true });
    }
    // A held leaf owns no active input; cancellation closes it even while a
    // sibling's real Machine custody still needs reconciliation.
    await tx.workflowRunInvocation.updateMany({ where: { runId: params.runId, lifecycle: "waiting_for_review" },
        data: { lifecycle: "cancelled", contentRevision: { increment: 1 } } });
    let custodySettled = settlesCustody;
    if (settlesNow) {
        const ended = await tx.workflowRunInvocation.findMany({ select: { id: true },
            where: { runId: params.runId, lifecycle: settlesCustody ? endedInvocationLifecycle : "cancel_requested" } });
        const neverStarted = await withdrawWorkflowRunTasksInTx(tx, { accountId: params.accountId, runId: params.runId, invocationRecordIds: ended.map(({ id }) => id) });
        if (!settlesCustody && neverStarted.length > 0 && await settleNeverStartedInvocationsInTx(tx, params.runId, neverStarted)) {
            await tx.automationRun.update({ where: { id: params.runId }, data: { workflowCustodyState: "settled" } });
            custodySettled = true;
        }
    }
    if (custodySettled && current.originKind !== "automation") {
        await discardSettledWorkflowRunStartMaterialInTx(tx, [params.runId]);
    }
    if (settlesNow && current.originKind === "automation") {
        await applyAutomationRunTerminalEffectsTx({
            tx,
            accountId: params.accountId,
            runId: params.runId,
            previousState: current.state,
            state: terminalState,
            now,
            ...(permanentTargetLoss && !immediate ? { eventPayload: {
                reason: "permanent_target_loss",
                ...(failedBeforeMachineLoss ? { errorCode: current.errorCode } : {}),
            } } : {}),
        });
    } else if (settlesNow) {
        afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: "run.finished", accountId: params.accountId, runId: params.runId,
            outcome: terminalState, occurredAt: now.getTime() }));
    }
    const row = await tx.automationRun.findUniqueOrThrow({ where: { id: params.runId }, select: workflowRunSelect });
    let reconciledDelivery = null as OriginDeliverySignal | null;
    const cursor = await markWorkflowRunChangedTx(tx, params.accountId, params.runId, deliveryBefore, false, undefined, {
        prefetchedRun: row as WorkflowRunFullRow,
        lifecyclePoolSelections: params.lifecyclePoolSelections,
        onDeliveryReconciled: (signal) => { reconciledDelivery = signal; },
    });
    if (!custodySettled) {
        const machineId = row.assignments[0]?.machineId;
        if (machineId) await publishWorkflowRunMachineWakeInTx(tx, {
            accountId: params.accountId,
            run: row as WorkflowRunFullRow,
            cursor,
            workflowControl: "cancel_requested",
        });
    }
    const invocationAttention = reconciledDelivery?.invocationAttention === undefined
        ? undefined
        : reconciledDelivery.invocationAttention ? new Set([params.runId]) : new Set<string>();
    return await finish({
        row: row as WorkflowRunProjectionRow,
        invocationAttention,
        intent: settlesNow ? "cancelled" as const : "cancel_requested" as const,
    }, result);
}

type CancelWorkflowRunInput = Readonly<{ accountId: string; runId: string; expectedRevision: number; authentication?: SessionAccessAuthentication }> & WorkflowLifecyclePoolInput;
const workflowRunCancellationTransaction = {
    // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
    isolationLevel: "ReadCommitted",
    transactionClass: "workflow-cancel-run",
} as const;

/** A disconnected Machine has nobody who could do a stopped Run's authored cleanup, or end it on a computer a Preset made. */
export async function settleStoppedWorkflowRunsOnMachineOffline(machineId: string, presence?: MachineDaemonPresenceSource): Promise<void> {
    const select = { id: true, accountId: true, revision: true } as const;
    const runWhere = {
        OR: [{ workflowHasCleanup: true }, { managedCreationId: { not: null } }],
        workflowInvocations: { some: { parentRecordId: null, lifecycle: "cancel_requested" } },
    } satisfies Prisma.AutomationRunWhereInput;
    const assigned = getDbProviderFromEnv(process.env, "postgres") === "sqlite"
        ? await db.automationRun.findMany({
            where: { ...runWhere, state: { in: [...AUTOMATION_RUN_NON_TERMINAL_STATES] }, assignments: { some: { machineId } } },
            select,
        })
        : (await db.automationRunAssignment.findMany({
            where: { machineId, run: { ...runWhere, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } } },
            select: { run: { select } },
            relationLoadStrategy: "join",
        })).map(({ run }) => run);
    for (const run of assigned) {
        try {
            const lifecyclePoolSelections = presence
                ? await prepareWorkflowRunLifecyclePoolSelections({ runId: run.id, ...presence }) : undefined;
            await inTx(async tx => {
                await cancelWorkflowRunTx(tx, { accountId: run.accountId, runId: run.id, expectedRevision: run.revision,
                    machineId, whenOffline: true, lifecyclePoolSelections });
            }, workflowRunCancellationTransaction);
        } catch (error) {
            if (!(error instanceof WorkflowRunServiceError && error.code === "currentness_conflict")) throw error;
        }
    }
}

/** The Run may have ended while the Action ran. Only a newer address, recorded by a later step, stays. */
async function clearWorkflowRunOnStopInTx(tx: Tx, { runId, accountId, onStop }: Readonly<{
    runId: string; accountId: string; onStop: ReturnType<typeof readWorkflowRunOnStop>;
}>) {
    const current = await tx.automationRun.findFirst({ where: { id: runId, accountId }, select: { revision: true, state: true, workflowOnStop: true } });
    if (!current || !isDeepStrictEqual(readWorkflowRunOnStop(current.workflowOnStop), onStop)) return null;
    // An ended Run can't be stopped again from here on: readers of this revision have to see that. A running one says so with its end.
    const ended = AUTOMATION_RUN_TERMINAL_STATES.some(state => state === current.state);
    const cleared = await tx.automationRun.updateMany({
        where: { id: runId, accountId, revision: current.revision },
        data: { workflowOnStop: prismaRuntime.DbNull, ...(ended ? { revision: { increment: 1 } } : {}) },
    });
    if (cleared.count !== 1 || !ended) return null;
    const row = await tx.automationRun.findUniqueOrThrow({ where: { id: runId }, select: workflowRunSelect });
    await markWorkflowRunChangedTx(tx, accountId, runId, undefined, false, { summaryChanged: true, attentionChanged: false },
        { prefetchedRun: row as WorkflowRunFullRow, skipLifecycleAdmission: true });
    return await projectRunInTx(tx, row as WorkflowRunProjectionRow, accountId);
}

/** Stop using the caller's existing Run edit authority. */
export async function cancelWorkflowRun({
    accountId, runId, expectedRevision, authentication, stopAuthentication, lifecyclePoolSelections, allowStopAgain,
}: CancelWorkflowRunInput & Readonly<{ stopAuthentication?: DeploymentAuthentication; allowStopAgain?: boolean }>) {
    return await inTx(async (tx) => {
        const access = await resolveEditableWorkflowRunAccessTx(tx, { actorAccountId: accountId, runId, authentication });
        const stopped = await cancelWorkflowRunTx(tx, { accountId: access.ownerAccountId, runId, expectedRevision,
            stopAuthentication: accountId === access.ownerAccountId ? stopAuthentication : undefined, lifecyclePoolSelections, allowStopAgain });
        const row = stopped.onStop?.status === "confirmed" ? { ...stopped.row, workflowOnStop: null } : stopped.row;
        const run = stopped.settledRun ?? await projectRunInTx(tx, row, access.ownerAccountId,
            'invocationAttention' in stopped ? stopped.invocationAttention : undefined);
        return { run, intent: stopped.intent, ...(stopped.onStop ? { onStop: stopped.onStop } : {}) };
    }, workflowRunCancellationTransaction);
}

/** Stop a foreign Run on a Machine the caller owns and return only the intent. */
export async function cancelWorkflowRunAsMachineOwner({ accountId, runId, expectedRevision, machineId, lifecyclePoolSelections }: CancelWorkflowRunInput & Readonly<{ machineId: string }>) {
    return await inTx(async (tx) => {
        if (!await isMachineOwnedByAccountInTx(tx, { actorAccountId: accountId, machineId })) {
            throw new WorkflowRunServiceError("run_not_found");
        }
        const run = await tx.automationRun.findFirst({
            where: { id: runId, ...workflowRunPlacementWhere(machineId), accountId: { not: accountId } },
            select: { accountId: true },
        });
        if (!run) throw new WorkflowRunServiceError("run_not_found");
        const { intent } = await cancelWorkflowRunTx(tx, { accountId: run.accountId, runId, expectedRevision, machineId,
            cause: WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1, lifecyclePoolSelections });
        return { intent };
    }, workflowRunCancellationTransaction);
}

const workflowRunWaitSelect = {
    ...workflowRunProjectionSelect,
    resultEnvelope: true,
    resultEnvelopeBytes: true,
} satisfies Prisma.AutomationRunSelect;

async function readWorkflowRunWaitObservation(accountId: string, runId: string, authentication?: SessionAccessAuthentication) {
    return await inReadSnapshot(async (tx) => {
        const { run: row, keyCensus } = await withWorkflowRunAccess(() => readWorkflowRunWithKeyProjectionInTx(tx,
            { actorAccountId: accountId, runId, authentication },
            where => tx.automationRun.findUnique({ where, select: { ...workflowRunWaitSelect, ...workflowRunKeyFactsSelect } })));
        const resultEnvelope = decodeStoredText(row.resultEnvelope, row.resultEnvelopeBytes);
        if (resultEnvelope !== null) {
            const mode = keyCensus.encryptionMode;
            assertWorkflowStoredEnvelopeOuterForMode({
                raw: resultEnvelope,
                mode,
                binding: { v: 1, purpose: "final_result", accountId: keyCensus.ownerAccountId, runId },
            });
        }
        const run = await projectRunInTx(tx, row as WorkflowRunProjectionRow, accountId);
        return { run, resultEnvelope, attention: run.attentionRequired, keyCensus };
    }, { transactionClass: "workflow-read-run-wait-observation" });
}

export async function waitWorkflowRun(params: Readonly<{
    accountId: string;
    runId: string;
    authentication?: SessionAccessAuthentication;
    conditions?: readonly WorkflowRunWaitConditionV1[];
    timeoutSeconds?: 0;
    afterRevision?: number;
    signal?: AbortSignal;
}>) {
    // Exact durable observation only. Hosts park on the existing Account feed
    // and re-read here on changes/reconnect or their authored deadline. No
    // process-local server listener could cover another cluster node's writes.
    params.signal?.throwIfAborted();
    const current = await readWorkflowRunWaitObservation(params.accountId, params.runId, params.authentication);
    params.signal?.throwIfAborted();
    const state = current.run.state;
    const conditions = params.conditions ?? ["terminal", "attention", "paused"];
    if (current.attention && conditions.includes("attention")) return { observation: "needs_attention" as const, matchedCondition: "attention" as const, run: current.run };
    if (AUTOMATION_RUN_TERMINAL_STATES.some((candidate) => candidate === state)) {
        // A settled Run cannot reach an unselected pause/attention condition
        // during this observation. Preserve terminal evidence as a typed non-match.
        const terminal = conditions.includes("terminal")
            ? { observation: "terminal" as const, matchedCondition: "terminal" as const }
            : { observation: "not_matched_terminal" as const };
        return { ...terminal, run: current.run, ...(current.resultEnvelope ? { resultEnvelope: current.resultEnvelope, keyCensus: current.keyCensus } : {}) };
    }
    if (state === "paused" && conditions.includes("paused")) return { observation: "paused" as const, matchedCondition: "paused" as const, run: current.run };
    if (params.afterRevision !== undefined && current.run.revision !== params.afterRevision) {
        return { observation: "changed" as const, run: current.run };
    }
    if (params.timeoutSeconds === 0) return { observation: "timeout" as const, run: current.run };
    return { observation: "waiting" as const, run: current.run };
}

export async function recoverWorkflowInvocations(params: Readonly<{
    accountId: string;
    runId: string;
    authentication?: SessionAccessAuthentication;
    expectedRevision: number;
    checkpointEnvelope: string;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    recoveries: readonly Readonly<{
        invocationId: string;
        newInvocationId: string;
        contentEnvelope: string;
    }>[];
}> & WorkflowLifecyclePoolInput) {
    if (params.recoveries.length === 0) throw new WorkflowRunServiceError("invalid_input");
    return await inTx(async (tx) => {
        const access = await resolveEditableWorkflowRunAccessTx(tx, { actorAccountId: params.accountId, runId: params.runId, authentication: params.authentication });
        const ownerAccountId = access.ownerAccountId;
        const mode = await loadCurrentWorkflowAccountModeTx(tx, ownerAccountId, params.accountCurrentness, params.runId);
        const deliveryBefore = await readOriginDeliverySignalTx(tx, ownerAccountId, params.runId);
        const ids = new Set<string>();
        const admissionReviewId = workflowAdmissionReviewIdV1(params.runId);
        for (const recovery of params.recoveries) {
            if (!WorkflowInvocationRecordIdSchema.safeParse(recovery.newInvocationId).success
                || recovery.invocationId === admissionReviewId || recovery.newInvocationId === admissionReviewId
                || ids.has(recovery.invocationId)
                || ids.has(recovery.newInvocationId)) throw new WorkflowRunServiceError("invalid_input");
            ids.add(recovery.invocationId);
            ids.add(recovery.newInvocationId);
        }
        const prior = await tx.workflowRunInvocation.findMany({
            where: { runId: params.runId, id: { in: params.recoveries.map((item) => item.invocationId) } },
            select: invocationSelect,
        }) as InvocationRow[];
        const priorById = new Map(prior.map((row) => [row.id, row]));
        const existing = await tx.workflowRunInvocation.findMany({
            where: { id: { in: params.recoveries.map((item) => item.newInvocationId) } },
            select: invocationSelect,
        }) as InvocationRow[];
        if (existing.length > 0) {
            const existingById = new Map(existing.map((row) => [row.id, row]));
            const parent = await tx.automationRun.findFirst({
                where: { id: params.runId, accountId: ownerAccountId, revision: params.expectedRevision + 1 },
                select: workflowRunSelect,
            });
            const rejoinedRows: InvocationRow[] = [];
            const replacementByPriorId = new Map<string, string>();
            const rejoins = parent && params.recoveries.every((recovery) => {
                const previous = priorById.get(recovery.invocationId);
                const next = existingById.get(recovery.newInvocationId);
                if (!previous) return false;
                if (previous.parentRecordId !== null
                    && priorById.has(previous.parentRecordId)
                    && !replacementByPriorId.has(previous.parentRecordId)) return false;
                const expectedParentRecordId = previous.parentRecordId === null
                    ? null
                    : replacementByPriorId.get(previous.parentRecordId) ?? previous.parentRecordId;
                const exact = previous?.lifecycle === "superseded"
                    && next?.runId === params.runId
                    && next?.parentRecordId === expectedParentRecordId
                    && next?.memberOrdinal === previous.memberOrdinal
                    && next?.attempt === previous.attempt + 1n
                    && next?.contentEnvelope === recovery.contentEnvelope;
                if (exact && next) {
                    replacementByPriorId.set(previous.id, next.id);
                    rejoinedRows.push(next);
                }
                return exact;
            });
            if (rejoins && decodeStoredText(parent.workflowCheckpointEnvelope, parent.workflowCheckpointEnvelopeBytes) === params.checkpointEnvelope) return {
                disposition: "existing" as const,
                run: await projectRunInTx(tx, parent as WorkflowRunProjectionRow, params.accountId),
                invocations: rejoinedRows.map(projectInvocation),
            };
            throw new WorkflowRunServiceError("currentness_conflict");
        }
        const parent = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: ownerAccountId,
                revision: params.expectedRevision,
                state: "interrupted",
                workflowCustodyState: { not: null },
            },
            select: { revision: true },
        });
        if (!parent || prior.length !== params.recoveries.length) throw new WorkflowRunServiceError("currentness_conflict");
        assertWorkflowStoredEnvelopeOuterForMode({ raw: params.checkpointEnvelope, mode, binding: { v: 1, purpose: "checkpoint", accountId: ownerAccountId, runId: params.runId } });
        const storedCheckpoint = encodeStoredText(params.checkpointEnvelope);
        const changed = await tx.automationRun.updateMany({
            where: { id: params.runId, accountId: ownerAccountId, revision: params.expectedRevision, state: "interrupted" },
            data: { revision: { increment: 1 }, state: "queued", errorCode: null, claimedByMachineId: null, claimedAt: null, leaseExpiresAt: null, workflowCheckpointEnvelope: storedCheckpoint.value, workflowCheckpointEnvelopeBytes: storedCheckpoint.bytes, workflowCustodyState: "pending", finishedAt: null },
        });
        if (changed.count !== 1) throw new WorkflowRunServiceError("currentness_conflict");
        const maximum = await tx.workflowRunInvocation.aggregate({
            where: { runId: params.runId, sequence: { lt: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence) } }, _max: { sequence: true },
        });
        const firstSequence = (maximum._max.sequence ?? -1n) + 1n;
        const replacementByPriorId = new Map<string, string>();
        const planned: Array<Readonly<{
            recovery: (typeof params.recoveries)[number];
            previous: InvocationRow;
            parentRecordId: string | null;
            newSequence: bigint;
        }>> = [];
        for (const [index, recovery] of params.recoveries.entries()) {
            const previous = priorById.get(recovery.invocationId);
            if (!previous
                || !["failed", "cancelled", "needs_attention"].includes(previous.lifecycle)) throw new WorkflowRunServiceError("ineligible_state");
            if (previous.parentRecordId !== null
                && priorById.has(previous.parentRecordId)
                && !replacementByPriorId.has(previous.parentRecordId)) {
                throw new WorkflowRunServiceError("invalid_input");
            }
            const parentRecordId = previous.parentRecordId === null
                ? null
                : replacementByPriorId.get(previous.parentRecordId) ?? previous.parentRecordId;
            const newSequence = firstSequence + BigInt(index);
            planned.push({ recovery, previous, parentRecordId, newSequence });
            replacementByPriorId.set(previous.id, recovery.newInvocationId);
        }
        try {
            await assertCurrentWorkflowInvocationsBatchTx(tx, params.runId, planned.map(({ previous }) => previous));
        } catch (error) {
            if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") {
                throw new WorkflowRunServiceError("ineligible_state");
            }
            throw error;
        }
        for (const { recovery, previous, parentRecordId, newSequence } of planned) {
            assertWorkflowStoredEnvelopeOuterForMode({
                raw: recovery.contentEnvelope,
                mode,
                binding: {
                    v: 1,
                    purpose: "invocation_progress",
                    accountId: ownerAccountId,
                    runId: params.runId,
                    recordId: recovery.newInvocationId,
                    sequence: newSequence.toString(),
                    parentRecordId,
                    memberOrdinal: previous.memberOrdinal.toString(),
                    attempt: (previous.attempt + 1n).toString(),
                },
            });
        }
        for (const chunk of portableQueryChunks({ values: planned, bindingsPerValue: 4, fixedBindings: 3 })) {
            const superseded = await tx.workflowRunInvocation.updateMany({
                where: {
                    runId: params.runId,
                    OR: chunk.map(({ previous }) => ({
                        id: previous.id,
                        attempt: previous.attempt,
                        lifecycle: previous.lifecycle,
                        contentRevision: previous.contentRevision,
                    })),
                },
                data: { lifecycle: "superseded", contentRevision: { increment: 1 } },
            });
            if (superseded.count !== chunk.length) throw new WorkflowRunServiceError("currentness_conflict");
        }
        const now = new Date();
        const created: InvocationRow[] = planned.map(({ recovery, previous, parentRecordId, newSequence }) => ({
            id: recovery.newInvocationId,
            runId: params.runId,
            sequence: newSequence,
            parentRecordId,
            memberOrdinal: previous.memberOrdinal,
            attempt: previous.attempt + 1n,
            contentRevision: 0n,
            lifecycle: "pending",
            waitDateOnly: null,
            contentEnvelope: recovery.contentEnvelope,
            createdAt: now,
            updatedAt: now,
        }));
        for (const chunk of portableQueryChunks({ values: created, bindingsPerValue: 12 })) {
            await tx.workflowRunInvocation.createMany({ data: [...chunk] });
        }
        const rootReplacements = new Map<string, string>();
        for (const { recovery, previous } of planned) {
            if (previous.parentRecordId === null) rootReplacements.set(previous.id, recovery.newInvocationId);
        }
        if (rootReplacements.size > 0) {
            const copiedDestinations: Array<{ rootRecordId: string; ordinal: number; contentEnvelope: string }> = [];
            for (const rootIds of portableQueryChunks({ values: [...rootReplacements.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
                const destinations = await tx.workflowRunDestination.findMany({
                    where: { rootRecordId: { in: [...rootIds] } },
                    select: { rootRecordId: true, ordinal: true, contentEnvelope: true },
                });
                for (const destination of destinations) {
                    const newRootId = rootReplacements.get(destination.rootRecordId);
                    if (newRootId) {
                        copiedDestinations.push({
                            rootRecordId: newRootId,
                            ordinal: destination.ordinal,
                            contentEnvelope: destination.contentEnvelope,
                        });
                    }
                }
            }
            for (const chunk of portableQueryChunks({ values: copiedDestinations, bindingsPerValue: 3 })) {
                await tx.workflowRunDestination.createMany({ data: [...chunk] });
            }
        }
        const requeued = await tx.automationRun.findUniqueOrThrow({ where: { id: params.runId }, select: workflowRunSelect });
        const updatedParent = { ...requeued, errorCode: requeued.managedCreationId === null ? null : await setRunWaitForPresetComputerInTx(tx, requeued) };
        const cursor = await markWorkflowRunChangedTx(tx, ownerAccountId, params.runId, deliveryBefore, false, undefined,
            { lifecyclePoolSelections: params.lifecyclePoolSelections });
        await publishWorkflowRunMachineWakeInTx(tx, { accountId: ownerAccountId,
            run: updatedParent as WorkflowRunFullRow, cursor });
        return { disposition: "accepted" as const, run: await projectRunInTx(tx, updatedParent as WorkflowRunProjectionRow, params.accountId), invocations: created.map(projectInvocation) };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-recover-invocations",
    });
}

/** An ended Run waits for its computer to confirm the end. The caller proved that none of its computers comes back. */
async function settleEndedRunCustodyWithoutMachineTx(tx: Tx, runIds: readonly string[]) {
    const settled: Array<{ id: string; accountId: string }> = [];
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 20 })) {
        const waiting = await tx.automationRun.findMany({ where: { id: { in: [...ids] },
            state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] }, workflowCustodyState: "pending" }, select: { id: true, accountId: true } });
        if (waiting.length === 0) continue;
        const waitingIds = waiting.map(run => run.id);
        await tx.automationRun.updateMany({ where: { id: { in: waitingIds } },
            data: { workflowCustodyState: "settled", revision: { increment: 1 }, updatedAt: new Date() } });
        await tx.workflowRunInvocation.updateMany({
            where: { runId: { in: waitingIds }, lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] } },
            data: { lifecycle: "outcome_uncertain", contentRevision: { increment: 1 } },
        });
        await discardSettledWorkflowRunStartMaterialInTx(tx, waitingIds);
        settled.push(...waiting);
    }
    return settled;
}

/** Removal of the last computer ends the wait of Runs that had already ended, and tells their readers. */
export async function settleEndedWorkflowRunsWithoutMachineTx(tx: Tx, runIds: readonly string[],
    lifecyclePoolSelections?: WorkflowLifecyclePoolSelections): Promise<void> {
    for (const run of await settleEndedRunCustodyWithoutMachineTx(tx, runIds)) {
        await markWorkflowRunChangedTx(tx, run.accountId, run.id, undefined, false, undefined, { lifecyclePoolSelections });
    }
}

export async function deleteWorkflowRun(params: Readonly<{ accountId: string; runId: string; expectedRevision: number }>) {
    const result = await inTx(async (tx) => {
        await loadAccountModeTx(tx, params.accountId, params.runId);
        // Its computer may have gone before removal settled ended Runs as well.
        const waiting = await tx.automationRun.findFirst({ where: { id: params.runId, accountId: params.accountId,
            state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] }, workflowCustodyState: "pending" }, select: { id: true } });
        const settled = waiting === null ? []
            : await settleEndedRunCustodyWithoutMachineTx(tx, await readAutomationRunsWithoutMachineInTx(tx, [waiting.id]));
        // A settled ancestor still supplies causality to actual live Run/turn
        // publishers. The same retained-history owner governs clear and delete.
        const candidate = await tx.automationRun.findFirst({ where: {
            id: params.runId, accountId: params.accountId,
            ...automationRunCustodyTerminalWhere(), workflowCustodyState: "settled",
        }, select: { id: true } });
        if (candidate && (await readAutomationLiveCauseRunIdsTx(tx, params.accountId)).has(candidate.id)) {
            throw new WorkflowRunServiceError("custody_pending");
        }
        const followAudience = candidate
            ? await readWorkflowRunsFollowAudienceInTx(tx, [candidate.id])
            : { accountFollowAccountIds: [], sessionFollowReceiverAccountIds: [] };
        const deleted = await deleteWorkflowRunsWithFilesInTx(tx, params.accountId, {
            id: params.runId,
            accountId: params.accountId,
            revision: params.expectedRevision + settled.length,
            ...automationRunCustodyTerminalWhere(),
            workflowCustodyState: "settled",
        });
        if (deleted.count !== 1) {
            const exists = await tx.automationRun.findFirst({
                where: { id: params.runId, accountId: params.accountId },
                select: { id: true, state: true, workflowCustodyState: true, revision: true,
                    automationId: true, triggerId: true, causeKind: true, scheduledAt: true, startedAt: true, finishedAt: true,
                    updatedAt: true, claimedByMachineId: true, attempt: true },
            });
            if (!exists) throw new WorkflowRunServiceError("run_not_found");
            if (exists.workflowCustodyState === "pending") {
                const terminalState = AUTOMATION_RUN_TERMINAL_STATES.find(state => state === exists.state);
                if (exists.revision === params.expectedRevision
                    && terminalState !== undefined) {
                    // A person retrying Delete can rejoin custody observation after
                    // storage recovers. Preserve the outcome and deletion guard;
                    // only the admitted Machine may prove that custody settled.
                    const { seq } = await tx.account.findUniqueOrThrow({ where: { id: params.accountId }, select: { seq: true } });
                    await publishWorkflowRunMachineWakeInTx(tx, { accountId: params.accountId,
                        run: { ...exists, state: terminalState },
                        cursor: { resolveCursor: () => seq } });
                    // Commit the wake before returning the existing typed refusal.
                    return null;
                }
                throw new WorkflowRunServiceError("custody_pending");
            }
            if (AUTOMATION_RUN_TERMINAL_STATES.some((candidate) => candidate === exists.state)) {
                const custodyTerminal = await tx.automationRun.findFirst({
                    where: {
                        id: params.runId,
                        accountId: params.accountId,
                        ...automationRunCustodyTerminalWhere(),
                    },
                    select: { id: true },
                });
                if (!custodyTerminal) throw new WorkflowRunServiceError("custody_pending");
                // A settled workflow Run is deletable; only the caller's expected
                // revision is stale. Report the currentness conflict so the caller
                // refreshes instead of treating the settled Run as ineligible.
                if (exists.workflowCustodyState === "settled") throw new WorkflowRunServiceError("currentness_conflict");
            }
            throw new WorkflowRunServiceError("ineligible_state");
        }
        await publishDeletedWorkflowRunsFollowWakesInTx(tx, followAudience);
        await markWorkflowRunChangedTx(tx, params.accountId, params.runId);
        return { runId: params.runId, uploads: deleted.uploads };
    }, {
        // Ordered publication locks/replay and mode/control/row predicates fence this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "workflow-delete-run",
    });
    if (result === null) throw new WorkflowRunServiceError("custody_pending");
    await cleanupDeletedWorkflowRunFiles(result.uploads);
    return { deleted: true as const, runId: result.runId };
}
