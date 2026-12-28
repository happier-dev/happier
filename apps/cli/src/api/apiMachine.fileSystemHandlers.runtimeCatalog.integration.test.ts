import { createHash } from 'node:crypto';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Machine } from '@/api/types';
import type { TransferSessionStore } from '@happier-dev/transfers/node';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';

import { ApiMachineClient } from './apiMachine';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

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

async function expectPathMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('ApiMachineClient filesystem handlers', () => {
  it('refuses missing requester identity instead of substituting the daemon Account and preserves trusted owner-local approval', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-api-machine-fs-approval-'));
    const previousWorkingDirectory = process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY;
    let client: ApiMachineClient | undefined;
    try {
      process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY = workspace;
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
      client = new ApiMachineClient(token, createMachine());
      const input = { rootPath: workspace, path: 'pending' };
      // Peer transport rejects an unverified caller before native Action admission.
      await expect(client.getPeerMediationMachineRpcHandlerManager().invokeLocal('daemon.filesystem.createDirectory', input))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      // Exercise the registered native handler owner below that transport boundary,
      // as the other filesystem registration tests do, without inventing an actor.
      const rpc = (client as unknown as Readonly<{
        rpcHandlerManager: Pick<RpcHandlerManager, 'invokeLocal'>;
      }>).rpcHandlerManager;
      const missingIdentity = { success: false, errorCode: 'filesystem_identity_custody_unavailable',
        details: { reason: 'requester_identity_unavailable' } };
      await expect(rpc.invokeLocal('daemon.filesystem.createDirectory', input)).resolves.toMatchObject(missingIdentity);
      const approvals: unknown[] = [];
      const executor = createActionExecutor({
        ...createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null }),
        filesystemActionExecute: client.createFilesystemActionExecutor('home'),
        // Approval Artifact storage is the external persistence boundary.
        approvalsCreate: async ({ request }) => { approvals.push(request); return { artifactId: 'approval' }; },
      });
      const handlers = {
        spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'not implemented' } as const),
        stopSession: async () => true, requestShutdown: () => {},
      } satisfies Parameters<ApiMachineClient['setRPCHandlers']>[0];
      client.setRPCHandlers(handlers, { externalActionIngressOwner: {
        receivingCustody: testAccountActionCustody,
        currentServerId: 'home', executor, resolveTarget: async () => ({ kind: 'machine', machineId: 'machine-test' }),
      } });
      await expect(rpc.invokeLocal('daemon.filesystem.createDirectory', input)).resolves.toMatchObject(missingIdentity);
      await expect(rpc.invokeLocal(RPC_METHODS.CREATE_DIRECTORY, input)).resolves.toMatchObject(missingIdentity);
      expect(approvals).toEqual([]);
      await expectPathMissing(join(workspace, 'pending'));
      // The admitted owner-local path already has the verified Account fact;
      // it does not acquire an actor by calling a native filesystem handler.
      const ownerLocalApproval = await executor.execute('daemon.filesystem.createDirectory', input, {
        surface: 'rpc', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'verified-requester',
        actionRequestId: 'owner-local-create-directory',
        externalActionTarget: { kind: 'machine', machineId: 'machine-test' },
      });
      expect(ownerLocalApproval, JSON.stringify(ownerLocalApproval)).toMatchObject({ ok: true,
        result: { kind: 'approval_request_created', artifactId: 'approval' } });
      expect(approvals).toEqual([expect.objectContaining({ actionArgs: input,
        executionOriginV1: expect.objectContaining({ serverId: 'home', machineId: 'machine-test', accountId: 'verified-requester',
          requestId: 'owner-local-create-directory' }),
      })]);
      await expectPathMissing(join(workspace, 'pending'));
      client.setRPCHandlers(handlers);
      await expect(rpc.invokeLocal('daemon.filesystem.createDirectory', input)).resolves.toMatchObject(missingIdentity);
      await expect(rpc.invokeLocal(RPC_METHODS.CREATE_DIRECTORY, { path: join(workspace, 'legacy') }))
        .resolves.toMatchObject(missingIdentity);
      await expectPathMissing(join(workspace, 'legacy'));
      await expectPathMissing(join(workspace, 'pending'));
    } finally {
      await client?.shutdown();
      if (previousWorkingDirectory == null) delete process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY;
      else process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY = previousWorkingDirectory;
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('registers filesystem RPCs as machine-scoped handlers', () => {
    const client = new ApiMachineClient('token', createMachine());
    const rpc = (client as any).rpcHandlerManager as {
      hasHandler: (method: string) => boolean;
    };

    expect(rpc.hasHandler(RPC_METHODS.READ_FILE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.WRITE_FILE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.CREATE_DIRECTORY)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.LIST_DIRECTORY)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.GET_DIRECTORY_TREE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.STAT_FILE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.RENAME_PATH)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DELETE_PATH)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1)).toBe(true);
    expect(rpc.hasHandler(RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_RELEASE)).toBe(true);
  });

  it('disposes abandoned filesystem transfer resources when the machine client shuts down', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-api-machine-fs-lifecycle-'));
    const previousWorkingDirectory = process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY;
    let client: ApiMachineClient | undefined;

    try {
      process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY = workspace;
      client = new ApiMachineClient('token', createMachine());
      const { fileSystemTransferSessionStore: store } = client as unknown as Readonly<{
        fileSystemTransferSessionStore: TransferSessionStore;
      }>;

      // Start with admitted sessions so this test isolates machine shutdown from RPC admission.
      const upload = await store.createUploadSession({
        destPath: join(workspace, 'abandoned-upload.txt'),
        destDisplayPath: 'abandoned-upload.txt',
        overwrite: false,
        expectedSizeBytes: 4,
        chunkSizeBytes: 4,
        hash: createHash('sha256'),
        finalizeUpload: async () => { throw new Error('The abandoned upload must never finalize'); },
      });
      const downloadPath = join(workspace, 'temporary-download.txt');
      await writeFile(downloadPath, 'download me', 'utf8');
      const download = await store.createDownloadSession({
        filePath: downloadPath,
        deleteFileOnClose: true,
        chunkSizeBytes: 4,
      });
      await expect(access(upload.tempPath)).resolves.toBeUndefined();
      await expect(access(download.filePath)).resolves.toBeUndefined();

      await client.shutdown();
      await client.shutdown();

      expect(store.getUploadSession(upload.uploadId)).toBeNull();
      expect(store.getDownloadSession(download.downloadId)).toBeNull();
      await expectPathMissing(upload.tempPath);
      await expectPathMissing(download.filePath);
    } finally {
      await client?.shutdown();
      if (previousWorkingDirectory == null) {
        delete process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY;
      } else {
        process.env.HAPPIER_MACHINE_RPC_WORKING_DIRECTORY = previousWorkingDirectory;
      }
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
