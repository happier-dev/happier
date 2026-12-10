import { FileSaveResultSchema, type FileSaveInput } from '@happier-dev/protocol/actions/fileSaveActionFamily';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

let execute: ReturnType<typeof createFrontDoorActionExecute> | null = null;

/** UI and automation use the same answering-client file handoff Action. */
export async function requestSaveFile(input: FileSaveInput, scope?: ServerAccountScope): Promise<
    ReturnType<typeof FileSaveResultSchema.parse> | (Readonly<{ status: 'failed' }> & ActionExecuteFailure)
> {
    try {
        if (execute === null) {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            execute ??= createFrontDoorActionExecute();
        }
        const result = await execute('files.save', input, { surface: 'ui', actionCaller: { kind: 'host' },
            ...(scope ? { serverId: scope.serverId, expectedAccountId: scope.accountId } : {}) });
        if (!result.ok) return { status: 'failed', ...result };
        const saved = FileSaveResultSchema.safeParse(result.result);
        return saved.success ? saved.data : { status: 'failed', ok: false, errorCode: 'file_save_failed', error: 'file_save_failed' };
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        return failure ? { status: 'failed', ...failure }
            : { status: 'failed', ok: false, errorCode: 'file_save_failed', error: 'file_save_failed' };
    }
}
