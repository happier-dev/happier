import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fsBoundary = vi.hoisted(() => ({
  openPaths: [] as string[],
  createReadStreamPaths: [] as string[],
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: ((...args: Parameters<typeof actual.createReadStream>) => {
      fsBoundary.createReadStreamPaths.push(String(args[0]));
      return actual.createReadStream(...args);
    }) as typeof actual.createReadStream,
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      fsBoundary.openPaths.push(String(args[0]));
      return await actual.open(...args);
    }) as typeof actual.open,
  };
});

import {
  createTransferPayloadChunkReader,
  readTransferPayloadChunk,
  resolveTransferPayloadManifestHash,
  resolveTransferPayloadSizeBytes,
} from '@/machines/transfer/transferPayloadSource';
import { createWorkspaceSyncEntryExport, stageWorkspaceSyncEntryExport } from './workspaceSyncEntryTransfer';
import { observeWorkspaceSyncEntryAtRoot } from './workspaceSyncFileRead';

function resetFsBoundary(): void {
  fsBoundary.openPaths.length = 0;
  fsBoundary.createReadStreamPaths.length = 0;
}

function countPathReads(filePath: string): Readonly<{ opens: number; streams: number; total: number }> {
  const opens = fsBoundary.openPaths.filter((candidate) => candidate === filePath).length;
  const streams = fsBoundary.createReadStreamPaths.filter((candidate) => candidate === filePath).length;
  return { opens, streams, total: opens + streams };
}

function sha256ManifestHash(bytes: Buffer): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

describe('workspace sync captured entry transfer single-pass read cost contract', () => {
  beforeEach(() => {
    resetFsBoundary();
  });

  it('drops matched real file reads from 2 to 1 in both export and transfer with exact empty/large file parity', async () => {
    const captured = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-captured-'));
    const staged = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-staged-'));
    try {
      await mkdir(join(captured, 'nested'), { recursive: true });
      const largeBytes = Buffer.alloc(256 * 1024 + 37);
      for (let index = 0; index < largeBytes.length; index += 1) {
        largeBytes[index] = (index * 31 + 7) & 0xff;
      }
      const fixtures = [
        ['a.txt', Buffer.from('alpha-payload-1')],
        ['b.txt', Buffer.from('beta-payload-22')],
        ['nested/c.bin', Buffer.from([0, 1, 2, 127, 128, 255])],
        ['nested/d.bin', Buffer.from('delta-payload-4444')],
        ['nested/large.bin', largeBytes],
        ['empty.txt', Buffer.alloc(0)],
      ] as const;

      for (const [rel, content] of fixtures) {
        await writeFile(join(captured, rel), content);
      }

      const expectation = await observeWorkspaceSyncEntryAtRoot({
        rootPath: dirname(captured),
        relativePath: basename(captured),
      });

      const nonEmptyPaths = fixtures
        .filter(([, content]) => content.byteLength > 0)
        .map(([rel]) => join(captured, rel));

      // Phase 1: export preparation must hash SHA-1 + SHA-256 in one pass (2 -> 1 reads per file).
      resetFsBoundary();
      const prepared = await createWorkspaceSyncEntryExport({
        operationId: 'single-pass-export',
        expectation,
        materialPath: captured,
      });

      expect(prepared.blobs).toHaveLength(fixtures.length);
      const blobByHash = new Map(prepared.blobs.map((blob) => [blob.manifestHash, blob]));
      for (const [, content] of fixtures) {
        const expectedHash = sha256ManifestHash(content);
        expect(blobByHash.get(expectedHash)?.sizeBytes).toBe(content.byteLength);
      }

      for (const filePath of nonEmptyPaths) {
        expect(countPathReads(filePath)).toEqual({ opens: 1, streams: 0, total: 1 });
      }
      const exportTotalReads = nonEmptyPaths.reduce((sum, filePath) => sum + countPathReads(filePath).total, 0);
      expect(exportTotalReads).toBe(nonEmptyPaths.length);

      // Phase 2: matched real transfer open (resolveTransferPayloadSizeBytes + resolveTransferPayloadManifestHash)
      // plus multi-chunk streaming read must read each non-empty blob file once (2 -> 1 reads per file).
      const published = new Map([['single-pass-export', prepared.payloadSource]]);
      const expectedBlobByTransferId = new Map(prepared.blobs.map((blob) => [blob.transferId, blob]));

      resetFsBoundary();
      const materialPath = await stageWorkspaceSyncEntryExport({
        operationId: 'single-pass-export',
        stagingDirectory: staged,
        expectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          const sourcePayload = published.get(transferId)
            ?? await prepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          const manifestHash = await resolveTransferPayloadManifestHash(sourcePayload);
          const expectedBlob = expectedBlobByTransferId.get(transferId);
          if (expectedBlob) {
            expect(sizeBytes).toBe(expectedBlob.sizeBytes);
            expect(manifestHash).toBe(expectedBlob.manifestHash);
          }
          const reader = createTransferPayloadChunkReader(sourcePayload, sizeBytes);
          try {
            const chunks: Buffer[] = [];
            for (let offset = 0; offset < sizeBytes; offset += 64 * 1024) {
              const chunk = await reader.readChunk({ offset, length: 64 * 1024 });
              if (chunk.byteLength === 0) break;
              chunks.push(chunk);
            }
            await writeFile(destinationPath, Buffer.concat(chunks));
          } finally {
            await reader.close();
          }
        },
      });

      for (const filePath of nonEmptyPaths) {
        expect(countPathReads(filePath)).toEqual({ opens: 1, streams: 0, total: 1 });
      }
      const transferTotalReads = nonEmptyPaths.reduce((sum, filePath) => sum + countPathReads(filePath).total, 0);
      expect(transferTotalReads).toBe(nonEmptyPaths.length);

      expect(materialPath).toBe(join(staged, 'entry'));
      for (const [rel, content] of fixtures) {
        const stagedBytes = await readFile(join(staged, 'entry', rel));
        expect(Buffer.compare(stagedBytes, content)).toBe(0);
      }
    } finally {
      await Promise.all([captured, staged].map(async (path) => await rm(path, { recursive: true, force: true })));
    }
  });

  it('rejects pre-open file mutation or growth instead of serving stale metadata and recovers cleanly on re-export retry', async () => {
    const captured = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-mutate-'));
    const stagedRetry = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-retry-'));
    try {
      const targetPath = join(captured, 'doc.txt');
      const originalBytes = Buffer.from('alpha-payload-001');
      await writeFile(targetPath, originalBytes);

      const initialExpectation = await observeWorkspaceSyncEntryAtRoot({
        rootPath: dirname(captured),
        relativePath: basename(captured),
      });
      const initialPrepared = await createWorkspaceSyncEntryExport({
        operationId: 'mutate-before-open',
        expectation: initialExpectation,
        materialPath: captured,
      });
      const [initialBlob] = initialPrepared.blobs;
      expect(initialBlob).toBeDefined();

      // Mutate by appending bytes before on-demand open: must fail closed with conflict_changed,
      // never returning stale sizeBytes/manifestHash from the earlier scan.
      const grownBytes = Buffer.from('alpha-payload-001-mutated-extra');
      await writeFile(targetPath, grownBytes);
      await expect(
        initialPrepared.onDemandScope.resolvePayloadSourceOnOpen({
          transferId: initialBlob!.transferId,
          requestBody: null,
        }),
      ).rejects.toMatchObject({ code: 'conflict_changed' });

      // Same-size overwrite with distinct mtime must also fail closed on open.
      const sameSizeMutated = Buffer.from('OMEGA-payload-001');
      expect(sameSizeMutated.byteLength).toBe(originalBytes.byteLength);
      await writeFile(targetPath, sameSizeMutated);
      const futureSeconds = Math.floor(Date.now() / 1000) + 120;
      await utimes(targetPath, futureSeconds, futureSeconds);
      await expect(
        initialPrepared.onDemandScope.resolvePayloadSourceOnOpen({
          transferId: initialBlob!.transferId,
          requestBody: null,
        }),
      ).rejects.toMatchObject({ code: 'conflict_changed' });

      // Recovery on retry: re-observe + re-export picks up the exact mutated bytes with 1 read.
      const updatedExpectation = await observeWorkspaceSyncEntryAtRoot({
        rootPath: dirname(captured),
        relativePath: basename(captured),
      });
      resetFsBoundary();
      const recoveredPrepared = await createWorkspaceSyncEntryExport({
        operationId: 'mutate-before-open-retry',
        expectation: updatedExpectation,
        materialPath: captured,
      });
      expect(recoveredPrepared.blobs).toEqual([{
        transferId: expect.stringContaining('mutate-before-open-retry:entry-blob:'),
        sizeBytes: sameSizeMutated.byteLength,
        manifestHash: sha256ManifestHash(sameSizeMutated),
      }]);
      expect(countPathReads(targetPath)).toEqual({ opens: 1, streams: 0, total: 1 });

      const published = new Map([['mutate-before-open-retry', recoveredPrepared.payloadSource]]);
      resetFsBoundary();
      const stagedEntry = await stageWorkspaceSyncEntryExport({
        operationId: 'mutate-before-open-retry',
        stagingDirectory: stagedRetry,
        expectation: updatedExpectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          const sourcePayload = published.get(transferId)
            ?? await recoveredPrepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          const manifestHash = await resolveTransferPayloadManifestHash(sourcePayload);
          if (transferId !== 'mutate-before-open-retry') {
            expect(manifestHash).toBe(sha256ManifestHash(sameSizeMutated));
          }
          await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
        },
      });

      expect(countPathReads(targetPath)).toEqual({ opens: 1, streams: 0, total: 1 });
      expect(stagedEntry).toBe(join(stagedRetry, 'entry'));
      await expect(readFile(join(stagedRetry, 'entry', 'doc.txt'))).resolves.toEqual(sameSizeMutated);
    } finally {
      await Promise.all([captured, stagedRetry].map(async (path) => await rm(path, { recursive: true, force: true })));
    }
  });

  it('recovers cleanly on transient transfer retry and rejects mid-transfer truncation or same-size overwrite without stale bytes', async () => {
    const captured = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-mid-'));
    const stagedFail = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-fail-'));
    const stagedTransientRetry = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-transient-'));
    const stagedTruncateFail = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-trunc-fail-'));
    const stagedTruncateRecover = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-trunc-ok-'));
    try {
      const bigPath = join(captured, 'big.bin');
      const initialBig = Buffer.alloc(128 * 1024, 0x3c);
      await writeFile(bigPath, initialBig);

      const expectation = await observeWorkspaceSyncEntryAtRoot({
        rootPath: dirname(captured),
        relativePath: basename(captured),
      });
      const prepared = await createWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-recovery',
        expectation,
        materialPath: captured,
      });
      const published = new Map([['mid-transfer-recovery', prepared.payloadSource]]);

      // 1. Transient transport failure on an unchanged file retries cleanly against the same export.
      let attempt = 0;
      await expect(stageWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-recovery',
        stagingDirectory: stagedFail,
        expectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          if (transferId !== 'mid-transfer-recovery' && attempt === 0) {
            attempt += 1;
            throw new Error('transient peer disconnect');
          }
          const sourcePayload = published.get(transferId)
            ?? await prepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
        },
      })).rejects.toThrow('transient peer disconnect');

      resetFsBoundary();
      await stageWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-recovery',
        stagingDirectory: stagedTransientRetry,
        expectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          const sourcePayload = published.get(transferId)
            ?? await prepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          await resolveTransferPayloadManifestHash(sourcePayload);
          await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
        },
      });
      expect(countPathReads(bigPath)).toEqual({ opens: 1, streams: 0, total: 1 });
      await expect(readFile(join(stagedTransientRetry, 'entry', 'big.bin'))).resolves.toEqual(initialBig);

      // 2. Same-size overwrite mid-transfer (after open succeeds, before reading chunks) must fail closed.
      const stagedOverwriteFail = await mkdtemp(join(tmpdir(), 'workspace-sync-single-pass-overwrite-fail-'));
      try {
        await expect(stageWorkspaceSyncEntryExport({
          operationId: 'mid-transfer-recovery',
          stagingDirectory: stagedOverwriteFail,
          expectation,
          requestPayload: async ({ transferId, destinationPath }) => {
            const sourcePayload = published.get(transferId)
              ?? await prepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
            const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
            if (transferId !== 'mid-transfer-recovery') {
              await writeFile(bigPath, Buffer.alloc(initialBig.byteLength, 0x99));
            }
            await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
          },
        })).rejects.toMatchObject({ code: 'conflict_changed' });
      } finally {
        await rm(stagedOverwriteFail, { recursive: true, force: true });
      }

      // Restore initial bytes and re-export cleanly for the mid-transfer truncation check.
      await writeFile(bigPath, initialBig);
      const restoredPrepared = await createWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-truncate',
        expectation,
        materialPath: captured,
      });
      const restoredPublished = new Map([['mid-transfer-truncate', restoredPrepared.payloadSource]]);

      // 3. Truncation mid-transfer (between chunk 1 and chunk 2) must fail closed without staging truncated bytes.
      await expect(stageWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-truncate',
        stagingDirectory: stagedTruncateFail,
        expectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          const sourcePayload = restoredPublished.get(transferId)
            ?? await restoredPrepared.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          if (transferId === 'mid-transfer-truncate') {
            await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
            return;
          }
          const reader = createTransferPayloadChunkReader(sourcePayload, sizeBytes);
          try {
            const firstChunk = await reader.readChunk({ offset: 0, length: 64 * 1024 });
            await truncate(bigPath, 1024);
            const secondChunk = await reader.readChunk({ offset: 64 * 1024, length: 64 * 1024 });
            await writeFile(destinationPath, Buffer.concat([firstChunk, secondChunk]));
          } finally {
            await reader.close();
          }
        },
      })).rejects.toMatchObject({ code: 'conflict_changed' });

      // Subsequent open on the stale export also rejects immediately after truncation.
      await expect(
        restoredPrepared.onDemandScope.resolvePayloadSourceOnOpen({
          transferId: restoredPrepared.blobs[0]!.transferId,
          requestBody: null,
        }),
      ).rejects.toMatchObject({ code: 'conflict_changed' });

      // Re-observe + re-export + retry recovers cleanly with exact truncated bytes (1024 B).
      const truncatedExpectedBytes = initialBig.subarray(0, 1024);
      const truncatedExpectation = await observeWorkspaceSyncEntryAtRoot({
        rootPath: dirname(captured),
        relativePath: basename(captured),
      });
      resetFsBoundary();
      const recovered = await createWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-truncated-retry',
        expectation: truncatedExpectation,
        materialPath: captured,
      });
      expect(recovered.blobs).toEqual([{
        transferId: expect.stringContaining('mid-transfer-truncated-retry:entry-blob:'),
        sizeBytes: 1024,
        manifestHash: sha256ManifestHash(truncatedExpectedBytes),
      }]);
      expect(countPathReads(bigPath)).toEqual({ opens: 1, streams: 0, total: 1 });

      const recoveredPublished = new Map([['mid-transfer-truncated-retry', recovered.payloadSource]]);
      resetFsBoundary();
      await stageWorkspaceSyncEntryExport({
        operationId: 'mid-transfer-truncated-retry',
        stagingDirectory: stagedTruncateRecover,
        expectation: truncatedExpectation,
        requestPayload: async ({ transferId, destinationPath }) => {
          const sourcePayload = recoveredPublished.get(transferId)
            ?? await recovered.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: null });
          const sizeBytes = await resolveTransferPayloadSizeBytes(sourcePayload);
          await resolveTransferPayloadManifestHash(sourcePayload);
          await writeFile(destinationPath, await readTransferPayloadChunk({ source: sourcePayload, offset: 0, length: sizeBytes }));
        },
      });
      expect(countPathReads(bigPath)).toEqual({ opens: 1, streams: 0, total: 1 });
      await expect(readFile(join(stagedTruncateRecover, 'entry', 'big.bin'))).resolves.toEqual(truncatedExpectedBytes);
    } finally {
      await Promise.all([
        captured,
        stagedFail,
        stagedTransientRetry,
        stagedTruncateFail,
        stagedTruncateRecover,
      ].map(async (path) => await rm(path, { recursive: true, force: true })));
    }
  });
});
