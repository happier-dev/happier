import { expect, it } from 'vitest';

import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { withSessionWorkCapacity } from './sessionWorkCapacity';

it('retains the Workflow loan before handoff and returns its place after the exact Run ends', async () => {
  const sessionId = 'lead';
  const runId = 'workflow';
  let metadata = createTestMetadata({ workCapacityV1: { v: 1, limit: 1 } });
  let ended = false;
  const host: HappyMcpSessionClient = {
    sessionId,
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
    getMetadataSnapshot: () => metadata,
    updateMetadata: async update => { metadata = update(metadata); },
    readWorkingManagedSessionCount: async () => 0,
    readActiveExecutionRunCount: () => 0,
  };
  const readFinished = async (ids: string[]) => new Set(ids.filter(id => id === runId && ended));
  await withSessionWorkCapacity(host, undefined, undefined, async capacity => {
    expect(readSessionWorkCapacityV1(metadata)?.workflowShares).toEqual({ [runId]: 1 });
    expect(capacity).toEqual({ freePlaces: 1, requestedPlaces: 1 });
    return { ok: true, result: { runId } };
  }, readFinished, runId);

  const availableToDirectWork = async () => {
    const result = await withSessionWorkCapacity(host, undefined, undefined, async capacity => ({
      ok: true, result: capacity?.freePlaces,
    }), readFinished);
    expect(result.ok).toBe(true);
    return result.ok ? result.result : undefined;
  };
  expect(await availableToDirectWork()).toBe(0);
  ended = true;
  expect(await availableToDirectWork()).toBe(1);
  expect(readSessionWorkCapacityV1(metadata)).toEqual({ v: 1, limit: 1 });
});
