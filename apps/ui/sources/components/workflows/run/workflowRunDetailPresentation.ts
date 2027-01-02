import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { isDeploymentVersionWriteActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { workflowWaitDateSettlementReasonV1, type WorkflowLoopOutcomeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { describeWorkflowRunUnboundedLoopProgress } from '../presentation/workflowRunProgress';
import { formatWorkflowLoopEnd } from '../presentation/workflowTriggerRunFoldPresentation';

import type {
    WorkflowAuthoredInputV1,
    WorkflowInvocationRecoveryV1,
    WorkflowProgressEnvelopeV1,
    WorkflowInvocationLifecycleV1,
    WorkflowInvocationRecoveryAvailabilityV1,
    WorkflowRunInvocationIndexV1,
    WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { walkWorkflowBlocks, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type {
    WorkflowRunStateV1} from '@happier-dev/protocol/workflows';

import type { TranslationKeyNoParams } from '@/text/i18n';
import { t } from '@/text';
import { isWorkflowSandboxSessionPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { describeVersionFailure } from '@/components/projects/deployments/versions/useVersionEffect';
import { formatAutomationRunCauseLabel, type AutomationRunCauseLabelContext } from '@/components/automations/list/automationListFormatting';
import { nameMissingAgentProblem, describeKnownWorkflowRunFailure, describeUnavailableWorkflowArtifactReference, describeWorkflowActionInputFailure, describeWorkflowEnvironmentOwnerChange, describeWorkflowOperationProblem, describeWorkflowSavedContentAuthorshipProblem, describeWorkflowScmFailure, describeWorkflowStepEnding, describeWorkflowResultContractFailure, describeWorkflowAccessRefusal, describeWorkflowStepSignInRefusal, describeWorkflowTargetUnavailableProblem, describeWorkflowWorkspaceProblem, formatWorkflowReasonDetails, resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { readWorkflowInvocationActionApprovalV1, readWorkflowOperationProblemCopyV1, WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1, WORKFLOW_RUN_MACHINE_ENDED_V1, WORKFLOW_RUN_MACHINE_HOURS_USED_V1, WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1, WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1, WORKFLOW_STEP_PREPARATION_FAILED, WorkflowTargetUnavailableDetailsV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readOtherPersonRefusalForViewV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';
import { findWorkflowBlock, findWorkflowBlockListRef, getWorkflowBlockList } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { workflowRunEndShowsFailedSteps, workflowRunWaitingWord } from '@/components/work/status/workflowWorkStatusFacts';
import { formatWorkflowWaitTime } from '@/sync/domains/workflows/workflowWaitDate';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { hasSessionUsageLimitResetElapsed, presentExecutionRunTeamCredentialFailure, presentPoolWithoutAccount, presentSessionRuntimeIssue, presentSessionStartupFailureCause, presentSessionStartupFailureRecovery } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isMachineAgentStartRefusalCode } from '@/components/machines/agents/machineAgentStartRefusalCode';
import { describeMachineRestartBlockedFailure } from '@/sync/domains/machines/restartBlockedCopy';
import { describeActionAccountSettingsRefusal, describeDeploymentMoveStorageFailure, describeQuestionAnswerRefusal, isMachineUnreachableFailureCode, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { WorkflowFlowProjection } from '../flow/workflowFlowProjection';
import type { WorkflowRunPublicationRequest } from './useWorkflowRunPublicationRequests';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { WorkflowFailureRemedy } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { readWorkflowSetupInstallPackagesV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import {
    describeWorkflowRoomWaitReason,
    type WorkflowRoomWaitMachines,
    describeWorkflowRunState,
    indexCurrentWorkflowInvocationSlots,
    isTerminalWorkflowRunState,
    isWorkflowRunStopPending,
    type WorkflowRunCoverage,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';

const BROWSER_UNAVAILABLE_REASON_PREFIX = 'runtime_action_disabled:browser:';
const ANSWERS_GONE_MESSAGE = readWorkflowOperationProblemCopyV1('browser_request_rules_unsupported').text;

/**
 * Managed Run-detail presentation.
 *
 * Parent Run state and per-invocation lifecycle are two different closed
 * contracts and are mapped separately here; they are never flattened into one
 * guessed enum. Nothing in this module decides a lifecycle: every value comes
 * from the canonical server projection, and the only composition performed is
 * the outcome sentence, which reads real child coverage.
 */

/**
 * One surface per open approval. The invocation's retained Action result owns the
 * exact approval id, including plugin Actions and native participant invitations.
 * Both inputs are already opened by the existing Run/approval demand owners.
 * Unmatched requests retain F2, including publication custody after terminal.
 */
export function selectWorkflowRunApprovalPresentation(params: Readonly<{
    requests: readonly WorkflowRunPublicationRequest[];
    /** Requests the steps' own Sessions ask, already bound to their step. */
    stepRequests?: ReadonlyMap<string, WorkflowRunPublicationRequest>;
    waitingInvocations: readonly WorkflowRunInvocationIndexV1[];
    progressByInvocationId?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
}>): Readonly<{
    byInvocationId: ReadonlyMap<string, WorkflowRunPublicationRequest>;
    unassigned: readonly WorkflowRunPublicationRequest[];
}> {
    const remaining = new Map(params.requests.map(request => [request.artifactId, request]));
    const byInvocationId = new Map<string, WorkflowRunPublicationRequest>();
    for (const invocation of params.waitingInvocations) {
        if (invocation.lifecycle !== 'waiting_for_approval') continue;
        const own = params.stepRequests?.get(invocation.id);
        if (own) {
            byInvocationId.set(invocation.id, { artifactId: own.artifactId, serverId: own.serverId });
            remaining.delete(own.artifactId);
            continue;
        }
        const execution = params.progressByInvocationId?.get(invocation.id)?.execution;
        const approval = readWorkflowInvocationActionApprovalV1(execution);
        if (!approval) continue;
        const request = remaining.get(approval.artifactId);
        if (!request) continue;
        byInvocationId.set(invocation.id, request);
        remaining.delete(request.artifactId);
    }
    return { byInvocationId, unassigned: [...remaining.values()] };
}

/** The authorized Action owns exact-input Reattach eligibility; presentation consumes its answer. */
export function canOfferWorkflowInvocationReattach(params: Readonly<{
    run: WorkflowRunSummaryV1;
    invocation: WorkflowRunInvocationIndexV1 | null;
    progress: WorkflowProgressEnvelopeV1 | null;
    recoveryAvailability?: WorkflowInvocationRecoveryAvailabilityV1 | null;
}>): boolean {
    return params.recoveryAvailability?.reattach.kind === 'available';
}

const POSSIBLY_ACTIVE_INVOCATION_LIFECYCLES: ReadonlySet<WorkflowInvocationLifecycleV1> = new Set([
    'admitting',
    'running',
    'waiting_for_approval',
    'needs_attention',
    'cancel_requested',
    'outcome_uncertain',
]);

const WORKSPACE_UNAVAILABLE_REASON_CODES: ReadonlySet<string> = new Set([
    'conversation_workspace_mismatch',
    'source_workspace_unavailable',
    'committed_revision_unavailable',
    'workspace_unavailable',
    'workspace_conflict',
    'scm_unavailable',
]);

/**
 * Every reason code that means the recorded workspace cannot be used as it
 * stands. They differ in cause, not in what the person can do next, so they all
 * reach the same offer instead of five of them dead-ending in a warning.
 */
export function isWorkflowWorkspaceUnavailableReason(code: string | undefined): code is string {
    return code !== undefined && WORKSPACE_UNAVAILABLE_REASON_CODES.has(code);
}

/**
 * One reviewed continuation: which conversation it uses and the complete
 * authored input the person accepted. `document` is the prepared objective
 * unless they edited it; resolved context remains the exact recorded values.
 */
export type WorkflowRecoveryContinuation = Readonly<{
    conversation: 'same_conversation' | 'fresh_agent';
    document: WorkflowAuthoredInputV1['document'];
    input: WorkflowAuthoredInputV1['input'];
}>;

/**
 * Whether this exact attempt's prior effects are unknown.
 *
 * `outcome_uncertain` means the input stopped before reporting, so the
 * workspace may already have changed. Continuation and retry are refused until
 * the person acknowledges that for this attempt; the acknowledgement is never
 * implied, inherited from a sibling, or remembered across selections.
 */
export function requiresUncertainPriorEffectsAcknowledgement(params: Readonly<{
    invocation: WorkflowRunInvocationIndexV1 | null;
    progress: WorkflowProgressEnvelopeV1 | null;
}>): boolean {
    return params.invocation?.lifecycle === 'outcome_uncertain'
        || params.progress?.reason?.code === 'outcome_uncertain'
        || params.progress?.uncertainPriorEffects?.activity === 'stopped';
}

export type WorkflowInvocationWorkspacePresentation = Readonly<{
    directory: string;
    displayDirectory: string;
    checkoutRootPath: string;
    displayCheckoutRootPath: string;
    workspaceRefId: string | null;
    branchName: string | null;
    sourceBlockId: string | null;
}>;

/** The elevation owner's typed refusal when Machine administrator access is off (`MachineElevatedNotAppliedResultV1`). */
const ADMIN_ACCESS_DISABLED_REASON_CODE = 'mode_none';
/**
 * Typed setup refusals that fail the same way when run again unchanged, by the Machine setting that changes the
 * outcome. A native prerequisite this Machine can't support (`MachineElevationFailureV1`) needs a different setup.
 */
const FAILURE_REMEDY_BY_REASON_CODE: ReadonlyMap<string, WorkflowFailureRemedy> = new Map([
    [ADMIN_ACCESS_DISABLED_REASON_CODE, 'configure_admin_access'],
    ['native_check_unsupported', 'review_machine_setup'],
]);

/** The provider confirmed the end of this Run's own computer; a new Run gets a new one only where it is placed on a preset. */
export type WorkflowRunMachineGone = Readonly<{ runAgainMakesNew: boolean }>;

export type WorkflowInvocationRecoveryPresentation = Readonly<{
    /** Opened owner evidence, without attributing a workspace/admission refusal to the Agent. */
    failureCause?: Readonly<{
        kind: 'reported_failure';
        blockKind: WorkflowProgressEnvelopeV1['blockKind'];
        code: string;
        /** The message as its producer recorded it; step detail keeps it under Technical details. */
        message: string | null;
        /** The shared cause in words, else its retained message or recorded code. */
        headline: string | null;
        /** Source-owned sanitized issue, including the reported usage-limit resetAtMs. */
        runtimeIssue?: SessionRuntimeIssueV1 | null;
        providerKeyRefused?: boolean;
        /** Producer-owned code-only diagnostics, retained for Technical details. */
        diagnostics?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'] | null;
        reset?: string | null;
        at: string | null;
    }> | Readonly<{ kind: 'cause_not_recorded' }> | null;
    /**
     * A failure only a Machine setting can fix: running again unchanged would fail the same way, so the way
     * forward is that setting. Read from the typed refusal the step recorded, never from its words.
     */
    remedy?: WorkflowFailureRemedy | null;
    /** A required manual repair the person completes before starting another attempt. */
    repairGuidance?: string | null;
    /** Connectivity is separate from the recorded failure and exact recovery eligibility. */
    unavailableMachine?: Readonly<{ name: string; lastSeenAt: number | null; ended?: true; gone?: WorkflowRunMachineGone }> | null;
    /** The exact recovery read for this step is in flight. */
    recoveryReadPending?: boolean;
    canInspectExecution: boolean;
    canReattach: boolean;
    canRetrySameConversation: boolean;
    canRetryFreshAgent: boolean;
    /**
     * Repeat an Action or a structural frame (root, If, loop, parallel, workflow) with its original input.
     * Only an Agent step has a conversation to continue, so it keeps the two choices above instead.
     */
    canRetry: boolean;
    /** Exact parent-before-child causal closure reviewed for the retry mutation. */
    retryCausalInvocationIds: readonly string[];
    /** Typed owner reasons retained for non-visual consumers and future copy projection. */
    unavailableReasons: Readonly<{
        reattach: Exclude<WorkflowInvocationRecoveryAvailabilityV1['reattach'], { kind: 'available' }>['reason'] | null;
        retry: Exclude<WorkflowInvocationRecoveryAvailabilityV1['retry'], { kind: 'available' }>['reason'] | null;
        continueSameConversation: Exclude<WorkflowInvocationRecoveryAvailabilityV1['continueSameConversation'], { kind: 'available' }>['reason'] | null;
        continueFreshAgent: Exclude<WorkflowInvocationRecoveryAvailabilityV1['continueFreshAgent'], { kind: 'available' }>['reason'] | null;
    }>;
    /** The execution owner prepared a continuation this attempt can accept. */
    canContinuePrepared: boolean;
    /** The retained provider quota still calls for waiting before another Agent attempt. */
    usageLimitWait?: string | null;
    canRestoreWorkspace: boolean;
    /**
     * D4's second arm, and only its second arm.
     *
     * Restoring resumes this Run and keeps every completed result; a reviewed
     * new whole Run repeats them. They are therefore mutually exclusive by
     * construction here rather than by each screen remembering to hide one:
     * offering both asked the person to choose between recovering and
     * repeating without saying one was strictly better.
     */
    canStartReviewedNewRun: boolean;
    /** A reviewed new Run, never a retry of the sealed step. */
    canRunWithAnotherAgent: boolean;
    preparedRecovery: WorkflowInvocationRecoveryV1 | null;
    /** Continuation and retry stay refused until this exact attempt is acknowledged. */
    requiresUncertaintyAcknowledgement: boolean;
    waitingForStop: boolean;
    remainingNotStartedSiblingCount: number | null;
    workspaceUnavailable: boolean;
    workspace: WorkflowInvocationWorkspacePresentation | null;
}>;

/** A step on an Environment's versions that was refused because somebody changed them since it read them. */
function describeDeploymentVersionConflict(actionId: string, code: string, result: unknown): string | null {
    if (code !== 'deployment_conflict' || !isDeploymentVersionWriteActionIdV1(actionId)) return null;
    // A running test or a step nothing can look after refuses with the same code, though nothing changed.
    const { reason } = readRecord(readRecord(result).details);
    // The Run knows neither the Environment's name nor where its numbers are kept.
    if (reason === DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1 || reason === DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1) {
        return describeVersionFailure(reason);
    }
    return reason === DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 ? null : t('workflows.recovery.deploymentVersionsChanged');
}

/**
 * Fail-closed Run-detail recovery projection for one exact selected row.
 *
 * The exact Action response owns admission. This projector formats its answer
 * with workspace/custody evidence and withholds quota-bound offers while the
 * retained provider limit calls for waiting; mutations still authorize submission.
 */
export function projectWorkflowInvocationRecovery(input: Readonly<{
    run: WorkflowRunSummaryV1;
    invocation: WorkflowRunInvocationIndexV1 | null;
    progress: WorkflowProgressEnvelopeV1 | null;
    machineHomeDirectory: string | null;
    invocations?: readonly WorkflowRunInvocationIndexV1[];
    invocationHistoryComplete?: boolean;
    recoveryAvailability?: WorkflowInvocationRecoveryAvailabilityV1 | null;
    recoveryReadPending?: boolean;
    machine?: Readonly<{ name: string; reachable: boolean; lastSeenAt?: number | null; gone?: WorkflowRunMachineGone }>;
    machineName?: string | null;
    nowMs?: number;
    readConfiguredAgentTitle?: (targetKey: string) => string | undefined;
    /** The step's Pool by name, known only to the person whose accounts it holds. */
    ownPoolName?: string;
}>): WorkflowInvocationRecoveryPresentation {
    // Every one of those offers goes on on this computer; once it is gone there is none left, and no order is placed quietly.
    const params = input.machine?.gone ? { ...input, recoveryAvailability: null } : input;
    const workspaceUnavailable = params.progress?.reason?.code !== undefined
        && WORKSPACE_UNAVAILABLE_REASON_CODES.has(params.progress.reason.code);
    const descriptor = params.progress?.workspace?.descriptor;
    const workspace = descriptor === undefined
        ? null
        : {
            directory: descriptor.directory,
            displayDirectory: formatPathRelativeToHome(
                descriptor.directory,
                params.machineHomeDirectory ?? undefined,
            ),
            checkoutRootPath: descriptor.checkoutRootPath,
            displayCheckoutRootPath: formatPathRelativeToHome(
                descriptor.checkoutRootPath,
                params.machineHomeDirectory ?? undefined,
            ),
            workspaceRefId: descriptor.workspaceRefId ?? null,
            branchName: descriptor.checkout?.branchName ?? null,
            sourceBlockId: descriptor.sourceInvocation?.producer.blockId ?? null,
        } satisfies WorkflowInvocationWorkspacePresentation;
    const invocation = params.invocation;
    const execution = params.progress?.execution;
    const reason = params.progress?.reason;
    // Inside a Review block every reviewer start was refused, so the Review owner's start refusal is the cause.
    const reviewBlock = execution?.kind === 'action'
        && (execution.actionId === REVIEW_START_ACTION_ID_V1 || execution.actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1);
    const reviewSettingsRefusal = reviewBlock && reason
        ? describeActionAccountSettingsRefusal({ errorCode: reason.code, details: reason.details,
            failureCause: reason.failureCause, reviewStart: true })
        : null;
    const retryable = params.recoveryAvailability?.retry.kind === 'available' && reviewSettingsRefusal?.retry !== false;
    const retryCausalInvocationIds = params.recoveryAvailability?.retry.kind === 'available'
        ? params.recoveryAvailability.retry.causalInvocationIds
        : [];
    const waitingForStop = params.run.workflowCustodyState === 'pending'
        && (
            workspaceUnavailable
            || (invocation !== null
                && POSSIBLY_ACTIVE_INVOCATION_LIFECYCLES.has(invocation.lifecycle)
                && (invocation.lifecycle === 'cancel_requested' || invocation.lifecycle === 'outcome_uncertain'))
        );
    const remainingNotStartedSiblingCount = invocation === null
        || params.invocationHistoryComplete !== true
        ? null
        : (params.invocations ?? []).filter((candidate) => (
            candidate.id !== invocation.id
            && candidate.parentRecordId === invocation.parentRecordId
            && (candidate.lifecycle === 'pending' || candidate.lifecycle === 'waiting_for_capacity')
        )).length;

    const failed = invocation?.lifecycle === 'failed' || invocation?.lifecycle === 'needs_attention'
        || invocation?.lifecycle === 'outcome_uncertain';
    const runtimeIssue = failed ? params.progress?.reason?.runtimeIssueV1 : undefined;
    const usageLimit = runtimeIssue?.source === 'usage_limit' ? runtimeIssue.usageLimit : undefined;
    // A failed attempt retains historical evidence, so nothing newer arrives here: a reported reset
    // holds the choices back until it has elapsed, and without one the person may try.
    const usageLimitWaiting = usageLimit?.recoverability === 'wait' && usageLimit.resetAtMs !== null
        && !hasSessionUsageLimitResetElapsed(usageLimit.resetAtMs, params.nowMs ?? Date.now());
    const preparedConversation = params.progress?.recovery?.conversation;
    const canContinuePrepared = !usageLimitWaiting && (preparedConversation === 'same_conversation'
        ? params.recoveryAvailability?.continueSameConversation.kind === 'available'
        : preparedConversation === 'fresh_agent'
            && params.recoveryAvailability?.continueFreshAgent.kind === 'available');

    const canRestoreWorkspace = params.recoveryAvailability?.restoreWorkspace.kind === 'available';
    const lastSeenAt = params.machine?.lastSeenAt;
    const unavailableMachine = params.machine?.reachable === false
        ? { name: params.machine.name, lastSeenAt: typeof lastSeenAt === 'number' && Number.isFinite(lastSeenAt) && lastSeenAt > 0
            ? lastSeenAt : null,
            ...(params.run.errorCode === WORKFLOW_RUN_MACHINE_ENDED_V1 ? { ended: true as const } : {}), ...(params.machine.gone ? { gone: params.machine.gone } : {}) } : null;
    // A step runs in its Workflow's own Session: the person retries the step or the Run, never restarts that Session.
    const agentTarget = execution?.kind === 'detached_run' ? execution.runtimeSelection?.agentTarget : undefined;
    const configuredAgentTitle = runtimeIssue && agentTarget && params.readConfiguredAgentTitle
        ? params.readConfiguredAgentTitle(buildBackendTargetKeyV2(agentTarget)) : undefined;
    const issue = presentSessionRuntimeIssue(runtimeIssue, { sessionRestart: 'unavailable', configuredAgentTitle });
    const deploymentRefusal = reason?.code === 'deployment_unavailable'
        ? describeKnownWorkflowRunFailure(reason.code, undefined, params.machineName)?.message ?? null : describeWorkflowEnvironmentOwnerChange(reason?.code ?? null, reason?.message);
    const startupCause = runtimeIssue?.failureCause;
    const startupMessage = (startupCause?.phase === 'client_start' || startupCause?.phase === 'thread_open')
        && reason?.message !== reason?.code && reason?.message !== runtimeIssue?.sanitizedPreview ? reason?.message : undefined;
    const startupReason = startupMessage && startupCause && runtimeIssue
        ? issue.unexplained ? startupMessage : presentSessionStartupFailureCause(runtimeIssue.code, runtimeIssue,
            { ...startupCause, providerErrorMessage: startupMessage }, undefined, undefined, configuredAgentTitle)
        : null;
    const reportedMessage = deploymentRefusal === null ? startupReason ?? issue.message ?? reason?.message ?? null : null;
    const preparationFailure = params.progress?.reason?.code === WORKFLOW_STEP_PREPARATION_FAILED
        ? describeWorkflowOperationProblem(WORKFLOW_STEP_PREPARATION_FAILED).message : null;
    const recordedCause = reason?.failureCause;
    const targetDiagnostic = recordedCause?.errorCode === 'target_unavailable' && 'diagnostic' in recordedCause
        ? recordedCause.diagnostic
        // An Action that starts a Workflow of its own (a Review) records that Workflow's refusal as its result.
        : reason?.code === 'target_unavailable' ? WorkflowTargetUnavailableDetailsV1Schema.safeParse(params.progress?.result).data : undefined;
    // Contributed Actions own the remedy that accompanies their typed refusal.
    const contributedRemedy = execution?.kind === 'action' && parseQualifiedPluginActionId(execution.actionId)
        ? reason?.code === 'observedHeadMoved' ? t('workflows.recovery.pullRequestHeadChanged')
            : reason?.message !== reason?.code ? reason?.message : undefined
        : undefined;
    // A contributed Action with its own message already provides the recovery guidance.
    // Older launch failures may instead carry only a known startup code.
    const startupRecovery = contributedRemedy === undefined
        ? presentSessionStartupFailureRecovery([runtimeIssue?.code, reason?.failureCause?.errorCode, reason?.code, reason?.message])
        : null;
    const headline = failed && params.progress?.reason
        ? describeWorkflowSavedContentAuthorshipProblem(params.progress.reason.code, recordedCause,
            params.progress.blockKind === 'root' ? 'run' : 'step')?.message
            ?? deploymentRefusal ?? (params.progress.reason.code === 'browser_request_unanswered' && params.progress.reason.message
            ? t('workflowSuites.unanswered', { request: params.progress.reason.message }) : null)
            ?? (params.progress.reason.code === 'browser_adapter_unavailable'
                || params.progress.reason.code === 'browser_runtime_provisioning_failed'
                || params.progress.reason.code.startsWith(BROWSER_UNAVAILABLE_REASON_PREFIX)
                || params.progress.reason.message?.startsWith(BROWSER_UNAVAILABLE_REASON_PREFIX)
                ? t('workflowSuites.browserUnavailable') : null)
            // The Browser owner can report a specific setup remedy for rules it couldn't install.
            ?? (params.progress.reason.code === 'browser_request_rules_unsupported'
                ? params.progress.reason.message && params.progress.reason.message !== ANSWERS_GONE_MESSAGE
                    ? params.progress.reason.message : t('workflowSuites.answersGone')
                : null)
            ?? (params.progress.reason.code === 'workflow_step_timeout'
                // The only cause kept beside the time limit: the step's agent could not be stopped.
                ? t(recordedCause ? 'workflows.recovery.stepTimedOutMayStillRun' : 'workflows.recovery.stepTimedOut') : null)
            ?? describeWorkflowStepEnding(params.progress)
            ?? describeWorkflowResultContractFailure(params.progress.reason.code)
            ?? readOtherPersonRefusalForViewV1(params.progress.reason.message)
            ?? describeWorkflowStepSignInRefusal(params.progress.reason.code, params.progress.reason.message)
            ?? describeWorkflowAccessRefusal(params.progress.reason.code, params.progress.reason.message)
            ?? presentPoolWithoutAccount(params.progress.reason.code, params.ownPoolName)
            ?? (params.run.origin.kind === 'direct' && params.progress.blockKind === 'step' && execution?.kind !== 'action'
                && params.progress.reason.code === 'content_unreadable' ? describeUnavailableWorkflowArtifactReference('skill') : null)
            ?? preparationFailure ?? (reviewSettingsRefusal ? t(reviewSettingsRefusal.messageKey) : null)
            ?? describeRecordedTransportFailure(params.progress.reason.code)
            // A classified cause keeps the transport failure under its outer disposition (for example a reset Start).
            ?? describeRecordedTransportFailure(params.progress.reason.failureCause?.errorCode ?? '')
            // The continued Session may live on another Machine than the Run's, so this names neither.
            ?? (execution?.kind !== 'action' && params.progress.blockKind === 'step' && params.progress.reason.code === 'machine_offline'
                ? t('session.machineOfflineCannotResume') : null)
            ?? (params.progress.reason.code === 'blocker_not_terminal'
                ? describeKnownWorkflowRunFailure(params.progress.reason.code, undefined, undefined, params.progress.result)?.message : null)
            // Private refusal details can identify the setting that needs review.
            ?? (reason?.details ? formatWorkflowReasonDetails(reason.details) : null)
            ?? (targetDiagnostic && targetDiagnostic.reason !== 'workspace_unavailable'
                ? nameMissingAgentProblem(describeWorkflowTargetUnavailableProblem(targetDiagnostic),
                    { name: params.machine?.name ?? null, canManage: false }).message : null)
            ?? describeWorkflowActionInputFailure(params.progress)
            ?? contributedRemedy
            ?? startupRecovery?.cause
            ?? startupReason
            ?? issue.summary
            ?? presentExecutionRunTeamCredentialFailure({ code: params.progress.reason.code, failureCause: recordedCause })
            ?? presentSessionStartupFailureCause(params.progress.reason.failureCause?.errorCode)
            ?? presentSessionStartupFailureCause(params.progress.reason.code, undefined, undefined,
                params.progress.reason.code === 'machine_target_not_current' ? params.progress.reason.message : undefined)
            // A step can also post to a Discussion; that refusal reads the same there. A step that only reads one posted nothing.
            ?? (params.progress.blockKind === 'root' || params.progress.reason.code === 'discussion_post_denied'
                || execution?.kind === 'action' && (execution.actionId === 'discussion.post' || execution.actionId === 'discussion.reply')
                ? describeRunPublicationFailure(params.progress.reason.code) : null)
            ?? describeDeploymentMoveStorageFailure(params.progress.reason.code, params.progress.result)
            ?? (execution?.kind === 'action' ? describeDeploymentVersionConflict(execution.actionId, params.progress.reason.code, params.progress.result) : null)
            ?? describeMachineRestartBlockedFailure(params.progress.reason.code, params.progress.result)
            // The recorded code says the Machine didn't answer; its known name says which one, offline or back since.
            ?? (params.machine !== undefined && isMachineUnreachableFailureCode(params.progress.reason.code)
                ? t('workflows.recovery.machineUnreachable', { machine: params.machine.name }) : null)
            ?? (params.progress.reason.failureCause?.errorCode === 'machine_isolation_sandbox_unavailable'
                ? describeKnownWorkflowRunFailure(params.progress.reason.failureCause.errorCode, undefined, params.machine?.name)?.message : null)
            ?? describeWorkflowWorkspaceProblem(params.progress.reason.code)?.message
            // The step's own sentence, else the Run's: whose access ended, not only that something was denied.
            ?? (params.progress.reason.code === 'credential_scope_denied'
                ? /\s/.test(reportedMessage ?? '') ? reportedMessage : describeKnownWorkflowRunFailure(params.progress.reason.code)?.message : null)
            // Source control's codes are broad; what the remote or the forge answered is the reason.
            ?? describeWorkflowScmFailure(params.progress.reason.code, reportedMessage, execution?.kind === 'action' ? execution.actionId : undefined)
            ?? (params.progress.reason.code === 'held_by_person'
                && execution?.kind === 'action' && execution.actionId === EXECUTION_RUN_START_ACTION_ID_V1
                ? reportedMessage : null)
            // A Workflow step has a worker's folder, not a Session's.
            ?? (params.progress.reason.code === 'artifact_source_forbidden' ? t('sessionWork.cameBack.notKept.outside') : null)
            ?? (resolveActionExecutionErrorMessage({
                    code: params.progress.reason.code,
                    failureCause: recordedCause,
                }, '')
                || presentActionFailureOutcome({
                    error: reportedMessage ?? params.progress.reason.failureCause?.errorCode ?? params.progress.reason.code,
                    errorCode: params.progress.reason.failureCause?.errorCode ?? params.progress.reason.code,
                    failureCause: params.progress.reason.failureCause,
                    details: params.progress.reason.details,
                }, 'workflowCheck').reason
                || reportedMessage || params.progress.reason.code)
        : null;
    const originCause = params.run.origin.kind === 'automation' ? params.run.origin.cause : undefined;
    // The failed classifier returned no answer. The Session still owns whether the request is open.
    const attentionClassifierFailed = invocation?.lifecycle !== 'outcome_uncertain'
        && originCause?.kind === 'trigger' && originCause.triggerKind === 'sessionLifecycle'
        && originCause.evidence.event === 'userActionRequired'
        && ((params.progress?.blockKind === 'step' && (reason?.failureCause !== undefined
            || runtimeIssue?.failureCause !== undefined || reason?.code === 'workflow_step_timeout' || reason?.code === 'invalid_result_contract'))
            || (params.progress?.blockKind === 'code' && reason?.code === 'schema_mismatch'));
    // A code no step reader knows may be one the Run's own reader explains. Unmapped codes remain technical facts;
    // the page and pane already own generic outcomes.
    const visibleHeadline = headline !== null && (headline === reason?.code || headline === runtimeIssue?.code)
        ? describeKnownWorkflowRunFailure(headline, undefined, params.machine?.name)?.message ?? null : headline;
    // The daemon can settle the Run before any authored step records a reason.
    const rootFailureCode = invocation?.lifecycle === 'failed' && invocation.parentRecordId === null
        && (params.progress === null || params.progress.blockKind === 'root') && reason === undefined
        ? params.run.errorCode : null;
    const rootMachineName = rootFailureCode === 'deployment_unavailable' ? params.machineName : params.machine?.name;
    const runProblem = rootFailureCode == null
        ? null : resolveWorkflowRunProblemPresentation(params.run, undefined, rootMachineName);
    const failureCause: WorkflowInvocationRecoveryPresentation['failureCause'] = failed && params.progress?.reason
        ? { kind: 'reported_failure', blockKind: params.progress.blockKind, code: params.progress.reason.code,
            message: reportedMessage,
            headline: attentionClassifierFailed
                ? [visibleHeadline, t('workflows.recovery.attentionStepNoAnswer')].filter(Boolean).join(' ')
                : visibleHeadline,
            reset: issue.reset,
            runtimeIssue: params.progress.reason.runtimeIssueV1 ?? null,
            ...(issue.providerKeyError ? { providerKeyRefused: true } : {}),
            diagnostics: params.progress.reason.failureCause ?? null,
            at: params.progress.timing?.finishedAt ?? null }
        : rootFailureCode != null && runProblem !== null
            ? { kind: 'reported_failure', blockKind: 'root', code: rootFailureCode,
                message: null, headline: runProblem.message, at: params.run.finishedAt }
            : invocation?.lifecycle === 'failed'
                ? { kind: 'cause_not_recorded' }
                : null;

    return {
        failureCause,
        usageLimitWait: usageLimitWaiting ? t('workflows.recovery.usageLimitWait') : null,
        remedy: failureCause?.kind === 'reported_failure'
            ? FAILURE_REMEDY_BY_REASON_CODE.get(failureCause.code) ?? null : null,
        repairGuidance: failureCause?.kind === 'reported_failure' ? startupRecovery?.repairGuidance ?? null : null,
        unavailableMachine,
        ...(params.recoveryReadPending ? { recoveryReadPending: true } : {}),
        canInspectExecution: params.run.availability.inspectExecution
            && params.progress?.execution !== undefined,
        canReattach: canOfferWorkflowInvocationReattach(params),
        // Retry and the selected conversation must both be eligible. The
        // authoring composer consumes these same exact choices for replacement input.
        canRetrySameConversation: retryable && !usageLimitWaiting
            && params.recoveryAvailability?.continueSameConversation.kind === 'available',
        canRetryFreshAgent: retryable && !usageLimitWaiting
            && params.recoveryAvailability?.continueFreshAgent.kind === 'available',
        canRetry: retryable && params.progress != null && params.progress.blockKind !== 'step',
        retryCausalInvocationIds,
        unavailableReasons: {
            reattach: params.recoveryAvailability?.reattach.kind === 'unavailable'
                ? params.recoveryAvailability.reattach.reason : null,
            retry: params.recoveryAvailability?.retry.kind === 'unavailable'
                ? params.recoveryAvailability.retry.reason : null,
            continueSameConversation: params.recoveryAvailability?.continueSameConversation.kind === 'unavailable'
                ? params.recoveryAvailability.continueSameConversation.reason : null,
            continueFreshAgent: params.recoveryAvailability?.continueFreshAgent.kind === 'unavailable'
                ? params.recoveryAvailability.continueFreshAgent.reason : null,
        },
        canContinuePrepared,
        canRestoreWorkspace,
        // Every workspace-unavailable cause reaches the same pair of offers, and
        // the reviewed new Run is the strictly worse one: it is offered only
        // when this Run cannot be restored at all, and never while the previous
        // input may still be running — no acknowledgement starts replacement
        // work while `workflow_outcome_unresolved` stands.
        canStartReviewedNewRun: workspaceUnavailable && !canRestoreWorkspace && !waitingForStop,
        canRunWithAnotherAgent: (params.progress?.reason?.code === 'target_unavailable'
            || isMachineAgentStartRefusalCode(params.progress?.reason?.failureCause?.errorCode)
            || isMachineAgentStartRefusalCode(params.progress?.reason?.code))
            && params.progress?.blockKind === 'step'
            && invocation?.lifecycle === 'failed'
            && params.run.workflowCustodyState === 'settled',
        preparedRecovery: params.progress?.recovery ?? null,
        requiresUncertaintyAcknowledgement: requiresUncertainPriorEffectsAcknowledgement(params),
        waitingForStop,
        remainingNotStartedSiblingCount,
        workspaceUnavailable,
        workspace,
    };
}

/**
 * A step's execution can fail on a transport error whose only record is the Node/HTTP client code and its
 * raw sentence ("timeout of 30000ms exceeded"). These codes are a closed, well-known set, so the person
 * reads what happened between the step and its Agent; the raw text stays in Technical details.
 */
const RECORDED_TRANSPORT_FAILURE_KEYS = {
    storage_unavailable: 'workflows.readState.storageTitle',
    ECONNABORTED: 'workflows.recovery.agentTimedOut',
    ETIMEDOUT: 'workflows.recovery.agentTimedOut',
    ECONNREFUSED: 'workflows.recovery.agentUnreachable',
    ENOTFOUND: 'workflows.recovery.agentUnreachable',
    EAI_AGAIN: 'workflows.recovery.agentUnreachable',
    EHOSTUNREACH: 'workflows.recovery.agentUnreachable',
    ECONNRESET: 'workflows.recovery.agentConnectionLost',
    EPIPE: 'workflows.recovery.agentConnectionLost',
    // The stored Session reply was altered by secret masking; the decode reason stays in Technical details.
    [WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE]: 'workflows.recovery.replySecretMasked',
} as const satisfies Readonly<Record<string, TranslationKeyNoParams>>;

function describeRecordedTransportFailure(code: string): string | null {
    const key = Object.hasOwn(RECORDED_TRANSPORT_FAILURE_KEYS, code)
        ? RECORDED_TRANSPORT_FAILURE_KEYS[code as keyof typeof RECORDED_TRANSPORT_FAILURE_KEYS] : undefined;
    return key === undefined ? null : t(key);
}

/**
 * The Run's own Discussion publication (its answer posted back where it was asked) failed. Its producer
 * records technical prose; the page says what happened to the answer, in the person's words.
 */
const RUN_PUBLICATION_FAILURE_KEYS = {
    approval_rejected: 'workflows.recovery.publicationDeclined',
    approval_canceled: 'workflows.recovery.publicationWithdrawn',
    discussion_post_denied: 'workflows.recovery.publicationRefused',
    discussion_not_found: 'workflows.recovery.publicationRefused',
    workflow_discussion_publication_unavailable: 'workflows.recovery.publicationUnavailable',
} as const satisfies Readonly<Record<string, TranslationKeyNoParams>>;

function describeRunPublicationFailure(code: string): string | null {
    const key = Object.hasOwn(RUN_PUBLICATION_FAILURE_KEYS, code)
        ? RUN_PUBLICATION_FAILURE_KEYS[code as keyof typeof RUN_PUBLICATION_FAILURE_KEYS] : undefined;
    return key === undefined ? null : t(key);
}

/** The page and its exact failure inspector consume one cause/recovery projection. */
/** The actions a host connects to the recovery choices; a choice exists only where its action does. */
export type WorkflowRecoveryChoiceHandlers = Readonly<Partial<Record<'onContinuePrepared' | 'onReattach' | 'onRetrySameConversation'
    | 'onRetryFreshAgent' | 'onRetry' | 'onRetryWithReplacement' | 'onRestoreWorkspace' | 'onStartReviewedNewRun' | 'onRunWithAnotherAgent', unknown>>>;

/** The choices this attempt really has: the recovery projection's answer, joined with the host's wiring. */
export function resolveWorkflowRecoveryChoices(recovery: WorkflowInvocationRecoveryPresentation, handlers: WorkflowRecoveryChoiceHandlers) {
    const prepared = recovery.canContinuePrepared && recovery.preparedRecovery !== null && handlers.onContinuePrepared !== undefined;
    const reattach = recovery.canReattach && handlers.onReattach !== undefined;
    const retrySame = recovery.canRetrySameConversation && handlers.onRetrySameConversation !== undefined;
    const retryFresh = recovery.canRetryFreshAgent && handlers.onRetryFreshAgent !== undefined;
    const retry = recovery.canRetry && handlers.onRetry !== undefined;
    const replacement = (recovery.canRetrySameConversation || recovery.canRetryFreshAgent) && handlers.onRetryWithReplacement !== undefined;
    const restore = recovery.workspaceUnavailable && recovery.canRestoreWorkspace && handlers.onRestoreWorkspace !== undefined;
    const reviewed = recovery.workspaceUnavailable && recovery.canStartReviewedNewRun && handlers.onStartReviewedNewRun !== undefined;
    const another = recovery.canRunWithAnotherAgent && handlers.onRunWithAnotherAgent !== undefined;
    // One primary: the first offered choice, in the order the lab ranks them; the rest stay secondary.
    const offered = ([
        ['prepared', prepared], ['reattach', reattach], ['same', retrySame], ['fresh', retryFresh], ['retry', retry],
        ['restore', restore], ['reviewed', reviewed], ['another', another],
    ] as const).filter(([, isOffered]) => isOffered).map(([choice]) => choice);
    const choiceOffered = offered.length > 0 || replacement;
    const awaitingChoices = recovery.recoveryReadPending === true
        && recovery.unavailableMachine == null && recovery.usageLimitWait == null;
    const noChoices = !(choiceOffered || awaitingChoices || recovery.workspaceUnavailable || recovery.waitingForStop
        || (recovery.remainingNotStartedSiblingCount ?? 0) > 0);
    // With nothing to choose yet, the one line saying when choices appear: a usage limit's reset, else the Machine's
    // return. The step's recovery card and the Run page (a phone, or no step open beside it) both read it.
    const gone = recovery.unavailableMachine?.gone;
    const waitLine = !noChoices ? null : gone ? t(gone.runAgainMakesNew ? 'cloudComputers.runComputerGone' : 'cloudComputers.runComputerGoneOnly')
        : recovery.usageLimitWait ?? (recovery.unavailableMachine && !recovery.unavailableMachine.ended
        ? t('workflows.recovery.choicesOnReconnect', { machine: recovery.unavailableMachine.name }) : null);
    return { prepared, reattach, retrySame, retryFresh, retry, replacement, restore, reviewed, another, offered, choiceOffered,
        awaitingChoices, noChoices, waitLine };
}

export type WorkflowRunFailurePresentation = Readonly<{
    invocationId: string;
    invocationLifecycle: WorkflowRunInvocationIndexV1['lifecycle'];
    /** A structural Run failure does not turn a completed child into a failed step. */
    step: Readonly<{ name: string; ordinal: string | null }> | null;
    recovery: WorkflowInvocationRecoveryPresentation;
}>;

export function canOpenWorkflowRunFailureInSideChat(
    state: WorkflowRunStateV1,
    failure: WorkflowRunFailurePresentation | null,
): boolean {
    return state === 'failed'
        || (state === 'interrupted' && failure?.invocationLifecycle === 'failed' && failure.step !== null);
}

/**
 * How a Run's outcome names its failed step: by the number its Map row carries, with the step's title kept for a
 * line of its own, so a long or truncated title never runs into the sentence ("Step 1 didn't finish."). A step
 * the Map does not number is named by its title, with no second line repeating it.
 */
export function describeWorkflowRunFailedStep(
    step: WorkflowRunFailurePresentation['step'],
): Readonly<{ reference: string; title: string | null }> | null {
    if (step === null) return null;
    return step.ordinal === null ? { reference: step.name, title: null }
        : { reference: t('workflows.run.stepNumber', { ordinal: step.ordinal }), title: step.name };
}

/**
 * Why a Run failed, as the one quiet line under its outcome: the recorded failure and any reported usage-limit
 * reset. The outcome above it already names the step, so the line does not.
 * Current connectivity never supplies historical cause, even when its timestamp precedes failure.
 */
export function formatWorkflowRunFailureCauseLine(
    failure: WorkflowRunFailurePresentation,
): string | null {
    const cause = failure.recovery.failureCause ?? null;
    const headline = cause?.kind === 'reported_failure' ? cause.headline
        : cause?.kind === 'cause_not_recorded' ? t('workflows.recovery.causeNotRecorded') : null;
    if (headline === null || headline === undefined || headline === '') return null;
    const reset = cause?.kind === 'reported_failure' ? cause.reset ?? null : null;
    const causeLine = [headline, reset].filter((part): part is string => part !== null && part !== '').join(' · ');
    return [causeLine, failure.recovery.repairGuidance].filter(Boolean).join(' ');
}

/** Prefer known failed work; interrupted structural attention still explains and recovers the Run. */
export function selectWorkflowRunFailureInvocation(params: Readonly<{
    invocations: readonly WorkflowRunInvocationIndexV1[];
    firstFailedInvocationId: string | null;
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    runState?: WorkflowRunStateV1;
}>): WorkflowRunInvocationIndexV1 | null {
    const first = params.invocations.find(row => row.id === params.firstFailedInvocationId && row.lifecycle === 'failed');
    // Empty or off-page discovery is not permission to substitute an unrelated loaded failure.
    if (!first) return params.runState === 'interrupted'
        ? params.invocations.find(row => row.lifecycle === 'needs_attention' || row.lifecycle === 'outcome_uncertain') ?? null
        : null;
    if (params.structure.get(first.id)?.isFrame !== true) return first;
    return params.invocations.find(row => row.lifecycle === 'failed' && params.structure.get(row.id)?.coverageKind === 'executable')
        ?? first;
}

export function projectWorkflowRunFailure(params: Parameters<typeof projectWorkflowInvocationRecovery>[0] & Readonly<{
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    projection: WorkflowFlowProjection | null;
}>): WorkflowRunFailurePresentation | null {
    const invocation = params.invocation;
    if (invocation === null || invocation.runId !== params.run.id
        || (invocation.lifecycle !== 'failed' && invocation.lifecycle !== 'needs_attention'
            && invocation.lifecycle !== 'outcome_uncertain' && invocation.lifecycle !== 'waiting_for_review'
            && invocation.lifecycle !== 'waiting_for_approval')) return null;
    return {
        invocationId: invocation.id,
        invocationLifecycle: invocation.lifecycle,
        step: projectWorkflowRunFailedStep({ invocation, structure: params.structure, projection: params.projection }),
        recovery: projectWorkflowInvocationRecovery(params),
    };
}

/**
 * The authored step a failure row belongs to, with the number its Map row carries. The Run's failure and, while that
 * failure is still being looked up, the Run's headline both read it, so the headline names the step the Map marks.
 * A structural Run failure does not turn a completed child into a failed step.
 */
export function projectWorkflowRunFailedStep(params: Readonly<{
    invocation: WorkflowRunInvocationIndexV1;
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    projection: WorkflowFlowProjection | null;
}>): WorkflowRunFailurePresentation['step'] {
    const entry = params.structure.get(params.invocation.id);
    const node = entry?.nodeId == null ? null : params.projection?.nodesById.get(entry.nodeId);
    return !entry?.isFrame && node ? { name: node.label, ordinal: node.stepOrdinal ?? null } : null;
}

export function formatWorkflowRunStateLabel(run: Parameters<typeof describeWorkflowRunState>[0]): string {
    return describeWorkflowRunState(run).label;
}

/**
 * Where a Run came from. A direct Run's originating Session is provenance only:
 * its absence never makes the Run unavailable.
 */
export function formatWorkflowRunOriginLabel(
    origin: WorkflowRunSummaryV1['origin'],
    conversationTrigger?: AutomationRunCauseLabelContext['conversationTrigger'],
): string {
    if (origin.kind === 'automation') {
        return origin.cause ? formatAutomationRunCauseLabel(origin.cause, { conversationTrigger }) : t('workflows.run.origin.automation');
    }
    return origin.originSessionId
        ? t('workflows.run.origin.fromSession')
        : t('workflows.run.origin.direct');
}

/**
 * The outcome sentence.
 *
 * A `succeeded` Run whose loaded children include failures reads **Done with
 * failures**, which is a composition of real children rather than a second
 * terminal state. A nonterminal Run states what it is waiting on instead of
 * claiming a result.
 */
/**
 * The first loaded item that needs the person, named by its authored step. A
 * Wait-for-you step is waiting for *you*; every other hold is waiting for your
 * review (07 §6.1, §6.2).
 */
/** `waitsForApproval`: the step waits on a request the person decides (an invitation, an Action), not a result to review. */
export type WorkflowRunAttentionLead = Readonly<{
    step: string;
    waitForYou: boolean;
    waitsForApproval?: boolean;
    /** Complete loaded result-review holds; absent while history is partial. */
    reviewCount?: number;
}>;

const definitionBlocksByIdCache = new WeakMap<WorkflowDefinitionV1, ReadonlyMap<string, WorkflowBlock>>();

function indexWorkflowDefinitionBlocks(definition: WorkflowDefinitionV1): ReadonlyMap<string, WorkflowBlock> {
    let cached = definitionBlocksByIdCache.get(definition);
    if (cached) return cached;
    const byId = new Map<string, WorkflowBlock>();
    for (const block of walkWorkflowBlocks(definition.blocks)) {
        byId.set(block.id, block);
    }
    definitionBlocksByIdCache.set(definition, byId);
    return byId;
}

/** The Workflow an occurrence stands in: the Run's own, or the one its innermost call opened. */
function readCalledWorkflowDefinition(root: WorkflowDefinitionV1, frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>> | undefined,
    occurrence: WorkflowInvocationStructureEntry['occurrence']): WorkflowDefinitionV1 | undefined {
    let definition: WorkflowDefinitionV1 | undefined = root;
    for (const coordinate of occurrence) {
        if (coordinate.kind !== 'workflow' || !definition) continue;
        const call = indexWorkflowDefinitionBlocks(definition).get(coordinate.blockId);
        definition = call?.kind === 'workflow' ? frozenChildren?.[call.workflowRef] : undefined;
    }
    return definition;
}

/**
 * A step with an unknown outcome ends the Run at once, so what always runs at the end was never entered: neither the
 * Run's own steps nor those of the test it stood in. Only the complete history shows that none of them has a record.
 */
function leftOutWorkflowEndSteps(params: Parameters<typeof formatWorkflowRunConsequenceSentence>[0]): boolean {
    const { definition: root, structure, invocations } = params;
    if (!root || params.historyComplete !== true) return false;
    return invocations.some((row) => {
        const entry = structure.get(row.id);
        if (!entry?.blockId || entry.isFrame && entry.blockId !== '$root') return false;
        const definition = entry.blockId === '$root' ? root : row.lifecycle !== 'outcome_uncertain' ? undefined
            : readCalledWorkflowDefinition(root, params.frozenChildren, [...entry.occurrence, { kind: 'workflow', blockId: entry.blockId }]);
        const endSteps = definition?.alwaysAtEnd;
        return !!endSteps?.length && invocations.every((member) => {
            if (member.parentRecordId !== row.id) return true;
            const blockId = structure.get(member.id)?.blockId;
            return blockId != null && !endSteps.some((step) => step.id === blockId);
        });
    });
}

/** The quiet second outcome line, derived from frozen structure and exact live rows. */
export function formatWorkflowRunConsequenceSentence(params: Readonly<{
    run: WorkflowRunSummaryV1;
    definition: WorkflowDefinitionV1 | null;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    historyComplete?: boolean;
    machineReachable?: boolean;
}>): string | null {
    if (params.run.state === 'outcome_uncertain') {
        return leftOutWorkflowEndSteps(params) ? t('workflows.run.endStepsNotRunSentence') : null;
    }
    if (!params.definition || params.machineReachable === false
        || (params.run.state !== 'running' && params.run.state !== 'claimed')) return null;
    // Select current physical attempts before looking at lane states. A prior held/failed attempt
    // is history, and cannot make a successfully retried lane appear blocked again.
    const rows = [...indexCurrentWorkflowInvocationSlots(params.invocations).values()].filter(row => row.lifecycle !== 'superseded');
    const children = new Map<string, WorkflowRunInvocationIndexV1[]>();
    for (const row of rows) {
        if (row.parentRecordId === null) continue;
        const siblings = children.get(row.parentRecordId) ?? [];
        siblings.push(row);
        children.set(row.parentRecordId, siblings);
    }
    for (const row of rows) {
        const entry = params.structure.get(row.id);
        if (!entry?.blockId || entry.isFrame || row.lifecycle !== 'running') continue;
        const definition = readCalledWorkflowDefinition(params.definition, params.frozenChildren, entry.occurrence);
        if (!definition) continue;
        const block = indexWorkflowDefinitionBlocks(definition).get(entry.blockId);
        if (block?.kind !== 'parallel') continue;
        const branchFrames = children.get(row.id) ?? [];
        const branchFrameByOrdinal = new Map<string, WorkflowRunInvocationIndexV1>();
        for (const candidate of branchFrames) {
            if (candidate.memberOrdinal !== null) branchFrameByOrdinal.set(candidate.memberOrdinal, candidate);
        }
        const runningLanes: string[] = [];
        let intervention = false;
        let failure = false;
        let unresolved = false;
        for (const [ordinal, branch] of block.branches.entries()) {
            const frame = branchFrameByOrdinal.get(String(ordinal));
            if (!frame) continue;
            const descendants = [frame];
            let live = false;
            for (let index = 0; index < descendants.length; index += 1) {
                const descendant = descendants[index]!;
                const lifecycle = descendant.lifecycle;
                intervention ||= lifecycle === 'waiting_for_review' || lifecycle === 'waiting_for_approval' || lifecycle === 'needs_attention';
                failure ||= lifecycle === 'failed';
                unresolved ||= lifecycle === 'cancel_requested' || lifecycle === 'cancelled' || lifecycle === 'outcome_uncertain';
                live ||= params.structure.get(descendant.id)?.coverageKind === 'executable'
                    && (lifecycle === 'running' || lifecycle === 'admitting');
                descendants.push(...(children.get(descendant.id) ?? []));
            }
            if (live) runningLanes.push(branch.name?.trim() || t('workflows.page.inspector.lane', { position: ordinal + 1 }));
        }
        // A fail-stop join will not release its successor after a failed lane. Unknown effects and
        // stop requests also do not support a promise about what will run next.
        if (!runningLanes.length || (!intervention && !failure) || unresolved
            || (failure && block.failurePolicy === 'fail_stop')) continue;
        const draft = { ...definition, name: '' };
        const listRef = findWorkflowBlockListRef(draft, block.id);
        const siblings = listRef ? getWorkflowBlockList(draft, listRef) : null;
        const next = siblings?.[siblings.findIndex(candidate => candidate.id === block.id) + 1];
        const nextRow = row.parentRecordId === null ? undefined : children.get(row.parentRecordId)?.find(candidate =>
            candidate.memberOrdinal === (BigInt(row.memberOrdinal) + 1n).toString());
        return [t('workflows.run.consequenceLanes', { lanes: runningLanes }),
            params.historyComplete === true && branchFrames.length === block.branches.length && next
                && (!nextRow || nextRow.lifecycle === 'pending' || nextRow.lifecycle === 'waiting_for_capacity')
                ? t('workflows.run.consequenceJoin', { step: workflowBlockReferenceLabel(next), count: block.branches.length }) : null,
        ].filter(Boolean).join(' ');
    }
    return null;
}

/** What a finished Machine setup installed: the summary line, and each package it names. */
export type WorkflowSetupOutcome = Readonly<{ label: string; packages: readonly string[] }>;

/**
 * Names what finished Setup steps installed ("Installed sl on NODE3", "Installed 3 packages"), from the
 * Setup input the Run froze when it started; the step's own result carries only its operation. The frozen
 * leaf's reader (the same one that titles the Run) says nothing unless every change is a package install,
 * so anything else keeps the Run's ordinary wording.
 */
export function describeWorkflowSetupOutcome(params: Readonly<{
    blocks: readonly WorkflowBlock[];
    machine: Readonly<{ id: string; name: string }> | null;
}>): WorkflowSetupOutcome | null {
    if (params.blocks.length === 0) return null;
    const packages: string[] = [];
    let onMachine = params.machine !== null;
    for (const block of params.blocks) {
        const installed = readWorkflowSetupInstallPackagesV1(block)?.installs;
        if (installed === undefined) return null;
        for (const name of installed) if (!packages.includes(name)) packages.push(name);
        const machineId = block.kind === 'action' && block.input.machineId?.kind === 'literal' ? block.input.machineId.value : null;
        if (machineId !== params.machine?.id) onMachine = false;
    }
    // Nothing was missing, so nothing was installed: the Run keeps its ordinary wording.
    if (packages.length === 0) return null;
    const machine = onMachine ? params.machine?.name : undefined;
    return {
        label: packages.length === 1
            ? t('workflows.run.setupInstalledOne', { name: packages[0]!, machine })
            : t('workflows.run.setupInstalledMany', { count: packages.length, machine }),
        packages,
    };
}

export function formatWorkflowRunOutcomeSentence(params: Readonly<{
    run: WorkflowRunSummaryV1;
    coverage: WorkflowRunCoverage;
    historyComplete?: boolean;
    attention?: WorkflowRunAttentionLead | null;
    /** A loaded running leaf, including its exact occurrence when repeated. */
    runningStep?: string | null;
    cancelRequested?: boolean;
    /** Exact failed occurrence, named from the frozen definition rather than selection. */
    failure?: Readonly<{ step: string; lifecycle?: WorkflowRunInvocationIndexV1['lifecycle'] }> | null;
    /**
     * Reachability qualifies pending Stop custody. The Machine name can also
     * identify the assigned Machine in a settled cleanup outcome.
     */
    machine?: Readonly<{ name: string; reachable?: boolean; status?: WorkStatusPresentation }>;
    /** Steps the page shows as finished. The authored progress counts a step inside a loop only once the loop ends. */
    finishedSteps?: number;
    /** What the Run's Setup steps installed, when the Run is a Machine setup. */
    setup?: WorkflowSetupOutcome | null;
    loopOutcome?: WorkflowLoopOutcomeV1 | null;
    catalogRef?: string | null;
    dateWait?: WorkflowRunDateWait | null;
    /** Waits their date ended, by the outcome each one had. */
    datedWaits?: Readonly<{ settled: number; unansweredAt: readonly string[] }>;
}>): string {
    const { run, coverage } = params;
    if (run.state === 'cancelled' && run.errorCode === WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1) {
        return t('workflows.run.stoppedByMachineOwner');
    }
    if (run.state === 'cancelled' && run.errorCode === WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1) {
        return t('workflows.run.cleanupSkippedOffline', { machine: params.machine?.name });
    }
    if (run.state === 'cancelled' || run.state === 'outcome_uncertain') {
        const machine = { machine: params.machine?.name };
        const problem = resolveWorkflowRunProblemPresentation(run, undefined, machine.machine);
        if (problem !== null) return problem.message;
        if (run.errorCode === WORKFLOW_RUN_MACHINE_HOURS_USED_V1) return t('workflows.run.machineHoursUsed', machine);
        if (run.errorCode === WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1) return t('workflows.run.machineTimeLimit', machine);
        if (run.errorCode === 'spend_limit_reached' || run.errorCode === 'plan_lapsed') {
            return t(`session.startFailure.cause.${run.errorCode}`);
        }
    }
    if (isWorkflowRunStopPending({ ...run, cancelRequested: params.cancelRequested })) {
        return describeWorkflowRunState(run.state, { workflowCustodyState: run.workflowCustodyState,
            cancelRequested: params.cancelRequested, machineReachable: params.machine?.reachable,
            machineName: params.machine?.name }).label;
    }
    // "Completed work is kept" only when a step is known to have finished. Complete history with nothing finished says
    // so instead, and while the history is still opening the Run claims neither.
    const nothingFinished = params.historyComplete !== false && coverage.coverage === 'complete'
        && coverage.observedLeafCounts.completed === 0;
    const workKept = !nothingFinished && (coverage.observedLeafCounts.completed > 0 || (run.stepProgress?.completed ?? 0) > 0);
    // The accepted Run and its opened result own outcomes. A live Machine
    // observation owns contact/recovery, never a replacement outcome sentence.
    if (run.state === 'failed') {
        if (params.failure) {
            return workKept ? t('workflows.run.failedStepSentence', { step: params.failure.step })
                : t('workflows.run.failedStepOnlySentence', { step: params.failure.step });
        }
        return workKept ? t('workflows.run.failedSentence')
            : nothingFinished ? t('workflows.run.nothingFinishedSentence')
                : formatWorkflowRunStateLabel({ state: run.state, errorCode: run.errorCode });
    }
    // An interrupted Run says what stopped and that finished work is kept (07 §6.1).
    if (run.state === 'interrupted') {
        if (params.failure?.lifecycle === 'failed') {
            return workKept ? t('workflows.run.failedStepSentence', { step: params.failure.step })
                : t('workflows.run.failedStepOnlySentence', { step: params.failure.step });
        }
        if (params.failure) {
            return workKept ? t('workflows.run.interruptedStepSentence', { step: params.failure.step })
                : t('workflows.run.interruptedStepOnlySentence', { step: params.failure.step });
        }
        return workKept ? t('workflows.run.interruptedSentence')
            : nothingFinished ? t('workflows.run.nothingFinishedSentence') : formatWorkflowRunStateLabel(run.state);
    }
    if (run.state === 'succeeded') {
        const loopEnd = coverage.knownFailure ? null : formatWorkflowLoopEnd(params.loopOutcome, params.catalogRef);
        if (loopEnd !== null) return loopEnd;
        // A loaded page is not necessarily complete history. Until the cursor is
        // exhausted, neither the success count nor the absence of failures is
        // authoritative, so keep terminal copy deliberately neutral.
        if (params.historyComplete === false || coverage.coverage === 'partial') {
            return coverage.knownFailure ? t('workflows.runState.completed_with_failures') : formatWorkflowRunStateLabel(run.state);
        }
        if (coverage.knownFailure) return t('workflows.runState.completed_with_failures');
        // Count completed runtime occurrences. Authored progress still tells us
        // whether the Run skipped any paths, when retained counters include it.
        const completed = coverage.observedLeafCounts.completed;
        const progress = run.stepProgress;
        // A settled Run's skipped steps are the paths it did not need (the map folds them under "Not taken"), so
        // the outcome counts what finished and says the rest were not needed, never "13 finished; 44 skipped".
        // A Wait its date ended was reached, never an untaken path.
        const waits = params.datedWaits;
        if (progress && waits && waits.settled > 0 && progress.skipped === waits.settled) {
            return waits.unansweredAt.length === 0 ? t('workflows.run.completedCount', { count: completed + waits.settled })
                : waits.settled === 1 ? t('workflows.review.completedWithoutAnswer', { time: formatWorkflowWaitTime(waits.unansweredAt[0]!) })
                    : formatWorkflowRunStateLabel(run.state);
        }
        return progress
            ? progress.skipped !== undefined && progress.skipped > 0
                ? t('workflows.run.completedRestNotNeeded', { completed })
                : progress.skipped === 0 && progress.completed === progress.total
                    ? params.setup ? t('workflows.run.setupInstalledSentence', { summary: params.setup.label })
                        : t('workflows.run.completedCount', { count: completed })
                    : formatWorkflowRunStateLabel(run.state)
            : formatWorkflowRunStateLabel(run.state);
    }
    if (params.dateWait != null) return params.dateWait.until === null ? t('workStatus.words.waiting') : describeDatedWait(params.machine);
    // Without the held step, name neither an occurrence nor a kind of decision.
    if (!params.attention && (run.state === 'waiting_for_review'
        || run.attentionRequired === true && (run.state === 'queued' || run.state === 'claimed'))) {
        return t('workflows.run.waitingSentence');
    }
    if (params.attention && (run.state === 'queued' || run.state === 'claimed' || run.state === 'running' || run.state === 'waiting_for_review')) {
        if (params.attention.waitsForApproval === true) {
            return t('workflows.run.attentionApprovalSentence', { step: params.attention.step });
        }
        if (run.state === 'waiting_for_review' && !params.attention.waitForYou) {
            const sentence = t('workflows.run.parkedReviewSentence');
            return params.attention.reviewCount === undefined ? sentence
                : `${sentence} ${t('workflows.run.parkedReviewCount', { count: params.attention.reviewCount })}`;
        }
        if (params.attention.waitForYou && params.attention.step === t('workflows.page.blocks.waitTitle')) {
            return t('workflows.review.waitBody');
        }
        return params.attention.waitForYou
            ? t('workflows.run.attentionWaitSentence', { step: params.attention.step })
            : t('workflows.run.attentionReviewSentence', { step: params.attention.step });
    }
    // Nothing runs while its computer sleeps or changes state, whichever step it had reached.
    const onMachine = params.machine?.status;
    if ((run.state === 'running' || run.state === 'claimed') && onMachine) {
        if (onMachine.state === 'stopped') return t('workflows.run.machineAsleepSentence', { machine: params.machine!.name });
        if (onMachine.state === 'starting' || onMachine.state === 'stopping') return onMachine.word;
    }
    if (run.state === 'running') {
        const progress = describeWorkflowRunUnboundedLoopProgress(run.stepProgress);
        if (params.runningStep) {
            const step = t('workflows.run.runningStepSentence', { step: params.runningStep });
            return progress === null ? step : `${step} · ${progress}`;
        }
        return progress ?? formatWorkflowRunStateLabel('running');
    }
    // A stopped Run says how far it got, from the server's authored progress the Run row also reads
    // (DESIGN-15 R9); unlike a success count it does not depend on the loaded history pages.
    if (run.state === 'cancelled' && run.stepProgress) {
        // A stopped Run whose steps failed says that, from the same coverage the step rows read, rather than only how
        // few finished beside a step marked Failed (FIN-DESIGN-ACCEPT-9 X4). A partly loaded history cannot count them.
        if (params.historyComplete !== false && coverage.coverage === 'complete' && coverage.observedLeafCounts.failed > 0) {
            return t('workflows.run.stoppedFailedCount', { count: coverage.observedLeafCounts.failed });
        }
        const progress = describeWorkflowRunUnboundedLoopProgress(run.stepProgress);
        if (progress !== null) return progress;
        // A loop stopped part-way still says which of its items finished, so an answer that arrived
        // never reads as "nothing finished".
        const loop = run.stepProgress.currentLoop;
        const completed = Math.max(run.stepProgress.completed, params.finishedSteps ?? 0);
        return loop && loop.completed > 0
            ? t('workflows.run.stoppedCountWithItems', {
                completed, total: run.stepProgress.total,
                itemsCompleted: loop.completed, itemsTotal: loop.total,
            })
            : t('workflows.run.stoppedCount', { completed, total: run.stepProgress.total });
    }
    if (run.state === 'pause_requested') return t('workflows.run.pausePending');
    if (run.state === 'paused') return t('workflows.run.paused');
    if (run.state === 'claimed' && coverage.observedLeafCounts.completed > 0) return formatWorkflowRunStateLabel('running');
    return formatWorkflowRunStateLabel(run.state);
}

/** A Run parked on a Wait only its date ends; `until` is null until its step is loaded. */
export type WorkflowRunDateWait = Readonly<{ until: string | null }>;

/** What happens at the date of a Wait only its date ends: the Run goes on, once its computer is there. */
function describeDatedWait(machine: Readonly<{ name: string; reachable?: boolean }> | null | undefined): string {
    return machine?.reachable === false ? t('workflows.review.waitGoesOnThenOffline', { machine: machine.name }) : t('workflows.review.waitGoesOnThen');
}

/**
 * Why a selected invocation is waiting or was skipped, stated from its
 * canonical facts only — its public lifecycle and the coordinator's closed
 * reason code. A cause those facts do not establish is not stated, so a row
 * never reads as waiting on something the runtime did not report.
 */
export function describeWorkflowInvocationCause(params: Readonly<{
    lifecycle: WorkflowInvocationLifecycleV1 | null;
    reasonCode: string | null;
    reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details'];
    /** The invocation's authored block label, resolved against the frozen definition. */
    blockLabel: string | null;
    /** An uncertain step is said by its kind: an Agent step or an Action (07 §6.2). */
    blockKind?: WorkflowProgressEnvelopeV1['blockKind'] | undefined;
    execution?: WorkflowProgressEnvelopeV1['execution'] | undefined;
    wait?: WorkflowProgressEnvelopeV1['wait'];
    poolCapacityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
    roomWaitMachines?: WorkflowRoomWaitMachines;
    machine?: Readonly<{ name: string; reachable?: boolean }> | null;
}>): string | null {
    if (params.lifecycle === 'waiting_for_review' && params.wait?.dateOnly) return describeDatedWait(params.machine);
    if (params.lifecycle !== null && params.wait?.waitEndsAt !== undefined
        && workflowWaitDateSettlementReasonV1(params.lifecycle, params.wait) === 'wait_expired') {
        return t('workflows.review.noAnswerBy', { time: formatWorkflowWaitTime(params.wait.waitEndsAt) });
    }
    if (params.lifecycle === 'waiting_for_capacity') return params.poolCapacityWait === undefined ? t('workflows.run.capacityOccupied')
        : describeWorkflowRoomWaitReason(params.poolCapacityWait, params.roomWaitMachines);
    if (params.lifecycle === 'outcome_uncertain' && params.blockLabel !== null) {
        if (params.blockKind === 'action') return t('workflows.recovery.uncertainAction', { action: params.blockLabel });
        if (params.blockKind === 'step') return t('workflows.recovery.uncertainEffects', { block: params.blockLabel });
    }
    if (params.reasonDetails && ('kind' in params.reasonDetails
        ? params.reasonCode === 'target_unavailable'
        : params.reasonDetails.code === params.reasonCode || params.reasonCode === 'conversation_workspace_mismatch')) {
        return formatWorkflowReasonDetails(params.reasonDetails);
    }
    if (params.lifecycle === 'skipped' && params.reasonCode !== null) {
        const ending = describeWorkflowStepEnding({ reason: { code: params.reasonCode }, execution: params.execution });
        if (ending !== null) return ending;
    }
    if (params.lifecycle === 'skipped' && params.reasonCode === 'no_changes_in_scope') return t('reviewWalkthrough.detail.noChangesToReview');
    if (params.lifecycle === 'skipped' && params.reasonCode === 'condition_false' && params.blockLabel !== null) {
        return t('workflows.condition.skippedReason', { block: params.blockLabel });
    }
    return null;
}

/**
 * The label shown on the Run's status pill: the terminal composition when the
 * children warrant it, otherwise the canonical state label.
 */
/** Whether a Run's outcome is its hold, rather than something of its own such as stopping. */
export function workflowRunOutcomeIsAttention(params: Readonly<{
    state: WorkflowRunStateV1;
    cancelRequested?: boolean;
    workflowCustodyState?: WorkflowRunSummaryV1['workflowCustodyState'];
    inAttentionWindow?: boolean;
    coverage?: WorkflowRunCoverage;
    dateWait?: WorkflowRunDateWait | null;
}>): boolean {
    if (isWorkflowRunStopPending(params) || params.dateWait != null) return false;
    return params.state === 'running' && params.coverage?.approvalOnly === true
        || params.state === 'waiting_for_review'
        || ((params.state === 'queued' || params.state === 'claimed') && params.inAttentionWindow === true);
}

export function formatWorkflowRunOutcomeLabel(params: Readonly<{
    state: WorkflowRunStateV1;
    errorCode?: WorkflowRunSummaryV1['errorCode'];
    startWaitReason?: WorkflowRunSummaryV1['startWaitReason'];
    coverage: WorkflowRunCoverage;
    historyComplete?: boolean;
    cancelRequested?: boolean;
    workflowCustodyState?: WorkflowRunSummaryV1['workflowCustodyState'];
    machineReachable?: boolean;
    machineName?: string | null;
    machineNamePending?: boolean;
    computerStart?: string | null;
    machineStatus?: WorkStatusPresentation | null;
    viewerCanAct?: boolean;
    /** Membership in the canonical attention window, independent of its step kinds. */
    inAttentionWindow?: boolean;
    /**
     * True when every loaded item the parked Run waits on is a Wait-for-you
     * step: the Run is then waiting for you, not for your review.
     */
    waitingOnlyForYou?: boolean;
    /** Every step the Run waits on asks a question. */
    waitsForAnswer?: boolean;
    dateWait?: WorkflowRunDateWait | null;
    loopOutcome?: WorkflowLoopOutcomeV1 | null;
    catalogRef?: string | null;
}>): string {
    if (isWorkflowRunStopPending(params)) return describeWorkflowRunState(params.state, params).label;
    if (params.dateWait != null) return params.dateWait.until === null ? t('workStatus.words.waiting')
        : t('workflows.review.waitingUntil', { time: formatWorkflowWaitTime(params.dateWait.until) });
    if (workflowRunEndShowsFailedSteps(params.state) && params.coverage.knownFailure) {
        return t('workflows.runState.completed_with_failures');
    }
    const loopEnd = params.state === 'succeeded' ? formatWorkflowLoopEnd(params.loopOutcome, params.catalogRef) : null;
    if (loopEnd !== null) return loopEnd;
    if (params.state === 'running' && params.coverage.approvalOnly === true) {
        if (params.viewerCanAct !== false && params.waitsForAnswer) return t('tools.askUserQuestion.trayWaits');
        return describeWorkflowRunState(params.state, { approvalOnly: true, viewerCanAct: params.viewerCanAct }).label;
    }
    if (workflowRunOutcomeIsAttention(params)) {
        return describeWorkflowRunState(params.state, {
            // Until the held items are known, the Run only waits; "your review" would name a kind of hold
            // nothing has read yet (DESIGN-16 D10).
            word: params.viewerCanAct === false ? workflowRunWaitingWord()
                : params.waitingOnlyForYou !== false || params.inAttentionWindow !== true
                ? t('workflows.review.waitTitle')
                : t('workflows.runState.waiting_for_review'),
            viewerCanAct: params.viewerCanAct,
            inAttentionWindow: params.inAttentionWindow,
        }).label;
    }
    const state = params.state === 'claimed' && params.coverage.observedLeafCounts.completed > 0 ? 'running' : params.state;
    const startWaitReason = params.state === 'running' ? params.startWaitReason : undefined;
    return describeWorkflowRunState({ state, startWaitReason, errorCode: params.errorCode }, {
        machineStatus: params.machineStatus, machineName: params.machineName,
        machineNamePending: params.machineNamePending, computerStart: params.computerStart,
        ...(state === 'queued' || state === 'claimed' ? { machineReachable: params.machineReachable } : {}),
    }).label;
}

/**
 * Run detail says its status once, as the first words of the outcome line
 * (07 §3, §6.1): "{word} — {sentence}". A sentence that already opens with the
 * word is the line on its own.
 */
export function formatWorkflowRunOutcomeLine(params: Readonly<{ word: string; sentence: string }>): string {
    return params.sentence.startsWith(params.word)
        ? params.sentence
        : t('workflows.run.outcomeLine', { word: params.word, sentence: params.sentence });
}

/**
 * Whether this mounted detail instance just watched the Run transition from a
 * nonterminal state to authoritative success.
 *
 * The completion moment is keyed to that observed transition, not to a refresh
 * or a remount, so re-entering a finished Run never replays it and no "already
 * played" state has to be persisted.
 */
export function isObservedCompletionTransition(params: Readonly<{
    previousState: WorkflowRunStateV1 | null;
    nextState: WorkflowRunStateV1;
}>): boolean {
    if (params.previousState === null) return false;
    if (isTerminalWorkflowRunState(params.previousState)) return false;
    return params.nextState === 'succeeded';
}

type QuietSkippedRunFacts = Pick<WorkflowRunSummaryV1, 'skippedSummary' | 'observedAgentTurns' | 'stepProgress' | 'stepProgressCurrentness'>;

/** Use the Run summary to present a quiet outcome before its detail is opened: a skipped Run, or one whose answer never reached its chat. */
export function readQuietWorkflowRunRowSubtitle(
    summary: (QuietSkippedRunFacts & Pick<WorkflowRunSummaryV1, 'state' | 'answerUndelivered' | 'skippedReason' | 'errorCode' | 'where' | 'hasFailedSteps'>) | null | undefined,
    machineLabel?: string | null,
): string | null {
    // The status already says that steps failed; a quiet reason would hide it.
    if (summary?.hasFailedSteps && workflowRunEndShowsFailedSteps(summary.state)) return null;
    if (summary?.answerUndelivered) return t('workflows.list.answerUndelivered');
    const skippedReason = summary?.skippedReason ?? summary?.errorCode;
    return summary?.state === 'skipped' && skippedReason != null
        ? formatQuietSkippedRunRowSubtitle({ ...summary, skippedReason,
            sessionPlacement: summary.where?.sessionPlacement, machineLabel })
        : null;
}

/** Shared copy for a quiet outcome. */
export function formatQuietSkippedRunRowSubtitle(params: QuietSkippedRunFacts & Readonly<{
    skippedReason?: string | null;
    sessionPlacement?: NonNullable<WorkflowRunSummaryV1['where']>['sessionPlacement'] | null;
    machineLabel?: string | null;
}>): string {
    let outcome: string;
    switch (params.skippedReason) {
        case 'unchanged': outcome = t('workflows.triggers.row.skippedUnchanged'); break;
        case 'overlap_coalesced': outcome = t('workflows.triggers.row.skippedForOpenRun'); break;
        case 'stale': outcome = t('workflows.triggers.row.skippedStale'); break;
        case 'abstain': outcome = t('workflows.triggers.row.skippedAbstained'); break;
        case 'source_unavailable': outcome = t('workflows.triggers.row.skippedSourceUnavailable'); break;
        case 'bot_paused': outcome = t('workflows.problem.botPaused'); break;
        case WORK_SPENDING_LIMIT_REACHED_V1: outcome = t('stayInCharge.limitMonthlySkipped'); break;
        case 'no_matching_tests': outcome = t('workflows.problem.noMatchingTests'); break;
        case 'no_work':
        default: {
            const detailsUnavailable = params.stepProgress === null && !params.stepProgressCurrentness;
            outcome = describeQuestionAnswerRefusal(params.skippedSummary) ?? (params.skippedSummary?.trim() || t(detailsUnavailable
                ? 'tools.workflowActivityView.unavailable' : 'workflows.triggers.row.skippedNothingToDo'));
        }
    }
    if (params.observedAgentTurns !== undefined) {
        outcome = [outcome.replace(/\.\s*$/u, ''),
            t('workflows.triggerRunFold.observedAgentTurns', { count: params.observedAgentTurns })].join(' · ');
    }
    if (isWorkflowSandboxSessionPlacement(params.sessionPlacement ?? undefined)) {
        return `${outcome.replace(/\.\s*$/u, '')} · ${t('workflows.run.stepIo.codeSandboxNote').replace(/\.\s*$/u, '')}`;
    }
    const machine = params.machineLabel?.trim();
    // Missing placement follows Machine policy; a host id alone does not say where compute ran.
    return params.sessionPlacement?.kind === 'machine' && machine
        ? `${outcome} · ${t('workflows.triggers.editor.runsOn')} ${machine}` : outcome;
}
