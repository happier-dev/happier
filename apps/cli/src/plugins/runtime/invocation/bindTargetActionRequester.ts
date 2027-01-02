import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { InvokeTargetActionParams } from './targetActionRegistry';

/** Replace every view of the same signed root before its admitted handler creates services. */
export function bindTargetActionRequester(
    invocation: InvokeTargetActionParams,
    retained: ActionExecutorContext['externalActionExecutionAuthorization'],
): InvokeTargetActionParams {
    if (!retained) return invocation;
    const { approvalContext, externalActionContext, requesterAccount } = invocation;
    return {
        ...invocation,
        ...(approvalContext ? { approvalContext: {
            ...approvalContext,
            ...(approvalContext.externalActionExecutionAuthorization?.token === retained.token
                ? { externalActionExecutionAuthorization: retained } : {}),
            ...(approvalContext.callerInputAuthorization?.token === retained.token ? { callerInputAuthorization: retained } : {}),
        } } : {}),
        ...(externalActionContext?.externalActionExecutionAuthorization.token === retained.token
            ? { externalActionContext: { ...externalActionContext, externalActionExecutionAuthorization: retained } } : {}),
        ...(requesterAccount ? {
            requesterAccount: readRequesterAccountActionContext(retained)?.savedSecretOperationContext,
        } : {}),
    };
}
