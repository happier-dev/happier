import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { isSessionStopConfirmed, SessionStopOutcomeSchema, type SessionStopOutcome } from '@happier-dev/protocol/sessions/control/contract';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure, type SelectedTargetOutcome } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';
import { storage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import type { SessionStopRecovery } from '@/sync/ops/sessionStopContract';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readSessionArchivePending, type SessionArchiveOperation } from '@/sync/domains/session/listing/sessionArchiveState';
import { resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { resolveDisplayMachineIdForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isMachineUnreachableFailureCode, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readSafeFailureDetails, showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { showDaemonUnavailableAlert, type MachineStatusLineInput } from '@/utils/errors/daemonUnavailableAlert';

type SessionMutationResult = Readonly<Pick<ActionExecuteFailure, 'failureCause' | 'effectAttempted' | 'requestId'> & {
    success: boolean;
    stopped?: boolean;
    message?: string;
    code?: string;
    recovery?: SessionStopRecovery;
    stopOutcome?: SessionStopOutcome;
    holdFailure?: string;
    details?: unknown;
}>;

/** Read the Session stop owner's result from the Action's JSON output. */
export function readSessionStopActionResponse(value: unknown): SessionMutationResult | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !('success' in value) || typeof value.success !== 'boolean') return null;
    const recovery = 'recovery' in value ? value.recovery : undefined;
    const outcome = 'stopOutcome' in value ? SessionStopOutcomeSchema.safeParse(value.stopOutcome) : undefined;
    return {
        success: value.success,
        ...('stopped' in value && typeof value.stopped === 'boolean' ? { stopped: value.stopped } : {}),
        ...(outcome?.success ? { stopOutcome: outcome.data } : {}),
        ...('message' in value && typeof value.message === 'string' ? { message: value.message } : {}),
        ...('code' in value && typeof value.code === 'string' ? { code: value.code } : {}),
        ...('holdFailure' in value && typeof value.holdFailure === 'string' ? { holdFailure: value.holdFailure } : {}),
        ...(recovery === 'wait_for_inactive' || recovery === 'retry_when_runtime_available' ? { recovery } : {}),
    };
}

export type StopSessionAndMaybeArchiveParams = Readonly<{
    address: SessionAddress;
    hideInactiveSessions: boolean;
    isPinned: boolean;
    archiveAfterStop: 'never' | 'always';
    stopSession: (stopIntent?: SessionStopIntent) => Promise<SessionMutationResult>;
    archiveSession: (operation?: SessionArchiveOperation) => Promise<SessionMutationResult>;
    stopErrorMessage: string;
    archiveErrorMessage: string;
}>;

export function isSessionActiveArchiveResult(result: SessionMutationResult): boolean {
    return result.success === false && result.code === 'session_active';
}

export function isAcceptedPendingSessionStop(result: SessionMutationResult): boolean {
    return (
        result.success === false
        && result.code === 'session_stop_requested'
        && result.recovery === 'wait_for_inactive'
        && !result.holdFailure
    );
}

/** Project Session Stop from the owning observation, preserving the original cause. */
export type SelectedSessionStopOutcome<TTarget> = SelectedTargetOutcome<TTarget> & Readonly<{ holdFailure?: string }>;

export function projectSelectedSessionStop<TTarget>(
    target: TTarget,
    result: SessionMutationResult,
): SelectedSessionStopOutcome<TTarget> {
    const observation = readSessionStopActionResponse(result.details) ?? result;
    const holdFailure = result.holdFailure ?? observation.holdFailure;
    if (isSessionStopConfirmed(observation)) {
        return { target, status: 'done', ...(holdFailure ? { holdFailure } : {}) };
    }

    const details = {
        target,
        code: result.code ?? observation.stopOutcome?.status,
        reason: result.message,
        failureCause: result.failureCause,
        ...(holdFailure ? { holdFailure } : {}),
    };
    if (isAcceptedPendingSessionStop(result) || result.code === 'approval_request_created') {
        return { ...details, status: 'pending' };
    }
    if (result.success || observation.stopOutcome !== undefined || isActionOutcomeUnknownErrorCodeV1(result.code)
        || result.code === 'invalid_action_output' || result.code === 'session_stop_requested') {
        return { ...details, status: 'unconfirmed' };
    }
    return { ...details, status: 'refused' };
}

function wasSessionStopRefusedByUnreachableMachine(
    failure: Pick<SessionMutationResult, 'effectAttempted' | 'failureCause'>,
): boolean {
    return failure.effectAttempted === false && isMachineUnreachableFailureCode(failure.failureCause?.errorCode);
}

export function resolveSessionStopFailureMessage(
    result: SessionMutationResult,
    fallbackMessage: string,
): string {
    if (didSessionStopHoldFail(result)) return t('sessionInfo.stopSessionHoldFailed');
    if (result.recovery === 'retry_when_runtime_available' || wasSessionStopRefusedByUnreachableMachine(result)) {
        return t('sessionInfo.stopSessionControlUnavailable');
    }
    // A refusal that says only its code has no sentence of its own.
    const message = result.message && result.message !== 'unknown_error' && result.message !== result.code
        ? result.message : fallbackMessage;
    return result.failureCause
        ? resolveActionExecutionErrorMessage(result, message, { closedCodesOnly: true })
        : message;
}

export type SessionStopRetryPresentation = Readonly<{
    onRetry: () => void;
    shouldContinue: () => boolean;
    machine?: MachineStatusLineInput;
}>;

/** Present a Stop availability refusal at the action's original Session and Account. */
export function tryShowSessionStopDaemonUnavailable(
    failure: Pick<SessionMutationResult, 'code' | 'details' | 'effectAttempted' | 'failureCause' | 'recovery' | 'requestId'>,
    presentation: SessionStopRetryPresentation,
): boolean {
    const recovery = failure.recovery ?? readSessionStopActionResponse(failure.details)?.recovery;
    const refusedBeforeEffect = wasSessionStopRefusedByUnreachableMachine(failure);
    if (recovery !== 'retry_when_runtime_available' && !refusedBeforeEffect) return false;
    if (!presentation.shouldContinue()) return true;
    const code = failure.code;
    showDaemonUnavailableAlert({
        ...presentation,
        titleKey: 'errors.daemonUnavailableTitle',
        bodyKey: 'errors.daemonUnavailableBody',
        bodyPrefixKey: refusedBeforeEffect ? 'errors.sessionStopNotApplied' : undefined,
        onShowDetails: code ? () => showActionFailureDetails({
            code, failureCause: failure.failureCause,
            context: { ...readSafeFailureDetails(failure.details),
                ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
                ...(failure.requestId ? { requestId: failure.requestId } : {}) },
        }) : undefined,
    });
    return true;
}

export function isSessionArchivePending(address: SessionAddress): boolean {
    return readSessionArchivePending(storage.getState(), address);
}

function didSessionStopHoldFail(result: SessionMutationResult): boolean {
    const stop = readSessionStopActionResponse(result.details) ?? result;
    if (!stop.holdFailure) return false;
    if (result.code === 'session_stop_requested' && stop.recovery === 'wait_for_inactive') return true;
    return result.code === stop.holdFailure
        && (stop.stopped === true || stop.stopOutcome?.status === 'already_stopped');
}

const SESSION_STOP_HOLD_WRITE_FAILURE = Symbol('sessionStopHoldWriteFailure');

export function readOpenSessionStopHoldFailure(error: unknown): { title: string; reason: string } | undefined {
    return error instanceof HappyError && error.cause === SESSION_STOP_HOLD_WRITE_FAILURE
        ? {
            title: t('sessionInfo.stopSessionHoldFailedTitle'),
            reason: t('sessionInfo.stopSessionHoldFailedInSession'),
        }
        : undefined;
}

function canAttemptArchiveAfterUnavailableStop(address: SessionAddress, result: SessionMutationResult): boolean {
    if (result.code !== 'session_stop_control_unavailable') return false;
    const state = storage.getState();
    const machineId = resolveDisplayMachineIdForSessionFromState({ state, ...address });
    if (!machineId) return false;
    const inventory = resolveServerScopedMachineInventory<Machine>({
        serverId: address.serverId, activeServerId: '', activeMachines: [],
        machineListByServerId: state.machineListByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    if (inventory.status !== 'idle' || inventory.machines === null) return false;
    const machine = inventory.machines.find(machine => machine.id === machineId);
    return machine === undefined || isMachineOnline(machine) === false;
}

/** Call after confirmation; every archive entry point shares synchronous admission. */
export async function archiveSessionWithPendingState<T extends SessionMutationResult | undefined>(
    address: SessionAddress,
    archiveSession: (operation: SessionArchiveOperation) => Promise<T>,
): Promise<T | false> {
    const operation = storage.getState().beginSessionArchive(address);
    if (!operation) return false;
    try {
        const result = await archiveSession(operation);
        if (result?.success && result.stopOutcome?.status === 'physical_stop_unconfirmed'
            && result.stopOutcome.reason === 'target_daemon_unavailable') {
            publishPresentationNotice({
                key: `session-stop:${operation.serverId}:${operation.sessionId}`,
                severity: 'info',
                message: t('workflows.run.stopWhenMachineReconnectsUnknown'),
            });
        }
        return result;
    } finally {
        storage.getState().finishSessionArchive(operation);
    }
}

export type StopSessionAndRunActionParams = Readonly<{
    stopSession: () => Promise<SessionMutationResult>;
    stopErrorMessage: string;
    endAction?: Readonly<{
        run: () => Promise<SessionMutationResult>;
        errorMessage: string;
        canRunAfterStopFailure?: (result: SessionMutationResult) => boolean;
    }>;
}>;

/** Stop acknowledgements never prove end-action eligibility; each end action keeps its own guard. */
export async function stopSessionAndRunAction(params: StopSessionAndRunActionParams): Promise<SessionMutationResult | undefined> {
    const stopResult = await params.stopSession();
    const targetMissing = stopResult.code === 'session_stop_not_found';
    const canProceed = params.endAction && (targetMissing || params.endAction.canRunAfterStopFailure?.(stopResult));
    if (!stopResult.success && !isAcceptedPendingSessionStop(stopResult) && !canProceed) {
        throw new HappyError(resolveSessionStopFailureMessage(stopResult, params.stopErrorMessage), false, {
            code: stopResult.code, details: stopResult.details, failureCause: stopResult.failureCause,
            effectAttempted: stopResult.effectAttempted, requestId: stopResult.requestId,
            ...(didSessionStopHoldFail(stopResult) ? { cause: SESSION_STOP_HOLD_WRITE_FAILURE } : {}),
        });
    }
    const endAction = params.endAction;
    if (!endAction) return;
    const result = await endAction.run();
    if (!result.success) {
        throw new HappyError(isSessionActiveArchiveResult(result) ? endAction.errorMessage
            : result.message || endAction.errorMessage, false, { code: result.code, details: result.details });
    }
    return result;
}

export async function stopSessionAndMaybeArchive(params: StopSessionAndMaybeArchiveParams): Promise<void | false> {
    const run = (operation?: SessionArchiveOperation) => stopSessionAndRunAction({
        stopSession: () => params.archiveAfterStop === 'always' ? params.stopSession('lifecycle_control') : params.stopSession(),
        stopErrorMessage: params.stopErrorMessage,
        ...(params.archiveAfterStop === 'always' ? { endAction: {
            run: () => params.archiveSession(operation),
            errorMessage: params.archiveErrorMessage,
            canRunAfterStopFailure: (result: SessionMutationResult) => canAttemptArchiveAfterUnavailableStop(params.address, result),
        } } : {}),
    });
    const result = await (params.archiveAfterStop === 'always'
        ? archiveSessionWithPendingState(params.address, run)
        : run());
    return result === false ? false : undefined;
}
