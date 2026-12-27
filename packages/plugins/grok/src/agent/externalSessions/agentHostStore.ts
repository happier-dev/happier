import { lstatSync } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { canonicalizePathSync, openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  createOrderedChatBlobIndex,
  hashOrderedChatRecordPrefix,
  OrderedChatBlobFormatError,
  isOrderedChatSnapshotTailCurrent,
  pageOrderedChatRecords,
  readAfterOrderedChatRecords,
  type OrderedChatRecordSnapshot,
  projectOrderedChatBlobMessage,
  verifyOrderedChatRecordPrefix,
  type OrderedChatBlobMessage,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import type {
  AgentExternalSessionsPageTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import { GROK_AGENT_HOST_DATABASE_FILE, GROK_AGENT_HOST_METADATA_FILE, GROK_AGENT_HOST_SESSIONS_PATH } from './agentHostPaths.js';
import { encode, GrokSourceError, isSessionId, readGrokConfiguredHome, record } from './source.js';

export type GrokHostSession = Readonly<{ id: string; dir: string }>;
function hostSessionsRoot(legacyRoot: string): string {
  return join(dirname(legacyRoot), GROK_AGENT_HOST_SESSIONS_PATH);
}

function grokHostDatabasePath(sessionDirectory: string): string {
  return join(sessionDirectory, GROK_AGENT_HOST_DATABASE_FILE);
}

export function prepareOpenedGrokTranscriptSource(env: NodeJS.ProcessEnv): AgentSessionRuntime['describeExternalTranscriptSource'] {
  const configuredHome = readGrokConfiguredHome(env);
  if (!isAbsolute(configuredHome)) return undefined;
  const agentHostHome = canonicalizePathSync(configuredHome);
  const sessionsRoot = hostSessionsRoot(join(agentHostHome, 'sessions'));
  return ({ providerSessionId }) => {
    if (!isSessionId(providerSessionId)) return undefined;
    // The unified ACP peer creates the database before returning the Session ID.
    // Older peers have a different layout. Publish only the database we can locate directly.
    const path = grokHostDatabasePath(join(sessionsRoot, providerSessionId));
    try {
      return lstatSync(path, { throwIfNoEntry: false })?.isFile()
        ? { kind: 'grokHome', agentHostHome }
        : undefined;
    } catch {
      return undefined;
    }
  };
}

export function isMissingGrokStore(error: unknown): boolean {
  return record(error) && error.code === 'ENOENT';
}

export async function listGrokHostSessions(legacyRoot: string, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    const root = await realpath(hostSessionsRoot(legacyRoot));
    const entries = await readdir(root, { withFileTypes: true });
    const sessions = entries.flatMap(entry => {
      if (!isSessionId(entry.name)) return [];
      if (entry.isSymbolicLink()) throw new GrokSourceError('source_invalid');
      return entry.isDirectory() ? [{ id: entry.name, dir: join(root, entry.name) }] : [];
    });
    return { root, sessions };
  } catch (error) {
    if (isMissingGrokStore(error)) return null;
    throw error;
  }
}

export async function findGrokHostSession(legacyRoot: string, id: string, signal: AbortSignal): Promise<GrokHostSession | null> {
  if (!isSessionId(id)) throw new GrokSourceError('invalid_request');
  signal.throwIfAborted();
  try {
    const root = await realpath(hostSessionsRoot(legacyRoot));
    const dir = join(root, id);
    const info = await lstat(dir);
    if (info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
    return info.isDirectory() ? { id, dir } : null;
  } catch (error) {
    if (isMissingGrokStore(error)) return null;
    throw error;
  }
}

export function grokHostWatchFiles(session: GrokHostSession): string[] {
  const database = grokHostDatabasePath(session.dir);
  return [join(session.dir, GROK_AGENT_HOST_METADATA_FILE), database, database + '-wal'];
}

export async function readGrokHostSummary(session: GrokHostSession) {
  const path = join(session.dir, GROK_AGENT_HOST_METADATA_FILE);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
  let meta: unknown;
  try { meta = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error instanceof SyntaxError) throw new GrokSourceError('format_unsupported');
    throw error;
  }
  if (!record(meta) || meta.schemaVersion !== 1 || meta.sessionId !== session.id
    || typeof meta.latestRootBlobIdHex !== 'string' || !/^[0-9a-f]{64}$/.test(meta.latestRootBlobIdHex)
    || typeof meta.createdAtMs !== 'number' || !Number.isFinite(meta.createdAtMs)
    || typeof meta.updatedAtMs !== 'number' || !Number.isFinite(meta.updatedAtMs)
    || !Array.isArray(meta.workspacePaths) || !meta.workspacePaths.every(path => typeof path === 'string')) {
    throw new GrokSourceError('format_unsupported');
  }
  return {
    cwd: meta.workspacePaths[0] ?? '',
    title: typeof meta.title === 'string' && meta.title.trim() ? meta.title : null,
    createdAtMs: meta.createdAtMs,
    updatedAtMs: meta.updatedAtMs,
    rootBlobId: meta.latestRootBlobIdHex,
  };
}

type HostSummary = Awaited<ReturnType<typeof readGrokHostSummary>>;

export async function resolveGrokHostDatabase(session: GrokHostSession) {
  const path = grokHostDatabasePath(session.dir);
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
  return { path, info, identity: `${info.dev}:${info.ino}` };
}

export async function statGrokHostLog(session: GrokHostSession) {
  const { path, info } = await resolveGrokHostDatabase(session);
  const walPath = path + '-wal';
  const wal = await lstat(walPath, { bigint: true }).catch((error: unknown) => {
    if (isMissingGrokStore(error)) return null;
    throw error;
  });
  const segments = [{ path, sizeBytes: Number(info.size) }];
  if (wal?.isFile()) segments.push({ path: walPath, sizeBytes: Number(wal.size) });
  return { primaryPath: path, segments, sizeBytes: segments.reduce((sum, segment) => sum + segment.sizeBytes, 0),
    mtimeMs: Math.max(0, Math.trunc(Number(info.mtimeMs)), wal?.isFile() ? Math.trunc(Number(wal.mtimeMs)) : 0) };
}

function readGrokHostMessage(value: unknown, itemId: string, createdAtMs: number): OrderedChatBlobMessage {
  if (record(value) && value.role === 'user' && record(value.providerOptions) && record(value.providerOptions.cursor)) {
    const markers = value.providerOptions.cursor;
    // The host persists injected workspace/user instructions in a user-role row.
    if (typeof markers.userInfoSummarizationEpoch === 'number') return { items: [], textParts: [], partial: false };
    if (typeof markers.requestId === 'string' && Array.isArray(value.content) && value.content.length === 1) {
      const part: unknown = value.content[0];
      if (record(part) && part.type === 'text' && typeof part.text === 'string') {
        const opening = '<user_query>\n';
        const closing = '\n</user_query>';
        if (part.text.startsWith(opening) && part.text.endsWith(closing)) {
          value = { ...value, content: [{ ...part, text: part.text.slice(opening.length, -closing.length) }] };
        }
      }
    }
  }
  return projectOrderedChatBlobMessage('grok', value, itemId, createdAtMs);
}

export async function withGrokHostIndex<T>(
  session: GrokHostSession,
  summary: HostSummary,
  work: (messageIds: readonly string[], readMessage: (index: number) => OrderedChatBlobMessage) => T,
  database?: Awaited<ReturnType<typeof resolveGrokHostDatabase>>,
): Promise<T> {
  const { path } = database ?? await resolveGrokHostDatabase(session);
  const db = openSqliteDatabaseSync(path, { readOnly: true });
  try {
    const blob = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?');
    const index = createOrderedChatBlobIndex(id => {
      const row: unknown = blob.get(`agentKv:blob:${id}`);
      if (!record(row) || !(row.value instanceof Uint8Array)) throw new OrderedChatBlobFormatError('missing message store blob');
      return row.value;
    }, summary.rootBlobId);
    return work(index.messageIds, position => {
      const id = index.messageIds[position]!;
      return readGrokHostMessage(index.readMessage(id), `grok:host:${position}:${id.slice(0, 16)}`, summary.createdAtMs);
    });
  } catch (error) {
    if (error instanceof OrderedChatBlobFormatError) throw new GrokSourceError('format_unsupported');
    throw error;
  } finally { db.close(); }
}

type HostCursor = Readonly<{
  v: 3;
  root: string;
  id: string;
  identity: string;
  rootBlobId: string;
  position: number;
  prefix: string;
  atEnd: boolean;
}>;

export function readGrokHostCursor(value: Record<string, unknown>): HostCursor {
  if (value.v !== 3 || typeof value.root !== 'string' || typeof value.id !== 'string'
    || typeof value.identity !== 'string' || typeof value.rootBlobId !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.rootBlobId) || typeof value.prefix !== 'string'
    || typeof value.position !== 'number' || !Number.isSafeInteger(value.position) || value.position < 0
    || typeof value.atEnd !== 'boolean') throw new GrokSourceError('source_invalid');
  return { v: 3, root: value.root, id: value.id, identity: value.identity, rootBlobId: value.rootBlobId,
    position: value.position, prefix: value.prefix, atEnd: value.atEnd };
}

function withGrokHostChatSnapshot<T>(
  root: string,
  session: GrokHostSession,
  summary: HostSummary,
  database: Awaited<ReturnType<typeof resolveGrokHostDatabase>>,
  prior: HostCursor | null,
  read: (snapshot: OrderedChatRecordSnapshot) => T,
) {
  return withGrokHostIndex(session, summary, (ids, readMessage) => {
    if (prior && !verifyOrderedChatRecordPrefix(ids, prior)) {
      return null;
    }
    return read({
      total: ids.length,
      cursor: (position, atEnd) => encode({
        v: 3, root, id: session.id, identity: database.identity, rootBlobId: summary.rootBlobId,
        position, prefix: hashOrderedChatRecordPrefix(ids, position), atEnd,
      } satisfies HostCursor),
      readMessage,
      overflowMessage: 'Grok transcript record exceeds the caller result budget.',
    });
  }, database);
}

export async function pageGrokHostTranscript(
  root: string, session: GrokHostSession, request: AgentExternalSessionsPageTranscriptRequest, prior: HostCursor | null,
) {
  const [summary, database] = await Promise.all([readGrokHostSummary(session), resolveGrokHostDatabase(session)]);
  if (prior && prior.identity !== database.identity) throw new GrokSourceError('source_invalid');
  const page = await withGrokHostChatSnapshot(root, session, summary, database, prior, snapshot =>
    pageOrderedChatRecords({ ...snapshot, request, position: prior?.position }));
  if (!page) throw new GrokSourceError('source_invalid');
  if (!page.ok) throw new GrokSourceError(page.code);
  return page.value;
}

export async function readAfterGrokHostTranscript(
  root: string, request: AgentExternalSessionsReadAfterTranscriptRequest, prior: HostCursor,
): Promise<AgentExternalSessionsReadAfterTranscriptResult> {
  const session = await findGrokHostSession(root, prior.id, request.signal);
  if (!session) return { outcome: 'source_unavailable' };
  try {
    const [summary, database] = await Promise.all([readGrokHostSummary(session), resolveGrokHostDatabase(session)]);
    if (prior.identity !== database.identity) return { outcome: 'source_replaced' };
    // A native root addresses an immutable list, even after a title-only edit.
    if (isOrderedChatSnapshotTailCurrent(prior.rootBlobId, summary.rootBlobId, prior.atEnd)) return { outcome: 'already_current' };

    const delta = await withGrokHostChatSnapshot(root, session, summary, database, prior, snapshot =>
      readAfterOrderedChatRecords({ ...snapshot, request, position: prior.position, boundary: database.identity,
        renewTail: prior.rootBlobId !== summary.rootBlobId, failOnUnsupportedRecord: true }));
    if (!delta) return { outcome: 'gap_or_cursor_expired' };
    if (!delta.ok) throw new GrokSourceError(delta.code);
    return delta.value;
  } catch (error) {
    if (isMissingGrokStore(error)) return { outcome: 'source_unavailable' };
    throw error;
  }
}
