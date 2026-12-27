import { lstat, readdir, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isAbsolute, relative, resolve } from 'node:path';

import { normalizeMaterializationKeyForPath } from '../normalizeMaterializationKeyForPath';
import { hasLocalConnectedServiceResumeState } from '../../stateSharing/connectedServiceStateSharingManifest';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { createCoalescedAsyncPass } from '@/utils/async/createCoalescedAsyncPass';

const CLEANUP_FS_CONCURRENCY = 8;

/**
 * Provider-agnostic hygiene hook applied to every retained materialized-home root before
 * orphan cleanup. Provider-specific knowledge (which credential file lives where, and how to
 * sanitize it) is owned by the contributing plugin — this scheduler only orchestrates the call.
 */
export type ConnectedServiceRetainedMaterializedHomeSanitizer = (homeRootDir: string) => Promise<void> | void;

type MaterializedHomeCleanupTargetKind = 'identity_root' | 'attempt_root' | 'isolation_root';

type MaterializedHomeCleanupTarget = Readonly<{
  targetKind: MaterializedHomeCleanupTargetKind;
  segment: string;
  path: string;
  mtimeMs: number;
  baseDir: string;
}>;

export type ConnectedServiceMaterializedHomeCleanupResult = Readonly<{
  targetKind: MaterializedHomeCleanupTargetKind;
  path: string;
  cleaned: boolean;
  retained?: boolean;
}>;

type RemovePath = typeof rm;

type MaterializedHomeCleanupFileOperation =
  | 'lstat'
  | 'readdir'
  | 'realpath'
  | 'rm'
  | 'rmdir'
  | 'sanitizeRetainedHome'
  | 'readResumeState'
  | 'stat';

const DEFAULT_FILE_OPERATION_TIMEOUT_MS = 5_000;

export class ConnectedServiceMaterializedHomeCleanupFileOperationTimeoutError extends Error {
  readonly code = 'ETIMEDOUT';

  constructor(readonly operation: MaterializedHomeCleanupFileOperation, readonly path: string, readonly timeoutMs: number) {
    super(`Materialized-home cleanup ${operation} timed out after ${timeoutMs}ms: ${path}`);
    this.name = 'ConnectedServiceMaterializedHomeCleanupFileOperationTimeoutError';
  }
}

export type ConnectedServiceRetainedMaterializationKeysResult =
  | Iterable<string>
  | Readonly<{ status: 'available'; keys: Iterable<string> }>
  | Readonly<{ status: 'unavailable' }>;

type RetainedSegmentsSnapshot = Readonly<{
  liveSegments: ReadonlySet<string>;
  retainedSegments: ReadonlySet<string>;
  retainedKeys: ReadonlySet<string>;
  identityDeletionAuthority: 'confirmed' | 'unavailable';
}>;

function normalizeFileOperationTimeoutMs(value: number | undefined): number {
  if (value === undefined) return DEFAULT_FILE_OPERATION_TIMEOUT_MS;
  if (!Number.isFinite(value)) return DEFAULT_FILE_OPERATION_TIMEOUT_MS;
  return Math.max(1, Math.trunc(value));
}

async function runFileOperationWithTimeout<T>(input: Readonly<{
  operation: MaterializedHomeCleanupFileOperation;
  path: string;
  timeoutMs: number;
  run: () => Promise<T>;
}>): Promise<T> {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const operationPromise = input.run().then(
    (value) => ({ status: 'completed' as const, value }),
    (error) => ({ status: 'failed' as const, error }),
  );
  const timeoutPromise = new Promise<Readonly<{ status: 'timed_out' }>>((resolve) => {
    timeoutHandle = setTimeout(() => {
      resolve({ status: 'timed_out' });
    }, input.timeoutMs);
    (timeoutHandle as unknown as { unref?: () => void })?.unref?.();
  });

  const result = await Promise.race([operationPromise, timeoutPromise]);
  if (timeoutHandle) clearTimeout(timeoutHandle);
  timeoutHandle = null;

  if (result.status === 'completed') return result.value;
  if (result.status === 'failed') throw result.error;
  throw new ConnectedServiceMaterializedHomeCleanupFileOperationTimeoutError(
    input.operation,
    input.path,
    input.timeoutMs,
  );
}

async function readDirectoryEntries(path: string, timeoutMs: number): Promise<ReadonlyArray<Readonly<{ name: string; path: string }>>> {
  try {
    const entries = await runFileOperationWithTimeout({
      operation: 'readdir',
      path,
      timeoutMs,
      run: async () => await readdir(path, { withFileTypes: true }),
    });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: join(path, entry.name) }));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

/** A real directory strictly inside `baseDir` by its lexical path, no link anywhere below `baseDir`. */
export async function isContainedMaterializedHomeDirectory(path: string, baseDir: string,
  timeoutMs = DEFAULT_FILE_OPERATION_TIMEOUT_MS): Promise<boolean> {
  try {
    const targetStat = await runFileOperationWithTimeout({
      operation: 'lstat',
      path,
      timeoutMs,
      run: async () => await lstat(path),
    });
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) return false;
    const [baseRealPath, targetRealPath] = await Promise.all([
      runFileOperationWithTimeout({
        operation: 'realpath',
        path: baseDir,
        timeoutMs,
        run: async () => await realpath(baseDir),
      }),
      runFileOperationWithTimeout({
        operation: 'realpath',
        path,
        timeoutMs,
        run: async () => await realpath(path),
      }),
    ]);
    const rel = relative(baseRealPath, targetRealPath);
    return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
      && rel === relative(resolve(baseDir), resolve(path));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Existing owner-Account materializations, excluding attempts and requester namespaces. */
export async function listConnectedServiceMaterializedIdentityRoots(
  baseDir: string,
  timeoutMs = DEFAULT_FILE_OPERATION_TIMEOUT_MS,
): Promise<ReadonlyArray<Readonly<{ name: string; path: string }>>> {
  return (await readDirectoryEntries(baseDir, timeoutMs))
    .filter(entry => entry.name !== '.attempts' && entry.name !== 'requester-accounts');
}

async function readDirectoryMtimeMs(path: string, timeoutMs: number): Promise<number | null> {
  try {
    return (await runFileOperationWithTimeout({
      operation: 'stat',
      path,
      timeoutMs,
      run: async () => await stat(path),
    })).mtimeMs;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function normalizeMaterializationKeys(keys: Iterable<string>): Set<string> {
  const segments = new Set<string>();
  for (const key of keys) {
    const normalized = String(key ?? '').trim();
    if (!normalized) continue;
    segments.add(normalizeMaterializationKeyForPath(normalized));
  }
  return segments;
}

function normalizeRetainedMaterializationKeysResult(
  result: ConnectedServiceRetainedMaterializationKeysResult,
): Readonly<{ status: 'available'; keys: Iterable<string> } | { status: 'unavailable' }> {
  if (typeof result === 'object' && result !== null && 'status' in result) {
    if (result.status === 'unavailable') return { status: 'unavailable' };
    return { status: 'available', keys: result.keys };
  }
  return { status: 'available', keys: result };
}

export class ConnectedServiceMaterializedHomeCleanupScheduler {
  readonly #baseDir: string;
  readonly #nowMs: () => number;
  readonly #orphanTtlMs: number;
  readonly #attemptTtlMs: number;
  readonly #fileOperationTimeoutMs: number;
  readonly #removePath: RemovePath;
  readonly #sanitizeRetainedMaterializedHome: ConnectedServiceRetainedMaterializedHomeSanitizer | null;
  #sanitizeStoppedOnNextPass = false;
  readonly #cleanup = createCoalescedAsyncPass(() => {
    const sanitizeStopped = this.#sanitizeStoppedOnNextPass;
    this.#sanitizeStoppedOnNextPass = false;
    return this.#reconcileLocalHomes(sanitizeStopped);
  });

  constructor(private readonly deps: Readonly<{
    baseDir: string;
    isolationBaseDir?: string;
    nowMs: () => number;
    getLiveMaterializationKeys: () => Iterable<string>;
    getRetainedMaterializationKeys?: () => Promise<ConnectedServiceRetainedMaterializationKeysResult> | ConnectedServiceRetainedMaterializationKeysResult;
    sanitizeRetainedMaterializedHome?: ConnectedServiceRetainedMaterializedHomeSanitizer;
    orphanTtlMs?: number;
    attemptTtlMs?: number;
    fileOperationTimeoutMs?: number;
    removePath?: RemovePath;
  }>) {
    this.#baseDir = deps.baseDir;
    this.#nowMs = deps.nowMs;
    this.#orphanTtlMs = Math.max(0, Math.trunc(deps.orphanTtlMs ?? 24 * 60 * 60_000));
    this.#attemptTtlMs = Math.max(0, Math.trunc(deps.attemptTtlMs ?? 60 * 60_000));
    this.#fileOperationTimeoutMs = normalizeFileOperationTimeoutMs(deps.fileOperationTimeoutMs);
    this.#removePath = deps.removePath ?? rm;
    this.#sanitizeRetainedMaterializedHome = deps.sanitizeRetainedMaterializedHome ?? null;
  }

  async #readRetainedSegments(includeAccount = true): Promise<RetainedSegmentsSnapshot> {
    const retainedKeys = new Set(this.deps.getLiveMaterializationKeys());
    const liveSegments = normalizeMaterializationKeys(retainedKeys);
    const retainedResult = normalizeRetainedMaterializationKeysResult(
      includeAccount ? await this.deps.getRetainedMaterializationKeys?.() ?? [] : [],
    );
    if (retainedResult.status === 'unavailable') {
      return {
        liveSegments,
        retainedSegments: liveSegments,
        retainedKeys,
        identityDeletionAuthority: 'unavailable',
      };
    }
    for (const key of retainedResult.keys) retainedKeys.add(key);
    return {
      liveSegments,
      retainedSegments: normalizeMaterializationKeys(retainedKeys),
      retainedKeys,
      identityDeletionAuthority: 'confirmed',
    };
  }

  async #listCleanupTargets(
    identityRoots: Awaited<ReturnType<typeof listConnectedServiceMaterializedIdentityRoots>>,
  ): Promise<ReadonlyArray<MaterializedHomeCleanupTarget>> {
    const nowMs = this.#nowMs();
    const listIdentityTargets = async (): Promise<MaterializedHomeCleanupTarget[]> => {
      const identityMtimes = await mapWithConcurrency(
        identityRoots,
        CLEANUP_FS_CONCURRENCY,
        async (entry) => ({ entry, mtimeMs: await readDirectoryMtimeMs(entry.path, this.#fileOperationTimeoutMs) }),
      );
      const result: MaterializedHomeCleanupTarget[] = [];
      for (const { entry, mtimeMs } of identityMtimes) {
        if (mtimeMs === null || nowMs - mtimeMs < this.#orphanTtlMs) continue;
        result.push({ targetKind: 'identity_root', segment: entry.name, path: entry.path, mtimeMs, baseDir: this.#baseDir });
      }
      return result;
    };

    const listIsolationTargets = async (): Promise<MaterializedHomeCleanupTarget[]> => {
      const isolationBaseDir = this.deps.isolationBaseDir;
      if (!isolationBaseDir) return [];
      const agents = await readDirectoryEntries(isolationBaseDir, this.#fileOperationTimeoutMs);
      const agentRootLists = await mapWithConcurrency(
        agents,
        CLEANUP_FS_CONCURRENCY,
        async (agent) => [
          agent.path,
          ...(await readDirectoryEntries(agent.path, this.#fileOperationTimeoutMs))
            .filter(entry => entry.name !== 'execution_run' && entry.name !== 'ephemeral_task')
            .map(entry => entry.path),
        ],
      );
      const agentRoots = agentRootLists.flat();
      const targetLists = await mapWithConcurrency(
        agentRoots,
        CLEANUP_FS_CONCURRENCY,
        async (agentRoot): Promise<MaterializedHomeCleanupTarget[]> => {
          const runScope = join(agentRoot, 'execution_run');
          if (!await this.#isContainedDirectory(runScope, isolationBaseDir)) return [];
          const runEntries = await readDirectoryEntries(runScope, this.#fileOperationTimeoutMs);
          const runMtimes = await mapWithConcurrency(
            runEntries,
            CLEANUP_FS_CONCURRENCY,
            async (entry) => ({ entry, mtimeMs: await readDirectoryMtimeMs(entry.path, this.#fileOperationTimeoutMs) }),
          );
          const collected: MaterializedHomeCleanupTarget[] = [];
          for (const { entry, mtimeMs } of runMtimes) {
            if (mtimeMs === null || nowMs - mtimeMs < this.#orphanTtlMs) continue;
            collected.push({
              targetKind: 'isolation_root',
              segment: entry.name,
              path: entry.path,
              mtimeMs,
              baseDir: isolationBaseDir,
            });
          }
          return collected;
        },
      );
      return targetLists.flat();
    };

    const listAttemptTargets = async (): Promise<MaterializedHomeCleanupTarget[]> => {
      const attemptsRoot = join(this.#baseDir, '.attempts');
      const attemptEntries = await readDirectoryEntries(attemptsRoot, this.#fileOperationTimeoutMs);
      const attemptMtimes = await mapWithConcurrency(
        attemptEntries,
        CLEANUP_FS_CONCURRENCY,
        async (entry) => ({ entry, mtimeMs: await readDirectoryMtimeMs(entry.path, this.#fileOperationTimeoutMs) }),
      );
      const result: MaterializedHomeCleanupTarget[] = [];
      for (const { entry, mtimeMs } of attemptMtimes) {
        if (mtimeMs === null) continue;
        if (nowMs - mtimeMs < this.#attemptTtlMs) continue;
        result.push({
          targetKind: 'attempt_root',
          segment: entry.name,
          path: entry.path,
          mtimeMs,
          baseDir: this.#baseDir,
        });
      }
      return result;
    };

    const [identityTargets, isolationTargets, attemptTargets] = await Promise.all([
      listIdentityTargets(),
      listIsolationTargets(),
      listAttemptTargets(),
    ]);
    return [...identityTargets, ...isolationTargets, ...attemptTargets];
  }

  /** Daemon start: a retained home with no live Session is stopped; the exit owner sanitizes later stops. */
  async #sanitizeStoppedRetainedMaterializedHomes(retainedSnapshot: RetainedSegmentsSnapshot): Promise<void> {
    const sanitize = this.#sanitizeRetainedMaterializedHome;
    if (!sanitize) return;
    const live = retainedSnapshot.liveSegments;
    const homeRootDirs = Array.from(retainedSnapshot.retainedSegments)
      .filter(segment => !live.has(segment)).map(segment => join(this.#baseDir, segment));
    // Requester homes are kept while their Session exists; none is live unless tracked here.
    const requesterAccounts = await readDirectoryEntries(join(this.#baseDir, 'requester-accounts'), this.#fileOperationTimeoutMs);
    const requesterHomes = await mapWithConcurrency(
      requesterAccounts,
      CLEANUP_FS_CONCURRENCY,
      async (account) => await readDirectoryEntries(account.path, this.#fileOperationTimeoutMs),
    );
    for (const homes of requesterHomes) {
      for (const home of homes) {
        if (!live.has(home.name)) homeRootDirs.push(home.path);
      }
    }
    await mapWithConcurrency(homeRootDirs, CLEANUP_FS_CONCURRENCY, async (homeRootDir) => {
      if (!await this.#isContainedDirectory(homeRootDir, this.#baseDir).catch(() => false)) return;
      // A Session resumed since the live set was read owns its home again.
      if (normalizeMaterializationKeys(this.deps.getLiveMaterializationKeys()).has(basename(homeRootDir))) return;
      await runFileOperationWithTimeout({
        operation: 'sanitizeRetainedHome',
        path: homeRootDir,
        timeoutMs: this.#fileOperationTimeoutMs,
        run: async () => {
          await sanitize(homeRootDir);
        },
      }).catch(() => undefined);
    });
  }

  async #isContainedDirectory(path: string, baseDir: string): Promise<boolean> {
    return await isContainedMaterializedHomeDirectory(path, baseDir, this.#fileOperationTimeoutMs);
  }

  async #isRetainedIdentityTarget(target: MaterializedHomeCleanupTarget): Promise<boolean> {
    if (target.targetKind === 'attempt_root') return false;
    const hasResumeState = await runFileOperationWithTimeout({
      operation: 'readResumeState', path: target.path, timeoutMs: this.#fileOperationTimeoutMs,
      run: async () => {
        if (await hasLocalConnectedServiceResumeState(target.path)) return true;
        if (target.targetKind !== 'identity_root') return false;
        // Materialized identity roots contain routing-id or plugin/local Agent homes.
        for (const agent of await readDirectoryEntries(target.path, this.#fileOperationTimeoutMs)) {
          if (await hasLocalConnectedServiceResumeState(agent.path)) return true;
          for (const local of await readDirectoryEntries(agent.path, this.#fileOperationTimeoutMs)) {
            if (await hasLocalConnectedServiceResumeState(local.path)) return true;
          }
        }
        return false;
      },
    });
    if (hasResumeState) return true;
    const retainedSnapshot = await this.#readRetainedSegments();
    if (retainedSnapshot.identityDeletionAuthority !== 'confirmed') return true;
    return retainedSnapshot.retainedKeys.has(target.segment)
      || target.targetKind === 'identity_root' && retainedSnapshot.retainedSegments.has(target.segment);
  }

  async #removeTarget(target: MaterializedHomeCleanupTarget): Promise<ConnectedServiceMaterializedHomeCleanupResult> {
    if (await this.#isRetainedIdentityTarget(target)) {
      return {
        targetKind: target.targetKind,
        path: target.path,
        cleaned: false,
        retained: true,
      };
    }
    if (!await this.#isContainedDirectory(target.path, target.baseDir)) {
      return {
        targetKind: target.targetKind,
        path: target.path,
        cleaned: false,
        retained: true,
      };
    }
    await runFileOperationWithTimeout({
      operation: 'rm',
      path: target.path,
      timeoutMs: this.#fileOperationTimeoutMs,
      run: async () => await this.#removePath(target.path, { recursive: true, force: true }),
    });
    return {
      targetKind: target.targetKind,
      path: target.path,
      cleaned: true,
    };
  }

  /** An empty folder holds no home to retain; `rmdir` leaves any folder that holds something. */
  async #removeEmptyIdentityTarget(target: MaterializedHomeCleanupTarget): Promise<boolean> {
    if (target.targetKind !== 'identity_root') return false;
    return await runFileOperationWithTimeout({
      operation: 'rmdir',
      path: target.path,
      timeoutMs: this.#fileOperationTimeoutMs,
      run: async () => await rmdir(target.path),
    }).then(() => true, () => false);
  }

  async #reconcileLocalHomes(sanitizeStopped: boolean): Promise<ReadonlyArray<ConnectedServiceMaterializedHomeCleanupResult>> {
    const identityRoots = await listConnectedServiceMaterializedIdentityRoots(this.#baseDir, this.#fileOperationTimeoutMs);
    const listed = await this.#listCleanupTargets(identityRoots);
    const emptied = await mapWithConcurrency(listed, CLEANUP_FS_CONCURRENCY, target => this.#removeEmptyIdentityTarget(target));
    const targets = listed.filter((_target, index) => !emptied[index]);
    const needsRetainedHomes = targets.some(target => target.targetKind !== 'attempt_root')
      || Boolean(sanitizeStopped && this.#sanitizeRetainedMaterializedHome && identityRoots.length);
    const retained = await this.#readRetainedSegments(needsRetainedHomes);
    if (sanitizeStopped) await this.#sanitizeStoppedRetainedMaterializedHomes(retained);
    const results: ConnectedServiceMaterializedHomeCleanupResult[] = [];
    for (const target of targets) {
      if (target.targetKind !== 'attempt_root') {
        if (retained.identityDeletionAuthority !== 'confirmed' || retained.retainedKeys.has(target.segment)) continue;
        // The released un-hashed identity and today's path segment both protect the same home.
        if (target.targetKind === 'identity_root' && retained.retainedSegments.has(target.segment)) continue;
      }
      results.push(await this.#removeTarget(target));
    }
    return results;
  }

  /** Daemon start. */
  reconcile(): Promise<ReadonlyArray<ConnectedServiceMaterializedHomeCleanupResult>> {
    this.#sanitizeStoppedOnNextPass = true;
    return this.#cleanup.trigger();
  }

  /** Runner exit: removal only; the exit owner already sanitized the home that stopped. */
  cleanupPendingMaterializedHomes(): Promise<ReadonlyArray<ConnectedServiceMaterializedHomeCleanupResult>> {
    return this.#cleanup.trigger();
  }
}
