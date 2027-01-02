import { EXECUTION_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunGetResponseAnswerSchema, type ExecutionRunGetRequest } from '@happier-dev/protocol/execution/runs/responseSchemas';

import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

export async function readWorkspaceExecutionRun(
    execute: ((actionId: typeof EXECUTION_RUN_GET_ACTION_ID_V1, input: unknown, operation?: UiActionOperation) => Promise<ActionExecuteResult>) | null,
    request: ExecutionRunGetRequest,
    operation: UiActionOperation,
) {
    try {
        if (!execute) throw new Error(t('runs.runDetails.failedToLoad'));
        const result = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId: null, ...request }, operation);
        if (!result.ok) return result;
        const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(result.result);
        return parsed.success ? { ok: true as const, ...parsed.data }
            : { ok: false as const, error: t('runs.runDetails.failedToLoad'), errorCode: 'execution_run_invalid_response' };
    } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : t('runs.runDetails.failedToLoad'),
            errorCode: 'execution_run_target_unavailable' };
    }
}
