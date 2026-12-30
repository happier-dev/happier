import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { readFile, readdir } from 'fs/promises';

import { openZipEntriesV1 } from '@happier-dev/protocol/archives/zipEntriesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { configuration } from '@/configuration';
import { registerOwnerFilesystemRpcHandlers as registerFileSystemHandlers } from '@/rpc/handlers/fileSystem.testkit';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { SERVER_ROUTED_FILE_TRANSFER_SIZE_LIMIT_ERROR } from '@/transfers/policy/serverRoutedTransferPolicy';
import { buildZipArchive } from '@/transfers/download/buildZipArchive';
import { registerTransferDownloadRpcHandlers } from '@/transfers/rpc/registerTransferDownloadRpcHandlers';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, createWriteStream: vi.fn(fs.createWriteStream) };
});

vi.mock('fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('fs/promises')>();
  return { ...fs, readdir: vi.fn(fs.readdir) };
});

type Handler = (data: any) => Promise<any>;

function createRpcHandlerManager(): { handlers: Map<string, Handler>; registerHandler: (method: string, handler: Handler) => void } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function downloadAllChunks(input: {
  init: Handler;
  chunk: Handler;
  finalize: Handler;
  initRequest: unknown;
}): Promise<Buffer> {
  const initResp = await input.init(input.initRequest);
  expect(initResp).toMatchObject({ success: true });

  const downloadId = initResp.downloadId;
  const chunks: Buffer[] = [];
  for (let index = 0; index < 1000; index += 1) {
    const res = await input.chunk({ downloadId, index });
    expect(res).toMatchObject({ success: true });
    chunks.push(Buffer.from(res.contentBase64 as string, 'base64'));
    if (res.isLast) break;
  }
  await input.finalize({ downloadId });
  return Buffer.concat(chunks);
}

async function zipEntryShapes(bytes: Buffer): Promise<ReadonlyArray<Readonly<{ path: string; directory: boolean }>>> {
  const archive = await openZipEntriesV1(bytes);
  try {
    return archive.entries.map(entry => ({ path: entry.path, directory: entry.directory }));
  } finally {
    await archive.close();
  }
}

function createUploadChunkRequest(input: Readonly<{
  uploadId: string;
  index: number;
  payload: Buffer;
}>) {
  return {
    uploadId: input.uploadId,
    index: input.index,
    contentBase64: input.payload.toString('base64'),
  };
}

describe('file transfers (download)', () => {
  it('downloads a file in chunks', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');

    const mgr = createRpcHandlerManager();
    registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
    const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
    if (!init || !chunk || !finalize) throw new Error('expected download handlers');

    const bytes = await downloadAllChunks({ init, chunk, finalize, initRequest: {
      t: 'session_file_download_v1', path: 'file.txt',
    } });
    expect(bytes.toString('utf8')).toBe('hello\n');
  });

  it('allows downloading an os_temp attachment uploaded through registerFileSystemHandlers', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));

    const mgr = createRpcHandlerManager();
    registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
      resolveSessionWorkingDirectory: async (sessionId) => sessionId === 'session-a' ? workspace : null,
    });

    const uploadInit = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT);
    const uploadChunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK);
    const uploadFinalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE);
    const downloadInit = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    const downloadChunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
    const downloadFinalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
    if (!uploadInit || !uploadChunk || !uploadFinalize || !downloadInit || !downloadChunk || !downloadFinalize) {
      throw new Error('expected upload and download handlers');
    }

    const uploadInitResp = await uploadInit({
      t: 'session_attachment_upload_v1',
      sessionId: 'session-a',
      messageLocalId: 'message-1',
      fileName: 'note.txt',
      sizeBytes: 3,
      uploadLocation: 'os_temp',
      workspaceRelativeDir: '.happier/uploads',
      vcsIgnoreStrategy: 'none',
      vcsIgnoreWritesEnabled: false,
    });
    expect(uploadInitResp).toMatchObject({ success: true, uploadId: expect.any(String) });

    await expect(uploadChunk(createUploadChunkRequest({
      uploadId: uploadInitResp.uploadId,
      index: 0,
      payload: Buffer.from('hey', 'utf8'),
    }))).resolves.toEqual({ success: true });

    const uploadFinalizeResp = await uploadFinalize({ uploadId: uploadInitResp.uploadId });
    expect(uploadFinalizeResp).toMatchObject({ success: true });

    const downloadInitResp = await downloadInit({
      t: 'session_file_download_v1',
      path: uploadFinalizeResp.path,
    });
    expect(downloadInitResp).toMatchObject({ success: true });

    const downloadChunkResp = await downloadChunk({ downloadId: downloadInitResp.downloadId, index: 0 });
    expect(downloadChunkResp).toMatchObject({ success: true, isLast: true });
    expect(Buffer.from(downloadChunkResp.contentBase64 as string, 'base64').toString('utf8')).toBe('hey');

    await expect(downloadFinalize({ downloadId: downloadInitResp.downloadId })).resolves.toEqual({ success: true });
  });

  it('downloads a directory as a zip and excludes configured top-level dirs', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    mkdirSync(join(workspace, 'folder'), { recursive: true });
    writeFileSync(join(workspace, 'folder', 'hello.txt'), 'hello\n', 'utf8');
    mkdirSync(join(workspace, 'folder', '.git'), { recursive: true });
    writeFileSync(join(workspace, 'folder', '.git', 'config'), 'ignored\n', 'utf8');

    const mgr = createRpcHandlerManager();
    registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
    const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
    if (!init || !chunk || !finalize) throw new Error('expected download handlers');

    const bytes = await downloadAllChunks({ init, chunk, finalize, initRequest: {
      t: 'session_file_download_v1', path: 'folder', asZip: true,
    } });
    expect(bytes.subarray(0, 2).toString('utf8')).toBe('PK');
    expect(bytes.toString('utf8')).toContain('hello.txt');
    expect(bytes.toString('utf8')).not.toContain('.git/');
  });

  it('preserves empty folders and excludes configured subtrees in ordinary ZIP downloads', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    try {
      const folder = join(workspace, 'folder');
      mkdirSync(join(folder, 'empty-sibling-a'), { recursive: true });
      mkdirSync(join(folder, 'empty-sibling-b'), { recursive: true });
      mkdirSync(join(folder, 'nested', 'empty-leaf'), { recursive: true });
      mkdirSync(join(folder, '.git', 'excluded-subtree'), { recursive: true });

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);
      const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
      const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
      const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
      if (!init || !chunk || !finalize) throw new Error('expected download handlers');

      const bytes = await downloadAllChunks({ init, chunk, finalize, initRequest: {
        t: 'session_file_download_v1', path: 'folder', asZip: true,
      } });
      const entries = await zipEntryShapes(bytes);
      expect(entries).toEqual(expect.arrayContaining([
        { path: 'folder/empty-sibling-a/', directory: true },
        { path: 'folder/empty-sibling-b/', directory: true },
        { path: 'folder/nested/empty-leaf/', directory: true },
      ]));
      expect(entries.map(entry => entry.path)).not.toContain('folder/.git/excluded-subtree/');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('preserves an issued folder whose root has no included children', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    const store = new TransferSessionStore({ ttlMs: 1000 });
    try {
      const folder = join(workspace, 'issued-folder');
      mkdirSync(join(folder, '.git', 'excluded-subtree'), { recursive: true });
      const attachmentHandle = store.issueDirectoryAttachment({
        uploadId: 'issued-folder-upload', sessionId: 'session-a', filePath: folder, name: 'issued-folder',
        displayPath: 'issued-folder', directoryPaths: [folder],
      });
      const mgr = createRpcHandlerManager();
      registerTransferDownloadRpcHandlers(mgr as unknown as RpcHandlerManager, {
        workingDirectory: workspace, store, sessionAttachment: { sessionId: 'session-a' },
      });
      const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
      const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
      const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
      if (!init || !chunk || !finalize) throw new Error('expected download handlers');

      const bytes = await downloadAllChunks({ init, chunk, finalize, initRequest: {
        t: 'session_attachment_download_v1', attachmentHandle,
      } });
      expect(await zipEntryShapes(bytes)).toEqual(expect.arrayContaining([
        { path: 'issued-folder/', directory: true },
      ]));
    } finally {
      await store.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('writes an empty ZIP when a filesystem root has no entries', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    const sourcePath = parse(workspace).root;
    const zipPath = join(workspace, 'root.zip');
    // Keep the real platform root path and Archiver. Only the filesystem listing is empty.
    vi.mocked(readdir).mockResolvedValueOnce([]);
    try {
      await buildZipArchive({
        sourcePath,
        zipPath,
        excludedTopLevelDirs: [],
        maxEntryCount: 1,
        maxTotalBytes: 1024,
        maxOutputBytes: 1024,
      });
      expect(await zipEntryShapes(await readFile(zipPath))).toEqual([]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('counts explicit empty directory entries against the ZIP entry limit', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    try {
      const folder = join(workspace, 'folder');
      mkdirSync(join(folder, 'empty-sibling-a'), { recursive: true });
      mkdirSync(join(folder, 'empty-sibling-b'), { recursive: true });

      await expect(buildZipArchive({
        sourcePath: folder,
        zipPath: join(workspace, 'folder.zip'),
        excludedTopLevelDirs: [],
        maxEntryCount: 1,
        maxTotalBytes: 1024,
        maxOutputBytes: 1024,
      })).rejects.toThrow('Zip exceeds entry count limit');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('closes the writer and removes temp zip files after a failed archive build', async () => {
    const previousMaxEntryCount = process.env.HAPPIER_FILES_ZIP_MAX_ENTRY_COUNT;
    process.env.HAPPIER_FILES_ZIP_MAX_ENTRY_COUNT = '5';
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    const store = new TransferSessionStore({ ttlMs: 1000 });
    const writers = vi.mocked(createWriteStream);
    writers.mockClear();
    try {
      // This test must not scale with production defaults (10k entries), otherwise it can
      // time out on slower filesystems. Reload configuration-sensitive modules with the
      // smaller limit so the failure path remains deterministic and fast.
      vi.resetModules();
      const [{ configuration: localConfiguration }, { registerTransferDownloadRpcHandlers: localRegisterDownload }] =
        await Promise.all([
          import('@/configuration'),
          import('@/transfers/rpc/registerTransferDownloadRpcHandlers'),
        ]);

      mkdirSync(join(workspace, 'folder'), { recursive: true });
      for (let index = 0; index <= localConfiguration.filesZipMaxEntryCount; index += 1) {
        writeFileSync(join(workspace, 'folder', `file-${index}.txt`), `file-${index}\n`, 'utf8');
      }

      const mgr = createRpcHandlerManager();
      localRegisterDownload(mgr as unknown as RpcHandlerManager, {
        workingDirectory: workspace,
        store,
      });

      const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
      if (!init) throw new Error('expected download init handler');

      await expect(init({
        t: 'session_file_download_v1',
        path: 'folder',
        asZip: true,
      })).resolves.toEqual({
        success: false,
        error: 'Zip exceeds entry count limit',
        errorCode: 'download_too_large',
      });

      const result = writers.mock.results[0];
      if (result?.type !== 'return') throw new Error('expected a real archive writer');
      expect(existsSync(result.value.path)).toBe(false);
      expect(result.value.closed).toBe(true);
    } finally {
      for (const result of writers.mock.results) {
        if (result.type === 'return') result.value.destroy();
      }
      await store.dispose();
      rmSync(workspace, { recursive: true, force: true });
      if (previousMaxEntryCount === undefined) {
        delete process.env.HAPPIER_FILES_ZIP_MAX_ENTRY_COUNT;
      } else {
        process.env.HAPPIER_FILES_ZIP_MAX_ENTRY_COUNT = previousMaxEntryCount;
      }
    }
  });

  it('refreshes download session expiry on chunk progress so long downloads use idle timeout semantics', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    const content = Buffer.concat([Buffer.alloc(configuration.filesTransferChunkBytes, 'a'), Buffer.from('b')]);
    writeFileSync(join(workspace, 'file.bin'), content);

    const store = new TransferSessionStore({ ttlMs: 1000 });
    const mgr = createRpcHandlerManager();
    registerTransferDownloadRpcHandlers(mgr as unknown as RpcHandlerManager, { workingDirectory: workspace, store });

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
    const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
    if (!init || !chunk || !finalize) throw new Error('expected download handlers');

    const initResp = await init({
      t: 'session_file_download_v1',
      path: 'file.bin',
    });
    expect(initResp).toMatchObject({ success: true });

    const downloadId = initResp.downloadId;
    vi.setSystemTime(900);
    expect(await chunk({ downloadId, index: 0 })).toMatchObject({ success: true, isLast: false });

    vi.setSystemTime(1500);
    expect(await chunk({ downloadId, index: 1 })).toMatchObject({ success: true, isLast: true });

    vi.setSystemTime(2400);
    expect(await finalize({ downloadId })).toMatchObject({ success: true });
  });

  it('rejects session-routed downloads that exceed the advertised server-routed size limit', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');

    const store = new TransferSessionStore({ ttlMs: 1000 });
    const mgr = createRpcHandlerManager();
    registerTransferDownloadRpcHandlers(mgr as unknown as RpcHandlerManager, {
      workingDirectory: workspace,
      store,
      sessionRpcTransferMaxBytes: 4,
    });

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    if (!init) throw new Error('expected download init handler');

    await expect(init({
      t: 'session_file_download_v1',
      path: 'file.txt',
    })).resolves.toEqual({
      success: false,
      error: SERVER_ROUTED_FILE_TRANSFER_SIZE_LIMIT_ERROR,
      errorCode: 'download_too_large',
    });
  });

  it('rejects downloads that exceed the advertised server-routed size limit when registered via registerFileSystemHandlers (no bypass)', async () => {
    vi.stubEnv('HAPPIER_FEATURE_MACHINES_TRANSFER_SERVER_ROUTED__MAX_BYTES', '4');

    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');

    const mgr = createRpcHandlerManager();
    registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    if (!init) throw new Error('expected download init handler');

    await expect(init({
      t: 'session_file_download_v1',
      path: 'file.txt',
    })).resolves.toEqual({
      success: false,
      error: SERVER_ROUTED_FILE_TRANSFER_SIZE_LIMIT_ERROR,
      errorCode: 'download_too_large',
    });
  });

  it('allows downloads from additional allowed read dirs', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-download-'));
    const externalRoot = mkdtempSync(join(tmpdir(), 'happier-files-download-external-'));
    const externalPath = join(externalRoot, 'note.txt');
    writeFileSync(externalPath, 'external\n', 'utf8');

    const store = new TransferSessionStore({ ttlMs: 1000 });
    const mgr = createRpcHandlerManager();
    registerTransferDownloadRpcHandlers(mgr as unknown as RpcHandlerManager, {
      workingDirectory: workspace,
      store,
      getAdditionalAllowedReadDirs: () => [externalRoot],
    });

    const init = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT);
    const chunk = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK);
    const finalize = mgr.handlers.get(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE);
    if (!init || !chunk || !finalize) throw new Error('expected download handlers');

    const bytes = await downloadAllChunks({ init, chunk, finalize, initRequest: {
      t: 'session_file_download_v1', path: externalPath,
    } });
    expect(bytes.toString('utf8')).toBe('external\n');
  });
});
