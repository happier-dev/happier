import { ProviderMachineIdSchema } from '@happier-dev/protocol/providers/ids';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DaemonProviderModelLoadRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import type { DaemonProviderModelLoadRequestV1 } from '@happier-dev/protocol/rpc/providers';

import type { ProviderModelLoadAccountScope, ProviderModelLoadRequest, ProviderModelLoadResult, ProviderModelUnloadRequest } from './load';

export const ProviderModelLoadRpcRequestSchema: typeof DaemonProviderModelLoadRequestV1Schema = DaemonProviderModelLoadRequestV1Schema;
export type ProviderModelLoadRpcRequest = DaemonProviderModelLoadRequestV1;

type ProviderModelLoadRpcDependencies = Readonly<{
  machineId: string;
  loadNow(input: ProviderModelLoadRequest, accountScope?: ProviderModelLoadAccountScope): Promise<ProviderModelLoadResult>;
  cancelNow(input: ProviderModelLoadRequest, accountScope?: ProviderModelLoadAccountScope): Promise<ProviderModelLoadResult>;
  unloadNow(input: ProviderModelUnloadRequest): Promise<ProviderModelLoadResult>;
}>;

type ProviderModelLoadRpcContext = Readonly<{
  signal?: AbortSignal;
  accountScope?: ProviderModelLoadAccountScope;
}>;

async function executeProviderModelLoad(
  dependencies: ProviderModelLoadRpcDependencies,
  input: ProviderModelLoadRpcRequest,
  context: ProviderModelLoadRpcContext,
): Promise<ProviderModelLoadResult> {
  const ownedMachineId = ProviderMachineIdSchema.parse(dependencies.machineId);
  if (input.machineId !== ownedMachineId) {
    return {
      status: 'error',
      error: createProviderErrorV1('provider_not_enabled_on_machine', {
        connectionId: input.connectionId,
        machineId: input.machineId,
      }),
    };
  }
  if (input.action === 'unload') return dependencies.unloadNow({
    connectionId: input.connectionId,
    machineId: input.machineId,
    instanceId: input.instanceId,
    ...(context.signal ? { signal: context.signal } : {}),
  });
  const request = {
    connectionId: input.connectionId,
    machineId: input.machineId,
    modelId: input.modelId,
    ...(context.signal ? { signal: context.signal } : {}),
  };
  return input.action === 'cancel'
    ? dependencies.cancelNow(request, context.accountScope)
    : dependencies.loadNow(request, context.accountScope);
}

/** Strict machine-RPC surface. No endpoint, descriptor, body, or credential is admitted. */
export function createProviderModelLoadRpcHandler(dependencies: ProviderModelLoadRpcDependencies) {
  return async (
    rawInput: unknown,
    context: ProviderModelLoadRpcContext = {},
  ): Promise<ProviderModelLoadResult> => executeProviderModelLoad(
    dependencies,
    ProviderModelLoadRpcRequestSchema.parse(rawInput),
    context,
  );
}
