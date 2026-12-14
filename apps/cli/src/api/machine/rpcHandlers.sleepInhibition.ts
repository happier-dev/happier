import { MachineSleepInhibitionExtendRequestV1Schema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { extendSleepInhibition } from '@/integrations/sleepInhibition';
import type { RpcHandlerRegistrar } from '../rpc/types';

export function registerMachineSleepInhibitionRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
}>): void {
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SLEEP_INHIBITION_EXTEND, async (raw: unknown) => {
    const request = MachineSleepInhibitionExtendRequestV1Schema.parse(raw);
    return { sleepInhibition: await extendSleepInhibition(request.minutes) };
  });
}
