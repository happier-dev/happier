import { readSessionModelRefProviderConnectionId, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** A settled turn refused a personal Provider credential. Reopen for fresh input. */
export function shouldReopenAfterPersonalProviderCredentialRefusal(
    cause: SessionRuntimeIssueV1['failureCause'],
    model: SessionModelRef | null | undefined,
): boolean {
    return cause?.failureReason === 'authentication_required' && cause.httpStatus === 401
        && model != null && readSessionModelRefProviderConnectionId(model) !== null;
}
