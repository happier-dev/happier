import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpc';
import type { SessionGoalControlFailureV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type SessionGoalFailureResult = Readonly<{
    ok: false;
    error: string;
    errorCode?: string;
    goalControlFailure?: SessionGoalControlFailureV1;
}>;

export type SessionGoalFailurePresentation = Readonly<{
    title: string;
    message: string;
}>;

const GOAL_CONTROL_NOT_READY_ERROR_CODES: ReadonlySet<string> = new Set([
    'unsupported_session_runtime_method',
    'session_goal_control_remote_unavailable',
]);

const GOAL_CONTROL_UNSUPPORTED_ERROR_CODES: ReadonlySet<string> = new Set([
    'session_goal_control_unsupported',
    RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    RPC_ERROR_CODES.METHOD_NOT_FOUND,
]);

function isGoalControlNotReadyResult(result: SessionGoalFailureResult): boolean {
    if (result.errorCode && GOAL_CONTROL_NOT_READY_ERROR_CODES.has(result.errorCode)) return true;
    return result.error === 'session_goal_control_remote_unavailable'
        || result.error.startsWith('unsupported_session_runtime_method:');
}

function isGoalControlUnsupportedResult(result: SessionGoalFailureResult): boolean {
    if (result.errorCode && GOAL_CONTROL_UNSUPPORTED_ERROR_CODES.has(result.errorCode)) return true;
    return result.error === 'session_goal_control_unsupported'
        || result.error === RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE
        || result.error === RPC_ERROR_MESSAGES.METHOD_NOT_FOUND;
}

export function resolveSessionGoalFailurePresentation(
    result: SessionGoalFailureResult,
    options?: Readonly<{ statusOnly?: boolean }>,
): SessionGoalFailurePresentation {
    if (
        options?.statusOnly === true
        && (
            result.errorCode === 'goal_objective_required'
            || result.error === 'goal_objective_required'
            || result.errorCode === 'invalid_parameters'
            || result.error === 'invalid_parameters'
        )
    ) {
        return {
            title: t('session.workState.noCurrentGoalTitle'),
            message: t('session.workState.noCurrentGoalMessage'),
        };
    }
    if (isGoalControlNotReadyResult(result)) {
        return {
            title: t('session.workState.notReadyTitle'),
            message: t('session.workState.notReadyMessage'),
        };
    }
    if (
        isGoalControlUnsupportedResult(result)
        || /goals?\s+feature\s+is\s+disabled/i.test(result.error)
    ) {
        return {
            title: t('session.workState.unsupportedTitle'),
            message: t('session.workState.unsupportedMessage'),
        };
    }
    // The Agent already took the change; only Happier's own record of it failed, for a cause this phase doesn't name.
    if (result.goalControlFailure?.phase === 'host_publication_rejected') {
        return {
            title: t('session.workState.notRecordedTitle'),
            message: t('session.workState.notRecordedMessage'),
        };
    }
    return { title: t('common.error'), message: resolveActionExecutionErrorMessage(result, result.error) };
}
