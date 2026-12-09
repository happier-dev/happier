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

/**
 * Batch-scoped tracker that measures session/workspace media directories once
 * per batch and accounts for bytes written by preceding items in the same batch.
 */
export type SessionMediaBudgetTracker = Readonly<{
  check: (input: Readonly<{
    workingDirectory: string;
    config: SessionMediaTransferConfig;
    sessionId: string;
    additionalBytes: number;
    sessionBudgetMaxBytes: number | null;
    workspaceBudgetMaxBytes: number | null;
  }>) => Promise<SessionMediaBudgetFailure | null>;
  recordCreatedBytes: (input: Readonly<{
    workingDirectory: string;
    config: SessionMediaTransferConfig;
    sessionId: string;
    bytes: number;
  }>) => void;
  hasEnsuredIgnoreRule: (workingDirectory: string, config: SessionMediaTransferConfig) => boolean;
  markIgnoreRuleEnsured: (workingDirectory: string, config: SessionMediaTransferConfig) => void;
}>;

export function createSessionMediaBudgetTracker(): SessionMediaBudgetTracker {
  const sessionBytesByKey = new Map<string, number>();
  const workspaceBytesByKey = new Map<string, number>();
  const ensuredIgnoreKeys = new Set<string>();

  const rootKey = (workingDirectory: string, workspaceRelativeDir: string) =>
    resolve(join(workingDirectory, workspaceRelativeDir));
  const sessionKey = (root: string, sessionId: string) => `${root}\u0000${sessionId}`;
  const ignoreKey = (workingDirectory: string, config: SessionMediaTransferConfig) =>
    `${resolve(workingDirectory)}\u0000${config.uploadLocation}\u0000${config.workspaceRelativeDir}\u0000${config.vcsIgnoreStrategy}\u0000${config.vcsIgnoreWritesEnabled}`;

  return {
    check: async (input) => {
      const workspaceRelativeDir = normalizeSessionMediaWorkspaceRelativeDir(input.config.workspaceRelativeDir);
      if (!workspaceRelativeDir || input.config.uploadLocation !== 'workspace') return null;

      const workspaceRoot = join(input.workingDirectory, workspaceRelativeDir);
      const resolvedWorkspaceRoot = resolve(workspaceRoot);
      const resolvedWorkspacePrefix = `${resolvedWorkspaceRoot}${sep}`;
      const sKey = sessionKey(resolvedWorkspaceRoot, input.sessionId);

      let reusableSessionBytes = 0;
      let walkedSessionDirs: Set<string> | undefined;

      if (typeof input.sessionBudgetMaxBytes === 'number' && Number.isFinite(input.sessionBudgetMaxBytes)) {
        const sessionBudgetMaxBytes = Math.max(0, Math.trunc(input.sessionBudgetMaxBytes));
        let currentSessionBytes = sessionBytesByKey.get(sKey);
        if (currentSessionBytes === undefined) {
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
          currentSessionBytes = sessionDirs.reduce((sum, dir) => sum + (sizeByDir.get(dir) ?? 0), 0);
          sessionBytesByKey.set(sKey, currentSessionBytes);
          walkedSessionDirs = new Set<string>();
          for (const [dir, size] of sizeByDir.entries()) {
            if (dir === resolvedWorkspaceRoot || dir.startsWith(resolvedWorkspacePrefix)) {
              walkedSessionDirs.add(dir);
              reusableSessionBytes += size;
            }
          }
        }
        if (currentSessionBytes + input.additionalBytes > sessionBudgetMaxBytes) {
          return {
            code: 'session_media_session_budget_exceeded',
            error: 'Session media exceeds the configured per-session budget',
          };
        }
      }

      if (typeof input.workspaceBudgetMaxBytes === 'number' && Number.isFinite(input.workspaceBudgetMaxBytes)) {
        const workspaceBudgetMaxBytes = Math.max(0, Math.trunc(input.workspaceBudgetMaxBytes));
        let currentWorkspaceBytes = workspaceBytesByKey.get(resolvedWorkspaceRoot);
        if (currentWorkspaceBytes === undefined) {
          const remainingWorkspaceBytes = await calculateDirectorySizeBytes(workspaceRoot, walkedSessionDirs);
          currentWorkspaceBytes = reusableSessionBytes + remainingWorkspaceBytes;
          workspaceBytesByKey.set(resolvedWorkspaceRoot, currentWorkspaceBytes);
        }
        if (currentWorkspaceBytes + input.additionalBytes > workspaceBudgetMaxBytes) {
          return {
            code: 'session_media_workspace_budget_exceeded',
            error: 'Session media exceeds the configured per-workspace budget',
          };
        }
      }

      return null;
    },
    recordCreatedBytes: (input) => {
      const workspaceRelativeDir = normalizeSessionMediaWorkspaceRelativeDir(input.config.workspaceRelativeDir);
      if (!workspaceRelativeDir || input.config.uploadLocation !== 'workspace') return;
      const root = rootKey(input.workingDirectory, workspaceRelativeDir);
      const sKey = sessionKey(root, input.sessionId);
      const prevSession = sessionBytesByKey.get(sKey);
      if (prevSession !== undefined) sessionBytesByKey.set(sKey, prevSession + input.bytes);
      const prevWorkspace = workspaceBytesByKey.get(root);
      if (prevWorkspace !== undefined) workspaceBytesByKey.set(root, prevWorkspace + input.bytes);
    },
    hasEnsuredIgnoreRule: (workingDirectory, config) => ensuredIgnoreKeys.has(ignoreKey(workingDirectory, config)),
    markIgnoreRuleEnsured: (workingDirectory, config) => {
      ensuredIgnoreKeys.add(ignoreKey(workingDirectory, config));
    },
  };
}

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
