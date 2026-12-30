import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { createAccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import { log } from '@/log';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

export function createUiUsageSourceActionPort(account: Pick<LazyActionAccountContext, 'serverId' | 'accountId' | 'assertCurrent'>
  & Partial<Pick<LazyActionAccountContext, 'accountLifetime' | 'invocationSignal' | 'credentials' | 'request'>>,
): NonNullable<ActionExecutorDeps['usageSourceAction']> {
  const { credentials, request } = account;
  return createUsageSourceActionPort({
    serverId: account.serverId,
    assertCurrent: context => { context.signal?.throwIfAborted(); account.assertCurrent(); },
    wasNotSent: error => readRpcRequestDisposition(error) === 'notSent',
    rpc: (request, context) => withActionAccountRequestSignal(account, context.signal, signal => machineRpcWithServerScope({
      serverId: account.serverId, accountId: account.accountId, machineId: request.input.machineId,
      method: request.actionId, payload: request.input, signal, preferScoped: true,
      onDispatched: () => { context.signal?.throwIfAborted(); account.assertCurrent(); },
    })).catch((error: unknown) => {
      if (!context.signal?.aborted) log.log(`[usage sources] ${JSON.stringify(projectActionFailureCauseV1(error, request.actionId, { allowUnknownErrorCode: true }))}`);
      throw error;
    }),
    ...(credentials && request ? { dismissalTransport: (key, context) => createAccountKvJsonTransport({
      credentials, key,
      request: (path, init, options) => withActionAccountRequestSignal(account, context.signal, signal =>
        request(path, { ...init, ...(signal ? { signal } : {}) }, options)),
      shouldContinue: () => {
        context.signal?.throwIfAborted();
        account.assertCurrent();
        return true;
      },
    }) } : {}),
  });
}
