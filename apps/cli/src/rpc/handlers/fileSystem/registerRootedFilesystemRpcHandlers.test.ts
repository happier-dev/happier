import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createFilesystemEffectAdmission } from './accessPolicy/filesystemEffectAdmission';
import { registerFileSystemHandlers } from './registerFileSystemHandlers';

it('uses the addressed Machine request for rooted read, list and tree while retaining bare reads', async () => {
  await withTempDir('happier-addressed-filesystem-', async directory => {
    const rootPath = join(directory, 'checkout');
    const workingDirectory = join(directory, 'daemon');
    const fileName = 'fixture.txt';
    const content = Buffer.from('checkout content');
    await mkdir(rootPath);
    await mkdir(workingDirectory);
    await writeFile(join(rootPath, fileName), content);
    await writeFile(join(workingDirectory, fileName), 'daemon content');

    const host = { machineId: 'destination', installationId: 'installed', custodianAccountId: 'owner' };
    const rpc = new RpcHandlerManager({
      scopePrefix: host.machineId,
      localMachineId: host.machineId,
      scopeKind: 'machine',
      encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: host.machineId,
        resolveInstallationId: () => host.installationId,
        resolveCustodianAccountId: async () => host.custodianAccountId,
        // The Home admission check is the network boundary.
        verifyMachineAdmission: async () => true,
      }),
    });
    const registration = registerFileSystemHandlers(rpc, workingDirectory, {
      effectAdmission: createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => 'home',
        resolveHostIdentity: async () => host,
      }),
    });
    const invoke = (method: string, params: unknown) => rpc.handleRequest({
      method: `${host.machineId}:${method}`,
      params,
      callerAuthority: 'present_user',
      machineAdmission: { ...host, actorAccountId: host.custodianAccountId, role: 'manage', encryptionMode: 'plain' },
    });
    const addressed = (method: string, input: unknown) => invoke(method, createTargetedActionRpcRequestV1(input, {
      kind: 'machine', machineId: host.machineId,
    }));

    try {
      const readSuccess = { success: true, content: content.toString('base64') };
      expect.soft(await addressed(RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE, { rootPath, path: fileName }))
        .toMatchObject(readSuccess);
      expect.soft(await addressed(RPC_METHODS.LIST_DIRECTORY, { rootPath, path: '.' }))
        .toMatchObject({ success: true, entries: [{ name: fileName, size: content.length }] });
      expect.soft(await addressed(RPC_METHODS.DAEMON_FILESYSTEM_GET_DIRECTORY_TREE, { rootPath, path: '.', maxDepth: 1 }))
        .toMatchObject({ success: true, tree: { name: 'checkout', children: [{ name: fileName }] } });
      expect.soft(await invoke(RPC_METHODS.READ_FILE, { path: join(rootPath, fileName) })).toMatchObject(readSuccess);
      expect.soft(await addressed(RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE, { rootPath, path: join(workingDirectory, fileName) }))
        .toMatchObject({ success: false, errorCode: 'access_denied' });
    } finally {
      await registration.dispose();
    }
  });
});
