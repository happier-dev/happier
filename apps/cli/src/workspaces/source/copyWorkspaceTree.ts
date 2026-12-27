import { randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { logger } from '@/ui/logger';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

import type { WorkspaceDirent, WorkspaceSource } from './workspaceSource';

const COPY_TREE_CONCURRENCY = 8;

export type WorkspaceTreeCopyLimits = Readonly<{
  /** Top-level directory names skipped at the copied root (e.g. `.git`, `node_modules`). */
  excludedTopLevelDirs?: readonly string[];
  maxEntryCount?: number;
  maxTotalBytes?: number;
}>;

export class WorkspaceTreeCopyLimitError extends Error {
  constructor(readonly limit: 'entries' | 'bytes') { super(limit === 'entries' ? 'Too many entries to copy' : 'Content exceeds the copy size limit'); }
}

/**
 * Copy one file, symbolic link or directory tree between workspace sources
 * (target→target for copy, target→this Machine's staging for folder download)
 * using only port operations. Links are copied as links, never followed. Across
 * sources a link keeps its text but changes filesystem, so it is copied only when it
 * resolves inside the copied tree; any other link (absolute, or leaving the tree) is
 * skipped and never becomes a link into the destination's own disk.
 */
export async function copyWorkspaceTree(input: Readonly<{
  from: Readonly<{ source: WorkspaceSource; path: string }>;
  to: Readonly<{ source: WorkspaceSource; path: string }>;
  limits?: WorkspaceTreeCopyLimits;
  signal?: AbortSignal;
}>): Promise<void> {
  const { from, to, limits } = input;
  const excludedTopLevel = limits?.excludedTopLevelDirs?.length
    ? new Set(limits.excludedTopLevelDirs)
    : null;
  let entries = 0;
  let bytes = 0;
  const count = (size: number) => {
    entries += 1;
    bytes += size;
    if (limits?.maxEntryCount !== undefined && entries > limits.maxEntryCount) throw new WorkspaceTreeCopyLimitError('entries');
    if (limits?.maxTotalBytes !== undefined && bytes > limits.maxTotalBytes) throw new WorkspaceTreeCopyLimitError('bytes');
  };

  const copySymlink = async (source: string, destination: string): Promise<void> => {
    const linkTarget = await from.source.readlink(source);
    if (from.source !== to.source && !resolvesInsideCopiedTree(to.path, destination, linkTarget)) return;
    count(0);
    await to.source.symlink(linkTarget, destination);
  };

  const copyFile = async (source: string, destination: string, knownSize: number | undefined, parentDirCreated: boolean): Promise<void> => {
    if (limits?.maxTotalBytes !== undefined) {
      const size = knownSize ?? (await from.source.lstat(source)).size;
      count(size);
    } else {
      count(knownSize ?? 0);
    }
    if (!parentDirCreated) {
      await to.source.mkdir(dirname(destination), { recursive: true });
    }
    await to.source.writeFile(destination, await from.source.readFile(source));
  };

  const copyDirectory = async (source: string, destination: string, depth: number): Promise<void> => {
    count(0);
    await to.source.mkdir(destination, { recursive: true });
    const dirents = await from.source.readdir(source);
    const visible: WorkspaceDirent[] = [];
    for (const entry of dirents) {
      if (depth === 0 && excludedTopLevel?.has(entry.name) && entry.isDirectory()) continue;
      visible.push(entry);
    }
    await mapWithConcurrency(visible, COPY_TREE_CONCURRENCY, async (entry) => {
      input.signal?.throwIfAborted();
      const childSource = join(source, entry.name);
      const childDestination = join(destination, entry.name);
      if (entry.isSymbolicLink()) {
        await copySymlink(childSource, childDestination);
      } else if (entry.isDirectory()) {
        await copyDirectory(childSource, childDestination, depth + 1);
      } else if (entry.isFile()) {
        await copyFile(childSource, childDestination, entry.stats?.size, true);
      } else {
        await copyWithLstat(childSource, childDestination, depth + 1, true);
      }
    }, { signal: input.signal });
  };

  const copyWithLstat = async (source: string, destination: string, depth: number, parentDirCreated: boolean): Promise<void> => {
    input.signal?.throwIfAborted();
    const stats = await from.source.lstat(source);
    if (stats.isSymbolicLink()) {
      await copySymlink(source, destination);
      return;
    }
    if (stats.isDirectory()) {
      await copyDirectory(source, destination, depth);
      return;
    }
    if (!stats.isFile()) return;
    await copyFile(source, destination, stats.size, parentDirCreated);
  };

  await copyWithLstat(from.path, to.path, 0, false);
}

function resolvesInsideCopiedTree(treeRoot: string, linkPath: string, linkTarget: string): boolean {
  const rest = relative(treeRoot, resolve(dirname(linkPath), linkTarget));
  return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

export type WorkspaceTreeInstallOutcome = Readonly<{ status: 'installed' }> | Readonly<{ status: 'restored'; error: unknown }>;

/** Move `from` onto the entry at `to`: set that entry aside, move in, and put it back when the move fails. */
export async function replaceWorkspaceEntry(source: WorkspaceSource, from: string, to: string): Promise<WorkspaceTreeInstallOutcome> {
  const backup = join(dirname(to), `.${basename(to)}.happier-previous-${randomUUID()}`);
  await source.rename(to, backup);
  try {
    await source.rename(from, to);
  } catch (error) {
    await source.rename(backup, to).catch((restoreError: unknown) => {
      const cause = error instanceof Error ? error.message : String(error);
      throw new Error(`${cause}. The previous entry could not be put back and is kept at ${backup}`, { cause: restoreError });
    });
    return { status: 'restored', error };
  }
  await source.rm(backup, { recursive: true, force: true }).catch((error: unknown) => {
    logger.warn('[workspace] The replaced entry could not be removed', { backup, error });
  });
  return { status: 'installed' };
}

/**
 * Install a copy at `to`: stage it beside the destination in the destination
 * source, then swap it in; a failed swap restores the previous destination.
 * Same outcome vocabulary as the local confined copy owner (installed / restored).
 */
export async function installWorkspaceTree(input: Readonly<{
  from: Readonly<{ source: WorkspaceSource; path: string }>;
  to: Readonly<{ source: WorkspaceSource; path: string }>;
  overwrite: boolean;
  signal?: AbortSignal;
  assertCurrentAuthority?: () => Promise<void>;
}>): Promise<WorkspaceTreeInstallOutcome> {
  const destination = input.to.source;
  const staged = join(dirname(input.to.path), `.${basename(input.to.path)}.happier-copy-${randomUUID()}`);
  const exists = async (path: string) => await destination.lstat(path).then(() => true, (error: unknown) =>
    error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT' ? false : Promise.reject(error));
  const removeStaged = () => destination.rm(staged, { recursive: true, force: true }).catch(() => undefined);
  try {
    await copyWorkspaceTree({ from: input.from, to: { source: destination, path: staged }, signal: input.signal });
    await input.assertCurrentAuthority?.();
    if (await exists(input.to.path)) {
      if (!input.overwrite) throw Object.assign(new Error('Destination already exists'), { code: 'EEXIST' });
      const outcome = await replaceWorkspaceEntry(destination, staged, input.to.path);
      if (outcome.status === 'restored') await removeStaged();
      return outcome;
    }
    await destination.rename(staged, input.to.path);
    return { status: 'installed' };
  } catch (error) {
    await removeStaged();
    throw error;
  }
}
