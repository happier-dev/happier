import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, open, readdir, rm, readFile, type FileHandle } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join } from 'path';
import { PassThrough } from 'node:stream';

import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import { configuration } from '@/configuration';
import { createDownloadTransferTempPath } from '@/transfers/download/createDownloadTransferTempPath';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { registerSessionHandlers } from './registerSessionHandlers';
import { runFilesystemEffectInternal } from './fileSystem/filesystemEffectInternal';
import { createFilesystemEffectChannel, initializeFilesystemEffectChannel } from './fileSystem/filesystemEffectChannel';
import type { SessionAttachmentNativeRuntime } from './fileSystem/sessionAttachmentIntake';

describe('registerSessionHandlers attachments uploads', () => {
  let workingDirectory: string;

  beforeEach(async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'happier-attachments-'));
  });

  afterEach(async () => {
    await rm(workingDirectory, { recursive: true, force: true });
  });

  it('does not register bulk transfer attachment uploads in session scope', async () => {
    const handlers = new Map<string, RpcHandler>();
    const mgr: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };

    registerSessionHandlers(mgr, workingDirectory);

    expect(handlers.has(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT)).toBe(false);
    expect(handlers.has(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK)).toBe(false);
    expect(handlers.has(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE)).toBe(false);
    expect(handlers.has(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT)).toBe(false);
    expect(handlers.has(['daemon.sessionAttachments.', 'upload.init'].join(''))).toBe(false);
    expect(handlers.has(['daemon.sessionAttachments.', 'upload.chunk'].join(''))).toBe(false);
    expect(handlers.has(['daemon.sessionAttachments.', 'upload.finalize'].join(''))).toBe(false);
  });

  it('binds attachment uploads to the actual session directory and previews only finalized handles', async () => {
    const handlers = new Map<string, RpcHandler>();
    const mgr: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
    const nativeRuntime: SessionAttachmentNativeRuntime = {
      workingDirectory,
      requester: { sessionId: 'session-a', homeServerIdentityId: 'home-a', identity: {
        kind: 'isolated', separationRequired: true, requester: {
          serverId: 'profile-a', accountId: 'member-a', machineId: 'machine-a', installationId: 'installation-a',
        },
      } },
      async prepareFilesystemEffect(configuration) {
        // Replace only the OS worker pipe; native path policy and transfers stay real.
        const input = new PassThrough();
        const output = new PassThrough();
        const running = runFilesystemEffectInternal(input, output);
        const channel = createFilesystemEffectChannel({ input, output, dispose: async () => { await running; } });
        await initializeFilesystemEffectChannel(channel, configuration);
        return channel;
      },
    };
    // Keep all temporary transfer files within the test fixture.
    vi.stubEnv('TMPDIR', workingDirectory);
    vi.stubEnv('TEMP', workingDirectory);
    vi.stubEnv('TMP', workingDirectory);
    const registration = registerSessionHandlers(mgr, workingDirectory, {
      sessionId: 'session-a', readSessionAttachmentNativeRuntime: () => nativeRuntime,
    });
    const invoke = async (method: string, request: unknown) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(`Missing attachment handler ${method}`);
      return await handler(request);
    };
    try {
      for (const method of [RPC_METHODS.READ_FILE, RPC_METHODS.WRITE_FILE, RPC_METHODS.CREATE_DIRECTORY, RPC_METHODS.LIST_DIRECTORY, RPC_METHODS.GET_DIRECTORY_TREE]) {
        expect(handlers.has(method)).toBe(false);
      }
      for (const t of ['session_file_upload_v1', 'prompt_asset_upload_v1', 'composer_media_stage_upload_v1']) {
        expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
          t, path: 'outside.txt', sizeBytes: 0,
        })).toMatchObject({ success: false });
      }
      const bytes = Buffer.from('notes');
      const init = await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
        t: 'session_attachment_upload_v1', sessionId: 'session-a', workingDirectory: '/outside', workspaceRootPath: '/outside',
        messageLocalId: 'message-a', fileName: 'notes.txt', sizeBytes: bytes.length, uploadLocation: 'workspace',
        workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false,
      });
      expect(init).toMatchObject({ success: true });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
        t: 'session_attachment_upload_v1', sessionId: 'session-b',
        messageLocalId: 'message-a', fileName: 'notes.txt', sizeBytes: 0,
      })).toMatchObject({ success: false });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, { uploadId: init.uploadId, index: 0, contentBase64: bytes.toString('base64') })).toMatchObject({ success: true });
      const finalized = await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: init.uploadId });
      expect(finalized).toMatchObject({ success: true, attachmentHandle: { v: 1, sessionId: 'session-a', id: expect.any(String) } });
      const destination = isAbsolute(finalized.path) ? finalized.path : join(workingDirectory, finalized.path);
      expect(destination.startsWith(join(workingDirectory, '.happier', 'attachments'))).toBe(true);
      expect(await readFile(destination)).toEqual(bytes);
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_file_download_v1', path: finalized.path,
      })).toMatchObject({ success: false });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: { ...finalized.attachmentHandle, sessionId: 'session-b' },
      })).toMatchObject({ success: false });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: { ...finalized.attachmentHandle, id: 'unissued-id' },
      })).toMatchObject({ success: false });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: { ...finalized.attachmentHandle, id: '../../outside.txt' },
      })).toMatchObject({ success: false });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: finalized.attachmentHandle, path: '/outside/secret.txt',
      })).toMatchObject({ success: false });
      const otherHandlers = new Map<string, RpcHandler>();
      const otherRegistration = registerSessionHandlers({ registerHandler(method, handler) { otherHandlers.set(method, handler); } },
        workingDirectory, { sessionId: 'session-b' });
      try {
        const otherPreview = otherHandlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
        if (!otherPreview) throw new Error('Missing other Session preview handler');
        expect(await otherPreview({
          t: 'session_attachment_download_v1', attachmentHandle: { ...finalized.attachmentHandle, sessionId: 'session-b' },
        })).toMatchObject({ success: false });
      } finally { await otherRegistration.dispose(); }
      const preview = await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: finalized.attachmentHandle,
      });
      expect(preview).toMatchObject({ success: true, sizeBytes: bytes.length, name: 'notes.txt' });
      await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT, { downloadId: preview.downloadId });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const folder = await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
        t: 'session_attachment_upload_v1', sessionId: 'session-a', messageLocalId: 'message-a',
        fileName: 'folder', relativePath: 'folder', directoryEntries: ['empty'], sizeBytes: 0,
      });
      expect(folder).toMatchObject({ success: true });
      const issuedFolder = await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: folder.uploadId });
      expect(issuedFolder).toMatchObject({ success: true });
      const abandoned = await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, {
        t: 'session_attachment_upload_v1', sessionId: 'session-a', messageLocalId: 'message-a',
        fileName: 'unfinished.txt', sizeBytes: bytes.length + 1,
      });
      expect(abandoned).toMatchObject({ success: true });
      expect(await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, {
        uploadId: abandoned.uploadId, index: 0, contentBase64: bytes.toString('base64'),
      })).toMatchObject({ success: true });

      const downloadFolder = () => invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: issuedFolder.attachmentHandle,
      });
      const downloads = dirname(createDownloadTransferTempPath());
      const tempRoot = getHappierTempRoot();
      const uploadRoot = (await readdir(tempRoot, { withFileTypes: true }))
        .find(entry => entry.isDirectory() && entry.name.startsWith('file-transfers-'));
      expect(uploadRoot).toBeDefined();
      const partialPath = join(tempRoot, uploadRoot!.name, abandoned.uploadId + '.upload');
      expect(await readFile(partialPath)).toEqual(bytes);
      const idle = await downloadFolder();
      expect(idle).toMatchObject({ success: true, name: 'folder.zip' });
      const [idleZip] = await readdir(downloads);
      expect(idleZip).toBeDefined();
      const active = await downloadFolder();
      expect(active).toMatchObject({ success: true });
      const activeZip = (await readdir(downloads)).find(name => name !== idleZip);
      expect(activeZip).toBeDefined();
      const archive = await readFile(join(downloads, activeZip!));

      // Pause just the OS read after the transfer owner has admitted the chunk.
      const probe = await open(destination, 'r');
      const fileHandlePrototype: { read(this: FileHandle, buffer: Buffer, offset: number, length: number,
        position: number): Promise<{ bytesRead: number; buffer: Buffer }> } = Object.getPrototypeOf(probe);
      await probe.close();
      const read = fileHandlePrototype.read;
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const heldRead = vi.spyOn(fileHandlePrototype, 'read').mockImplementationOnce(async function (this: FileHandle, buffer, offset, length, position) {
        reading.resolve();
        await release.promise;
        return await read.call(this, buffer, offset, length, position);
      });
      const chunk = invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, { downloadId: active.downloadId, index: 0 });
      const ttl = configuration.filesTransferSessionTtlMs;
      try {
        await Promise.race([reading.promise, chunk.then(result => { throw new Error(JSON.stringify(result)); })]);
        await vi.advanceTimersByTimeAsync(ttl);
        expect(await readFile(join(downloads, activeZip!))).toEqual(archive);
      } finally {
        release.resolve();
        heldRead.mockRestore();
        await chunk;
      }
      expect(await chunk).toMatchObject({ success: true, contentBase64: archive.toString('base64') });
      await vi.waitFor(async () => {
        const paths = { partialUpload: partialPath, idleZip: join(downloads, idleZip!) };
        const status = await Promise.all(Object.entries(paths).map(async ([name, path]) => [
          name, await readFile(path).then(() => 'present', error => error.code),
        ]));
        expect(Object.fromEntries(status)).toEqual({ partialUpload: 'ENOENT', idleZip: 'ENOENT' });
      });
      expect(await readFile(join(downloads, activeZip!))).toEqual(archive);
      await vi.advanceTimersByTimeAsync(ttl);
      await vi.waitFor(async () => {
        await expect(readFile(join(downloads, activeZip!))).rejects.toMatchObject({ code: 'ENOENT' });
      });
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await registration.dispose();
      await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, {
        t: 'session_attachment_download_v1', attachmentHandle: finalized.attachmentHandle,
      })).rejects.toMatchObject({ code: 'filesystem_identity_custody_unavailable' });
      expect(await readFile(destination)).toEqual(bytes);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await registration?.dispose();
    }
  });
});
