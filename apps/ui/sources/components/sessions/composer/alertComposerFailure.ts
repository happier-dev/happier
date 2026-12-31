import { ActionSessionFanoutResultV1Schema } from '@happier-dev/protocol/actions/sessionTargetV1';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionFailureCauseV1Schema, isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachineAccessRefusalCodeV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import type { RestartSessionRunnerResultV1 } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV1';

import { describeLeveledSettingStartRefusal } from '@/components/settings/levels/leveledSettingStartWords';
import { readPlanChangeOwnerOnly } from '@/components/sessions/plans/offeredPlanAnswer';
import { presentApprovalFailure } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import { readOpenSessionStopHoldFailure, tryShowSessionStopDaemonUnavailable, type SessionStopRetryPresentation } from '@/components/sessions/sessionStopArchiveFlow';
import { getHomeSessionPictureFailureLabelKey, sessionInputFailureLabelKeys } from '@/components/sessions/pending/sessionInputFailureLabel';
import { presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readRestartResultBodyKey } from '@/components/sessions/sessionRunner/staleSessionRunnerNoticePresentation';
import { SESSION_INPUT_PENDING_QUEUE_SUPPORT_UNKNOWN_ERROR_CODE } from '@/sync/domains/session/input/types';
import { describeActionExecutionPrerequisite, isHomeUnreachableFailureCode, isMachineStartRequiredFailureCause, resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveMachineAccessWithdrawalCopy, resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import { t } from '@/text';
import { alertActionFailure, readSafeFailureDetails, type ActionFailureContext } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';

/**
 * The composer's one alert for a failed Send or runner restart: a readable reason, and the typed code with
 * its safe details only behind the app's Technical details. Never the producer's prose, payloads or secrets.
 */

/** A refused Send is no approval: missing access keeps the app's shared sentence, not the one about a decided Ask. */
function presentComposerFailure(error: unknown, message: string, fallback: string, homePicture = false): ReturnType<typeof presentApprovalFailure> {
    if (typeof error === 'object' && error !== null) {
        const code = 'errorCode' in error ? error.errorCode : 'code' in error ? error.code : null;
        if (code === 'session_access_forbidden') {
            return { reason: t(sessionInputFailureLabelKeys[code]), code };
        }
        // Its own code may be a missing access; the sentence about the setting says more.
        const setting = describeLeveledSettingStartRefusal(code, 'details' in error ? error.details : undefined);
        if (setting && typeof code === 'string') return { reason: setting, code };
        if (homePicture && typeof code === 'string') {
            const pictureLabel = getHomeSessionPictureFailureLabelKey(code);
            if (pictureLabel) return { reason: t(pictureLabel), code };
        }
        if (code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING) {
            return { reason: presentSessionStartupFailureCause(code) ?? message, code };
        }
        if (code === SESSION_INPUT_PENDING_QUEUE_SUPPORT_UNKNOWN_ERROR_CODE) {
            return { reason: t('session.pendingMessages.queueSupportUnknown'), code };
        }
    }
    const presented = presentApprovalFailure(error, message, fallback);
    const refusal = describeActionExecutionPrerequisite(presented.code);
    return refusal?.recovery === 'access' ? { ...presented, reason: refusal.message } : presented;
}

/** What the composer knows about the computer this Session runs on. */
export type ComposerSessionMachine = Readonly<{
    sessionMachineMissing: boolean;
    /** The inactive Session presentation identifies its computer as deleted. */
    sessionMachineDeleted?: boolean;
    openMachine?: () => void;
    retrySend?: () => void;
}>;

/** How the Home refuses a message, and a call such as a file upload, for a computer this person may not use. */
const MACHINE_REFUSAL_CODES: ReadonlySet<string | null> = new Set([
    'access_denied' satisfies MachineAccessRefusalCodeV1, RPC_ERROR_CODES.FORBIDDEN]);

function showComposerSendFailure(error: Readonly<{
    details?: unknown; failureCause?: unknown; requestId?: unknown;
}>, reason: string, code: string | null, session?: ComposerSessionMachine, alert?: Parameters<typeof alertActionFailure>[1]): void {
    // The person declined their own confirmation: the Send did not run and nothing failed.
    if (isActionApprovalDeclinedErrorCode(code)) return;
    const cause = ActionFailureCauseV1Schema.safeParse(error.failureCause);
    // A refusal from a computer that ran this Session and has since left the person's list means access was withdrawn.
    const machineRefused = MACHINE_REFUSAL_CODES.has(code)
        && (!cause.success || (cause.data.phase === 'rpc.admission.machine' && cause.data.errorCode === 'access_denied'));
    const deleted = session?.sessionMachineDeleted === true && (machineRefused || code === 'target_unavailable' || code === 'admission_unavailable');
    const unavailable = deleted ? t('session.machineNoLongerAvailable') : resolveMachineAccessWithdrawalCopy(
        session?.sessionMachineMissing && machineRefused ? 'access_removed' : cause.data?.errorCode,
    );
    const asleep = cause.success && isMachineStartRequiredFailureCause(cause.data);
    const details = readSafeFailureDetails(error.details);
    const retry = code === 'session_input_target_unavailable' && details.retryable === true ? session?.retrySend : undefined;
    alertActionFailure({
        ...(deleted ? { title: t('session.machineDeleted') } : asleep ? { title: t('managedPower.asleep') } : {}),
        // Its page has the Start, and says who may press it.
        recovery: asleep && session?.openMachine ? { label: t('runs.openMachine'), onPress: session.openMachine }
            : retry ? { label: t('common.retry'), onPress: retry } : undefined,
        reason: unavailable ? `${unavailable} ${t('session.accessWithdrawnContinue')}${t('errors.sentenceEnd')}` : reason,
        code,
        context: { ...details,
            ...(cause.success ? { causePhase: cause.data.phase, causeCode: cause.data.errorCode } : {}) },
        requestId: typeof error.requestId === 'string' ? error.requestId : undefined,
    }, alert);
}

/** Whether this Send never reached the Home. The composer's status line says that, with its Retry; the message stays. */
export function isComposerHomeUnreachable(failure: unknown): boolean {
    const record = typeof failure === 'object' && failure !== null ? failure as Readonly<Record<string, unknown>> : {};
    return isHomeUnreachableFailureCode(record.errorCode ?? record.code);
}

/** A thrown Send or Action failure; the HappyError keeps the Action's `errorCode` and `details`. */
export function alertComposerError(error: unknown, stopRetry?: SessionStopRetryPresentation,
    session?: ComposerSessionMachine, homePicture = false): void {
    if (stopRetry && error instanceof HappyError && tryShowSessionStopDaemonUnavailable(error, stopRetry)) return;
    const cause = error instanceof HappyError ? error.failureCause : undefined;
    if (error instanceof HappyError && cause?.phase === SESSION_TURN_CANCEL_ACTION_ID_V1
        && 'nativeErrorCode' in cause && cause.nativeErrorCode) {
        alertComposerTurnStopFailure(error, null, error.message);
        return;
    }
    const holdFailure = readOpenSessionStopHoldFailure(error);
    if (holdFailure && error instanceof HappyError) {
        alertActionFailure({ ...holdFailure, code: error.code ?? null,
            requestId: error.requestId, failureCause: error.failureCause, context: readSafeFailureDetails(error.details) });
        return;
    }
    const planRefusal = readPlanChangeOwnerOnly(error);
    if (planRefusal) {
        alertActionFailure({ reason: t('tools.exitPlanMode.planChangeOwnerOnly'), code: planRefusal.code ?? null,
            failureCause: planRefusal.failureCause, requestId: planRefusal.requestId });
        return;
    }
    const fallback = getErrorMessage(error) || t('errors.failedToSendMessage');
    const message = resolveActionExecutionErrorMessage(error, fallback, { closedCodesOnly: true });
    const { reason, code } = presentComposerFailure(error, message, t('common.requestFailed'), homePicture);
    showComposerSendFailure(error instanceof HappyError ? error : {}, reason, code ?? readRpcErrorCode(error) ?? null, session);
}

function readNamedMachineRefusal(code: string | null, details: unknown): string | null {
    if (code !== 'target_unavailable' || typeof details !== 'object' || details === null
        || !('machineDisplayName' in details) || typeof details.machineDisplayName !== 'string') return null;
    return resolveMachineTargetUnavailableReasonCopy(details, details.machineDisplayName);
}

/** A settled Action or Session submit refusal, with the producer's typed cause. */
export function alertComposerActionResultFailure(result: unknown, session?: ComposerSessionMachine,
    alert?: Parameters<typeof alertActionFailure>[1], homePicture = false): void {
    const record = typeof result === 'object' && result !== null ? result as Readonly<Record<string, unknown>> : {};
    const fallback = t('common.requestFailed');
    if (record.ok === true) {
        const fanout = ActionSessionFanoutResultV1Schema.safeParse(record.result).data;
        const reasons = new Set<string>();
        let representative: ActionExecuteFailure | undefined;
        const entries: readonly ActionExecuteResult[] = fanout?.results.map(row => row.result) ?? [{ ok: true, result: record.result }];
        for (const entry of entries) {
            const admission = entry.ok ? readSessionComposerMessageAdmission(entry.result) : null;
            if (admission?.kind === 'accepted') continue;
            const failure: ActionExecuteFailure = !entry.ok ? entry : {
                ok: false, errorCode: admission?.code ?? 'action_failed', error: admission?.code ?? 'action_failed',
                ...(admission?.receipt?.status === 'rejected' ? {
                    failureCause: admission.receipt.failureCause, details: admission.receipt.details,
                } : {}),
            };
            if (isActionApprovalDeclinedErrorCode(failure.errorCode)) continue;
            const namedReason = readNamedMachineRefusal(failure.errorCode, failure.details);
            const message = resolveActionExecutionFailureMessage(failure, fallback) ?? fallback;
            reasons.add(namedReason ?? presentComposerFailure(failure, message, fallback).reason);
            if (!representative || namedReason) representative = failure;
        }
        if (representative) {
            showComposerSendFailure(representative, [...reasons].join('\n'), representative.errorCode, session, alert);
        } else {
            alertActionFailure({ reason: t('common.unavailable'), code: null }, alert);
        }
        return;
    }
    const namedReason = readNamedMachineRefusal(typeof record.errorCode === 'string' ? record.errorCode : null, record.details);
    if (namedReason) {
        showComposerSendFailure(record, namedReason, 'target_unavailable', session, alert);
        return;
    }
    const message = record.type === 'send_failed' || record.type === 'rejected'
        ? resolveActionExecutionErrorMessage(record, fallback, { closedCodesOnly: true })
        : resolveActionExecutionFailureMessage(result, fallback) ?? fallback;
    const { reason, code } = presentComposerFailure(record, message, fallback, homePicture);
    showComposerSendFailure(record, reason, code, session, alert);
}

/** A runner restart the daemon did not complete; its status and reason code are closed vocabularies. */
export function alertComposerRunnerRestartFailure(result: RestartSessionRunnerResultV1): void {
    const context: Record<string, string | number | boolean | null> = { status: result.status };
    if (result.reasonCode) context.reasonCode = result.reasonCode;
    const diagnostics = readSafeFailureDetails(result.diagnostics);
    alertActionFailure({
        reason: t(readRestartResultBodyKey(result) ?? 'session.staleRunner.banner.failedBody'),
        code: result.reasonCode ?? (typeof diagnostics.errorCode === 'string' ? diagnostics.errorCode : result.status),
        context: { ...context, ...diagnostics } satisfies ActionFailureContext,
    });
}

/** The armed route could not read the runner's status, so nothing was restarted. */
export function alertComposerRuntimeStatusUnavailable(): void {
    alertActionFailure({ reason: t('session.staleRunner.banner.unavailableBody'), code: 'runner_status_unavailable' });
}

export function tryAlertComposerTurnStopTransportFailure(error: unknown): boolean {
    if (!(error instanceof HappyError)) return false;
    if (isActionOutcomeUnknownErrorCodeV1(error.code)) {
        alertComposerTurnStopFailure(error, null);
        return true;
    }
    if (error.code !== RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE && !isHomeUnreachableFailureCode(error.code)) return false;
    alertComposerTurnStopFailure(error, null,
        t('session.abortFailed.homeUnreachable'));
    return true;
}

export function alertComposerTurnStopFailure(error: HappyError, stopSession: (() => void) | null, reasonOverride?: string): void {
    const unreachable = t('session.abortFailed.unreachable');
    const cause = ActionFailureCauseV1Schema.safeParse(error.failureCause);
    const withdrawal = cause.success ? resolveMachineAccessWithdrawalCopy(cause.data.errorCode) : null;
    const reason = withdrawal ?? reasonOverride ?? resolveActionExecutionErrorMessage(error, t('common.requestFailed'), {
        closedCodesOnly: true,
        targetUnavailableMessage: unreachable,
    });
    alertActionFailure({
        title: t(isActionOutcomeUnknownErrorCodeV1(error.code) ? 'toolView.pending.unknownTitle' : 'session.abortFailed.title'),
        outcomeUnknownReason: t('session.abortFailed.unconfirmed'),
        reason: stopSession ? t('session.abortFailed.stopInstead', { reason }) : reason,
        code: error.code ?? null,
        requestId: error.requestId,
        failureCause: cause.success ? cause.data : undefined,
        context: readSafeFailureDetails(error.details),
        recovery: stopSession ? { label: t('sessionInfo.stopSession'), onPress: stopSession } : undefined,
    });
}
