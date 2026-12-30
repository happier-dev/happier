import type {
    DefaultActionExecutorOptions,
    createDefaultActionExecutor as CreateDefaultActionExecutorFn,
    executeBeforeDefaultActionCapture as ExecuteBeforeDefaultActionCaptureFn,
    executeDefaultActionInCapturedAccount as ExecuteDefaultActionInCapturedAccountFn,
    readArtifactViewThroughAction as ReadArtifactViewThroughActionFn,
    withDefaultActionExecuteContext as WithDefaultActionExecuteContextFn,
} from './defaultActionExecutor';

type DefaultActionExecutorInstance = ReturnType<typeof CreateDefaultActionExecutorFn>;

/**
 * Demand-loaded facade over `defaultActionExecutor`. Keeps the full protocol action executor,
 * JSON-schema compiler (`ajv`), YAML parsers, and bundled skill payloads out of the initial
 * Web/Tauri cold-boot entry chunk until an action actually executes.
 */
export function createLazyDefaultActionExecutor(opts?: DefaultActionExecutorOptions): DefaultActionExecutorInstance {
    let executorPromise: Promise<DefaultActionExecutorInstance> | null = null;
    const getExecutor = (): Promise<DefaultActionExecutorInstance> => {
        executorPromise ??= import('./defaultActionExecutor')
            .then((mod) => mod.createDefaultActionExecutor(opts))
            .catch((error) => {
                executorPromise = null;
                throw error;
            });
        return executorPromise;
    };

    return {
        previewSessionTargets: async (target, context, readInputs) =>
            await (await getExecutor()).previewSessionTargets(target, context, readInputs),
        execute: async (actionId, input, context) =>
            await (await getExecutor()).execute(actionId, input, context),
        executeConfirmed: async (actionId, input, context) =>
            await (await getExecutor()).executeConfirmed(actionId, input, context),
        prepare: async (actionId, input, context, options) =>
            await (await getExecutor()).prepare(actionId, input, context, options),
        replayApprovedApprovalRequest: async (args) =>
            await (await getExecutor()).replayApprovedApprovalRequest(args),
    };
}

export async function executeDefaultActionInCapturedAccount(
    ...args: Parameters<typeof ExecuteDefaultActionInCapturedAccountFn>
): ReturnType<typeof ExecuteDefaultActionInCapturedAccountFn> {
    const mod = await import('./defaultActionExecutor');
    return await mod.executeDefaultActionInCapturedAccount(...args);
}

export async function readArtifactViewThroughAction(
    ...args: Parameters<typeof ReadArtifactViewThroughActionFn>
): ReturnType<typeof ReadArtifactViewThroughActionFn> {
    const mod = await import('./defaultActionExecutor');
    return await mod.readArtifactViewThroughAction(...args);
}

export async function withDefaultActionExecuteContext<TResult>(
    ...args: Parameters<typeof WithDefaultActionExecuteContextFn<TResult>>
): Promise<TResult> {
    const mod = await import('./defaultActionExecutor');
    return await mod.withDefaultActionExecuteContext<TResult>(...args);
}

export async function executeBeforeDefaultActionCapture<TResult>(
    ...args: Parameters<typeof ExecuteBeforeDefaultActionCaptureFn<TResult>>
): Promise<TResult> {
    const mod = await import('./defaultActionExecutor');
    return await mod.executeBeforeDefaultActionCapture<TResult>(...args);
}
