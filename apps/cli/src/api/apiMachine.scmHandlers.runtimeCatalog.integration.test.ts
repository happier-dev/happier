import { describe, expect, it } from 'vitest';

import type { Machine } from '@/api/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { ApiMachineClient } from './apiMachine';

function createMachine(): Machine {
  return {
    id: 'machine-test',
    encryptionKey: new Uint8Array(32).fill(7),
    encryptionVariant: 'legacy',
    metadata: null,
    metadataVersion: 0,
    daemonState: null,
    daemonStateVersion: 0,
  };
}

describe('ApiMachineClient SCM handlers', () => {
  it('registers SCM RPCs as machine-scoped handlers', () => {
    const client = new ApiMachineClient('token', createMachine());
    const rpc = (client as unknown as { rpcHandlerManager: {
      hasHandler: (method: string) => boolean;
    } }).rpcHandlerManager;

    expect(rpc.hasHandler(RPC_METHODS.SCM_STATUS_SNAPSHOT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_DIFF_FILE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_DIFF_COMMIT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_LOG_LIST)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_LIST)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_GET)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_CHECKOUT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_PULL_REQUEST_RUN_STACKED)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_HOSTING_REPOSITORY_PUBLISH)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_REPOSITORY_CLONE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_REPOSITORY_REMOVE_INDEX_LOCK)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.SCM_WORKTREES_ENRICHMENT)).toBe(true);
  });
});
