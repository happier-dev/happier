import { access, appendFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it } from 'vitest';

import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createTransferRecipientKeyPair } from '@/machines/transfer/transferChunkEncryption';
import { TransferSessionStore } from '@/transfers/core/transferSessionStore';

import { registerDownloadTransferLifecycleHandlers } from './registerDownloadTransferLifecycleHandlers';
import { registerSessionTransferRpcHandlers } from './registerSessionTransferRpcHandlers';

function createRegistrar(): { handlers: Map<string, RpcHandler>; registrar: RpcHandlerRegistrar } {
  const handlers = new Map<string, RpcHandler>();
  return {
    handlers,
    registrar: {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    },
  };
}

async function expectPathMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('registerSessionTransferRpcHandlers lifecycle ownership', () => {
  it('streams exactly the admitted length when a download source grows during initialization', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-transfer-growing-source-'));
    const store = new TransferSessionStore({ ttlMs: 1000 });
    const { registrar, handlers } = createRegistrar();
    try {
      const filePath = join(workspace, 'notes.txt');
      await writeFile(filePath, 'first line\n');
      registerDownloadTransferLifecycleHandlers({
        rpcHandlerManager: registrar,
        store,
        methods: { init: 'init', chunk: 'chunk', finalize: 'finalize', abort: 'abort' },
        resolveInit: async () => {
          const { size } = await stat(filePath);
          await appendFile(filePath, 'second line\n');
          return { kind: 'accepted', source: { filePath, name: 'notes.txt', sizeBytes: size, deleteFileOnClose: false } };
        },
        buildInitSuccessResponse: ({ session, source }) => ({ downloadId: session.downloadId, sizeBytes: source.sizeBytes }),
        buildInitErrorResponse: (error) => { throw error; },
      });
      const init = await handlers.get('init')!({}) as { downloadId: string; sizeBytes: number };
      expect(init.sizeBytes).toBe(Buffer.byteLength('first line\n'));
      expect(await handlers.get('chunk')!({ downloadId: init.downloadId, index: 0 })).toEqual({
        success: true, contentBase64: Buffer.from('first line\n').toString('base64'), isLast: true,
      });
    } finally {
      await store.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not dispose a caller-owned injected store', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-transfer-injected-store-'));
    const { registrar } = createRegistrar();
    const store = new TransferSessionStore({ ttlMs: 1000 });

    try {
      const registration = registerSessionTransferRpcHandlers(registrar, {
        workingDirectory: workspace,
        store,
      });

      await registration.dispose();

      await expect(store.ensureTempRoot()).resolves.toBeUndefined();
    } finally {
      await store.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('disposes abandoned upload and download resources for the default store path', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-transfer-registration-'));
    const { handlers, registrar } = createRegistrar();

    try {
      const registration = registerSessionTransferRpcHandlers(registrar, {
        workingDirectory: workspace,
      });

      const uploadInit = handlers.get(RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT);
      const downloadInit = handlers.get(RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT);
      if (!uploadInit || !downloadInit) {
        throw new Error('expected transfer init handlers');
      }

      const uploadInitResult = await uploadInit({
        t: 'session_file_upload_v1',
        path: 'abandoned-upload.txt',
        sizeBytes: 4,
        overwrite: false,
      });
      expect(uploadInitResult).toMatchObject({ success: true, uploadId: expect.any(String) });
      const uploadId = (uploadInitResult as { uploadId: string }).uploadId;
      const uploadSession = registration.transferSessionStore.getUploadSession(uploadId);
      expect(uploadSession).toBeTruthy();
      const uploadTempPath = uploadSession?.tempPath ?? '';
      await expect(access(uploadTempPath)).resolves.toBeUndefined();

      const downloadDir = join(workspace, 'download-dir');
      await mkdir(downloadDir, { recursive: true });
      await writeFile(join(downloadDir, 'source.txt'), 'download me', 'utf8');
      const recipient = createTransferRecipientKeyPair();
      const downloadInitResult = await downloadInit({
        t: 'session_file_download_v1',
        path: 'download-dir',
        asZip: true,
        recipientPublicKeyBase64: recipient.recipientPublicKeyBase64,
      });
      expect(downloadInitResult).toMatchObject({ success: true, downloadId: expect.any(String) });
      const downloadId = (downloadInitResult as { downloadId: string }).downloadId;
      const downloadSession = registration.transferSessionStore.getDownloadSession(downloadId);
      expect(downloadSession).toBeTruthy();
      const downloadTempPath = downloadSession?.filePath ?? '';
      await expect(access(downloadTempPath)).resolves.toBeUndefined();

      await registration.dispose();
      await registration.dispose();

      expect(registration.transferSessionStore.getUploadSession(uploadId)).toBeNull();
      expect(registration.transferSessionStore.getDownloadSession(downloadId)).toBeNull();
      await expectPathMissing(uploadTempPath);
      await expectPathMissing(downloadTempPath);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
