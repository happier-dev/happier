import type { ExecutionRunHostRuntime, ExecutionRunNativeInputContext } from '../executionRunHostRuntime';
import { createExecutionRunCodedError } from '../errors';
import { wrapExecutionRunHostRuntime } from './wrap';

/** The child owns a turn and its observers; the retained controller owns the native runtime. */
export function borrowExecutionRunRuntimeTurn(
    runtime: ExecutionRunHostRuntime,
    runtimeId: string,
    isCurrent: () => boolean,
    authorizeInput: (delivery: 'newTurn' | 'steer') => Promise<void>,
    stopBorrowedTurn: NonNullable<ExecutionRunHostRuntime['stopBorrowedTurn']>,
    readInitialReviewProjectInstructions?: ExecutionRunNativeInputContext['readReviewProjectInstructions'],
): ExecutionRunHostRuntime {
    let pendingReviewRead = readInitialReviewProjectInstructions;
    const subscriptions = new Set<() => void>();
    const assertCurrent = () => {
        if (!isCurrent()) throw createExecutionRunCodedError('execution_run_not_allowed', 'The retained reviewer is unavailable');
    };
    return wrapExecutionRunHostRuntime({
        passthrough: { stopBorrowedTurn },
        readPermissionCapability: () => runtime.permissionCapability,
        readPendingPermissionRequests: () => runtime.readPendingPermissionRequests?.bind(runtime),
        readInteraction: () => runtime.interaction,
        readCancelActiveTurn() {
            const cancelActiveTurn = runtime.cancelActiveTurn?.bind(runtime);
            return cancelActiveTurn && (async (_runtimeId, turnId, onRequest) =>
                isCurrent() && await cancelActiveTurn(runtimeId, turnId, onRequest));
        },
        readExecuteAction: () => runtime.executeAction?.bind(runtime),
        readToolNormalizationSource: () => runtime.toolNormalizationSource,
        readResumeSupport: opts => runtime.readResumeSupport(opts),
        readPrepareInputBudget: () => runtime.prepareInputBudget ? async () => {
            assertCurrent();
            const budget = await runtime.prepareInputBudget!();
            assertCurrent();
            return budget;
        } : undefined,
        readProviderSessionId: () => runtime.readProviderSessionId?.bind(runtime),
        readModelContextWindowTokens: () => runtime.readModelContextWindowTokens?.bind(runtime),
        readCanContinueAfterCancellation: () => runtime.canContinueAfterCancellation?.bind(runtime),
        async provisionRuntime() {
            assertCurrent();
            return { runtimeId };
        },
        async deliverInput(_runtimeId, input, context) {
            assertCurrent();
            await authorizeInput('newTurn');
            assertCurrent();
            // Repair and later inputs continue this round without opening its Project document again.
            const readReviewProjectInstructions = pendingReviewRead;
            pendingReviewRead = undefined;
            return await runtime.deliverInput(runtimeId, input,
                readReviewProjectInstructions ? { ...context, readReviewProjectInstructions } : context);
        },
        readSteerInput: () => runtime.steerInput ? async (_runtimeId, input, context) => {
            assertCurrent();
            await authorizeInput('steer');
            assertCurrent();
            return await runtime.steerInput!(runtimeId, input, context);
        } : undefined,
        getRuntimeLifetimeSignal: () => runtime.getRuntimeLifetimeSignal(),
        readSubscribeProviderInputOutcomes: () => runtime.subscribeProviderInputOutcomes?.bind(runtime),
        readSubscribeRuntimeEvents: () => runtime.subscribeRuntimeEvents?.bind(runtime),
        readActiveTurnAdmissionWitness: () => runtime.readActiveTurnAdmissionWitness?.bind(runtime),
        async cancel() {
            if (isCurrent()) await runtime.cancel(runtimeId);
        },
        subscribeMessages(handler) {
            const unsubscribe = runtime.subscribeMessages(message => {
                if (isCurrent()) handler(message);
            });
            subscriptions.add(unsubscribe);
            return () => { subscriptions.delete(unsubscribe); unsubscribe(); };
        },
        readRespondToPermission: () => runtime.respondToPermission?.bind(runtime),
        readAbortPendingPermissionRequests: () => async reason => {
            if (isCurrent()) await runtime.abortPendingPermissionRequests?.(reason);
        },
        readWaitForTurnCompletion: () => runtime.waitForTurnCompletion?.bind(runtime),
        readProbeTurnLiveness: () => runtime.probeTurnLiveness?.bind(runtime),
        async dispose() {
            for (const unsubscribe of subscriptions) unsubscribe();
            subscriptions.clear();
        },
    });
}
