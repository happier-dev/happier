import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RpcActionExecutor, RpcActionExecutorContext } from './_actionDispatchAdapter';

export type SessionLifecycleActionId =
    | 'session.stop'
    | 'session.delete'
    | 'session.fork'
    | 'session.continue_with_replay'
    | 'session.rollback'
    | 'session.checkpoint_code_rollback'
    | 'session.checkpoint'
    | 'session.restore'
    | 'session.handoff'
    | 'session.handoff.prepare_target'
    | 'session.handoff.prepare_target.resume'
    | 'session.handoff.prepare_target_result.get'
    | 'session.handoff.commit'
    | 'session.handoff.abort'
    | 'session.handoff.status.get';

export type SessionLifecycleActionHandlers = Partial<Record<
    SessionLifecycleActionId,
    (input: unknown, context?: RpcHandlerContext) => Promise<unknown>
>>;

export function createSessionLifecycleRpcActionExecutor(
    handlers: SessionLifecycleActionHandlers,
): RpcActionExecutor {
    return {
        execute: async (actionId, input, context) => {
            const handler = handlers[actionId as SessionLifecycleActionId];
            if (!handler) {
                return {
                    ok: false,
                    errorCode: 'unsupported_action',
                    error: `unsupported_action:${actionId}`,
                };
            }
            const executeEffect = async (context: RpcActionExecutorContext | undefined) => ({
                ok: true as const,
                result: await handler(input, context
                    ? {
                        signal: context.signal ?? new AbortController().signal,
                        ...(context.machineAdmission ? { machineAdmission: context.machineAdmission } : {}),
                        ...(context.verifyMachineAdmissionCurrent ? { verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent } : {}),
                        ...(context.requesterSessionBootstrap ? { requesterSessionBootstrap: context.requesterSessionBootstrap } : {}),
                        ...(context.sessionActionOrigin ? { sessionActionOrigin: context.sessionActionOrigin } : {}),
                        ...(context.callerInputAuthorization ? { callerInputAuthorization: context.callerInputAuthorization } : {}),
                        callerAuthority: context.authority ?? 'account_automation',
                        ...(context.surface || context.actionCaller || context.approvalOrigin || context.approvedActionReplay
                            || context.operationProgress || context.operationOwnerUpdate || context.operationAcceptance || context.operationReview
                            ? {
                                localActionContext: {
                                    surface: context.surface,
                                    ...(context.actionCaller ? { actionCaller: context.actionCaller } : {}),
                                    ...(context.approvalOrigin ? { approvalOrigin: context.approvalOrigin } : {}),
                                    ...(context.approvedActionReplay ? { approvedActionReplay: context.approvedActionReplay } : {}),
                                    ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
                                    ...(context.operationAcceptance ? { operationAcceptance: context.operationAcceptance } : {}),
                                    ...(context.operationCancellation ? { operationCancellation: context.operationCancellation } : {}),
                                    ...(context.operationReview ? { operationReview: context.operationReview } : {}),
                                    ...(context.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: context.requesterWorkAttributionV1 } : {}),
                                    ...(context.operationProgress
                                        ? { operationProgress: context.operationProgress }
                                        : {}),
                                    ...(context.operationOwnerUpdate
                                        ? { operationOwnerUpdate: context.operationOwnerUpdate }
                                        : {}),
                                },
                            }
                            : {}),
                    }
                    : undefined),
            });
            if (context?.runActionOperation && context.operationAcceptance?.actionId !== actionId) {
                const spec = await loadActionSpecAsync(actionId);
                if (!spec) throw new Error(`Unknown action spec: ${actionId}`);
                if (spec.operation) {
                    return context.runActionOperation({ actionId, input, context, execute: executeEffect });
                }
            }
            return executeEffect(context);
        },
    };
}
