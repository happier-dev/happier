import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readdir, realpath, stat } from 'node:fs/promises';
import { canonicalizePath, resolveConfiguredNativeHomePath, resolveConfiguredPath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';

const DISCOVERY_CONCURRENCY = 16;

async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  }));
  return results;
}

export class CodeBuddySourceError extends Error {
  constructor(readonly code: 'source_invalid' | 'source_unavailable' | 'source_discontinuity' | 'invalid_request', message: string) { super(message); }
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function isWithin(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
export async function resolveCodeBuddySource(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv) {
  if (source.kind !== 'codebuddyHome' || (source.homeDir != null && (typeof source.homeDir !== 'string' || !source.homeDir))
    || (source.sessionFile != null && (typeof source.sessionFile !== 'string' || !source.sessionFile))) throw new CodeBuddySourceError('source_invalid', 'Invalid CodeBuddy source.');
  const configuredHome = typeof source.homeDir === 'string'
    ? resolveConfiguredPath(source.homeDir, { homeDir: resolveHomeDirFromEnvironment(env) })
    : resolveConfiguredNativeHomePath({ environmentKey: 'CODEBUDDY_CONFIG_DIR', defaultRelativePath: '.codebuddy' }, env);
  const homeDir = await canonicalizePath(configuredHome);
  const root = await canonicalizePath(join(homeDir, 'projects'));
  const info = await stat(root).catch((error: unknown) => { if (isRecord(error) && error.code === 'ENOENT') return null; throw error; });
  if (!info?.isDirectory()) throw new CodeBuddySourceError('source_unavailable', 'CodeBuddy native history is unavailable.');
  return { homeDir, root, source: { kind: 'codebuddyHome', homeDir, ...(source.sessionFile ? { sessionFile: source.sessionFile } : {}) } satisfies AgentExternalSessionSource };
}
export async function discoverCodeBuddyFiles(root: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const rootInfo = await stat(root).catch((error: unknown) => {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!rootInfo) return { files: [] as readonly string[], topologyDirectories: [root] as readonly string[], available: false };
  if (!rootInfo.isDirectory()) return { files: [] as readonly string[], topologyDirectories: [root] as readonly string[], available: true };
  // Native main sessions are projects/<compressed-cwd>/<id>.jsonl. Subagent,
  // tool-result and stdio trees are separate native stores, not main sessions.
  const projectEntries = await readdir(root, { withFileTypes: true });
  signal.throwIfAborted();
  const projectDirs = projectEntries.filter(entry => entry.isDirectory());
  const topologyDirectories = [root, ...projectDirs.map(entry => join(root, entry.name))].sort();
  const nested = await mapWithConcurrency(projectDirs, DISCOVERY_CONCURRENCY, async project => {
    signal.throwIfAborted();
    const projectPath = join(root, project.name);
    const entries = await readdir(projectPath, { withFileTypes: true }).catch((error: unknown) => {
      if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
      throw error;
    });
    signal.throwIfAborted();
    const matched: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) matched.push(join(projectPath, entry.name));
    }
    return matched;
  });
  const files = nested.flat().sort();
  return { files, topologyDirectories, available: true };
}
export async function resolveCodeBuddyFile(root: string, source: AgentExternalSessionSource, id: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!id || /[/\\\0]/.test(id) || id === '.' || id === '..') throw new CodeBuddySourceError('source_invalid', 'Invalid CodeBuddy native session identity.');
  if (typeof source.sessionFile === 'string') {
    const lexical = resolve(source.sessionFile);
    if (!isWithin(root, lexical) || relative(root, lexical).split(sep).length !== 2 || basename(lexical, '.jsonl') !== id || !lexical.endsWith('.jsonl')) throw new CodeBuddySourceError('source_invalid', 'CodeBuddy session is outside its source.');
    const physical = await realpath(lexical).catch((error: unknown) => {
      if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new CodeBuddySourceError('source_unavailable', 'CodeBuddy transcript is unavailable.');
      throw error;
    });
    if (physical !== lexical || !isWithin(root, physical)) throw new CodeBuddySourceError('source_invalid', 'CodeBuddy session is outside its source.');
    return physical;
  }
  const files = (await discoverCodeBuddyFiles(root, signal)).files.filter(file => basename(file, '.jsonl') === id);
  if (files.length !== 1) throw new CodeBuddySourceError('source_invalid', 'CodeBuddy session is absent or ambiguous.');
  const physical = await realpath(files[0]!);
  if (!isWithin(root, physical) || physical !== files[0]) throw new CodeBuddySourceError('source_invalid', 'CodeBuddy session is outside its source.');
  return physical;
}
