import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { isActionOutcomeUnknownErrorCodeV1, readActionFailureCauseV1, readActionFailurePresentationV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDatabaseChangeNotAppliedV1 } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { LIVE_CLI_APPROVAL_DECIDE_METHOD, type ApprovalExecutionV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ApprovalStaleFailureDetailsSchema } from '@happier-dev/protocol/approvals/approvalStaleReason';
import { FILESYSTEM_WRITE_GUARD_ERROR_CODES } from '@happier-dev/protocol/machines/filesystemFailure';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { HappyError } from '@/utils/errors/errors';
import { readMachineAvailabilityReason, resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { t } from '@/text';
import { ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';
import { readProviderRefusalCodeV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { describeFileOutsideSessionFolder, presentActionExecutionFailure, readRuntimeActionDisabledReason } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { describeSessionReplyTimeout, readSessionReplyTimeoutDisposition } from '@/sync/ops/actions/sessionReplyTimeoutPresentation';
import { SessionAccessErrorCodeV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { presentSessionAccessReason } from '@/components/sessions/access/presentSessionAccessFailure';
import { isProjectCopyDestinationOccupied } from '@/components/projects/activation/projectCopyDestinationOccupied';
import { documentShareRefusal } from '@/components/sharing/documents/documentShareRefusal';
import { readersWithoutKeyLabel } from '@/components/discussions/discussionFailureLabel';
import { EditionReadersWithoutKeyError, TaskReturnEditionShareError } from '@/sync/ops/discussions/taskReturnEditionShareError';

/** Live errors and durable execution failures retain the same typed outcome. */
export function isApprovalDecisionStale(error: unknown): boolean {
    return error instanceof HappyError ? error.code === 'approval_stale'
        : typeof error === 'object' && error !== null && 'errorCode' in error && error.errorCode === 'approval_stale';
}

export function readApprovalDecisionAvailability(code: unknown, cause: unknown) {
    const failure = readActionFailureCauseV1(cause);
    const transient = readTransientAvailabilityFailure(code) ?? readTransientAvailabilityFailure(failure.errorCode);
    const uncertain = isActionOutcomeUnknownErrorCodeV1(code)
        || (transient?.effectMayHaveApplied ?? (code === 'unavailable' && failure.httpStatus === 503));
    return { failure, transient, uncertain };
}

/** Why the reviewer's computer could not start an approved second opinion, as its Home or the computer refused it. */
export function readSecondOpinionComputerRefusal(code: unknown, details: unknown) {
    const stopped = readRecord(details);
    if (stopped.status !== 'pending' || stopped.stage !== 'invite') return null;
    const refusal = readRecord(readRecord(stopped.failure).details);
    const reason = readMachineAvailabilityReason(refusal) ?? (code === 'machine_offline' ? code : undefined);
    const machineId = refusal.machineId ?? readRecord(refusal.diagnostic).machineId;
    return reason === undefined ? null : { reason, machineId: typeof machineId === 'string' ? machineId : null,
        machineName: typeof refusal.machineDisplayName === 'string' ? refusal.machineDisplayName : null };
}

/** The owner removed or lowered this person's access to the Machine after the Ask was made: say what changed and what to do. */
export function isAccessChangedCode(code: unknown): code is 'access_denied' | 'credential_scope_denied' {
    return code === 'access_denied' || code === 'credential_scope_denied';
}

/**
 * The one presentation of an approval failure, for every Action: a readable reason, and the typed
 * code kept apart. Surfaces show the reason as the headline and keep the code in Technical details.
 */
export function presentApprovalFailure(
    error: unknown,
    fallbackMessage = t('approvals.decisionError'),
    /** What a bare machine code reads as when the surface is not an approval decision. */
    neutralReason = t('approvals.decisionError'),
): Readonly<{
    reason: string;
    code: string | null;
}> {
    if (error instanceof EditionReadersWithoutKeyError) return { reason: readersWithoutKeyLabel(error.names), code: null };
    if (error instanceof TaskReturnEditionShareError) {
        const title = error.title || t('artifacts.untitled');
        const ownerOnly = error.failure.errorCode === 'artifact_access_forbidden';
        return { reason: [ownerOnly ? null : documentShareRefusal(error.failure.errorCode, error.reader),
            t(`session.collaboration.discussion.reviewedAudience.${ownerOnly ? 'documentOwnerOnly' : 'documentNotShared'}`, { title })].filter(Boolean).join(' '), code: null };
    }
    if (isApprovalDecisionStale(error)) {
        // The daemon reports Home's refusal of lowered or removed access as a stale approval; its typed cause says so.
        const staleCause = typeof error === 'object' && error !== null && 'failureCause' in error ? error.failureCause : undefined;
        const staleCauseCode = typeof staleCause === 'object' && staleCause !== null && 'errorCode' in staleCause ? staleCause.errorCode : null;
        if (isAccessChangedCode(staleCauseCode)) return { reason: t('approvals.accessChanged'), code: staleCauseCode };
        if (typeof error === 'object' && error !== null && 'details' in error && isProjectCopyDestinationOccupied(error.details)) {
            return { reason: t('projects.open.copyDestinationOccupied'), code: null };
        }
        // The stale fact the executor named: the asking Session stopped or changed reads as that, not a moved target.
        const stale = ApprovalStaleFailureDetailsSchema.safeParse(typeof error === 'object' && error !== null && 'details' in error
            ? error.details : undefined);
        return { reason: t(stale.success && stale.data.reason === 'session_changed' ? 'approvals.staleSessionChanged'
            : stale.success && stale.data.reason === 'proposal_key_evidence_unavailable' ? 'approvals.askAgentToRequestAgain'
            : stale.success && stale.data.reason === 'credential_not_current' ? 'approvals.staleCredentialNotCurrent'
            : stale.success && stale.data.reason === 'input_outdated' ? 'approvals.staleInputOutdated'
            : stale.success && stale.data.reason === 'launch_profile_unrecorded' ? 'approvals.staleProfileChanged' : 'approvals.staleFailure'),
            code: null };
    }
    // The launching Machine found a newer version of the Profile this approval showed and started nothing.
    const launchFailure = SessionSpawnLaunchErrorV1Schema.safeParse(typeof error === 'object' && error !== null && 'details' in error
        && typeof error.details === 'object' && error.details !== null && 'launchError' in error.details ? error.details.launchError : undefined);
    if (launchFailure.success && launchFailure.data.profileRefusal?.reason === 'profile_changed') {
        return { reason: t('approvals.staleProfileChanged'), code: null };
    }
    const code = typeof error === 'object' && error !== null
        ? 'errorCode' in error ? error.errorCode : 'code' in error ? error.code : null
        : error;
    // A step inside the Action still needs its own approval: nobody's access changed, and the refusal names what is required.
    const needsApproval = typeof error === 'object' && error !== null && 'failureCause' in error
        && readActionFailureCauseV1(error.failureCause).errorCode === 'approval_required';
    if (isAccessChangedCode(code) && !needsApproval) {
        // The refusing owner's own sentence (a withdrawn token, a limited one) says more than that access changed. A bare code doesn't.
        const said = typeof error === 'object' && error !== null && !(error instanceof Error) && 'error' in error
            && typeof error.error === 'string' && /\s/.test(error.error.trim()) ? error.error : null;
        return { reason: said ?? t('approvals.accessChanged'), code };
    }
    const computer = readSecondOpinionComputerRefusal(code, typeof error === 'object' && error !== null && 'details' in error ? error.details : undefined);
    const computerReason = computer && resolveMachineAvailabilityReasonCopy(computer.reason, computer.machineName);
    if (computerReason) return { reason: computerReason, code: typeof code === 'string' ? code : null };
    const refusal = readActionFailurePresentationV1(code,
        typeof error === 'object' && error !== null && 'details' in error ? error.details : undefined);
    if (refusal) return { reason: refusal.message ?? t('common.requestFailed'), code: typeof code === 'string' ? code : null };
    const diagnosticCode = typeof code === 'string'
        && (/^[a-z][a-z0-9_-]*$/.test(code) || Object.values(RPC_ERROR_CODES).some(rpcCode => rpcCode === code))
        ? code : null;
    const providerRefusal = typeof error === 'object' && error !== null ? readProviderRefusalCodeV1({ ...error, errorCode: code }) : undefined;
    if (providerRefusal) return { reason: t(presentProviderError(providerRefusal).descriptionKey), code: diagnosticCode };
    const providerCode = ProviderErrorCodeV1Schema.safeParse(code);
    if (providerCode.success && providerCode.data.startsWith('provider_')) {
        return { reason: t(presentProviderError(providerCode.data).descriptionKey), code: providerCode.data };
    }
    // Once the decision is recorded, this code is the approved work's own refusal, not the person's sign-in.
    if (error instanceof HappyError && error.code === 'present_user_required' && !(error instanceof ApprovalExecutionError)) {
        return { reason: t('approvals.decisionAuthorityError'), code: null };
    }
    // The reviewed change met a newer revision, so the executor applied nothing; its English diagnostic is not product copy.
    if (code === 'content_unavailable') return { reason: t('workflows.contentUnavailable'), code };
    if (code === 'session_not_running') {
        const didNotRun = typeof error === 'object' && error !== null && 'effectAttempted' in error && error.effectAttempted === false;
        return { reason: t(didNotRun ? 'errors.sessionNotRunning' : 'approvals.resumeSessionToAnswer'), code };
    }
    // The request is still open, so declining it also helps. A recorded refusal keeps the shared sentence below.
    if (code === ARTIFACT_VIEW_ONLY_V1 && error instanceof HappyError && !(error instanceof ApprovalExecutionError)) {
        return { reason: t('approvals.itemViewOnly'), code };
    }
    // The saved item an Ask needs is another person's, or gone. Nothing was sent.
    if (code === 'collection_unavailable') return { reason: t('plugins.database.failure.collection_unavailable'), code };
    // Sharing a Session is refused here in the words of its Share page.
    const accessRefusal = SessionAccessErrorCodeV1Schema.safeParse(code);
    if (accessRefusal.success && accessRefusal.data.startsWith('session_access_')) return { reason: presentSessionAccessReason(accessRefusal.data).message, code: accessRefusal.data };
    if (code === 'machine_manage_required') return { reason: t('toolView.actionOutcome.cause.machineManageRequired'), code };
    if (code === 'workflow_check_project_required') return { reason: t('workflows.triggers.checks.projectRequired'), code };
    if (code === 'preview_changed') return { reason: t('session.collaboration.discussion.secondOpinion.previewChanged'), code };
    const outsideFolder = describeFileOutsideSessionFolder(code, error instanceof Error ? error.message
        : typeof error === 'object' && error !== null && 'error' in error ? error.error : null);
    if (outsideFolder) return { reason: outsideFolder, code: diagnosticCode };
    if (code === 'session_reply_timeout' && typeof error === 'object' && error !== null) {
        const timeout = readSessionReplyTimeoutDisposition({
            ok: false,
            errorCode: code,
            details: 'details' in error ? error.details : undefined,
            effectAttempted: 'effectAttempted' in error ? error.effectAttempted : undefined,
        });
        if (timeout) return { reason: `${describeSessionReplyTimeout(timeout)}.`, code };
    }
    // An approval draws Technical details with the code, so its sentence may point there.
    if (code === 'cancelled') return { reason: t('approvals.failureUnworded'), code };
    if (code === 'conflict') return { reason: t('approvals.conflictFailure'), code: null };
    if (code === 'review_comment_conflict' || code === 'plugin_settings_revision_conflict'
        || code === 'plugin_secret_revision_conflict') return { reason: t('approvals.conflictFailure'), code };
    // The file guard refused before writing; work that already wrote something says so and keeps its own words.
    if (FILESYSTEM_WRITE_GUARD_ERROR_CODES.some(guard => guard === code)
        && !(typeof error === 'object' && error !== null && 'effectAttempted' in error && error.effectAttempted === true)) {
        return { reason: t('approvals.conflictFailure'), code: diagnosticCode };
    }
    if (code === 'database_edit_conflict') return { reason: t('approvals.databaseConflictFailure'), code };
    // The database's own words, with the recorded transaction outcome.
    if (typeof error === 'object' && error !== null && 'error' in error && typeof error.error === 'string'
        && !/^[a-z][a-z0-9_]*$/.test(error.error)) {
        const notApplied = 'details' in error && readDatabaseChangeNotAppliedV1(error.details) !== undefined;
        if (notApplied) return { reason: `${error.error}\n${t('plugins.database.console.transactionNotCommitted')}`, code: diagnosticCode };
        if (code === 'database_engine_error' || code === 'database_transport_error') return { reason: error.error, code };
    }
    // The approved plugin change never reached the Machine's plugin service; the code stays in Technical details.
    if (code === 'plugin_change_daemon_unavailable') return { reason: t('approvals.pluginChangeDaemonUnavailable'), code };
    if (typeof error === 'object' && error !== null && 'details' in error) {
        const workflow = WorkflowActionFailureV1Schema.safeParse({ ok: false, errorCode: code, error: code,
            details: error.details });
        if (workflow.success && 'details' in workflow.data && workflow.data.details !== undefined) {
            return { reason: formatWorkflowProblemMessage(new WorkflowActionError({
                rawCode: workflow.data.errorCode, message: workflow.data.error, failure: workflow.data,
            })), code: workflow.data.errorCode };
        }
    }
    // Only a confirmed no-effect refusal may promise that nothing changed.
    const availability = readApprovalDecisionAvailability(code, typeof error === 'object' && error !== null && 'failureCause' in error
        ? error.failureCause : undefined);
    const cause = availability.failure;
    if (code === 'approval_origin_unavailable' && cause.phase === LIVE_CLI_APPROVAL_DECIDE_METHOD
        && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'unregistered') {
        return { reason: t('approvals.liveOriginUnavailable'), code };
    }
    // Only the window that is waiting on this Ask can finish it; the Ask stays open there.
    const refusalReason = typeof error === 'object' && error !== null && 'details' in error
        && typeof error.details === 'object' && error.details !== null && 'reason' in error.details ? error.details.reason : null;
    if (code === 'approval_origin_unavailable' && refusalReason === 'live_invocation_unavailable') {
        return { reason: t('approvals.approveWhereAsked'), code };
    }
    if (!(error instanceof ApprovalExecutionError)) {
        if (availability.uncertain) return { reason: t('errors.scmOutcomeUnknown'), code: diagnosticCode ?? availability.transient?.code ?? null };
        if (availability.transient) return { reason: availability.transient.message, code: diagnosticCode ?? availability.transient.code };
    }
    // Detail pages may pass the stored executor diagnostic as their fallback.
    // Keep machine codes as diagnostics after readable copy on every Action.
    const reason = error instanceof ApprovalExecutionError ? t('approvals.failureGeneric')
        : /^[a-z][a-z0-9_-]*(?::[a-z0-9_-]+)*$/.test(fallbackMessage.trim())
            ? neutralReason : fallbackMessage;
    // A stored public failure can supply the readable reason already selected
    // above. Keep it with the cause; raw thrown transport prose stays excluded.
    const publicReason = typeof error === 'object' && error !== null && !(error instanceof Error)
        && 'error' in error && error.error === reason ? reason : undefined;
    // A runtime family's refusal carries its typed reason in its error; the presenter reads that reason, never the text.
    const runtimeRefusal = readRuntimeActionDisabledReason(error) ? { error: (error as { error: string }).error } : null;
    return { reason: presentActionExecutionFailure({ ok: false,
        errorCode: diagnosticCode ?? 'approval_execution_failed', failureCause: availability.failure, ...runtimeRefusal,
        ...(typeof error === 'object' && error !== null && 'details' in error ? { details: error.details } : {}),
        ...(publicReason ? { message: publicReason } : {}) }, reason).reason, code: diagnosticCode };
}

/**
 * A settled request whose approved effect failed. The decision was saved, so a bare machine code never
 * reads as "failed to update approval": it reads as an unrecorded reason, with the code in Technical details.
 */
export function presentRecordedApprovalFailure(failure: Readonly<{ errorCode?: string; error?: string; details?: unknown; failureCause?: unknown }>): ReturnType<typeof presentApprovalFailure> {
    return presentApprovalFailure(failure, failure.error || failure.errorCode || t('approvals.failureNoReason'), t('approvals.failureNoReason'));
}

/** Distinguishes a settled effect failure from a decision that could not be saved. */
export class ApprovalExecutionError extends HappyError {
    constructor(execution: ApprovalExecutionV1) {
        const failure = readActionFailureEnvelope({ ...execution, errorCode: execution.errorCode ?? 'approval_execution_failed' });
        super(execution.error ?? 'approval_execution_failed', false, {
            code: execution.errorCode ?? 'approval_execution_failed',
            details: failure?.details,
            failureCause: failure?.failureCause,
            requestId: failure?.requestId,
            effectAttempted: failure?.effectAttempted,
            cause: failure ?? undefined,
        });
        Object.setPrototypeOf(this, ApprovalExecutionError.prototype);
    }
}
