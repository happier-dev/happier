import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { AgentExternalSessionCandidate, AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';
import { resolveKimiConfiguredHome } from '../connectedAccount.js';
import { resolveKimiSessionDirectory } from '../sessionDirectory.js';

export const KIMI_IO_CONCURRENCY = 16;

export class KimiStoreError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`Kimi Code history: ${code}.`); }
}
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(raw: string): Record<string, unknown> | null {
  try { const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString()); return record(value) ? value : null; }
  catch { return null; }
}
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel);
}
export async function admittedPath(root: string, path: string): Promise<string> {
  const physical = await realpath(path);
  if (!inside(root, physical)) throw new KimiStoreError('source_invalid');
  return physical;
}
export type KimiStore = Readonly<{ root: string; source: AgentExternalSessionSource }>;
export async function resolveKimiStore(source: AgentExternalSessionSource, recordedNativeSource?: true): Promise<KimiStore> {
  if (source.kind !== 'kimiCodeHome') throw new KimiStoreError('source_invalid');
  if (recordedNativeSource && (typeof source.homeDir !== 'string' || !isAbsolute(source.homeDir)
    || typeof source.sessionDirectory !== 'string' || !isAbsolute(source.sessionDirectory))) {
    throw new KimiStoreError('source_invalid');
  }
  const configured = recordedNativeSource && typeof source.homeDir === 'string'
    ? source.homeDir : resolveKimiConfiguredHome(process.env);
  const root = await realpath(configured).catch((error: unknown) => {
    if (record(error) && error.code === 'ENOENT') return configured;
    throw new KimiStoreError('unavailable');
  });
  // The resolved carrier is not permission to select another native home.
  if (source.homeDir !== undefined && source.homeDir !== configured && source.homeDir !== root) throw new KimiStoreError('source_invalid');
  if (recordedNativeSource && root !== configured) throw new KimiStoreError('source_invalid');
  return { root, source: { kind: 'kimiCodeHome', homeDir: root,
    ...(recordedNativeSource ? { sessionDirectory: source.sessionDirectory } : {}) } };
}
export type KimiSession = Readonly<{
  id: string; directory: string; statePath: string; wirePath: string;
  title?: string; cwd?: string; createdAtMs?: number; updatedAtMs: number; archived?: boolean;
  logFacts?: AgentExternalSessionCandidate['logFacts'];
}>;
async function directories(path: string, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted();
  try { return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name)).sort(); }
  catch (error) { if (record(error) && error.code === 'ENOENT') return []; throw new KimiStoreError('unavailable'); }
}

type IndexEntry = Readonly<{ directory: string; cwd: string }>;

export async function readSessionIndex(store: KimiStore, signal: AbortSignal): Promise<Readonly<{
  index: Map<string, IndexEntry>; file?: string; partial: boolean;
}>> {
  const index = new Map<string, IndexEntry>();
  let partial = false;
  let file: string | undefined;
  const indexPath = join(store.root, 'session_index.jsonl');
  try {
    const path = await admittedPath(store.root, indexPath);
    file = path;
    const lines = (await readFile(path, { encoding: 'utf8', signal })).split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const entry: unknown = JSON.parse(line);
        if (!record(entry) || typeof entry.sessionId !== 'string' || typeof entry.sessionDir !== 'string'
          || typeof entry.workDir !== 'string' || !isAbsolute(entry.sessionDir) || !isAbsolute(entry.workDir)) { partial = true; continue; }
        index.set(entry.sessionId, { directory: resolveKimiSessionDirectory(store.root, entry.sessionDir, entry.sessionId), cwd: entry.workDir });
      } catch { partial = true; }
    }
  } catch (error) { if (!record(error) || error.code !== 'ENOENT') throw error; }
  return { index, ...(file ? { file } : {}), partial };
}

export async function inspectSessionDirectory(
  store: KimiStore,
  directory: string,
  index: ReadonlyMap<string, IndexEntry>,
  signal: AbortSignal,
): Promise<Readonly<{ session: KimiSession | null; files: string[]; partial: boolean }>> {
  signal.throwIfAborted();
  const id = basename(directory);
  const files: string[] = [];
  try {
    const sessionDir = await admittedPath(store.root, directory);
    const statePath = await admittedPath(sessionDir, join(sessionDir, 'state.json'));
    files.push(statePath);
    const state: unknown = JSON.parse(await readFile(statePath, { encoding: 'utf8', signal }));
    if (!record(state) || !record(state.agents)) return { session: null, files, partial: true };
    const mains = Object.entries(state.agents).filter(([, agent]) => record(agent) && agent.type === 'main');
    if (mains.length !== 1) return { session: null, files, partial: true };
    const agentId = mains[0]![0];
    if (!agentId || /[\\/]/.test(agentId) || agentId === '.' || agentId === '..') return { session: null, files, partial: true };
    const wirePath = await admittedPath(sessionDir, kimiWirePath(sessionDir, agentId));
    files.push(wirePath);
    const info = await stat(wirePath);
    if (!info.isFile()) return { session: null, files, partial: true };
    const indexed = index.get(id);
    const createdAtMs = parseTimestampMs(state.createdAt);
    return {
      session: {
        id, directory: sessionDir, statePath, wirePath,
        ...(typeof state.title === 'string' ? { title: state.title } : {}),
        ...(indexed?.directory === directory ? { cwd: indexed.cwd } : {}),
        ...(createdAtMs !== null ? { createdAtMs } : {}),
        updatedAtMs: Math.trunc(Math.max(parseTimestampMs(state.updatedAt) ?? 0, info.mtimeMs)),
        ...(typeof state.archived === 'boolean' ? { archived: state.archived } : {}),
      },
      files,
      partial: false,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof KimiStoreError && error.code === 'source_invalid') throw error;
    return { session: null, files, partial: true };
  }
}

function kimiWirePath(directory: string, agentId = 'main'): string {
  return join(directory, 'agents', agentId, 'wire.jsonl');
}

async function listKimiSessionDirectories(store: KimiStore, signal: AbortSignal): Promise<string[]> {
  const workDirs = await directories(join(store.root, 'sessions'), signal);
  const perWorkDir = await mapWithConcurrency(workDirs, KIMI_IO_CONCURRENCY, workDir => directories(workDir, signal), { signal });
  return perWorkDir.flat();
}

async function statKimiMainWire(store: KimiStore, directory: string) {
  const wirePath = kimiWirePath(directory);
  try {
    if (await admittedPath(store.root, wirePath) !== wirePath) throw new KimiStoreError('source_invalid');
    const info = await stat(wirePath);
    return info.isFile() ? { wirePath, info } : null;
  } catch (error) {
    if (record(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

export function kimiHistoryDirectory(store: KimiStore, id: string, wirePath: string): string {
  const directory = dirname(dirname(dirname(wirePath)));
  if (!id || id === '.' || id === '..' || /[\\/]/u.test(id) || !isAbsolute(wirePath)
    || kimiWirePath(directory) !== wirePath || resolveKimiSessionDirectory(store.root, directory, id) !== directory) {
    throw new KimiStoreError('source_invalid');
  }
  return directory;
}

export async function listKimiLogSessions(store: KimiStore, signal: AbortSignal): Promise<Readonly<{ sessions: KimiSession[]; partial: false }>> {
  const sessionDirs = await listKimiSessionDirectories(store, signal);
  const sessions = await mapWithConcurrency(sessionDirs, KIMI_IO_CONCURRENCY, async directory => {
    const log = await statKimiMainWire(store, directory);
    if (!log) return null;
    return {
      id: basename(directory), directory, statePath: join(directory, 'state.json'), wirePath: log.wirePath,
      updatedAtMs: Math.max(0, Math.trunc(log.info.mtimeMs)),
      logFacts: { primaryPath: log.wirePath, sizeBytes: log.info.size },
    } satisfies KimiSession;
  }, { signal });
  return { sessions: sessions.filter(session => session !== null).sort((a, b) => a.id.localeCompare(b.id)), partial: false };
}

export async function describeKimiLog(store: KimiStore, id: string, wirePath: string) {
  return statKimiMainWire(store, kimiHistoryDirectory(store, id, wirePath));
}

/** State/index joins are invocation-local. Neither embedded homedir nor index paths grant reads. */
export async function listKimiSessions(store: KimiStore, signal: AbortSignal): Promise<Readonly<{
  sessions: KimiSession[]; files: string[]; partial: boolean;
}>> {
  const files = new Set<string>();
  const { index, file: indexFile, partial: indexPartial } = await readSessionIndex(store, signal);
  if (indexFile) files.add(indexFile);
  let partial = indexPartial;
  const sessionDirs = await listKimiSessionDirectories(store, signal);
  const inspected = await mapWithConcurrency(sessionDirs, KIMI_IO_CONCURRENCY, directory =>
    inspectSessionDirectory(store, directory, index, signal), { signal: signal });
  const sessions: KimiSession[] = [];
  for (const item of inspected) {
    for (const file of item.files) files.add(file);
    if (item.partial) partial = true;
    if (item.session) sessions.push(item.session);
  }
  return { sessions: sessions.sort((a, b) => a.id.localeCompare(b.id)), files: [...files], partial };
}

export async function findKimiSession(store: KimiStore, id: string, signal: AbortSignal): Promise<KimiSession> {
  signal.throwIfAborted();
  if (!id || /[\\/]/.test(id) || id === '.' || id === '..') throw new KimiStoreError('candidate_not_found');
  const recorded = store.source.sessionDirectory;
  if (typeof recorded === 'string') {
    if (!inside(store.root, recorded) || resolveKimiSessionDirectory(store.root, recorded, id) !== recorded) {
      throw new KimiStoreError('source_invalid');
    }
    const expectedWire = kimiWirePath(recorded);
    try {
      if (await admittedPath(store.root, recorded) !== recorded || await admittedPath(recorded, expectedWire) !== expectedWire) {
        throw new KimiStoreError('source_invalid');
      }
    } catch (error) {
      if (record(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new KimiStoreError('candidate_not_found');
      throw error;
    }
    const { session } = await inspectSessionDirectory(store, recorded, new Map(), signal);
    if (session?.wirePath !== expectedWire) throw new KimiStoreError('source_invalid');
    return session;
  }
  const { index, partial: indexPartial } = await readSessionIndex(store, signal);
  let partial = indexPartial;
  const indexed = index.get(id);
  if (indexed && inside(store.root, indexed.directory)) {
    const exists = await stat(indexed.directory).catch((error: unknown) => {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    if (exists?.isDirectory()) {
      const inspected = await inspectSessionDirectory(store, indexed.directory, index, signal);
      if (inspected.session) return inspected.session;
      partial ||= inspected.partial;
    }
  }
  const workDirs = await directories(join(store.root, 'sessions'), signal);
  const probed = await mapWithConcurrency(workDirs, KIMI_IO_CONCURRENCY, async (workDir) => {
    const candidateDir = join(workDir, id);
    if (indexed && candidateDir === indexed.directory) return null;
    const info = await stat(candidateDir).catch((error: unknown) => {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info?.isDirectory()) return null;
    return inspectSessionDirectory(store, candidateDir, index, signal);
  }, { signal: signal });
  for (const item of probed) {
    if (!item) continue;
    if (item.session) return item.session;
    if (item.partial) partial = true;
  }
  throw new KimiStoreError(partial ? 'unavailable' : 'candidate_not_found');
}
