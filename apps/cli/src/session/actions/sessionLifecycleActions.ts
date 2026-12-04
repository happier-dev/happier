import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { createSessionLifecycleRpcActionExecutor } from '@/rpc/handlers/sessionLifecycleActionExecutor';

import { createContinueWithReplayLifecycleActionHandler } from './lifecycle/createContinueWithReplayLifecycleActionHandler';
import { createForkSessionLifecycleActionHandler } from './lifecycle/createForkSessionLifecycleActionHandler';
import { createSpawnNewSessionLifecycleActionHandler } from './lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { createMachineSessionStopLifecycleActionExecutor } from './lifecycle/createStopSessionLifecycleActionExecutor';
import type {
    SessionLifecycleActionHandler,
    SessionLifecycleMachineDeps,
    SessionLifecycleMachineHandlers,
} from './lifecycle/sessionLifecycleTypes';

export { createMachineSessionStopLifecycleActionExecutor };

/** The private machine spawn transport uses the existing lifecycle owner directly. */
export function createMachineSessionSpawnRpcHandler(params: Readonly<{
    handlers: Pick<SessionLifecycleMachineHandlers, 'spawnSession'> & Partial<Pick<SessionLifecycleMachineHandlers, 'stopSession'>>;
    serverId?: string;
    awaitAgentSessionOpen?: SessionLifecycleMachineDeps['awaitAgentSessionOpen'];
}>): SessionLifecycleActionHandler {
    return createSpawnNewSessionLifecycleActionHandler({
        spawnSession: params.handlers.spawnSession,
        ...(params.handlers.stopSession ? { stopSession: params.handlers.stopSession } : {}),
        ...(params.serverId ? { serverId: params.serverId } : {}),
        ...(params.awaitAgentSessionOpen ? { awaitAgentSessionOpen: params.awaitAgentSessionOpen } : {}),
    });
}

export function createMachineSessionLifecycleActionExecutor(params: Readonly<{
    handlers: SessionLifecycleMachineHandlers;
    deps?: SessionLifecycleMachineDeps;
}>): RpcActionExecutor {
    const sessionHostBridge = getSessionHostBridge();
    const resolveExecutionSurfaces = params.deps?.resolveExecutionSurfaces
        ?? sessionHostBridge.resolveExecutionSurfaces.bind(sessionHostBridge);

    return createSessionLifecycleRpcActionExecutor({
        'session.continue_with_replay': createContinueWithReplayLifecycleActionHandler({
            sessionHostBridge,
            spawnSession: params.handlers.spawnSession,
            stopSession: params.handlers.stopSession,
            deps: params.deps,
        }),
        'session.fork': createForkSessionLifecycleActionHandler({
            sessionHostBridge,
            resolveExecutionSurfaces,
            handlers: params.handlers,
            deps: params.deps,
        }),
    });
}
