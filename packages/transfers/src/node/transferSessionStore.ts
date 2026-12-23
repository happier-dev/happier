import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { open, rm, stat } from 'fs/promises';
import { join, relative, isAbsolute, sep, posix } from 'path';

import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { computeCanonicalDomainSeparatedHexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { SessionAttachmentHandleV1 } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import type { UploadTransferTarget } from './uploadTransferTarget.js';

type IssuedAttachment = Readonly<{
  handle: SessionAttachmentHandleV1;
  filePath: string;
  name: string;
  displayPath: string;
  sizeBytes: number;
  sha256?: string;
  mimeType?: string;
  attachmentId?: string;
}>;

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
  sha256Expected?: string;
  recipientSecretKeySeed?: Uint8Array;
  recipientPublicKeyBase64?: string;
  hash: ReturnType<typeof import('crypto').createHash>;
  file: Awaited<ReturnType<typeof open>>;
  activeOperationCount: number;
};

type DownloadSession = {
  downloadId: string;
  filePath: string;
  deleteFileOnClose: boolean;
  sourceOffsetBytes: number;
  sizeBytes: number;
  offset: number;
  nextIndex: number;
  chunkSizeBytes: number;
  expiresAt: number;
  recipientPublicKeyBase64?: string;
  file: Awaited<ReturnType<typeof open>>;
  activeOperationCount: number;
};

export type TransferSessionStoreDeps = Readonly<{
  ttlMs: number;
  tempRoot?: string | null;
  /**
   * Who triggers expiry for this store.
   *
   * `owner` (default) means the constructing owner already schedules the sweep
   * and stays the single trigger — the direct-peer import manager does, coupling
   * it to idle shutdown and to its own membership mirror. `self` arms the
   * store's own deadline for a store nothing else sweeps, whose sessions would
   * otherwise hold their descriptor and temp file until the process exits.
   */
  expiryTrigger?: 'owner' | 'self';
}>;

/** Private process custody supplied by the owning host after admission. The
 * store retains it like a local descriptor; it never chooses an identity. */
export type NativeTransferDownloadDescription = Readonly<{
  nextIndex: number; sizeBytes: number; recipientPublicKeyBase64?: string; manifestHash?: string;
}>;
/** Complete bytes retained by the finite owner; destination tools own their format. */
export type CompletedUploadArtifact = Readonly<{
  uploadId: string; filePath: string; sizeBytes: number; sha256: string;
  scopeFingerprint: string;
}>;
export type NativeTransferSessionOwner = Readonly<{
  invoke: (method: string, input: unknown) => Promise<unknown>;
  verifyInvocation: (context: unknown) => Promise<void>;
  /** Atomically detach the initializer's short request lifetime after admission. */
  promote: () => void;
  readExpiry?: () => number | undefined;
  /** Native descriptor metadata for the incumbent relay data plane. */
  describeDownload?: (downloadId: string, includeManifest: boolean) => Promise<NativeTransferDownloadDescription>;
  readCompletedUpload?: () => CompletedUploadArtifact | null;
  readCompletedUploadChunk?: (uploadId: string, input: Readonly<{ offset: number; length: number }>) => Promise<Buffer>;
  dispose: () => Promise<void>;
}>;
type NativeTransferSession = { nativeOwner: NativeTransferSessionOwner; expiresAt: number; activeOperationCount: number };

export class TransferSessionStore {
  private readonly uploads = new Map<string, UploadSession | NativeTransferSession>();
  private readonly downloads = new Map<string, DownloadSession | NativeTransferSession>();
  private readonly attachments = new Map<string, IssuedAttachment>();
  private readonly completedUploads = new Map<string, {
    artifact: CompletedUploadArtifact; expiresAt: number; activeOperationCount: number; nativeOwner?: NativeTransferSessionOwner;
  }>();
  private readonly tempParent: string | undefined;
  private tempRoot: string | null = null;
  private readonly ttlMs: number;
  private readonly ownsExpiryTrigger: boolean;
  private readonly pendingClosures = new Set<Promise<void>>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimerAt: number | null = null;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(deps: TransferSessionStoreDeps) {
    this.ttlMs = Math.max(1000, Math.floor(deps.ttlMs));
    this.ownsExpiryTrigger = deps.expiryTrigger === 'self';
    this.tempParent = deps.tempRoot?.trim() || undefined;
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new Error('Transfer session store is disposed');
    }
  }

  private beginSessionOperation<TSession extends { activeOperationCount: number }>(
    session: TSession | undefined,
  ): Readonly<{ session: TSession; release(): void }> | null {
    if (!session) return null;
    session.activeOperationCount += 1;
    let released = false;
    return {
      session,
      release: () => {
        if (released) return;
        released = true;
        session.activeOperationCount -= 1;
        // An idle session is eligible for the autonomous sweep again; the sweep
        // deliberately ignores sessions with work in flight, so its deadline is
        // only knowable once the last operation releases.
        this.scheduleExpirySweep();
      },
    };
  }

  /**
   * Sweep expired sessions and resolve once every descriptor they held is
   * closed and every temp file they owned is gone.
   *
   * Callers that delete the underlying files next must await this: releasing
   * the map entry without awaiting `close()` leaves a live handle on the file,
   * and on Windows a concurrent delete of that path fails while it is open.
   */
  async cleanupExpired(now = Date.now()): Promise<void> {
    await Promise.all(this.collectExpiredClosures(now));
  }

  cleanupExpiredBestEffort(now = Date.now()): void {
    // Same sweep, not awaited: hot RPC paths only need the sessions retired.
    // `settleClosures()` and `dispose()` still join the closures it started.
    for (const closure of this.collectExpiredClosures(now)) {
      closure.catch(() => undefined);
    }
  }

  /** Resolves once every closure started by a best-effort sweep has finished. */
  async settleClosures(): Promise<void> {
    while (this.pendingClosures.size > 0) {
      await Promise.all([...this.pendingClosures]);
    }
  }

  private collectExpiredClosures(now: number): readonly Promise<void>[] {
    if (this.disposed) return [];
    const closures: Promise<void>[] = [];

    for (const [uploadId, completed] of this.completedUploads) {
      if (completed.expiresAt > now || completed.activeOperationCount > 0) continue;
      this.completedUploads.delete(uploadId);
      closures.push(this.trackClosure(() => completed.nativeOwner ? completed.nativeOwner.dispose()
        : rm(completed.artifact.filePath, { force: true })));
    }

    for (const [uploadId, session] of this.uploads) {
      if (session.expiresAt > now || session.activeOperationCount > 0) continue;
      this.uploads.delete(uploadId);
      closures.push(this.trackClosure(async () => {
        if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return; }
        await session.file.close().catch(() => undefined);
        await rm(session.tempPath, { force: true }).catch(() => undefined);
      }));
    }

    for (const [downloadId, session] of this.downloads) {
      if (session.expiresAt > now || session.activeOperationCount > 0) continue;
      this.downloads.delete(downloadId);
      closures.push(this.trackClosure(async () => {
        if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return; }
        await session.file.close().catch(() => undefined);
        if (session.deleteFileOnClose) {
          await rm(session.filePath, { force: true }).catch(() => undefined);
        }
      }));
    }

    this.scheduleExpirySweep();
    return closures;
  }

  private trackClosure(operation: () => Promise<void>): Promise<void> {
    const closure = operation().finally(() => {
      this.pendingClosures.delete(closure);
    });
    this.pendingClosures.add(closure);
    return closure;
  }

  /**
   * Arm the store's own expiry sweep.
   *
   * Without it an abandoned session (the client process died between `init` and
   * the first chunk) holds its descriptor and temp file until some unrelated
   * request happens to sweep, which for a store whose only traffic is that one
   * transfer means until the daemon exits.
   */
  private scheduleExpirySweep(): void {
    if (!this.ownsExpiryTrigger) return;
    const nextExpiryAt = this.getNextExpiryAt();
    if (nextExpiryAt === null) {
      this.clearExpiryTimer();
      return;
    }
    if (this.expiryTimer && this.expiryTimerAt !== null && this.expiryTimerAt <= nextExpiryAt) return;
    this.clearExpiryTimer();
    this.expiryTimerAt = nextExpiryAt;
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      this.expiryTimerAt = null;
      this.cleanupExpiredBestEffort();
    }, Math.min(2_147_483_647, Math.max(0, nextExpiryAt - Date.now())));
    this.expiryTimer.unref?.();
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.expiryTimerAt = null;
  }

  getNextExpiryAt(): number | null {
    if (this.disposed) return null;

    let nextExpiryAt: number | null = null;
    for (const completed of this.completedUploads.values()) {
      if (completed.activeOperationCount > 0) continue;
      nextExpiryAt = nextExpiryAt === null ? completed.expiresAt : Math.min(nextExpiryAt, completed.expiresAt);
    }
    for (const session of this.uploads.values()) {
      if (session.activeOperationCount > 0) continue;
      nextExpiryAt = nextExpiryAt === null
        ? session.expiresAt
        : Math.min(nextExpiryAt, session.expiresAt);
    }
    for (const session of this.downloads.values()) {
      if (session.activeOperationCount > 0) continue;
      nextExpiryAt = nextExpiryAt === null
        ? session.expiresAt
        : Math.min(nextExpiryAt, session.expiresAt);
    }
    return nextExpiryAt;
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
    // The operating system may clean a temp folder that a long-running process hasn't used for days.
    if (!this.tempRoot || !existsSync(this.tempRoot)) {
      this.tempRoot = createHappierTempDir({ purpose: 'file-transfers', root: this.tempParent, lifetime: 'process' });
    }
    const uploadId = randomUUID();
    const tempPath = join(this.tempRoot, `${uploadId}.upload`);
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
      sha256Expected: input.sha256Expected,
      recipientSecretKeySeed: input.recipientSecretKeySeed,
      recipientPublicKeyBase64: input.recipientPublicKeyBase64,
      hash: input.hash,
      file,
      activeOperationCount: 0,
    };
    this.uploads.set(uploadId, session);
    this.scheduleExpirySweep();
    return session;
  }

  getUploadSession(uploadId: string): UploadSession | null {
    const session = this.uploads.get(uploadId);
    return session && !('nativeOwner' in session) ? session : null;
  }

  /** A transferred native descriptor lives in the existing directional record. */
  retainNativeSession(direction: 'upload' | 'download', sessionId: string, owner: NativeTransferSessionOwner): void {
    this.assertOpen();
    const sessions = direction === 'upload' ? this.uploads : this.downloads;
    if (!sessionId || sessions.has(sessionId)) throw new Error('Transfer session already exists');
    owner.promote();
    sessions.set(sessionId, { nativeOwner: owner, expiresAt: owner.readExpiry?.() ?? Date.now() + this.ttlMs, activeOperationCount: 0 });
    this.scheduleExpirySweep();
  }

  beginNativeSessionOperation(direction: 'upload' | 'download', sessionId: string):
    Readonly<{ owner: NativeTransferSessionOwner; release(): void }> | null {
    const session = (direction === 'upload' ? this.uploads : this.downloads).get(sessionId);
    if (!session || !('nativeOwner' in session)) return null;
    const operation = this.beginSessionOperation(session);
    return operation ? { owner: session.nativeOwner, release: operation.release } : null;
  }

  hasNativeSession(direction: 'upload' | 'download', sessionId: string): boolean {
    const session = (direction === 'upload' ? this.uploads : this.downloads).get(sessionId);
    return Boolean(session && 'nativeOwner' in session);
  }

  issueAttachment(input: Readonly<{ uploadId: string; sessionId: string; filePath: string; name: string;
    displayPath: string; sizeBytes: number; sha256?: string; mimeType?: string; attachmentId?: string;
  }>): SessionAttachmentHandleV1 {
    this.assertOpen();
    const handle: SessionAttachmentHandleV1 = { v: 1, sessionId: input.sessionId, id: input.uploadId };
    this.attachments.set(handle.id, { handle, filePath: input.filePath, name: input.name,
      displayPath: input.displayPath, sizeBytes: input.sizeBytes, sha256: input.sha256,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}), ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}) });
    return handle;
  }

  /** Commit the layout created by the receiver and the latest issued files in this Session. */
  issueDirectoryAttachment(input: Readonly<{
    uploadId: string; sessionId: string; filePath: string; name: string; displayPath: string;
    directoryPaths: readonly string[]; attachmentId?: string;
  }>): SessionAttachmentHandleV1 {
    const files = new Map<string, IssuedAttachment>();
    for (const issued of this.attachments.values()) {
      if (issued.handle.sessionId !== input.sessionId || issued.mimeType === 'inode/directory') continue;
      const path = relative(input.filePath, issued.filePath);
      if (path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
        files.set(path.split(sep).join('/'), issued);
      }
    }
    const directories = new Set<string>();
    const addDirectory = (path: string) => {
      while (path && path !== '.' && !directories.has(path)) {
        directories.add(path);
        path = posix.dirname(path);
      }
    };
    for (const directory of input.directoryPaths) {
      addDirectory(relative(input.filePath, directory).split(sep).join('/'));
    }

    const fileParts: string[] = [];
    let sizeBytes = 0;
    let hasAllFileDigests = true;
    for (const path of [...files.keys()].sort()) {
      const { sizeBytes: fileSize, sha256 } = files.get(path)!;
      sizeBytes += fileSize;
      addDirectory(posix.dirname(path));
      if (sha256) fileParts.push('file', path, String(fileSize), sha256);
      else hasAllFileDigests = false;
    }
    const sha256 = hasAllFileDigests ? computeCanonicalDomainSeparatedHexDigest(
      'happier.session-attachment.directory.v1',
      [...[...directories].sort().flatMap(path => ['directory', path]), ...fileParts],
    ) : undefined;
    return this.issueAttachment({ ...input, sizeBytes, sha256, mimeType: 'inode/directory' });
  }

  getIssuedAttachment(handle: SessionAttachmentHandleV1): IssuedAttachment | null {
    if (this.disposed) return null;
    const issued = this.attachments.get(handle.id);
    return issued?.handle.sessionId === handle.sessionId ? issued : null;
  }

  beginUploadSessionOperation(
    uploadId: string,
  ): Readonly<{ session: UploadSession; release(): void }> | null {
    return this.beginSessionOperation(this.getUploadSession(uploadId) ?? undefined);
  }

  countUploadSessions(): number {
    return this.uploads.size;
  }

  refreshUploadExpiry(uploadId: string): void {
    const session = this.uploads.get(uploadId);
    if (session) {
      session.expiresAt = ('nativeOwner' in session ? session.nativeOwner.readExpiry?.() : undefined) ?? Date.now() + this.ttlMs;
    }
  }

  private async closeUploadSession(
    uploadId: string,
    opts?: Readonly<{ deleteTempFile?: boolean }>,
  ): Promise<UploadSession | null> {
    const session = this.uploads.get(uploadId);
    if (!session) return null;
    this.uploads.delete(uploadId);
    if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return null; }
    await session.file.close().catch(() => undefined);
    if (opts?.deleteTempFile === true) {
      await rm(session.tempPath, { force: true }).catch(() => undefined);
    }
    return session;
  }

  async abortUploadSession(uploadId: string): Promise<void> {
    const completed = this.completedUploads.get(uploadId);
    if (completed) {
      completed.expiresAt = 0;
      await Promise.all(this.collectExpiredClosures(Date.now()));
    }
    await this.closeUploadSession(uploadId, { deleteTempFile: true });
  }

  /** Finalization transfers scratch custody rather than publishing a caller path. */
  retainCompletedUpload(artifact: CompletedUploadArtifact, nativeOwner?: NativeTransferSessionOwner): void {
    this.assertOpen();
    if (nativeOwner) this.uploads.delete(artifact.uploadId);
    this.completedUploads.set(artifact.uploadId, { artifact, expiresAt: Date.now() + this.ttlMs,
      activeOperationCount: 0, ...(nativeOwner ? { nativeOwner } : {}) });
    this.scheduleExpirySweep();
  }

  readCompletedUpload(uploadId: string): CompletedUploadArtifact | null {
    return this.completedUploads.get(uploadId)?.artifact ?? null;
  }

  /** Completed native custody keeps the initializer's actor check for later control calls. */
  async verifyCompletedUploadInvocation(uploadId: string, context: unknown): Promise<boolean> {
    const owner = this.completedUploads.get(uploadId)?.nativeOwner;
    if (!owner) return false;
    await owner.verifyInvocation(context);
    return true;
  }

  /** Scope is checked once at acquisition; admitted readers pin existing cleanup. */
  beginCompletedUploadOperation(uploadId: string, scopeFingerprint: string):
    Readonly<{ artifact: CompletedUploadArtifact; readChunk?: (input: Readonly<{ offset: number; length: number }>) => Promise<Buffer>;
      release(): void }> | null {
    this.cleanupExpiredBestEffort();
    const completed = this.completedUploads.get(uploadId);
    if (!completed || completed.expiresAt <= Date.now() || completed.artifact.scopeFingerprint !== scopeFingerprint) return null;
    const nativeRead = completed.nativeOwner?.readCompletedUploadChunk;
    if (completed.nativeOwner && !nativeRead) return null;
    completed.activeOperationCount++;
    this.scheduleExpirySweep();
    let released = false;
    return { artifact: completed.artifact,
      ...(nativeRead ? { readChunk: (input: Readonly<{ offset: number; length: number }>) => nativeRead(uploadId, input) } : {}),
      release: () => {
      if (released) return;
      released = true;
      completed.activeOperationCount--;
      this.scheduleExpirySweep();
    } };
  }

  async finalizeUploadSession(uploadId: string): Promise<UploadSession | null> {
    return await this.closeUploadSession(uploadId);
  }

  async createDownloadSession(input: Readonly<{
    filePath: string;
    deleteFileOnClose: boolean;
    chunkSizeBytes: number;
    recipientPublicKeyBase64?: string;
    sourceOffsetBytes?: number;
    sizeBytes?: number;
  }>): Promise<DownloadSession> {
    this.assertOpen();
    const stats = await stat(input.filePath);
    const sourceOffsetBytes = Number.isSafeInteger(input.sourceOffsetBytes)
      && (input.sourceOffsetBytes ?? 0) >= 0
      ? input.sourceOffsetBytes ?? 0
      : 0;
    const sizeBytes = Number.isSafeInteger(input.sizeBytes)
      && (input.sizeBytes ?? 0) >= 0
      ? input.sizeBytes ?? 0
      : stats.size - sourceOffsetBytes;
    if (
      !Number.isSafeInteger(stats.size)
      || sourceOffsetBytes > stats.size
      || sizeBytes > stats.size - sourceOffsetBytes
    ) {
      throw new Error('Download source range exceeds file size');
    }
    const downloadId = randomUUID();
    const file = await open(input.filePath, 'r');
    const session: DownloadSession = {
      downloadId,
      filePath: input.filePath,
      deleteFileOnClose: input.deleteFileOnClose,
      sourceOffsetBytes,
      sizeBytes,
      offset: 0,
      nextIndex: 0,
      chunkSizeBytes: input.chunkSizeBytes,
      expiresAt: Date.now() + this.ttlMs,
      recipientPublicKeyBase64: input.recipientPublicKeyBase64,
      file,
      activeOperationCount: 0,
    };
    this.downloads.set(downloadId, session);
    this.scheduleExpirySweep();
    return session;
  }

  getDownloadSession(downloadId: string): DownloadSession | null {
    const session = this.downloads.get(downloadId);
    return session && !('nativeOwner' in session) ? session : null;
  }

  beginDownloadSessionOperation(
    downloadId: string,
  ): Readonly<{ session: DownloadSession; release(): void }> | null {
    return this.beginSessionOperation(this.getDownloadSession(downloadId) ?? undefined);
  }

  listDownloadSessionIds(): readonly string[] {
    return [...this.downloads.keys()];
  }

  refreshDownloadExpiry(downloadId: string): void {
    const session = this.downloads.get(downloadId);
    if (session) {
      session.expiresAt = ('nativeOwner' in session ? session.nativeOwner.readExpiry?.() : undefined) ?? Date.now() + this.ttlMs;
    }
  }

  async closeDownloadSession(downloadId: string): Promise<void> {
    const session = this.downloads.get(downloadId);
    if (!session) return;
    this.downloads.delete(downloadId);
    if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return; }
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
    const completedUploads = [...this.completedUploads.values()];
    this.uploads.clear();
    this.downloads.clear();
    this.completedUploads.clear();
    // Retire preview authority, not the successfully finalized attachment files.
    this.attachments.clear();

    this.disposePromise = (async () => {
      await this.settleClosures();
      await Promise.all([
        ...completedUploads.map(completed => completed.nativeOwner ? completed.nativeOwner.dispose()
          : rm(completed.artifact.filePath, { force: true })),
        ...uploads.map(async (session) => {
          if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return; }
          await session.file.close().catch(() => undefined);
          await rm(session.tempPath, { force: true }).catch(() => undefined);
        }),
        ...downloads.map(async (session) => {
          if ('nativeOwner' in session) { await session.nativeOwner.dispose(); return; }
          await session.file.close().catch(() => undefined);
          if (session.deleteFileOnClose) {
            await rm(session.filePath, { force: true }).catch(() => undefined);
          }
        }),
      ]);
      if (this.tempRoot !== null) await removeHappierTempDirAsync(this.tempRoot).catch(() => undefined);
    })();

    return await this.disposePromise;
  }
}
