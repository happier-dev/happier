import { describe, expect, it } from 'vitest';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerManagedRepositoryPresence } from './managedRepositoryPresence';

const request = { machineId: 'controller', managedId: 'requester-resource', requesterAccountId: 'person',
  repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/repo' } };

describe('managed repository presence', () => {
  it('reads only the admitted requester target and distinguishes present from absent', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'controller', encryptionMode: 'plain', logger: () => {} });
    let opened = 0;
    let occupied = true;
    registerManagedRepositoryPresence(rpc, { machineId: 'controller',
      openTarget: async input => { opened++;
        expect(input).toMatchObject({ managedId: request.managedId, requesterAccountId: request.requesterAccountId,
          repositoryPresence: true });
        return { repositoryCacheRoot: '/home/person/.happier/repositories', exec: async () => occupied
          ? { status: 0, stdout: 'https://github.com/acme/repo.git\n', stderr: '' }
          : { status: 42, stdout: '', stderr: '' } }; },
    });
    const result = await rpc.handleRequest({ method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
      params: request, authorization: ACTION_API_SERVER_ORIGIN });
    expect(result).toEqual({ status: 'present' });
    expect(opened).toBe(1);
    occupied = false;
    expect(await rpc.handleRequest({ method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
      params: request, authorization: ACTION_API_SERVER_ORIGIN })).toEqual({ status: 'absent' });
    const denied = await rpc.handleRequest({ method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
      params: request });
    expect(denied).toEqual({ status: 'unavailable' });
    expect(opened).toBe(2);
  });

  it('reports an occupied foreign cache path as unavailable', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'controller', encryptionMode: 'plain', logger: () => {} });
    registerManagedRepositoryPresence(rpc, { machineId: 'controller', openTarget: async () => ({
      repositoryCacheRoot: '/home/person/.happier/repositories', exec: async () => ({ status: 0,
        stdout: 'https://github.com/other/repo.git\n', stderr: '' }),
    }) });
    expect(await rpc.handleRequest({ method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
      params: request, authorization: ACTION_API_SERVER_ORIGIN })).toEqual({ status: 'unavailable' });
  });
});
