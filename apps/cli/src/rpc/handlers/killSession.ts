import type { StopSessionResult } from '@happier-dev/protocol/sessionStop';
import type { RpcHandlerContext, RpcHandlerRegistrar } from "@/api/rpc/types";
import { logger } from "@/ui/logger";
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

interface KillSessionRequest {
    // No parameters needed
}

export function registerKillSessionHandler(
    rpcHandlerManager: RpcHandlerRegistrar,
    initiateStop: (context?: RpcHandlerContext) => Promise<void>
) {
    rpcHandlerManager.registerHandler<KillSessionRequest, StopSessionResult>(RPC_METHODS.KILL_SESSION, async (_request, context) => {
        logger.debug('Kill session request received');

        try {
            await initiateStop(context);
        } catch (error) {
            logger.warn('Could not initiate Session Stop', error);
            return { status: 'incomplete', reason: 'explicit_stop_failed' };
        }

        return { status: 'requested' };
    });
}
