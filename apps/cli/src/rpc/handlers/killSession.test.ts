import { describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { registerKillSessionHandler } from './killSession';

describe('registerKillSessionHandler', () => {
  it('reports a failed Stop and acknowledges a retry after initiation', async () => {
    const handlers = new Map<string, (input: unknown) => unknown>();
    let finishDisposal!: () => void;
    const disposal = new Promise<void>(resolve => { finishDisposal = resolve; });
    const initiateStop = vi.fn()
      .mockRejectedValueOnce(new Error('Runtime disposal failed'))
      .mockImplementationOnce(() => disposal);

    registerKillSessionHandler({
      registerHandler(method, handler) {
        handlers.set(method, handler as (input: unknown) => unknown);
      },
    }, initiateStop);

    const handler = handlers.get(RPC_METHODS.KILL_SESSION);
    if (!handler) throw new Error('Expected the Stop RPC handler');
    await expect(handler({})).resolves.toEqual({ status: 'incomplete', reason: 'explicit_stop_failed' });

    const retry = Promise.resolve(handler({}));
    const pending = Symbol('pending');
    try {
      expect(await Promise.race([retry, new Promise(resolve => setImmediate(() => resolve(pending)))]))
        .toBe(pending);
    } finally {
      finishDisposal();
    }
    await expect(retry).resolves.toEqual({ status: 'requested' });
  });
});
