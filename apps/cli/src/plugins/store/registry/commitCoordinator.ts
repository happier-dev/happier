import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';

import type { PluginStorePaths } from '../paths';
import {
  PluginRegistryCommitCurrentConflictError,
  PluginRegistryCommitRecordSchema,
  pluginRegistryCommitRecordsEqual,
  readPluginRegistryCommitRecord,
  replacePluginRegistryCommitRecord,
  type PluginRegistryCommitRecord,
} from './commitRecord';
import { verifyPluginRegistryCommitGenerationReferences } from './generationStore';

export type PluginRegistryCommitResult =
  | Readonly<{ status: 'committed'; record: PluginRegistryCommitRecord }>
  | Readonly<{ status: 'committed_durability_pending'; record: PluginRegistryCommitRecord; message: string }>
  | Readonly<{ status: 'conflict'; expectedRevision: number | null; actualRevision: number | null }>
  | Readonly<{ status: 'aborted'; reason: 'signal' }>;

type CoordinatorDependencies = Readonly<{
  paths: PluginStorePaths;
  beforeReplace?: () => Promise<void>;
  flushCommit?: (path: string) => Promise<void>;
}>;

/** One cross-process registry commit fence, held through the canonical exact-owner file lock. */
export async function withPluginRegistryCommitFence<T>(input: Readonly<{
  paths: PluginStorePaths;
  operation: () => Promise<T>;
  signal?: AbortSignal;
}>): Promise<T> {
  return await withJsonOwnerFileLock({
    lockPath: input.paths.registryCommitLockFilePath,
    // A commit waits for the live owner; a dead owner is reclaimed by process evidence.
    timeoutMs: Number.POSITIVE_INFINITY,
    signal: input.signal,
    errorCode: 'Plugin registry commit fence',
  }, async () => {
    input.signal?.throwIfAborted();
    return await input.operation();
  });
}

export function createPluginRegistryCommitCoordinator(dependencies: CoordinatorDependencies): Readonly<{
  readCurrent: () => Promise<PluginRegistryCommitRecord | null>;
  commit: (input: Readonly<{
    transactionId: string;
    baseRevision: number | null;
    expectedCurrent: PluginRegistryCommitRecord | null;
    signal?: AbortSignal;
    buildNext: (current: PluginRegistryCommitRecord | null) => PluginRegistryCommitRecord | Promise<PluginRegistryCommitRecord>;
  }>) => Promise<PluginRegistryCommitResult>;
}> {
  function commit(input: Readonly<{
    transactionId: string;
    baseRevision: number | null;
    expectedCurrent: PluginRegistryCommitRecord | null;
    signal?: AbortSignal;
    buildNext: (current: PluginRegistryCommitRecord | null) => PluginRegistryCommitRecord | Promise<PluginRegistryCommitRecord>;
  }>): Promise<PluginRegistryCommitResult> {
    return (async (): Promise<PluginRegistryCommitResult> => {
      if (input.signal?.aborted) return { status: 'aborted', reason: 'signal' };
      try {
        return await withPluginRegistryCommitFence({
          paths: dependencies.paths,
          signal: input.signal,
          operation: async () => await commitUnderFence(input),
        });
      } catch (error) {
        const cancelled = error === input.signal?.reason || (error instanceof Error && error.name === 'AbortError');
        if (input.signal?.aborted && cancelled) return { status: 'aborted', reason: 'signal' };
        throw error;
      }
    })();
  }

  async function commitUnderFence(input: Parameters<typeof commit>[0]): Promise<PluginRegistryCommitResult> {
    if (input.signal?.aborted) return { status: 'aborted', reason: 'signal' };
    const current = await readPluginRegistryCommitRecord(dependencies.paths);
    const actualRevision = current?.revision ?? null;
    if (
      actualRevision !== input.baseRevision
      || !pluginRegistryCommitRecordsEqual(current, input.expectedCurrent)
    ) {
      return { status: 'conflict', expectedRevision: input.baseRevision, actualRevision };
    }
    const next = PluginRegistryCommitRecordSchema.parse(await input.buildNext(current));
    if (next.transactionId !== input.transactionId) {
      throw new Error(`Plugin registry commit transaction id '${next.transactionId}' does not match operation '${input.transactionId}'`);
    }
    if (input.signal?.aborted) return { status: 'aborted', reason: 'signal' };
    await dependencies.beforeReplace?.();
    await verifyPluginRegistryCommitGenerationReferences(dependencies.paths, next, {
      allowInvalidUnchangedReferencesFrom: current,
    });
    if (input.signal?.aborted) return { status: 'aborted', reason: 'signal' };
    try {
      await replacePluginRegistryCommitRecord({
        paths: dependencies.paths,
        expectedCurrent: input.expectedCurrent,
        next,
        ...(dependencies.flushCommit ? { flushDurable: dependencies.flushCommit } : {}),
      });
    } catch (error) {
      if (error instanceof PluginRegistryCommitCurrentConflictError) {
        return {
          status: 'conflict',
          expectedRevision: input.baseRevision,
          actualRevision: error.actualRevision,
        };
      }
      const observed = await readPluginRegistryCommitRecord(dependencies.paths).catch(() => null);
      if (!pluginRegistryCommitRecordsEqual(observed, next)) throw error;
      return {
        status: 'committed_durability_pending',
        record: next,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    return { status: 'committed', record: next };
  }

  return Object.freeze({
    readCurrent: async () => await readPluginRegistryCommitRecord(dependencies.paths),
    commit,
  });
}
