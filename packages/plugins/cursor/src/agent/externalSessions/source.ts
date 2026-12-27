import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { readdir, readFile, lstat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';
import { canonicalizePath, canonicalizePathSync, resolveConfiguredPath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { isRecord } from '@happier-dev/plugin-sdk';

export type CursorNativeFile = Readonly<{ id: string; path: string; metadataPath?: string }>;
export type CursorNativeSource = Readonly<{ homeDir: string; source: AgentExternalSessionSource }>;

/** The reader finds the exact chat by ID in this home, in either native store. */
export function prepareOpenedCursorTranscriptSource(env: NodeJS.ProcessEnv) {
  const homeDir = canonicalizePathSync(join(resolveHomeDirFromEnvironment(env), '.cursor'));
  return () => ({ kind: 'cursorHome', homeDir });
}

export async function resolveCursorNativeSource(source: AgentExternalSessionSource): Promise<CursorNativeSource | null> {
  if (source.kind !== 'cursorHome') return null;
  if (source.homeDir != null && (typeof source.homeDir !== 'string' || !source.homeDir.trim())) return null;
  const homeDir = await canonicalizePath(resolveConfiguredPath(typeof source.homeDir === 'string'
    ? source.homeDir : join(resolveHomeDirFromEnvironment(process.env), '.cursor')));
  return { homeDir, source: { kind: 'cursorHome', homeDir } };
}

/** No symlink traversal: discovery stays in the admitted native home. */
async function entries(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    throw error;
  }
}

export const CURSOR_IO_CONCURRENCY = 16;

/** Metadata is joined once per invocation, never cached across source reads. */
export async function discoverCursorNativeFiles(root: CursorNativeSource, signal: AbortSignal, allowMissing = false) {
  // Absence is authoritative only inside an available native store. A missing
  // mount/home must remain a failed read, not retire retained Memory rows.
  try {
    if (!(await lstat(root.homeDir)).isDirectory()) throw new Error('Cursor native store is not a directory.');
  } catch (error) {
    if (allowMissing && isRecord(error) && error.code === 'ENOENT') return { files: [], directories: [], metadataFiles: [] };
    throw error;
  }
  const directories = new Set([root.homeDir, join(root.homeDir, 'projects'), join(root.homeDir, 'chats')]);
  const [chatWorkspaces, projectEntries] = await Promise.all([
    entries(join(root.homeDir, 'chats')),
    entries(join(root.homeDir, 'projects')),
  ]);
  signal.throwIfAborted();

  const metadata = new Map<string, string>();
  const workspaceDirs = chatWorkspaces.filter((workspace) => workspace.isDirectory());
  const chatPairs = (await mapWithConcurrency(workspaceDirs, CURSOR_IO_CONCURRENCY, async (workspace) => {
    signal.throwIfAborted();
    const workspacePath = join(root.homeDir, 'chats', workspace.name);
    directories.add(workspacePath);
    const chats = (await entries(workspacePath)).filter((chat) => chat.isDirectory());
    return chats.map((chat) => ({ name: chat.name, chatPath: join(workspacePath, chat.name) }));
  })).flat();

  await mapWithConcurrency(chatPairs, CURSOR_IO_CONCURRENCY, async ({ name, chatPath }) => {
    signal.throwIfAborted();
    directories.add(chatPath);
    const meta = join(chatPath, 'meta.json');
    try {
      if ((await lstat(meta)).isFile()) metadata.set(name, meta);
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }
  });

  const projectDirs = projectEntries.filter((project) => project.isDirectory());
  const nestedDirs: Array<Readonly<{ id: string; dirPath: string }>> = [];
  const files: CursorNativeFile[] = [];

  await mapWithConcurrency(projectDirs, CURSOR_IO_CONCURRENCY, async (project) => {
    signal.throwIfAborted();
    const projectPath = join(root.homeDir, 'projects', project.name);
    directories.add(projectPath);
    const transcripts = join(projectPath, 'agent-transcripts');
    directories.add(transcripts);
    for (const entry of await entries(transcripts)) {
      signal.throwIfAborted();
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const id = basename(entry.name, '.jsonl');
        files.push({ id, path: join(transcripts, entry.name), metadataPath: metadata.get(id) });
      } else if (entry.isDirectory()) {
        const dirPath = join(transcripts, entry.name);
        directories.add(dirPath);
        nestedDirs.push({ id: entry.name, dirPath });
      }
    }
  });

  await mapWithConcurrency(nestedDirs, CURSOR_IO_CONCURRENCY, async ({ id, dirPath }) => {
    signal.throwIfAborted();
    for (const child of await entries(dirPath)) {
      if (child.isFile() && child.name === `${id}.jsonl`) {
        files.push({ id, path: join(dirPath, child.name), metadataPath: metadata.get(id) });
      }
    }
  });

  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, metadataFiles: [...metadata.values()], directories: [...directories] };
}

export async function resolveCursorNativeFileHint(root: CursorNativeSource, id: string, path: string, metadataPath?: string): Promise<CursorNativeFile | null> {
  const relativeParts = relative(root.homeDir, path).split(sep);
  const [family, project, branch, child, nested] = relativeParts;
  const name = `${id}.jsonl`;
  if (family !== 'projects' || !project || branch !== 'agent-transcripts'
    || !((relativeParts.length === 4 && child === name) || (relativeParts.length === 5 && child === id && nested === name))
    || !await isCursorPhysicalFile(path)) return null;

  if (metadataPath) {
    const parts = relative(root.homeDir, metadataPath).split(sep);
    if (parts.length === 4 && parts[0] === 'chats' && parts[2] === id && parts[3] === 'meta.json'
      && await isCursorPhysicalFile(metadataPath)) return { id, path, metadataPath };
  }
  return { id, path };
}

export async function isCursorPhysicalFile(path: string) {
  try {
    return (await lstat(path)).isFile() && await canonicalizePath(path) === path;
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function readCursorMetadata(file: CursorNativeFile): Promise<Readonly<{
  supported: boolean; title?: string; cwd?: string; createdAtMs?: number; updatedAtMs?: number;
}>> {
  if (!file.metadataPath) return { supported: true };
  let data: unknown;
  try { data = JSON.parse(await readFile(file.metadataPath, 'utf8')); }
  catch (error) { if (error instanceof SyntaxError) return { supported: false }; throw error; }
  if (!isRecord(data) || data.schemaVersion !== 1) return { supported: false };
  for (const key in data) {
    if (key !== 'schemaVersion' && key !== 'createdAtMs' && key !== 'updatedAtMs'
      && key !== 'cwd' && key !== 'hasConversation' && key !== 'title') return { supported: false };
  }
  return { supported: true,
    ...(typeof data.title === 'string' ? { title: data.title } : {}),
    ...(typeof data.cwd === 'string' ? { cwd: data.cwd } : {}),
    ...(typeof data.createdAtMs === 'number' && Number.isFinite(data.createdAtMs) ? { createdAtMs: data.createdAtMs } : {}),
    ...(typeof data.updatedAtMs === 'number' && Number.isFinite(data.updatedAtMs) ? { updatedAtMs: data.updatedAtMs } : {}),
  };
}
