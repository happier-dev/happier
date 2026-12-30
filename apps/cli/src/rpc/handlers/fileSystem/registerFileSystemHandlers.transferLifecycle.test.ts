import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it, vi } from 'vitest';

import { createOwnerMachineRpcTestClient } from '../encryptedRpc.testkit';
import { registerFileSystemHandlers } from './registerFileSystemHandlers';

async function expectPathMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('registerFileSystemHandlers transfer lifecycle ownership', () => {
  it('closes an abandoned download and removes its prepared ZIP at expiry without another request', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-filesystem-transfer-expiry-'));
    let registration: ReturnType<typeof registerFileSystemHandlers> | undefined;

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const sourceDir = join(workspace, 'download-dir');
      await mkdir(sourceDir);
      await writeFile(join(sourceDir, 'source.txt'), 'download me', 'utf8');
      const { call } = createOwnerMachineRpcTestClient({ machineId: 'machine',
        registerHandlers: (manager, effectAdmission) => {
          registration = registerFileSystemHandlers(manager, workspace, { effectAdmission });
        } });
      if (!registration) throw new Error('expected filesystem registration');

      const result = await call<{ success: boolean; downloadId: string }, unknown>(
        RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
        { t: 'session_file_download_v1', path: 'download-dir', asZip: true },
      );
      expect(result).toMatchObject({ success: true, downloadId: expect.any(String) });
      const session = registration.transferSessionStore.getDownloadSession(result.downloadId);
      if (!session) throw new Error('expected an open download');

      await vi.advanceTimersByTimeAsync(session.expiresAt - Date.now() - 1);
      await expect(session.file.stat()).resolves.toMatchObject({ size: expect.any(Number) });
      await expect(access(session.filePath)).resolves.toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      await registration.transferSessionStore.settleClosures();

      await expect.soft(session.file.stat()).rejects.toMatchObject({ code: 'EBADF' });
      await expect.soft(access(session.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      vi.useRealTimers();
      await registration?.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('disposes abandoned upload and download resources when the filesystem handler owner shuts down', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-filesystem-transfer-owner-'));

    try {
      // The person who set this computer up is the one calling.
      let registration!: ReturnType<typeof registerFileSystemHandlers>;
      const { call } = createOwnerMachineRpcTestClient({ machineId: 'machine',
        registerHandlers: (manager, effectAdmission) => {
          registration = registerFileSystemHandlers(manager, workspace, { effectAdmission });
        } });

      const uploadInitResult = await call<unknown, unknown>(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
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
      const downloadInitResult = await call<unknown, unknown>(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_file_download_v1',
        path: 'download-dir',
        asZip: true,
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
