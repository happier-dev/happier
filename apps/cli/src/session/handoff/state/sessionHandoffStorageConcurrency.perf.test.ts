import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  readFilter: null as null | ((path: string) => boolean),
  writeFilter: null as null | ((path: string) => boolean),
  delayReadMs: 0,
  delayWriteMs: 0,
  inFlightReads: 0,
  maxInFlightReads: 0,
  inFlightWrites: 0,
  maxInFlightWrites: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      const tracked = fsStats.readFilter?.(path) ?? false;
      if (tracked) {
        fsStats.inFlightReads += 1;
        fsStats.maxInFlightReads = Math.max(fsStats.maxInFlightReads, fsStats.inFlightReads);
      }
      try {
        if (tracked && fsStats.delayReadMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayReadMs));
        }
        return await actual.readFile(...args);
      } finally {
        if (tracked) fsStats.inFlightReads -= 1;
      }
    }) as typeof actual.readFile,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const tracked = fsStats.readFilter?.(path) ?? false;
      if (tracked) {
        fsStats.inFlightReads += 1;
        fsStats.maxInFlightReads = Math.max(fsStats.maxInFlightReads, fsStats.inFlightReads);
      }
      try {
        if (tracked && fsStats.delayReadMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayReadMs));
        }
        return await actual.open(...args);
      } finally {
        if (tracked) fsStats.inFlightReads -= 1;
      }
    }) as typeof actual.open,
    writeFile: (async (...args: Parameters<typeof actual.writeFile>) => {
      const path = String(args[0]);
      const tracked = fsStats.writeFilter?.(path) ?? false;
      if (tracked) {
        fsStats.inFlightWrites += 1;
        fsStats.maxInFlightWrites = Math.max(fsStats.maxInFlightWrites, fsStats.inFlightWrites);
      }
      try {
        if (tracked && fsStats.delayWriteMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayWriteMs));
        }
        return await actual.writeFile(...args);
      } finally {
        if (tracked) fsStats.inFlightWrites -= 1;
      }
    }) as typeof actual.writeFile,
    copyFile: (async (...args: Parameters<typeof actual.copyFile>) => {
      const dest = String(args[1]);
      const tracked = fsStats.writeFilter?.(dest) ?? false;
      if (tracked) {
        fsStats.inFlightWrites += 1;
        fsStats.maxInFlightWrites = Math.max(fsStats.maxInFlightWrites, fsStats.inFlightWrites);
      }
      try {
        if (tracked && fsStats.delayWriteMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayWriteMs));
        }
        return await actual.copyFile(...args);
      } finally {
        if (tracked) fsStats.inFlightWrites -= 1;
      }
    }) as typeof actual.copyFile,
  };
});

import type { TransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import {
  createSessionHandoffPrepareTargetJobStore,
  readSessionHandoffStorageStates,
} from '../prepare/sessionHandoffPrepareTargetJobStore';
import {
  createSessionHandoffSourceExportStore,
  readStorageSessionHandoffFacts,
} from './sessionHandoffSourceExportStore';

const tempDirs: string[] = [];

afterEach(async () => {
  fsStats.readFilter = null;
  fsStats.writeFilter = null;
  fsStats.delayReadMs = 0;
  fsStats.delayWriteMs = 0;
  fsStats.inFlightReads = 0;
  fsStats.maxInFlightReads = 0;
  fsStats.inFlightWrites = 0;
  fsStats.maxInFlightWrites = 0;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('W5-LOCAL-3 session handoff storage concurrency contracts', () => {
  it('reads all prepare-target job files concurrently in readSessionHandoffStorageStates', async () => {
    const activeServerDir = await mkdtemp(join(os.tmpdir(), 'happier-handoff-states-perf-'));
    tempDirs.push(activeServerDir);
    const jobs = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const count = 6;
    for (let i = 0; i < count; i += 1) {
      const handoffId = `handoff-state-${i}`;
      const jobId = `prepare_${handoffId}`;
      const isCompleted = i % 2 === 0;
      await jobs.write({
        jobId,
        handoffId,
        createdAtMs: 10 + i,
        updatedAtMs: 20 + i,
        ...(isCompleted ? { completedAtMs: 20 + i } : {}),
        status: {
          handoffId,
          jobId,
          status: isCompleted ? 'completed' : 'in_progress',
          phase: isCompleted ? 'cutover' : 'staging_target',
          recoveryActions: [],
        },
      });
    }

    fsStats.readFilter = (path) => path.includes('prepare-target-jobs') && path.endsWith('.json');
    fsStats.delayReadMs = 25;

    const states = await readSessionHandoffStorageStates({ activeServerDir });

    expect(fsStats.maxInFlightReads).toBe(count);
    expect(states.size).toBe(count);
    for (let i = 0; i < count; i += 1) {
      expect(states.get(`handoff-state-${i}`)).toBe(i % 2 === 0 ? 'closed' : 'in_use');
    }
  });

  it('reads all handoff source-export directories concurrently in readStorageSessionHandoffFacts', async () => {
    const activeServerDir = await mkdtemp(join(os.tmpdir(), 'happier-handoff-facts-perf-'));
    tempDirs.push(activeServerDir);
    const exports = createSessionHandoffSourceExportStore({ activeServerDir });
    const jobs = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const count = 6;
    for (let i = 0; i < count; i += 1) {
      const handoffId = `handoff-fact-${i}`;
      const jobId = `prepare_${handoffId}`;
      const artifact = await exports.writeAgentBundleFile({
        handoffId,
        agentBundle: { agentId: 'codex', remoteSessionId: `remote-${i}`, files: [] },
      });
      await exports.save({ handoffId, exportedAtMs: 100 + i, agentBundle: artifact });
      await jobs.write({
        jobId,
        handoffId,
        createdAtMs: 10 + i,
        updatedAtMs: 20 + i,
        completedAtMs: 20 + i,
        status: { handoffId, jobId, status: 'completed', phase: 'cutover', recoveryActions: [] },
      });
    }

    fsStats.readFilter = (path) => path.endsWith('source-export.json');
    fsStats.delayReadMs = 25;

    const facts = await readStorageSessionHandoffFacts({ activeServerDir });

    expect(fsStats.maxInFlightReads).toBe(count);
    expect(facts).toHaveLength(count);
    expect(facts.every((fact) => fact.state === 'closed')).toBe(true);
  });

  it('writes workspace seed files with bounded concurrency (C=8), deterministic key order, and full disposal', async () => {
    const activeServerDir = await mkdtemp(join(os.tmpdir(), 'happier-handoff-seed-perf-'));
    const sourceDir = await mkdtemp(join(os.tmpdir(), 'happier-handoff-seed-src-'));
    tempDirs.push(activeServerDir, sourceDir);
    const store = createSessionHandoffSourceExportStore({ activeServerDir });

    const rootTransferId = 'seed-root-0';
    const blobTransferIds = Array.from({ length: 11 }, (_, i) => `seed-blob-${i + 1}`);
    const disposedIds: string[] = [];
    const blobFilePaths = new Map<string, string>();

    for (const blobId of blobTransferIds) {
      const srcPath = join(sourceDir, `${blobId}.bin`);
      await writeFile(srcPath, Buffer.from(`payload:${blobId}`, 'utf8'));
      blobFilePaths.set(blobId, srcPath);
    }

    const rootPayload = Buffer.from('root-manifest-bytes', 'utf8');
    const rootSource: TransferPayloadSource = {
      kind: 'buffer',
      payload: rootPayload,
      dispose: async () => { disposedIds.push(rootTransferId); },
    };

    fsStats.writeFilter = (path) => path.includes('workspace-seed');
    fsStats.delayWriteMs = 25;

    const result = await store.writeWorkspaceSeedFiles({
      handoffId: 'handoff-seed-perf',
      transferId: rootTransferId,
      seed: {
        payloadSource: rootSource,
        blobTransferIds,
        onDemandScope: {
          resolvePayloadSourceOnOpen: async ({ transferId }: Readonly<{ transferId: string }>) => {
            const filePath = blobFilePaths.get(transferId);
            if (!filePath) throw new Error(`Missing blob source: ${transferId}`);
            return {
              kind: 'file',
              filePath,
              dispose: async () => { disposedIds.push(transferId); },
            } satisfies TransferPayloadSource;
          },
        },
      } as unknown as Parameters<typeof store.writeWorkspaceSeedFiles>[0]['seed'],
    });

    // Bounded concurrency: >1 and <=8 (12 files with 25ms write delay saturates C=8).
    expect(fsStats.maxInFlightWrites).toBeGreaterThan(1);
    expect(fsStats.maxInFlightWrites).toBeLessThanOrEqual(8);
    expect(fsStats.maxInFlightWrites).toBe(8);

    // Deterministic key order matches [transferId, ...blobTransferIds].
    expect(Object.keys(result.files)).toEqual([rootTransferId, ...blobTransferIds]);

    // Every source is disposed and hashes/sizes match exact bytes.
    expect(disposedIds).toHaveLength(1 + blobTransferIds.length);
    const rootEntry = result.files[rootTransferId]!;
    expect(rootEntry.sizeBytes).toBe(rootPayload.byteLength);
    expect(rootEntry.manifestHash).toBe(`sha256:${createHash('sha256').update(rootPayload).digest('hex')}`);
  });

  it('disposes all in-flight sources and rejects cleanly when a workspace seed blob fails', async () => {
    const activeServerDir = await mkdtemp(join(os.tmpdir(), 'happier-handoff-seed-err-'));
    tempDirs.push(activeServerDir);
    const store = createSessionHandoffSourceExportStore({ activeServerDir });

    const rootTransferId = 'seed-root-err';
    const blobTransferIds = Array.from({ length: 10 }, (_, i) => `seed-blob-err-${i + 1}`);
    let openedCount = 0;
    let disposedCount = 0;

    const rootSource: TransferPayloadSource = {
      kind: 'buffer',
      payload: Buffer.from('root', 'utf8'),
      dispose: async () => { disposedCount += 1; },
    };

    fsStats.writeFilter = (path) => path.includes('workspace-seed');
    fsStats.delayWriteMs = 15;

    await expect(store.writeWorkspaceSeedFiles({
      handoffId: 'handoff-seed-err',
      transferId: rootTransferId,
      seed: {
        payloadSource: rootSource,
        blobTransferIds,
        onDemandScope: {
          resolvePayloadSourceOnOpen: async ({ transferId }: Readonly<{ transferId: string }>) => {
            if (transferId === 'seed-blob-err-3') {
              throw new Error('simulated blob open failure');
            }
            openedCount += 1;
            return {
              kind: 'buffer',
              payload: Buffer.from(transferId, 'utf8'),
              dispose: async () => { disposedCount += 1; },
            } satisfies TransferPayloadSource;
          },
        },
      } as unknown as Parameters<typeof store.writeWorkspaceSeedFiles>[0]['seed'],
    })).rejects.toThrow('simulated blob open failure');

    // Root source (1) + every resolved blob source (openedCount) must be disposed.
    expect(disposedCount).toBe(1 + openedCount);
  });
});
