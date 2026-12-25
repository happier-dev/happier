import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createSessionLifecycleRpcActionExecutor } from '@/rpc/handlers/sessionLifecycleActionExecutor';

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
}>): SessionLifecycleActionHandler<SpawnSessionResult> {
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

    let continueWithReplayHandlerPromise: Promise<SessionLifecycleActionHandler> | null = null;
    const loadContinueWithReplayHandler = (): Promise<SessionLifecycleActionHandler> => {
        continueWithReplayHandlerPromise ??= import('./lifecycle/createContinueWithReplayLifecycleActionHandler')
            .then(({ createContinueWithReplayLifecycleActionHandler }) => createContinueWithReplayLifecycleActionHandler({
                sessionHostBridge,
                spawnSession: params.handlers.spawnSession,
                stopSession: params.handlers.stopSession,
                deps: params.deps,
            }))
            .catch((error) => {
                continueWithReplayHandlerPromise = null;
                throw error;
            });
        return continueWithReplayHandlerPromise;
    };

    let forkHandlerPromise: Promise<SessionLifecycleActionHandler> | null = null;
    const loadForkHandler = (): Promise<SessionLifecycleActionHandler> => {
        forkHandlerPromise ??= import('./lifecycle/createForkSessionLifecycleActionHandler')
            .then(({ createForkSessionLifecycleActionHandler }) => createForkSessionLifecycleActionHandler({
                sessionHostBridge,
                resolveExecutionSurfaces,
                handlers: params.handlers,
                deps: params.deps,
            }))
            .catch((error) => {
                forkHandlerPromise = null;
                throw error;
            });
        return forkHandlerPromise;
    };

    return createSessionLifecycleRpcActionExecutor({
        'session.continue_with_replay': async (raw, context) => await (await loadContinueWithReplayHandler())(raw, context),
        'session.fork': async (raw, context) => await (await loadForkHandler())(raw, context),
    });
}
