import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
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

export function installDemoDispatchSlots(action: DemoActionDispatch, rpc: DemoRpcDispatch): void {
    actionDispatch = action;
    rpcDispatch = rpc;
}

export function readDemoActionDispatch(): DemoActionDispatch | null {
    return actionDispatch;
}

export function dispatchDemoRpc<R>(request: DemoRpcRequest, decode?: (value: unknown) => R): Promise<R> | null {
    if (!rpcDispatch) return null;
    return rpcDispatch(request).then(result => decode ? decode(result) : result as R);
}
