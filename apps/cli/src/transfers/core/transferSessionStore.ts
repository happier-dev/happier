import { randomUUID } from 'crypto';
import { mkdir, open, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import type { UploadTransferTarget } from '../targets/uploadTransferTarget';

type UploadSession = {
  uploadId: string;
  tempPath: string;
  destPath: string;
  destDisplayPath: string;
  overwrite: boolean;
  expectedSizeBytes: number;
  finalizeUpload: UploadTransferTarget<unknown>['finalizeUpload'];
  receivedBytes: number;
  nextIndex: number;
  chunkSizeBytes: number;
  expiresAt: number;
  activeOperations: number;
  sha256Expected?: string;
  recipientSecretKeySeed?: Uint8Array;
  recipientPublicKeyBase64?: string;
  hash: ReturnType<typeof import('crypto').createHash>;
  file: Awaited<ReturnType<typeof open>>;
};

type DownloadSession = {
  downloadId: string;
  filePath: string;
  deleteFileOnClose: boolean;
  sizeBytes: number;
  offset: number;
  nextIndex: number;
  chunkSizeBytes: number;
  expiresAt: number;
  activeOperations: number;
  recipientPublicKeyBase64?: string;
  file: Awaited<ReturnType<typeof open>>;
};

export type TransferSessionStoreDeps = Readonly<{
  ttlMs: number;
}>;

export class TransferSessionStore {
  private readonly uploads = new Map<string, UploadSession>();
  private readonly downloads = new Map<string, DownloadSession>();
  private readonly tempRoot: string;
  private readonly ttlMs: number;
  private expiryTimer: Readonly<{ handle: ReturnType<typeof setTimeout>; deadline: number }> | null = null;
  private readonly expiryClosures = new Set<Promise<void>>();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(deps: TransferSessionStoreDeps) {
    this.ttlMs = Math.max(1000, Math.floor(deps.ttlMs));
    this.tempRoot = join(tmpdir(), 'happier', 'file-transfers', randomUUID());
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new Error('Transfer session store is disposed');
    }
  }

  async ensureTempRoot(): Promise<void> {
    this.assertOpen();
    await mkdir(this.tempRoot, { recursive: true });
  }

  cleanupExpiredBestEffort(now = Date.now()): void {
    if (this.disposed) return;

    for (const [uploadId, session] of this.uploads) {
      if (session.expiresAt <= now && session.activeOperations === 0) {
        this.trackExpiryClosure(this.abortUploadSession(uploadId));
      }
    }

    for (const [downloadId, session] of this.downloads) {
      if (session.expiresAt <= now && session.activeOperations === 0) {
        this.trackExpiryClosure(this.closeDownloadSession(downloadId));
      }
    }
    this.scheduleExpirySweep();
  }

  private trackExpiryClosure(closure: Promise<void>): void {
    this.expiryClosures.add(closure);
    const remove = () => { this.expiryClosures.delete(closure); };
    void closure.then(remove, remove);
  }

  private scheduleExpirySweep(): void {
    if (this.disposed) return;

    let nextExpiry = Infinity;
    for (const session of this.uploads.values()) {
      if (session.activeOperations === 0) nextExpiry = Math.min(nextExpiry, session.expiresAt);
    }
    for (const session of this.downloads.values()) {
      if (session.activeOperations === 0) nextExpiry = Math.min(nextExpiry, session.expiresAt);
    }
    if (!Number.isFinite(nextExpiry)) {
      this.clearExpiryTimer();
      return;
    }
    if (this.expiryTimer && this.expiryTimer.deadline <= nextExpiry) return;

    this.clearExpiryTimer();
    const handle = setTimeout(() => {
      this.expiryTimer = null;
      this.cleanupExpiredBestEffort();
    }, Math.max(0, nextExpiry - Date.now()));
    handle.unref();
    this.expiryTimer = { handle, deadline: nextExpiry };
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer.handle);
    this.expiryTimer = null;
  }

  async withSessionOperation<T>(session: UploadSession | DownloadSession, operation: () => Promise<T>): Promise<T> {
    session.activeOperations += 1;
    try {
      return await operation();
    } finally {
      session.activeOperations -= 1;
      this.scheduleExpirySweep();
    }
  }

  async createUploadSession(input: Readonly<{
    destPath: string;
    destDisplayPath: string;
    overwrite: boolean;
    expectedSizeBytes: number;
    finalizeUpload: UploadTransferTarget<unknown>['finalizeUpload'];
    chunkSizeBytes: number;
    sha256Expected?: string;
    recipientSecretKeySeed?: Uint8Array;
    recipientPublicKeyBase64?: string;
    hash: UploadSession['hash'];
  }>): Promise<UploadSession> {
    this.assertOpen();
    await this.ensureTempRoot();
    const uploadId = randomUUID();
    const tempPath = join(this.tempRoot, `${uploadId}.upload`);
    await mkdir(dirname(tempPath), { recursive: true });
    const file = await open(tempPath, 'w');
    const session: UploadSession = {
      uploadId,
      tempPath,
      destPath: input.destPath,
      destDisplayPath: input.destDisplayPath,
      overwrite: input.overwrite,
      expectedSizeBytes: input.expectedSizeBytes,
      finalizeUpload: input.finalizeUpload,
      receivedBytes: 0,
      nextIndex: 0,
      chunkSizeBytes: input.chunkSizeBytes,
      expiresAt: Date.now() + this.ttlMs,
      activeOperations: 0,
      sha256Expected: input.sha256Expected,
      recipientSecretKeySeed: input.recipientSecretKeySeed,
      recipientPublicKeyBase64: input.recipientPublicKeyBase64,
      hash: input.hash,
      file,
    };
    this.uploads.set(uploadId, session);
    this.scheduleExpirySweep();
    return session;
  }

  getUploadSession(uploadId: string): UploadSession | null {
    return this.uploads.get(uploadId) ?? null;
  }

  refreshUploadExpiry(uploadId: string): void {
    const session = this.uploads.get(uploadId);
    if (session) {
      session.expiresAt = Date.now() + this.ttlMs;
    }
  }

  private async closeUploadSession(
    uploadId: string,
    opts?: Readonly<{ deleteTempFile?: boolean }>,
  ): Promise<UploadSession | null> {
    const session = this.uploads.get(uploadId);
    if (!session) return null;
    this.uploads.delete(uploadId);
    await session.file.close().catch(() => undefined);
    if (opts?.deleteTempFile === true) {
      await rm(session.tempPath, { force: true }).catch(() => undefined);
    }
    return session;
  }

  async abortUploadSession(uploadId: string): Promise<void> {
    await this.closeUploadSession(uploadId, { deleteTempFile: true });
  }

  async finalizeUploadSession(uploadId: string): Promise<UploadSession | null> {
    return await this.closeUploadSession(uploadId);
  }

  async createDownloadSession(input: Readonly<{
    filePath: string;
    deleteFileOnClose: boolean;
    sizeBytes: number;
    chunkSizeBytes: number;
    recipientPublicKeyBase64?: string;
  }>): Promise<DownloadSession> {
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      this.assertOpen();
      file = await open(input.filePath, 'r');
      const stats = await file.stat();
      if (!stats.isFile() || !Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0 || stats.size < input.sizeBytes) {
        throw new Error('Download source no longer matches the admitted size');
      }
      this.assertOpen();
      const downloadId = randomUUID();
      const session: DownloadSession = {
        downloadId,
        filePath: input.filePath,
        deleteFileOnClose: input.deleteFileOnClose,
        sizeBytes: input.sizeBytes,
        offset: 0,
        nextIndex: 0,
        chunkSizeBytes: input.chunkSizeBytes,
        expiresAt: Date.now() + this.ttlMs,
        activeOperations: 0,
        recipientPublicKeyBase64: input.recipientPublicKeyBase64,
        file,
      };
      this.downloads.set(downloadId, session);
      this.scheduleExpirySweep();
      return session;
    } catch (error) {
      await file?.close().catch(() => undefined);
      if (input.deleteFileOnClose) await rm(input.filePath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  getDownloadSession(downloadId: string): DownloadSession | null {
    return this.downloads.get(downloadId) ?? null;
  }

  refreshDownloadExpiry(downloadId: string): void {
    const session = this.downloads.get(downloadId);
    if (session) {
      session.expiresAt = Date.now() + this.ttlMs;
    }
  }

  async closeDownloadSession(downloadId: string): Promise<void> {
    const session = this.downloads.get(downloadId);
    if (!session) return;
    this.downloads.delete(downloadId);
    await session.file.close().catch(() => undefined);
    if (session.deleteFileOnClose) {
      await rm(session.filePath, { force: true }).catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposePromise) {
      return await this.disposePromise;
    }

    this.disposed = true;
    this.clearExpiryTimer();
    const uploads = [...this.uploads.values()];
    const downloads = [...this.downloads.values()];
    this.uploads.clear();
    this.downloads.clear();

    this.disposePromise = (async () => {
      await Promise.allSettled([
        ...this.expiryClosures,
        ...uploads.map(async (session) => {
          await session.file.close().catch(() => undefined);
          await rm(session.tempPath, { force: true }).catch(() => undefined);
        }),
        ...downloads.map(async (session) => {
          await session.file.close().catch(() => undefined);
          if (session.deleteFileOnClose) {
            await rm(session.filePath, { force: true }).catch(() => undefined);
          }
        }),
      ]);
      await rm(this.tempRoot, { recursive: true, force: true }).catch(() => undefined);
    })();

    return await this.disposePromise;
  }
}
