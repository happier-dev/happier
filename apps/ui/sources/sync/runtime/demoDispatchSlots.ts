import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import type { DefaultActionExecutorOptions, UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';

export type DemoActionDispatch = (
    actionId: ActionId, input: unknown, context?: UiActionExecutorContext, options?: DefaultActionExecutorOptions,
) => Promise<ActionExecuteResult>;

export type DemoRpcRequest = Readonly<{
    target: { kind: 'machine' | 'session'; id: string };
    method: string;
    payload: unknown;
    serverId?: string | null;
    signal?: AbortSignal;
    onIssued?: () => void;
}>;
export type DemoRpcDispatch = (request: DemoRpcRequest) => Promise<unknown>;

let actionDispatch: DemoActionDispatch | null = null;
let rpcDispatch: DemoRpcDispatch | null = null;

/** Returns the way back to what was installed before, for a dev specimen that answers only while its own sheet is open. */
export function installDemoDispatchSlots(action: DemoActionDispatch, rpc: DemoRpcDispatch): () => void {
    const [previousAction, previousRpc] = [actionDispatch, rpcDispatch];
    actionDispatch = action;
    rpcDispatch = rpc;
    return () => { actionDispatch = previousAction; rpcDispatch = previousRpc; };
}

export function readDemoActionDispatch(): DemoActionDispatch | null {
    return actionDispatch;
}

/**
 * The one Demo RPC seam. The Demo's typed refusal is not a method result, so it reaches the reader's own
 * failure handling undecoded instead of being rejected by every method's result decoder.
 */
export function dispatchDemoRpc<R>(request: DemoRpcRequest, decode?: (value: unknown) => R): Promise<R> | null {
    if (!rpcDispatch) return null;
    return rpcDispatch(request).then(result => decode && !isDemoUnavailable(result) ? decode(result) : result as R);
}
