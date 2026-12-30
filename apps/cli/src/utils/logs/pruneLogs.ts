import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { removeStoragePath, type StoragePathIdentity } from '@/storage/trash/removeStoragePath';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

const PRUNE_LOG_STAT_CONCURRENCY = 8;

export type PruneLogsParams = Readonly<{
  dir: string;
  suffix: string;
  excludeSuffix?: string;
  keepCount?: number;
  olderThanMs?: number;
  /** Total bytes the matching logs, kept paths included, may use; the oldest others go first. */
  maxTotalBytes?: number;
  keepPath?: string;
  keepPaths?: readonly string[];
  resolveKeepPaths?: (matchingNames: readonly string[]) => readonly string[];
  measure?: (paths: readonly string[]) => Promise<ReadonlyMap<string, number>>;
  beforeEffect?: () => Promise<void>;
}>;

export type PruneLogsResult = Readonly<{
  pruned: number;
  freedBytes: number;
  oldestRemainingAtMs: number | null;
  failures: readonly Readonly<{ path: string; error: unknown }>[];
}>;

function normalizeKeepCount(keepCount: number): number {
  if (!Number.isFinite(keepCount)) return 0;
  return Math.max(0, Math.floor(keepCount));
}

function sortNewestFirst(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

export async function pruneLogs(params: PruneLogsParams): Promise<PruneLogsResult> {
    const result: { pruned: number; freedBytes: number; oldestRemainingAtMs: number | null; failures: { path: string; error: unknown }[] } = {
      pruned: 0, freedBytes: 0, oldestRemainingAtMs: null, failures: [],
    };
    let names: string[];
    try { names = await readdir(params.dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result; throw error; }
    const entries = names
      .filter((entry) => entry.endsWith(params.suffix))
      .filter((entry) => !params.excludeSuffix || !entry.endsWith(params.excludeSuffix))
      .sort(sortNewestFirst);
    const keepPaths = new Set([
      ...(params.keepPaths ?? []),
      ...(params.keepPath ? [params.keepPath] : []),
      ...(params.resolveKeepPaths?.(entries) ?? []),
    ].map(path => resolve(path)));

    const normalizedKeepCount = params.keepCount !== undefined ? normalizeKeepCount(params.keepCount) : undefined;
    const inspected = await mapWithConcurrency(entries, PRUNE_LOG_STAT_CONCURRENCY, async (name, index) => {
      const path = join(params.dir, name);
      const kept = keepPaths.has(resolve(path));
      if (kept && params.maxTotalBytes === undefined) return null;
      let stat;
      try { stat = await lstat(path, { bigint: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
      if (!stat.isFile() && !stat.isSymbolicLink()) return null;
      const identity: StoragePathIdentity = {
        dev: String(stat.dev),
        ino: String(stat.ino),
        kind: stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'file' : 'other',
      };
      return {
        index,
        path,
        kept,
        size: Number(stat.size),
        mtimeMs: Number(stat.mtimeMs),
        mtimeNs: stat.mtimeNs,
        identity,
      };
    });

    const candidates: { path: string; identity: StoragePathIdentity; mtimeMs: number; mtimeNs: bigint }[] = [];
    const remaining: { path: string; identity: StoragePathIdentity; mtimeMs: number; mtimeNs: bigint; size: number }[] = [];
    let keptBytes = 0;
    for (const item of inspected) {
      if (!item) continue;
      if (item.kept) { keptBytes += item.size; continue; }
      const byCount = normalizedKeepCount !== undefined && item.index >= normalizedKeepCount;
      const byAge = params.olderThanMs !== undefined && item.mtimeMs <= params.olderThanMs;
      if (byCount || byAge) candidates.push({ path: item.path, identity: item.identity, mtimeMs: item.mtimeMs, mtimeNs: item.mtimeNs });
      else remaining.push({ path: item.path, identity: item.identity, mtimeMs: item.mtimeMs, mtimeNs: item.mtimeNs, size: item.size });
    }
    // Keep the newest data: once the budget is spent, every older log goes, even a smaller one.
    let totalBytes = keptBytes;
    let overBudget = false;
    for (const entry of remaining.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      overBudget ||= params.maxTotalBytes !== undefined && totalBytes + entry.size > params.maxTotalBytes;
      if (overBudget) {
        candidates.push({ path: entry.path, identity: entry.identity, mtimeMs: entry.mtimeMs, mtimeNs: entry.mtimeNs });
        continue;
      }
      totalBytes += entry.size;
      result.oldestRemainingAtMs = Math.min(result.oldestRemainingAtMs ?? Infinity, entry.mtimeMs);
    }
    if (candidates.length) await params.beforeEffect?.();
    let measured: ReadonlyMap<string, number> | undefined;
    if (candidates.length && params.measure) {
      try { measured = await params.measure(candidates.map(candidate => candidate.path)); }
      catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        result.failures.push({ path: params.dir, error });
      }
    }
    for (const candidate of candidates) {
      try {
        await removeStoragePath(candidate.path, { allowedRoot: params.dir, expectedIdentity: candidate.identity,
          beforeEffect: async () => {
            if ((await lstat(candidate.path, { bigint: true })).mtimeNs !== candidate.mtimeNs) throw Object.assign(new Error('Log changed during pruning'), { code: 'changed_since_review' });
            await params.beforeEffect?.();
          } });
        result.pruned += 1; result.freedBytes += measured?.get(candidate.path) ?? 0;
      } catch (error) {
        result.failures.push({ path: candidate.path, error });
        if (error instanceof Error && error.name === 'AbortError') break;
      }
    }
    return result;
}
