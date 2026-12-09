import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import {
  createOrderedChatBlobIndex,
  hashOrderedChatRecordPrefix,
  OrderedChatBlobFormatError,
  isOrderedChatSnapshotTailCurrent,
  pageOrderedChatRecords,
  projectOrderedChatBlobMessage,
  verifyOrderedChatRecordPrefix,
  type OrderedChatBlobMessage,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import type {
  AgentExternalSessionsPageTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptRequest,
  AgentExternalSessionsReadAfterTranscriptResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import { encode, GrokSourceError, isSessionId, record } from './source.js';

export type GrokHostSession = Readonly<{ id: string; dir: string }>;
function hostSessionsRoot(legacyRoot: string): string {
  return join(dirname(legacyRoot), 'agent-host', 'sessions');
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
  return [join(session.dir, 'meta.json'), join(session.dir, 'session.sqlite'), join(session.dir, 'session.sqlite-wal')];
}

export async function readGrokHostSummary(session: GrokHostSession) {
  const path = join(session.dir, 'meta.json');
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

async function resolveDatabase(session: GrokHostSession) {
  const path = join(session.dir, 'session.sqlite');
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
  return { path, identity: `${info.dev}:${info.ino}` };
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
  database?: Awaited<ReturnType<typeof resolveDatabase>>,
): Promise<T> {
  const { path } = database ?? await resolveDatabase(session);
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

function pageHostSnapshot(
  root: string,
  session: GrokHostSession,
  summary: HostSummary,
  database: Awaited<ReturnType<typeof resolveDatabase>>,
  request: Pick<AgentExternalSessionsPageTranscriptRequest, 'maxItems' | 'signal' | 'maxSerializedBytes' | 'direction'>,
  prior: HostCursor | null,
) {
  return withGrokHostIndex(session, summary, (ids, readMessage) => {
    if (prior && !verifyOrderedChatRecordPrefix(ids, prior)) {
      return null;
    }
    const result = pageOrderedChatRecords({
      request,
      total: ids.length,
      position: prior?.position,
      cursor: position => encode({
        v: 3, root, id: session.id, identity: database.identity, rootBlobId: summary.rootBlobId,
        position, prefix: hashOrderedChatRecordPrefix(ids, position), atEnd: position === ids.length,
      } satisfies HostCursor),
      readMessage,
      overflowMessage: 'Grok transcript record exceeds the caller result budget.',
    });
    return result.then(page => {
      if (!page.ok) throw new GrokSourceError(page.code);
      return page.value;
    });
  }, database);
}

export async function pageGrokHostTranscript(
  root: string, session: GrokHostSession, request: AgentExternalSessionsPageTranscriptRequest, prior: HostCursor | null,
) {
  const [summary, database] = await Promise.all([readGrokHostSummary(session), resolveDatabase(session)]);
  if (prior && prior.identity !== database.identity) throw new GrokSourceError('source_invalid');
  const page = await pageHostSnapshot(root, session, summary, database, request, prior);
  if (!page) throw new GrokSourceError('source_invalid');
  return page;
}

export async function readAfterGrokHostTranscript(
  root: string, request: AgentExternalSessionsReadAfterTranscriptRequest, prior: HostCursor,
): Promise<AgentExternalSessionsReadAfterTranscriptResult> {
  const session = await findGrokHostSession(root, prior.id, request.signal);
  if (!session) return { outcome: 'source_unavailable' };
  try {
    const [summary, database] = await Promise.all([readGrokHostSummary(session), resolveDatabase(session)]);
    if (prior.identity !== database.identity) return { outcome: 'source_replaced' };
    // A native root addresses an immutable list, even after a title-only edit.
    if (isOrderedChatSnapshotTailCurrent(prior.rootBlobId, summary.rootBlobId, prior.atEnd)) return { outcome: 'already_current' };

    const page = await pageHostSnapshot(root, session, summary, database, { ...request, direction: 'newer' }, prior);
    if (!page) return { outcome: 'gap_or_cursor_expired' };
    if (page.diagnostics?.length) return { outcome: 'read_failed', diagnostics: page.diagnostics };
    if (!page.items.length && !page.hasMore && prior.rootBlobId === summary.rootBlobId) return { outcome: 'already_current' };
    return {
      outcome: 'advanced',
      items: page.items,
      nextCursor: page.nextCursor ?? page.tailCursor!,
      boundary: database.identity,
      hasMore: page.hasMore ?? false,
    };
  } catch (error) {
    if (isMissingGrokStore(error)) return { outcome: 'source_unavailable' };
    throw error;
  }
}
