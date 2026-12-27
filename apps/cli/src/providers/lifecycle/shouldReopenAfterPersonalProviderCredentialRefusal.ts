import { readSessionModelRefProviderConnectionId, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** A settled turn refused a personal Provider credential. Reopen for fresh input. */
export function shouldReopenAfterPersonalProviderCredentialRefusal(
    cause: SessionRuntimeIssueV1['failureCause'],
    model: SessionModelRef | null | undefined,
): boolean {
    if (!cause || model == null || readSessionModelRefProviderConnectionId(model) === null) return false;
    const { httpStatus, failureReason } = cause;
    return httpStatus === 401 || httpStatus === 402 || httpStatus === 403
        || (httpStatus === undefined && failureReason === 'authentication_required');
}
