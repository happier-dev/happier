import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

import {
  DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG,
  normalizeSessionMediaWorkspaceRelativeDir,
  type SessionMediaTransferConfig,
} from '@/transfers/targets/resolveSessionMediaTransferTarget';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

import { normalizeWorkspaceRelativeMediaPath } from './paths';

const MEDIA_FS_CONCURRENCY = 16;

export type GarbageCollectSessionMediaResult = Readonly<{
  deletedFiles: number;
  deletedBytes: number;
}>;

export type SessionMediaBudgetFailure = Readonly<{
  code: string;
  error: string;
}>;

async function calculateDirectorySizeBytes(
  path: string,
  skipDirs?: ReadonlySet<string>,
): Promise<number> {
  if (skipDirs && skipDirs.has(resolve(path))) return 0;
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  if (entries.length === 0) return 0;
  const sizes = await mapWithConcurrency(entries, MEDIA_FS_CONCURRENCY, async (entry) => {
    if (entry.isSymbolicLink()) return 0;
    const entryPath = join(path, entry.name);
    if (entry.isDirectory()) {
      return await calculateDirectorySizeBytes(entryPath, skipDirs);
    }
    if (!entry.isFile()) return 0;
    const entryStat = await stat(entryPath).catch(() => null);
    return entryStat?.size ?? 0;
  });
  let total = 0;
  for (const size of sizes) {
    total += size;
  }
  return total;
}

async function garbageCollectSessionMediaDirectory(input: Readonly<{
  workingDirectory: string;
  directoryPath: string;
  keepPaths: ReadonlySet<string>;
}>): Promise<GarbageCollectSessionMediaResult> {
  const entries = await readdir(input.directoryPath, { withFileTypes: true }).catch(() => []);
  if (entries.length === 0) {
    return { deletedFiles: 0, deletedBytes: 0 };
  }

  const results = await mapWithConcurrency(entries, MEDIA_FS_CONCURRENCY, async (entry): Promise<GarbageCollectSessionMediaResult> => {
    if (entry.isSymbolicLink()) return { deletedFiles: 0, deletedBytes: 0 };
    const entryPath = join(input.directoryPath, entry.name);
    if (entry.isDirectory()) {
      const childResult = await garbageCollectSessionMediaDirectory({
        workingDirectory: input.workingDirectory,
        directoryPath: entryPath,
        keepPaths: input.keepPaths,
      });
      await rmdir(entryPath).catch(() => undefined);
      return childResult;
    }
    if (!entry.isFile()) return { deletedFiles: 0, deletedBytes: 0 };

    const workspaceRelativePath = normalizeWorkspaceRelativeMediaPath(relative(input.workingDirectory, entryPath));
    if (!workspaceRelativePath || input.keepPaths.has(workspaceRelativePath)) {
      return { deletedFiles: 0, deletedBytes: 0 };
    }
    const entryStat = await stat(entryPath).catch(() => null);
    await rm(entryPath, { force: true });
    return {
      deletedFiles: 1,
      deletedBytes: entryStat?.size ?? 0,
    };
  });

  let deletedFiles = 0;
  let deletedBytes = 0;
  for (const result of results) {
    deletedFiles += result.deletedFiles;
    deletedBytes += result.deletedBytes;
  }
  return { deletedFiles, deletedBytes };
}

export async function checkSessionMediaBudgets(input: Readonly<{
  workingDirectory: string;
  config: SessionMediaTransferConfig;
  sessionId: string;
  additionalBytes: number;
  sessionBudgetMaxBytes: number | null;
  workspaceBudgetMaxBytes: number | null;
}>): Promise<SessionMediaBudgetFailure | null> {
  const workspaceRelativeDir = normalizeSessionMediaWorkspaceRelativeDir(input.config.workspaceRelativeDir);
  if (!workspaceRelativeDir || input.config.uploadLocation !== 'workspace') return null;

  const workspaceRoot = join(input.workingDirectory, workspaceRelativeDir);
  const resolvedWorkspaceRoot = resolve(workspaceRoot);
  const resolvedWorkspacePrefix = `${resolvedWorkspaceRoot}${sep}`;
  let reusableSessionBytes = 0;
  let walkedSessionDirs: Set<string> | undefined;

  if (typeof input.sessionBudgetMaxBytes === 'number' && Number.isFinite(input.sessionBudgetMaxBytes)) {
    const sessionBudgetMaxBytes = Math.max(0, Math.trunc(input.sessionBudgetMaxBytes));
    const sessionDirs = ['messages', 'generated', 'artifacts'].map((category) =>
      resolve(workspaceRoot, category, input.sessionId),
    );
    const uniqueSessionDirs = Array.from(new Set(sessionDirs));
    const sessionDirSizes = await Promise.all(
      uniqueSessionDirs.map((dir) => calculateDirectorySizeBytes(dir)),
    );
    const sizeByDir = new Map<string, number>();
    uniqueSessionDirs.forEach((dir, index) => {
      sizeByDir.set(dir, sessionDirSizes[index] ?? 0);
    });
    const currentSessionBytes = sessionDirs.reduce((sum, dir) => sum + (sizeByDir.get(dir) ?? 0), 0);
    if (currentSessionBytes + input.additionalBytes > sessionBudgetMaxBytes) {
      return {
        code: 'session_media_session_budget_exceeded',
        error: 'Session media exceeds the configured per-session budget',
      };
    }
    walkedSessionDirs = new Set<string>();
    for (const [dir, size] of sizeByDir.entries()) {
      if (dir === resolvedWorkspaceRoot || dir.startsWith(resolvedWorkspacePrefix)) {
        walkedSessionDirs.add(dir);
        reusableSessionBytes += size;
      }
    }
  }

  if (typeof input.workspaceBudgetMaxBytes === 'number' && Number.isFinite(input.workspaceBudgetMaxBytes)) {
    const workspaceBudgetMaxBytes = Math.max(0, Math.trunc(input.workspaceBudgetMaxBytes));
    const remainingWorkspaceBytes = await calculateDirectorySizeBytes(workspaceRoot, walkedSessionDirs);
    const currentWorkspaceBytes = reusableSessionBytes + remainingWorkspaceBytes;
    if (currentWorkspaceBytes + input.additionalBytes > workspaceBudgetMaxBytes) {
      return {
        code: 'session_media_workspace_budget_exceeded',
        error: 'Session media exceeds the configured per-workspace budget',
      };
    }
  }

  return null;
}

export async function garbageCollectSessionMedia(params: Readonly<{
  workingDirectory: string;
  config?: SessionMediaTransferConfig;
  referencedWorkspaceRelativePaths: readonly string[];
  protectedWorkspaceRelativePaths?: readonly string[];
}>): Promise<GarbageCollectSessionMediaResult> {
  const config = params.config ?? DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG;
  const workspaceRelativeDir = normalizeSessionMediaWorkspaceRelativeDir(config.workspaceRelativeDir);
  if (!workspaceRelativeDir || config.uploadLocation !== 'workspace') {
    return { deletedFiles: 0, deletedBytes: 0 };
  }

  const keepPaths = new Set<string>();
  for (const path of [
    ...params.referencedWorkspaceRelativePaths,
    ...(params.protectedWorkspaceRelativePaths ?? []),
  ]) {
    const normalized = normalizeWorkspaceRelativeMediaPath(path);
    if (normalized) keepPaths.add(normalized);
  }

  const categoryResults = await Promise.all(
    ['messages', 'generated', 'artifacts'].map((category) =>
      garbageCollectSessionMediaDirectory({
        workingDirectory: params.workingDirectory,
        directoryPath: join(params.workingDirectory, workspaceRelativeDir, category),
        keepPaths,
      }),
    ),
  );
  let deletedFiles = 0;
  let deletedBytes = 0;
  for (const categoryResult of categoryResults) {
    deletedFiles += categoryResult.deletedFiles;
    deletedBytes += categoryResult.deletedBytes;
  }

  return { deletedFiles, deletedBytes };
}
