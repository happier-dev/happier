import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { join } from 'node:path';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';

import { canonicalizePath, canonicalizePathSync, isCanonicalAbsolutePathInsideRoot, resolveConfiguredNativeHomePath, resolveConfiguredPath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { COPILOT_NATIVE_HOME } from '../auth/services/copilotAuth.js';
import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';

const DISCOVERY_CONCURRENCY = 16;

export type CopilotDiscoveredSession = Readonly<{
  file: string;
  physicalFile: string;
  remoteSessionId: string;
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
}>;

export function prepareOpenedCopilotTranscriptSource(env: NodeJS.ProcessEnv) {
  const homeDir = resolveConfiguredNativeHomePath(COPILOT_NATIVE_HOME, env);
  return () => ({ kind: 'copilotHome', homeDir: canonicalizePathSync(homeDir) });
}

export async function resolveCopilotSource(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv) {
  if (source.kind !== 'copilotHome') throw new Error('source_invalid');
  const home = await canonicalizePath(typeof source.homeDir === 'string'
    ? resolveConfiguredPath(source.homeDir, { homeDir: resolveHomeDirFromEnvironment(env) })
    : resolveConfiguredNativeHomePath(COPILOT_NATIVE_HOME, env));
  return { home, root: join(home, 'session-state'), source: { kind: 'copilotHome', homeDir: home } };
}

export async function discoverCopilotSessions(root: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const physicalRoot = await realpath(root).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!physicalRoot) return { files: [] as readonly string[], entries: [] as readonly CopilotDiscoveredSession[], topologyDirectories: [root] as readonly string[], available: false };
  const rootInfo = await stat(physicalRoot).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!rootInfo) return { files: [] as readonly string[], entries: [] as readonly CopilotDiscoveredSession[], topologyDirectories: [root] as readonly string[], available: false };
  if (!rootInfo.isDirectory()) return { files: [] as readonly string[], entries: [] as readonly CopilotDiscoveredSession[], topologyDirectories: [root] as readonly string[], available: true };

  signal.throwIfAborted();
  const dirents = await readdir(physicalRoot, { withFileTypes: true });
  signal.throwIfAborted();
  const childDirs = dirents.filter(entry => entry.isDirectory());
  const topologyDirectories = [root, ...childDirs.map(entry => join(root, entry.name))].sort();

  const discovered = await mapWithConcurrency(childDirs, DISCOVERY_CONCURRENCY, async entry => {
    signal.throwIfAborted();
    const physicalFile = join(physicalRoot, entry.name, 'events.jsonl');
    const info = await lstat(physicalFile).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
      throw error;
    });
    if (!info || !info.isFile() || info.isSymbolicLink()) return null;
    if (!isCanonicalAbsolutePathInsideRoot(physicalRoot, physicalFile)) return null;
    return {
      file: join(root, entry.name, 'events.jsonl'),
      physicalFile,
      remoteSessionId: entry.name,
      size: Number(info.size),
      mtimeMs: info.mtimeMs,
      birthtimeMs: info.birthtimeMs,
    } satisfies CopilotDiscoveredSession;
  });

  const entries = discovered.filter((entry): entry is CopilotDiscoveredSession => entry !== null)
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return {
    available: true,
    files: entries.map(entry => entry.file),
    entries,
    topologyDirectories,
  };
}

export async function resolveCopilotSessionFile(root: string, remoteSessionId: string) {
  return (await statCopilotSessionFile(root, remoteSessionId)).file;
}

export async function statCopilotSessionFile(root: string, remoteSessionId: string) {
  if (!remoteSessionId || remoteSessionId === '.' || remoteSessionId === '..' || /[\\/\0]/u.test(remoteSessionId)) {
    throw new Error('source_invalid');
  }
  const physicalRoot = await realpath(root).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') throw new Error('unavailable');
    throw error;
  });
  const file = await realpath(join(physicalRoot, remoteSessionId, 'events.jsonl'));
  if (!isCanonicalAbsolutePathInsideRoot(physicalRoot, file)) throw new Error('source_invalid');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('source_invalid');
  return { file, info };
}
