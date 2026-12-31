import {
    UiActionDispatchRequestV1Schema,
    parseClientActionDispatchResult,
    withoutClientActionInput,
} from '@happier-dev/protocol/actions/clientDispatchV1';
import { canRouteRequesterAppReview, getActionSpec, matchesRequesterAppReview } from '@happier-dev/protocol/actions/actionSpecs';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { projectKnownAccountAuthorityRetirementReceipt } from '@happier-dev/protocol/actions/accountAuthorityRetirement';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionConfirmationPresenter } from './actionConfirmationPresenter';
import {
    createLazyDefaultActionExecutor as createDefaultActionExecutor,
    withDefaultActionExecuteContext,
} from './lazyDefaultActionExecutor';
import type { InboundMachineRpcContext } from '@/sync/api/session/apiSocket';
import { admittedClientAgentSession } from '@/sync/domains/scope/serverAccountScope';

/** The server authenticates the App or exact Machine continuing its admitted Action. */
export function createUiClientActionReverseHandler(binding: Readonly<{
    serverId: string;
    accountId: string;
    /** Existing Machine carrier for the admitted continuation. */
    machineId?: string;
    sessionScoped?: boolean;
    isCurrent(): boolean;
    canExecute?(sessionId?: string): boolean;
}>) {
    const failure = (errorCode: string) => ({ v: 1 as const, execution: { ok: false as const, errorCode, error: errorCode } });
    return async (raw: unknown, context?: InboundMachineRpcContext) => {
        const request = UiActionDispatchRequestV1Schema.safeParse(raw);
        if (!request.success) return failure('invalid_action_input');
        if (!binding.isCurrent() || binding.canExecute?.(request.data.sessionId) === false || !context || context.signal.aborted) return failure('target_unavailable');
        const { actionId, input, context: admitted } = request.data;
        const spec = getActionSpec(actionId);
        const readOnly = spec.sideEffectClass === 'read' || spec.sideEffectClass === 'none';
        const parentRequestId = admitted.actionRequestId;
        const accepted: { effect?: () => Promise<void> } = {};
        const executor = createDefaultActionExecutor({ admittedClientActionId: actionId,
            ...(context.afterResponse ? { afterClientActionResponse: effect => { accepted.effect = effect; } } : {}),
            ...(binding.machineId && parentRequestId
                ? { admittedClientActionParent: { machineId: binding.machineId, requestId: parentRequestId } } : {}) });
        try {
            const caller = admitted.actionCaller;
            // Only the Machine's Session RPC can carry its admitted Agent caller into the App.
            const agentSession = binding.machineId && binding.sessionScoped && admitted.surface === 'agent'
                && caller?.kind === 'session' && caller.sessionId === request.data.sessionId
                ? { serverId: binding.serverId, accountId: binding.accountId, sessionId: caller.sessionId } : undefined;
            const invocation = {
                ...admitted,
                serverId: binding.serverId,
                expectedAccountId: binding.accountId,
                signal: context.signal,
                ...(agentSession ? { [admittedClientAgentSession]: agentSession } : {}),
            };
            const execution = matchesRequesterAppReview(spec, input, admitted.actionCaller, admitted.surface) && !admitted.approvalRequired
                ? await (async () => {
                    const personAtCli = admitted.surface === 'cli' && isPresentUserHostInvocation(admitted);
                    if (!canRouteRequesterAppReview(spec, admitted.surface)
                        || (admitted.authority !== 'account_automation' && !personAtCli) || admitted.externalActionCredential) {
                        return failure('admission_unavailable').execution;
                    }
                    // The Machine can propose an exact input. Only a press on the
                    // requester's captured App can originate the reviewed effects.
                    const ownInvocation = { surface: 'ui' as const, serverId: binding.serverId,
                        expectedAccountId: binding.accountId, signal: context.signal };
                    const reviewedInput = withoutClientActionInput(input);
                    return await withDefaultActionExecuteContext(undefined, ownInvocation, async (ownExecutor, account) => {
                        const local = { ...ownInvocation, runtimeAccountId: account.accountId, serverIdentityId: account.serverIdentityId };
                        if (spec.approvalPolicy?.uiConfirmation === 'direct') {
                            return ownExecutor.execute(actionId, reviewedInput, { ...local, requesterReviewRequired: true });
                        }
                        const confirmed = await createActionConfirmationPresenter(account)({ actionId, input: reviewedInput, context: local });
                        if (context.signal.aborted || !binding.isCurrent()) return failure('cancelled').execution;
                        return confirmed ? ownExecutor.executeConfirmed(actionId, reviewedInput, local)
                            : failure('approval_canceled').execution;
                    }, actionId);
                })() : await executor.execute(actionId, input, invocation);
            // Retirement cannot disclose the old Account's data. Only a declared,
            // validated self-retirement keeps its already-known status-only receipt.
            let safeExecution = execution;
            if (!binding.isCurrent()) {
                const receipt = projectKnownAccountAuthorityRetirementReceipt(spec, execution);
                if (!receipt) return readOnly ? failure('action_account_scope_changed')
                    : { v: 1 as const, execution: { ...failure('outcome_uncertain').execution,
                        details: { reason: 'client_account_scope_changed' } } };
                safeExecution = receipt;
            }
            const result = parseClientActionDispatchResult(actionId, { v: 1, execution: safeExecution });
            if (result?.ok && accepted.effect) context.afterResponse?.(accepted.effect);
            return result ? { v: 1 as const, execution: result } : failure('invalid_action_output');
        } catch (error) {
            // Preserve the known receipt classification, but don't erase the
            // receiver's safe cause. Messages, payloads and stack paths stay
            // local; the shared sanitizer admits only code/class/status facts.
            const { errorClass, errorCode, httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
            return { v: 1 as const, execution: {
                ...failure(readOnly ? 'action_failed' : 'outcome_uncertain').execution,
                details: { reason: 'client_execution_exception', errorClass, errorCode, httpStatus },
            } };
        }
    };
}
