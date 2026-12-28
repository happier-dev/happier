import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { canonicalizePathSync, isCanonicalAbsolutePathInsideRoot, resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';
import { compareVersions, type AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';
import { readJsonlFileForwardLines } from '@happier-dev/plugin-sdk/sessions/file-stores';

import { isFxRecord, readFxCheckedJournalRecord, readFxJournalFrame, readFxJournalHeader } from './journal.js';
import { FX_CURRENT_SESSION_NAMESPACE, FX_CURRENT_TRANSCRIPT, FX_JOURNAL_BLOBS, FX_JOURNAL_INDEX, FX_LEGACY_METADATA,
  FX_LEGACY_TRANSCRIPT, FX_PROFILE_DIRECTORY, FX_SESSIONS_DIRECTORY, isFxJournalSessionId, isFxSessionId } from './layout.js';

export { isFxRecord };

export const FX_IO_CONCURRENCY = 16;

export class FxSourceError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`FX native history: ${code}`); }
}

function fxJournalPath(root: string, id: string): string {
  return join(root, FX_CURRENT_SESSION_NAMESPACE, id, FX_CURRENT_TRANSCRIPT);
}

function resolveFxConfiguredHome(env: NodeJS.ProcessEnv): string | null {
  try {
    return resolveConfiguredNativeHomePath({ environmentKey: 'FX_HOME', defaultRelativePath: FX_PROFILE_DIRECTORY }, env);
  } catch {
    return null;
  }
}

export function prepareOpenedFxTranscriptSource(env: NodeJS.ProcessEnv): ReturnType<NonNullable<AgentAcpRuntimeOptions['prepareExternalTranscriptSource']>> {
  const home = resolveFxConfiguredHome(env);
  if (!home) return undefined;
  const storageRoot = canonicalizePathSync(join(canonicalizePathSync(home), FX_SESSIONS_DIRECTORY));
  return ({ providerSessionId }, version) => {
    // ACP 0.0.19 creates its v2 journal on the first turn. Its address is
    // already fixed by the process home and Session ID at native open.
    const stableVersion = version?.match(/^v?(\d+\.\d+\.\d+)$/u)?.[1];
    if (!stableVersion || !stableVersion.split('.').every(part => Number.isSafeInteger(Number(part)))) return undefined;
    if (compareVersions(stableVersion, '0.0.19') < 0 || !isFxJournalSessionId(providerSessionId)) return undefined;
    return { kind: 'fxHome', storageRoot, transcriptPath: fxJournalPath(storageRoot, providerSessionId) };
  };
}

export function resolveFxTranscriptLocation(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv, recorded?: true) {
  if (source.kind !== 'fxHome' || Object.keys(source).some(key => key !== 'kind' && key !== 'storageRoot' && key !== 'transcriptPath')) {
    throw new FxSourceError('source_invalid');
  }
  if (source.transcriptPath != null) {
    if (!recorded || typeof source.storageRoot !== 'string' || !isAbsolute(source.storageRoot)
      || typeof source.transcriptPath !== 'string' || !isAbsolute(source.transcriptPath)) throw new FxSourceError('source_invalid');
    return { root: source.storageRoot, transcriptPath: source.transcriptPath };
  }
  const home = resolveFxConfiguredHome(env);
  if (!home) throw new FxSourceError('source_invalid');
  const root = join(home, FX_SESSIONS_DIRECTORY);
  if (source.storageRoot != null && source.storageRoot !== root) throw new FxSourceError('source_invalid');
  return { root };
}

async function fxDirectory(root: string, name: string): Promise<string> {
  const target = join(root, name);
  const info = await lstat(target);
  const physical = await realpath(target);
  if (!info.isDirectory() || info.isSymbolicLink() || !isCanonicalAbsolutePathInsideRoot(root, physical)) {
    throw new FxSourceError('source_invalid');
  }
  return physical;
}

export async function resolveFxSessionStore(root: string, id: string, preResolvedRoot?: string, transcriptPath?: string) {
  if (!isFxSessionId(id)) throw new FxSourceError('invalid_request');
  const canonicalRoot = preResolvedRoot ?? await realpath(root);
  if (transcriptPath !== undefined) {
    if (!isFxJournalSessionId(id) || transcriptPath !== fxJournalPath(canonicalRoot, id)) throw new FxSourceError('source_invalid');
    const journalRoot = await fxDirectory(canonicalRoot, FX_CURRENT_SESSION_NAMESPACE);
    return { dir: await fxDirectory(journalRoot, id), transcript: FX_CURRENT_TRANSCRIPT, kind: 'journal' as const };
  }
  if (isFxJournalSessionId(id)) {
    try {
      const journalRoot = await fxDirectory(canonicalRoot, FX_CURRENT_SESSION_NAMESPACE);
      return { dir: await fxDirectory(journalRoot, id), transcript: FX_CURRENT_TRANSCRIPT, kind: 'journal' as const };
    } catch (error) {
      if (!isFxRecord(error) || error.code !== 'ENOENT') throw error;
    }
  }
  return { dir: await fxDirectory(canonicalRoot, id), transcript: FX_LEGACY_TRANSCRIPT, kind: 'legacy' as const };
}

export type FxSessionStore = Awaited<ReturnType<typeof resolveFxSessionStore>>;
type FxSidecarDirectory = 'tool-results' | 'images' | typeof FX_JOURNAL_BLOBS;

export async function fxFile(dir: string, ...parts: string[]): Promise<string> {
  const target = join(dir, ...parts);
  const physical = await realpath(target);
  const info = await lstat(target);
  if (!info.isFile() || info.isSymbolicLink() || !isCanonicalAbsolutePathInsideRoot(dir, physical)) {
    throw new FxSourceError('source_invalid');
  }
  return physical;
}

export function isMissingFxLog(error: unknown): boolean {
  return isFxRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

export async function statFxLog(root: string, id: string, canonicalRoot?: string) {
  try {
    const store = await resolveFxSessionStore(root, id, canonicalRoot);
    const path = await fxFile(store.dir, store.transcript);
    const info = await stat(path);
    return { path, info };
  } catch (error) {
    if (isMissingFxLog(error)) return null;
    throw error;
  }
}

export async function readFxBrowseActivity(root: string, id: string, canonicalRoot: string, indexed?: FxSessionMetadata) {
  try {
    const store = await resolveFxSessionStore(root, id, canonicalRoot);
    const log = await lstat(join(store.dir, store.transcript));
    if (!log.isFile()) return null;
    const metadata = store.kind === 'journal' ? indexed : undefined;
    return { remoteSessionId: id, store, indexed: metadata,
      updatedAtMs: metadata?.updatedAtMs ?? Math.max(0, Math.trunc(log.mtimeMs)) };
  } catch (error) {
    if (isMissingFxLog(error)) return null;
    throw error;
  }
}

export async function readFxSessionBlob(dir: string, digest: string, signal: AbortSignal): Promise<Buffer> {
  if (!/^[a-f0-9]{64}$/u.test(digest)) throw new FxSourceError('unsupported');
  const blobRoot = await fxDirectory(dir, FX_JOURNAL_BLOBS);
  const bytes = await readFile(await fxFile(blobRoot, digest), { signal });
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new FxSourceError('unsupported');
  return bytes;
}

export function fxSidecarDirectories(store: FxSessionStore): readonly FxSidecarDirectory[] {
  return store.kind === 'journal' ? [FX_JOURNAL_BLOBS] : ['tool-results', 'images'];
}

export async function fxSidecarFiles(dir: string, kind: FxSidecarDirectory): Promise<Readonly<{ directory: string; files: readonly string[] }>> {
  const directory = join(dir, kind);
  let info;
  try { info = await lstat(directory); }
  catch (error) {
    if (isFxRecord(error) && error.code === 'ENOENT') return { directory, files: [] };
    throw error;
  }
  const physical = await realpath(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || !isCanonicalAbsolutePathInsideRoot(dir, physical)) throw new FxSourceError('source_invalid');
  const entries = await readdir(physical, { withFileTypes: true });
  return { directory: physical, files: entries.filter(entry => entry.isFile() && !entry.isSymbolicLink()).map(entry => join(physical, entry.name)) };
}

export async function readFxJson(dir: string, name: string): Promise<unknown> {
  const bytes = await readFile(await fxFile(dir, name));
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new FxSourceError('unsupported'); }
}

export type FxSessionMetadata = Readonly<{
  id: string; title?: string; cwd: string; createdAtMs: number; updatedAtMs: number; child: boolean;
}>;

const METADATA_FIELDS = new Set(['schema_version', 'id', 'origin_workspace_root', 'workspace_root', 'created_at_ms',
  'updated_at_ms', 'conversation_language', 'provider', 'model', 'effort', 'fast_mode', 'ultrafast_mode', 'title', 'subagent_child']);

export async function readFxSidecarFacts(store: FxSessionStore, signal: AbortSignal) {
  signal.throwIfAborted();
  const entries: { key: string; path: string }[] = [];
  for (const kind of fxSidecarDirectories(store)) {
    const directory = join(store.dir, kind);
    const dirents = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (isFxRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
      throw error;
    });
    signal.throwIfAborted();
    if (!dirents) continue;
    for (const entry of dirents) {
      const key = `${kind}/${entry.name}`;
      entries.push({ key, path: join(directory, entry.name) });
    }
  }
  const stats = await mapWithConcurrency(entries, FX_IO_CONCURRENCY, async entry => {
    signal.throwIfAborted();
    const info = await lstat(entry.path, { bigint: true }).catch((error: unknown) => {
      if (isFxRecord(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    const fact = info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.isFile() ? 1 : 0}:${info.isSymbolicLink() ? 1 : 0}` : 'missing';
    return [entry.key, fact] as const;
  });
  return new Map(stats);
}

export function fxSidecarWitness(facts: ReadonlyMap<string, string>, keys: Iterable<string> = facts.keys()): string {
  const sortedKeys = [...keys].sort();
  if (sortedKeys.length === 0) return '';
  const digest = createHash('sha256');
  for (const key of sortedKeys) digest.update(`${key}:${facts.get(key) ?? 'missing'}\n`);
  return digest.digest('base64url');
}

export async function readFxMetadata(store: FxSessionStore, id: string, signal: AbortSignal, indexed?: FxSessionMetadata): Promise<FxSessionMetadata> {
  if (store.kind === 'journal') {
    const path = await fxFile(store.dir, store.transcript);
    const info = await stat(path);
    const lines = await readJsonlFileForwardLines({ filePath: path, offsetBytes: 0, maxBytes: Math.max(1, info.size),
      maxItems: 1, maxOversizeLineBytes: info.size, signal });
    const first = lines.items[0];
    const header = first && first.startOffsetBytes === 0 && first.endOffsetBytes < info.size && readFxJournalHeader(readFxJournalFrame(first), id);
    if (!header) throw new FxSourceError('unsupported');
    return { ...header, cwd: indexed?.cwd ?? header.cwd, updatedAtMs: indexed?.updatedAtMs ?? Math.trunc(info.mtimeMs),
      ...(indexed?.title ? { title: indexed.title } : {}) };
  }
  const metadata = await readFxJson(store.dir, FX_LEGACY_METADATA);
  if (!isFxRecord(metadata) || metadata.schema_version !== 4 || Object.keys(metadata).some(key => !METADATA_FIELDS.has(key))) {
    throw new FxSourceError('unsupported');
  }
  if (metadata.id !== id || typeof metadata.workspace_root !== 'string'
    || typeof metadata.created_at_ms !== 'number' || !Number.isSafeInteger(metadata.created_at_ms)
    || typeof metadata.updated_at_ms !== 'number' || !Number.isSafeInteger(metadata.updated_at_ms)
    || typeof metadata.subagent_child !== 'boolean') throw new FxSourceError('unsupported');
  return { id, ...(typeof metadata.title === 'string' ? { title: metadata.title } : {}), cwd: metadata.workspace_root,
    createdAtMs: metadata.created_at_ms, updatedAtMs: metadata.updated_at_ms, child: metadata.subagent_child };
}

export async function listFxSessionIds(root: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const canonicalRoot = await realpath(root);
  const entries = await readdir(canonicalRoot, { withFileTypes: true });
  signal.throwIfAborted();
  const ids = new Set(entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && isFxSessionId(entry.name)).map(entry => entry.name));
  if (!entries.some(entry => entry.name === FX_CURRENT_SESSION_NAMESPACE)) return { canonicalRoot, ids: [...ids].sort() };
  const journalRoot = await fxDirectory(canonicalRoot, FX_CURRENT_SESSION_NAMESPACE);
  for (const entry of await readdir(journalRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.isSymbolicLink() && isFxJournalSessionId(entry.name)) ids.add(entry.name);
  }
  signal.throwIfAborted();
  return { canonicalRoot, ids: [...ids].sort(), journalRoot };
}

export async function readFxJournalIndex(root: string, signal: AbortSignal) {
  const metadata = new Map<string, FxSessionMetadata>();
  let path: string;
  try { path = await fxFile(root, FX_JOURNAL_INDEX); } catch (error) {
    if (isFxRecord(error) && error.code === 'ENOENT') return metadata;
    throw error;
  }
  const { size } = await stat(path);
  const result = await readJsonlFileForwardLines({ filePath: path, offsetBytes: 0, maxBytes: Math.max(1, size),
    maxItems: Math.max(1, size), maxOversizeLineBytes: size, signal, onLine(line) {
      if (line.endOffsetBytes >= size) return;
      const row = readFxCheckedJournalRecord(line);
      if (!row || typeof row.id !== 'string') return;
      if (row.op === 'del') metadata.delete(row.id);
      if (row.op !== 'put' || typeof row.workspace !== 'string' || (row.role !== 'root' && row.role !== 'child')
        || typeof row.created !== 'number' || !Number.isSafeInteger(row.created) || row.created < 0
        || typeof row.updated !== 'number' || !Number.isSafeInteger(row.updated) || row.updated < 0) return;
      metadata.set(row.id, { id: row.id, cwd: row.workspace, createdAtMs: row.created, updatedAtMs: row.updated,
        child: row.role === 'child', ...(typeof row.title === 'string' ? { title: row.title } : {}) });
    } });
  if (result.truncated || !result.reachedEnd) metadata.clear();
  return metadata;
}

export function fxFailureCode(error: unknown): AgentExternalSessionsFailureCode {
  if (error instanceof FxSourceError) return error.code;
  if (isFxRecord(error) && error.code === 'ENOENT') return 'candidate_not_found';
  return 'source_unreachable';
}
