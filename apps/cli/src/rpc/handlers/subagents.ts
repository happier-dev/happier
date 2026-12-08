import { readStoredCredentials } from '@/persistence';
import { createRegisteredStoredAccountActionExecutor } from './storedAccountActionExecutor';

import type { RpcActionExecutor } from './_actionDispatchAdapter';
import { SUBAGENT_RPC_SCOPES } from './actionSpecRpcRegistration';
import { registerActionSpecRpcHandlers } from './registerActionSpecRpcHandlers';

type RpcRegistrar = Readonly<{
    registerHandler(method: string, handler: (input: unknown) => Promise<unknown>): void;
}>;

export function registerSubagentRpcHandlers(params: Readonly<{
    rpcHandlerManager: RpcRegistrar;
    actionExecutor?: RpcActionExecutor;
}>): void {
    const storedExecutor = createRegisteredStoredAccountActionExecutor();
    const resolveProductionActionExecutor = async (): Promise<RpcActionExecutor> => {
        const credentials = await readStoredCredentials().catch(() => null);
        if (credentials) return await storedExecutor.read(credentials);
        storedExecutor.clear();
        return {
            execute: async () => ({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' }),
        };
    };
    registerActionSpecRpcHandlers({
        rpcHandlerManager: params.rpcHandlerManager,
        actionExecutor: params.actionExecutor,
        resolveActionExecutor: resolveProductionActionExecutor,
        scopes: SUBAGENT_RPC_SCOPES,
    });
}
