import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { createSessionLifecycleRpcActionExecutor } from '@/rpc/handlers/sessionLifecycleActionExecutor';
import { logger } from '@/ui/logger';
import { readSessionStopRequestSource } from '@/daemon/sessions/stopSessionDiagnostics';
import { StopSessionResultSchema, type StopSessionResult } from '@/daemon/sessions/stopSessionContract';

import type { SessionLifecycleMachineHandlers } from './sessionLifecycleTypes';
import { isRequesterSessionLifecycleCurrent } from './requesterSessionLifecycle';

export function createMachineSessionStopLifecycleActionExecutor(params: Readonly<{
    stopSession: SessionLifecycleMachineHandlers['stopSession'];
}>): RpcActionExecutor {
    const executor = createSessionLifecycleRpcActionExecutor({
        'session.stop': async (rawParams: unknown, context) => {
            const { sessionId, stopIntent } = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as { sessionId?: unknown; stopIntent?: unknown };

            if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
                throw new Error('Session ID is required');
            }

            const normalizedSessionId = sessionId.trim();
            const rawResult = await params.stopSession(normalizedSessionId, {
                source: readSessionStopRequestSource(context?.localActionContext),
                transport: 'machine_rpc',
                ...(stopIntent === 'explicit_stop' ? { stopIntent } : {}),
            });
            const result: StopSessionResult = typeof rawResult === 'boolean'
                ? (rawResult ? { status: 'requested' } : { status: 'not_found' })
                : StopSessionResultSchema.parse(rawResult);

            logger.debug(`[API MACHINE] Stop session ${normalizedSessionId}: ${result.status}`);
            return result;
        },
    });
    return { execute: async (actionId, input, context) => {
        const sessionId = input && typeof input === 'object' ? Reflect.get(input, 'sessionId') : undefined;
        if (typeof sessionId === 'string' && !await isRequesterSessionLifecycleCurrent(sessionId.trim(), context)) {
            const errorCode = context?.signal?.aborted ? 'cancelled' : 'target_unavailable';
            return { ok: false, errorCode, error: errorCode };
        }
        return await executor.execute(actionId, input, context);
    } };
}
