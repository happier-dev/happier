import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { canonicalizePathSync, isCanonicalAbsolutePathInsideRoot, resolveConfiguredPath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';

export const QWEN_IO_CONCURRENCY = 16;

export class QwenSourceError extends Error {
  constructor(readonly code: 'source_invalid' | 'agent_unavailable' | 'candidate_not_found' | 'unsupported' | 'invalid_request' | 'agent_error', message: string) { super(message); }
}
export type QwenSource = Readonly<{ runtimeDir: string; source: AgentExternalSessionSource }>;
export type QwenFile = Readonly<{ path: string; relativePath: string; sessionId: string; archived: boolean; updatedAtMs: number; sizeBytes: number }>;
export function resolveQwenSource(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv): QwenSource {
  if (source.kind !== 'qwenRuntimeDir') throw new QwenSourceError('source_invalid', 'Qwen source kind is unsupported.');
  const root = typeof source.runtimeDir === 'string' && source.runtimeDir.trim() ? source.runtimeDir
    : env.QWEN_RUNTIME_DIR?.trim() || env.QWEN_HOME?.trim() || join(resolveHomeDirFromEnvironment(env), '.qwen');
  const runtimeDir = canonicalizePathSync(resolveConfiguredPath(root, { homeDir: resolveHomeDirFromEnvironment(env) }));
  return { runtimeDir, source: { kind: 'qwenRuntimeDir', runtimeDir } };
}
export function validSessionId(id: string): boolean {
  return id.length > 0 && id !== '.' && id !== '..' && !/[\\/\u0000]/.test(id);
}
async function checkDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return false;
  if (info.isSymbolicLink() || !info.isDirectory()) throw new QwenSourceError('source_invalid', 'Qwen history directory is not a native directory.');
  return true;
}
export async function validateQwenHistoryRoot(source: QwenSource): Promise<void> {
  // Source-wide observation must share candidate admission's no-symlink rule.
  // The SDK discovery helper treats its supplied root as already admitted.
  await checkDirectory(join(source.runtimeDir, 'projects'));
}

export async function resolveQwenUsageDirectory(source: QwenSource): Promise<string> {
  const directory = join(source.runtimeDir, 'usage');
  await checkDirectory(directory);
  return directory;
}

export async function resolveQwenFileDirect(source: QwenSource, sessionId: string, relativePath: string, signal: AbortSignal, allowMissing = false): Promise<QwenFile | null> {
  signal.throwIfAborted();
  if (!validSessionId(sessionId)) throw new QwenSourceError('invalid_request', 'Qwen session ID is invalid.');
  const projectsPath = join(source.runtimeDir, 'projects');
  if (!await checkDirectory(projectsPath)) {
    if (allowMissing) return null;
    throw new QwenSourceError('agent_unavailable', 'Qwen history is unavailable.');
  }
  const segments = relativePath.split(/[\\/]/);
  const expectedName = `${sessionId}.jsonl`;
  let archived = false;
  if (segments.length === 4 && segments[0] === 'projects' && segments[2] === 'chats' && segments[3] === expectedName) {
    archived = false;
  } else if (segments.length === 5 && segments[0] === 'projects' && segments[2] === 'chats' && segments[3] === 'archive' && segments[4] === expectedName) {
    archived = true;
  } else {
    return null;
  }
  const projectName = segments[1]!;
  if (!projectName || projectName === '.' || projectName === '..') return null;
  const projectDir = join(projectsPath, projectName);
  if (!await checkDirectory(projectDir)) return null;
  const chatsDir = join(projectDir, 'chats');
  if (!await checkDirectory(chatsDir)) return null;
  const leafDir = archived ? join(chatsDir, 'archive') : chatsDir;
  if (archived && !await checkDirectory(leafDir)) return null;
  const target = join(leafDir, expectedName);
  const info = await lstat(target).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  });
  if (!info) return null;
  if (info.isSymbolicLink() || !info.isFile()) throw new QwenSourceError('source_invalid', 'Qwen transcript is a symlink.');
  const physical = await realpath(target);
  if (!isCanonicalAbsolutePathInsideRoot(source.runtimeDir, physical)) throw new QwenSourceError('source_invalid', 'Qwen transcript leaves its source root.');
  return { path: physical, relativePath: relative(source.runtimeDir, physical), sessionId, archived, updatedAtMs: Math.trunc(info.mtimeMs), sizeBytes: info.size };
}

/** v0.25.3 Storage.getProjectDir + SessionService.getArchiveChatsDir.
 * Do not recursively admit arbitrary JSONL stores or follow vendor symlinks. */
export async function listQwenFiles(source: QwenSource, signal: AbortSignal, allowMissing = false, selected?: ReadonlySet<string>): Promise<readonly QwenFile[]> {
  signal.throwIfAborted();
  const projectsPath = join(source.runtimeDir, 'projects');
  if (!await checkDirectory(projectsPath)) {
    if (allowMissing) return [];
    throw new QwenSourceError('agent_unavailable', 'Qwen history is unavailable.');
  }
  const projectEntries = await readdir(projectsPath, { withFileTypes: true });
  signal.throwIfAborted();
  const projectDirs: string[] = [];
  for (const project of projectEntries) {
    if (project.isSymbolicLink()) throw new QwenSourceError('source_invalid', 'Qwen history project is a symlink.');
    if (project.isDirectory()) projectDirs.push(project.name);
  }
  const perProject = await mapWithConcurrency(projectDirs, QWEN_IO_CONCURRENCY, async projectName => {
    signal.throwIfAborted();
    const chats = join(projectsPath, projectName, 'chats');
    const branchOutcomes = await Promise.allSettled(([false, true] as const).map(async (archived) => {
      const dir = archived ? join(chats, 'archive') : chats;
      if (!await checkDirectory(dir)) return [] as QwenFile[];
      const canonicalDir = await realpath(dir);
      if (!isCanonicalAbsolutePathInsideRoot(source.runtimeDir, canonicalDir)) throw new QwenSourceError('source_invalid', 'Qwen transcript leaves its source root.');
      const entries = await readdir(canonicalDir, { withFileTypes: true });
      signal.throwIfAborted();
      const jsonlNames: string[] = [];
      for (const entry of entries) {
        if (!entry.name.endsWith('.jsonl') || (selected && !selected.has(entry.name.slice(0, -6)))) continue;
        if (entry.isSymbolicLink()) throw new QwenSourceError('source_invalid', 'Qwen transcript is a symlink.');
        if (!entry.isFile()) continue;
        jsonlNames.push(entry.name);
      }
      const dirRel = relative(source.runtimeDir, canonicalDir);
      return await mapWithConcurrency(jsonlNames, QWEN_IO_CONCURRENCY, async name => {
        signal.throwIfAborted();
        const filePath = join(canonicalDir, name);
        const info = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
          if (allowMissing && error.code === 'ENOENT') return null;
          throw error;
        });
        if (!info) return null;
        if (info.isSymbolicLink() || !info.isFile()) throw new QwenSourceError('source_invalid', 'Qwen transcript is a symlink.');
        const relPath = dirRel ? `${dirRel}${sep}${name}` : name;
        return { path: filePath, relativePath: relPath, sessionId: name.slice(0, -6), archived, updatedAtMs: Math.trunc(info.mtimeMs), sizeBytes: info.size } satisfies QwenFile;
      });
    }));
    const found: QwenFile[] = [];
    for (const outcome of branchOutcomes) {
      if (outcome.status === 'rejected') throw outcome.reason;
      for (const file of outcome.value) if (file) found.push(file);
    }
    return found;
  });
  const files = perProject.flat();
  return files.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.relativePath.localeCompare(b.relativePath));
}
