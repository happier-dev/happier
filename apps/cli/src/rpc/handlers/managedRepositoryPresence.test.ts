import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import { PLUGIN_MANIFEST as azureManifest } from '@happier-dev/plugins-scm-azure-devops/manifest';
import { PLUGIN_MANIFEST as githubManifest } from '@happier-dev/plugins-scm-github/manifest';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerManagedRepositoryPresence } from './managedRepositoryPresence';

const request = { machineId: 'controller', managedId: 'requester-resource', requesterAccountId: 'person',
  repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/repo' } };
const azureRequest = { ...request, repository: { kind: 'azure-devops' as const,
  deployment: 'https://dev.azure.com/exampleorg', repository: 'exampleorg/Payments/gateway' } };

describe('managed repository presence', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [azureManifest.id, githubManifest.id],
        accountStorageDependencies: { readCredentials: async () => null } } });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    try { await runtime?.dispose(); }
    finally { await pluginReloadController.shutdown(); }
  });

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

  it.each([
    ['https://dev.azure.com/exampleorg/Payments/_git/gateway.git', 'present'],
    ['https://dev.azure.com/exampleorg/Payments/_git/other.git', 'unavailable'],
    ['https://dev.azure.com/anotherorg/Payments/_git/gateway.git', 'unavailable'],
    ['http://dev.azure.com/exampleorg/Payments/_git/gateway.git', 'unavailable'],
    ['https://username@dev.azure.com/exampleorg/Payments/_git/gateway.git', 'unavailable'],
  ])('classifies the cached Azure repository with origin %s', async (origin, status) => {
    const fetchRepository = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected repository request'));
    const rpc = new RpcHandlerManager({ scopePrefix: 'controller', encryptionMode: 'plain', logger: () => {} });
    registerManagedRepositoryPresence(rpc, { machineId: 'controller', openTarget: async () => ({
      repositoryCacheRoot: '/home/person/.happier/repositories', exec: async () => ({ status: 0,
        stdout: `${origin}\n`, stderr: '' }),
    }) });
    expect(await rpc.handleRequest({ method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
      params: azureRequest, authorization: ACTION_API_SERVER_ORIGIN })).toEqual({ status });
    expect(fetchRepository).not.toHaveBeenCalled();
  });
});
