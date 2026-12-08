import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import type { DemoActionDispatch, DemoRpcDispatch, DemoRpcRequest } from '@/sync/runtime/demoDispatchSlots';
import { demoUnavailableError, demoUnavailableResult } from '@/sync/runtime/demoUnavailable';

type ActionHandler = (
    input: unknown, context: Parameters<DemoActionDispatch>[2], options: Parameters<DemoActionDispatch>[3],
) => ActionExecuteResult | Promise<ActionExecuteResult>;
type RpcHandler = (request: DemoRpcRequest) => unknown | Promise<unknown>;
type HttpHandler = (url: URL, init?: RequestInit, input?: RequestInfo | URL) => Response | Promise<Response>;

export function createDemoBackend(origin: string) {
    const actions = new Map<ActionId, ActionHandler>();
    const methods = new Map<string, RpcHandler>();
    const paths = new Map<string, HttpHandler>();

    const dispatchAction: DemoActionDispatch = async (actionId, input, context, options) => {
        context?.signal?.throwIfAborted();
        const handler = actions.get(actionId);
        return handler ? handler(input, context, options) : demoUnavailableResult();
    };
    const dispatchRpc: DemoRpcDispatch = async (request) => {
        request.signal?.throwIfAborted();
        const handler = methods.get(request.method);
        if (!handler) throw demoUnavailableError(request.method);
        request.onIssued?.();
        return handler(request);
    };
    const fetch: RuntimeFetch = async (input, init) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, origin);
        if (url.protocol === 'data:' || url.protocol === 'blob:') return globalThis.fetch(input, init);
        const handler = url.origin === origin ? paths.get(url.pathname) : undefined;
        if (handler) return handler(url, init, input);
        throw demoUnavailableError(url.pathname);
    };

    return {
        registerAction(actionId: ActionId, handler: ActionHandler): void { actions.set(actionId, handler); },
        registerRpc(method: string, handler: RpcHandler): void { methods.set(method, handler); },
        registerHttp(path: string, handler: HttpHandler): void { paths.set(path, handler); },
        dispatchAction,
        dispatchRpc,
        fetch,
    };
}

export type DemoBackend = ReturnType<typeof createDemoBackend>;
