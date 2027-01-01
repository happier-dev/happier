import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import type { BrowserShellContextState } from '@/components/browser/BrowserShell';
import { describeSessionUploadFailure } from '@/components/transfers/describeSessionUploadFailure';
import type { SessionMachineTargetIdentity } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { classifyTransferFailure } from '@/sync/domains/transfers/runtime/transferRuntime';
import { readRuntimeActionDisabledReason, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';

/** Browser capture failures retain their codes without revealing page or transport content. */
export function alertBrowserContextUnavailable(
    reason: Parameters<NonNullable<BrowserShellContextState['onAttachUnavailable']>>[0],
    sessionTarget: SessionMachineTargetIdentity,
): void {
    const fallback = t('browserContext.composer.contextUnavailable');
    const failure = 'ok' in reason ? reason : reason.failure;
    if (!failure && !('ok' in reason)) {
        alertActionFailure({ reason: fallback, code: reason.reasonCode, context: { lifecycleState: reason.lifecycleState } });
        return;
    }
    if (!failure) return;
    const cause = failure.failureCause === undefined ? null : readActionFailureCauseV1(failure.failureCause);
    const runtimeRefusal = readRuntimeActionDisabledReason(failure);
    const code = runtimeRefusal?.family === 'browser' && typeof failure.error === 'string'
        ? failure.error
        : failure.errorCode ?? null;
    const details = readSafeFailureDetails(failure.details);
    const message = details.reason === 'attachment_upload'
        ? resolveActionExecutionFailureMessage(failure, describeSessionUploadFailure(
            code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE ? 'sessionUnavailable' : classifyTransferFailure(failure),
            sessionTarget,
        ), { closedCodesOnly: true })
        : fallback;
    alertActionFailure({
        reason: message,
        code,
        requestId: failure.requestId,
        context: {
            ...details,
            ...(cause ? {
                phase: cause.phase,
                errorClass: cause.errorClass,
                causeCode: cause.errorCode,
                httpStatus: cause.httpStatus,
            } : {}),
        },
    });
}
