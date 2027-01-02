import { randomBytes } from 'node:crypto';

import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { describe, expect, it } from 'vitest';

import { decryptLegacyBase64, encryptLegacyBase64 } from '../messageCrypto';
import type { RpcSocket } from '../syntheticAgent/rpcClient';
import { dispatchRuntimeActionE2E } from './runtimeActionE2E';

describe('dispatchRuntimeActionE2E', () => {
  it('dispatches action input through the production execution-run action RPC envelope', async () => {
    const secret = randomBytes(32);
    const calls: Array<{ method: string; request: unknown }> = [];
    const content: SocketRpcContent = {
      mode: 'e2ee',
      cipher: {
        encryptRaw: async value => encryptLegacyBase64(value, secret),
        decryptRaw: async value => decryptLegacyBase64(value, secret),
      },
    };
    const ui = {
      emit(event: string) {
        throw new Error(`Unexpected unacknowledged socket event: ${event}`);
      },
      async emitWithAck<T>(event: string, data: unknown): Promise<T> {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        if (!data || typeof data !== 'object' || !('method' in data) || typeof data.method !== 'string'
          || !('params' in data)) throw new Error('Socket RPC call omitted the encrypted request');
        const { params, callId } = await socketRpcCodec.decodeRequestParams(content, data.params, data.method);
        calls.push({ method: data.method, request: params });
        return {
          ok: true,
          result: await socketRpcCodec.encodeResponse(content, {
            ok: true,
            result: { producer: 'real', frameCount: 2 },
          }, callId),
        } as T;
      },
    } satisfies RpcSocket;

    const response = await dispatchRuntimeActionE2E(
      {
        ui,
        sessionId: 'session-live-qa',
        runId: 'run-live-qa',
        secret,
      },
      'localServices.inventory.list',
      { machineId: 'machine-live-qa' },
    );

    expect(calls).toEqual([
      {
        method: `session-live-qa:${SESSION_RPC_METHODS.EXECUTION_RUN_ACTION}`,
        request: {
          runId: 'run-live-qa',
          actionId: 'localServices.inventory.list',
          input: {
            machineId: 'machine-live-qa',
          },
        },
      },
    ]);
    expect(response).toMatchObject({
      ok: true,
      result: {
        producer: 'real',
        frameCount: 2,
      },
    });
  });
});
