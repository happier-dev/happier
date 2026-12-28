import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { canonicalizePathSync, isCanonicalAbsolutePathInsideRoot, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { foldPiV3SessionTree, isPiV3SessionFileRecord, scanJsonlTranscriptWindow,
  type PiV3SessionTreeEntry } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const ENVELOPE_FIELDS = new Set([
  'sessionId', 'created', 'modified', 'chatHistory', 'agentState', 'rootTaskUuid', 'workspaceId',
  'remoteCreatedAt', 'title', 'customTitle', 'terminalId', 'subAgentCreditsUsed', 'subAgentCostUsd', 'summarizations',
  'subAgents', 'poseidonAgentId', 'parentConversationId', 'isCloudAgent', 'queue',
]);

export class AuggieSourceError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`Auggie native history: ${code}`); }
}
export function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function fingerprint(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('base64url'); }
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(value: string): Record<string, unknown> | null {
  try { const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); return record(parsed) ? parsed : null; } catch { return null; }
}
export function isSessionId(id: string): boolean { return /^[A-Za-z0-9_-]+$/u.test(id) && !/-backup\d+$/u.test(id); }

export type AuggieStore = Readonly<{ root: string; sessions: string | null; journals: string | null; source: AgentExternalSessionSource }>;
export type AuggieFileStamp = Readonly<{ dev: string; ino: string; size: number; mtimeNs: string; ctimeNs: string }>;

function stampFromStat(info: BigIntStats): AuggieFileStamp {
  return {
    dev: info.dev.toString(),
    ino: info.ino.toString(),
    size: Number(info.size),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
  };
}
export function auggieStampKey(stamp: AuggieFileStamp): string {
  return `${stamp.dev}:${stamp.ino}:${stamp.size}:${stamp.mtimeNs}:${stamp.ctimeNs}`;
}

function auggieHome(env: NodeJS.ProcessEnv): string { return join(resolveHomeDirFromEnvironment(env), '.augment'); }

export function prepareOpenedAuggieTranscriptSource(env: NodeJS.ProcessEnv) {
  const augmentHome = canonicalizePathSync(auggieHome(env));
  return () => ({ kind: 'auggieHome', augmentHome });
}

export async function resolveAuggieStore(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv, allowMissing = false): Promise<AuggieStore> {
  if (source.kind !== 'auggieHome' || Object.keys(source).some(key => !['kind', 'augmentHome'].includes(key))) throw new AuggieSourceError('source_invalid');
  const home = source.augmentHome ?? auggieHome(env);
  if (typeof home !== 'string' || !isAbsolute(home)) throw new AuggieSourceError('source_invalid');
  const root = await realpath(home).catch((error: NodeJS.ErrnoException) => {
    if (allowMissing && error.code === 'ENOENT') return home;
    throw error;
  });
  const [sessions, journals] = await Promise.all(['sessions', 'sessions-v2'].map(async name => {
    try {
      const directory = await realpath(join(root, name));
      if (!isCanonicalAbsolutePathInsideRoot(root, directory) || !(await stat(directory)).isDirectory()) {
        throw new AuggieSourceError('source_invalid');
      }
      return directory;
    } catch (error) {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  }));
  if (!sessions && !journals && !allowMissing) throw new AuggieSourceError('unavailable');
  return { root, sessions, journals, source: { kind: 'auggieHome', augmentHome: root } };
}

const NATIVE_JOURNAL_NAME = /^(?:\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z_)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl$/iu;

export async function listAuggieSessionFiles(store: AuggieStore, signal: AbortSignal) {
  const sources = new Map<string, string>();
  const directories = [store.sessions, store.journals].filter(path => path !== null);
  const legacy = store.sessions;
  const journals = store.journals;
  signal.throwIfAborted();
  const [legacyNames, journalRootEntries] = await Promise.all([
    legacy ? readdir(legacy) : Promise.resolve<string[]>([]),
    journals ? readdir(journals, { withFileTypes: true }) : Promise.resolve([]),
  ]);
  signal.throwIfAborted();
  if (legacy) {
    for (const name of legacyNames) {
      if (name.endsWith('.json') && isSessionId(name.slice(0, -5))) sources.set(name.slice(0, -5), join(legacy, name));
    }
  }
  if (journals) {
    const projectDirs: string[] = [];
    for (const entry of journalRootEntries) {
      if (entry.isDirectory()) {
        const project = join(journals, entry.name);
        directories.push(project);
        projectDirs.push(project);
      }
    }
    const projectEntryLists = await Promise.all(projectDirs.map((project) => readdir(project, { withFileTypes: true })));
    signal.throwIfAborted();
    let projectIndex = 0;
    for (const entry of journalRootEntries) {
      if (entry.isFile()) {
        const id = NATIVE_JOURNAL_NAME.exec(entry.name)?.[1];
        if (id && !sources.has(id)) sources.set(id, join(journals, entry.name));
      } else if (entry.isDirectory()) {
        const project = projectDirs[projectIndex]!;
        const childEntries = projectEntryLists[projectIndex]!;
        projectIndex += 1;
        for (const child of childEntries) {
          if (!child.isFile()) continue;
          const id = NATIVE_JOURNAL_NAME.exec(child.name)?.[1];
          if (id && !sources.has(id)) sources.set(id, join(project, child.name));
        }
      }
    }
  }
  signal.throwIfAborted();
  return { sources, directories };
}

async function stampSessionFile(store: AuggieStore, path: string): Promise<{ path: string; stamp: AuggieFileStamp }> {
  const root = path.endsWith('.jsonl') ? store.journals : store.sessions;
  const [info, physical] = await Promise.all([lstat(path, { bigint: true }), realpath(path)]);
  if (!root || !info.isFile() || info.isSymbolicLink() || !isCanonicalAbsolutePathInsideRoot(root, physical)) {
    throw new AuggieSourceError('source_invalid');
  }
  return { path: physical, stamp: stampFromStat(info) };
}

export async function readSessionStamp(
  store: AuggieStore,
  id: string,
  signal: AbortSignal,
  listedFile?: string,
): Promise<{ path: string; stamp: AuggieFileStamp }> {
  if (!isSessionId(id)) throw new AuggieSourceError('invalid_request');
  if (listedFile) {
    const name = basename(listedFile);
    if (name !== `${id}.json` && NATIVE_JOURNAL_NAME.exec(name)?.[1] !== id) {
      throw new AuggieSourceError('source_invalid');
    }
    return stampSessionFile(store, listedFile);
  }
  if (store.sessions) {
    try { return await stampSessionFile(store, join(store.sessions, `${id}.json`)); }
    catch (error) {
      if (!store.journals || !record(error) || error.code !== 'ENOENT') throw error;
    }
  }
  const path = (await listAuggieSessionFiles(store, signal)).sources.get(id);
  if (!path) throw Object.assign(new Error('Auggie session file vanished'), { code: 'ENOENT' });
  return stampSessionFile(store, path);
}

export type AuggieSession = Readonly<{ id: string; createdAtMs: number; updatedAtMs: number; history: readonly unknown[]; title?: string; parentId?: string;
  journal?: Readonly<{ cwd: string | null; entries: readonly PiV3SessionTreeEntry[]; partial: boolean }> }>;

async function readAuggieJournal(
  path: string, id: string, stamp: AuggieFileStamp, signal: AbortSignal, maxSerializedBytes: number,
): Promise<AuggieSession> {
  const records: unknown[] = [];
  let unsupportedRecord = false;
  const scanned = await scanJsonlTranscriptWindow({
    filePath: path, direction: 'newer', startOffsetBytes: 0, fileSize: stamp.size,
    maxItems: 1, maxSerializedBytes, signal, needsMore: () => true, requireCompleteDiagnostics: true,
    onLine(line) {
      if (isPiV3SessionFileRecord(line.value)) records.push(line.value);
      else unsupportedRecord = true;
    },
  });
  const tree = foldPiV3SessionTree(records);
  if (!tree.header || tree.header.sessionId !== id || tree.header.createdAtMs === null) {
    throw new AuggieSourceError('unsupported');
  }
  let title: unknown;
  for (let index = tree.activeBranch.length - 1; index >= 0; index -= 1) {
    const entry = tree.activeBranch[index];
    if (entry?.type === 'session_info') {
      title = entry.record.name;
      break;
    }
  }
  return {
    id, history: [], createdAtMs: tree.header.createdAtMs, updatedAtMs: Number(BigInt(stamp.mtimeNs) / 1_000_000n),
    ...(typeof title === 'string' && title ? { title } : {}),
    journal: {
      cwd: tree.header.cwd, entries: tree.activeBranch,
      partial: unsupportedRecord || scanned.diagnostics.length > 0 || !scanned.reachedBoundary
        || scanned.truncated || Object.values(tree.diagnostics).some(ids => ids.length > 0),
    },
  };
}

export async function readSessionWithStamp(
  store: AuggieStore,
  id: string,
  signal: AbortSignal,
  maxSerializedBytes = 0,
  located?: Awaited<ReturnType<typeof readSessionStamp>>,
): Promise<{ session: AuggieSession; path: string; stamp: AuggieFileStamp }> {
  signal.throwIfAborted();
  const { path, stamp } = located ?? await readSessionStamp(store, id, signal);
  if (path.endsWith('.jsonl')) {
    const session = await readAuggieJournal(path, id, stamp, signal, maxSerializedBytes);
    const after = await stampSessionFile(store, path);
    if (auggieStampKey(after.stamp) !== auggieStampKey(stamp)) throw new AuggieSourceError('unavailable');
    return { path, stamp, session };
  }
  const bytes = await readFile(path, { signal });
  signal.throwIfAborted();
  let value: unknown;
  try { value = JSON.parse(UTF8_FATAL.decode(bytes)); } catch { throw new AuggieSourceError('unsupported'); }
  // 0.36.0 stores no format-version field. Admit its writer envelope explicitly;
  // a future versioned envelope must be characterized before it is decoded.
  if (!record(value)) throw new AuggieSourceError('unsupported');
  for (const key in value) {
    if (!ENVELOPE_FIELDS.has(key)) throw new AuggieSourceError('unsupported');
  }
  const createdAtMs = typeof value.created === 'string' ? Date.parse(value.created) : NaN;
  const updatedAtMs = typeof value.modified === 'string' ? Date.parse(value.modified) : NaN;
  if (value.sessionId !== id || !Array.isArray(value.chatHistory) || !record(value.agentState)
    || typeof value.agentState.userGuidelines !== 'string' || typeof value.agentState.workspaceGuidelines !== 'string'
    || !Number.isFinite(createdAtMs) || !Number.isFinite(updatedAtMs)
    || value.version !== undefined || value.schemaVersion !== undefined || value.schema_version !== undefined
    || (value.parentConversationId !== undefined && typeof value.parentConversationId !== 'string')) {
    throw new AuggieSourceError('unsupported');
  }
  const session: AuggieSession = {
    id, createdAtMs, updatedAtMs, history: value.chatHistory,
    ...(typeof value.customTitle === 'string' ? { title: value.customTitle } : typeof value.title === 'string' ? { title: value.title } : {}),
    ...(typeof value.parentConversationId === 'string' ? { parentId: value.parentConversationId } : {}),
  };
  return { session, path, stamp };
}
