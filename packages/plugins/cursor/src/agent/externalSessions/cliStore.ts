import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import {
  createOrderedChatBlobIndex,
  OrderedChatBlobFormatError,
  projectOrderedChatBlobMessage,
  type OrderedChatBlobMessage,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isRecord } from '@happier-dev/plugin-sdk';
import { CURSOR_IO_CONCURRENCY, isCursorPhysicalFile } from './source.js';

/**
 * Cursor keeps conversations in more than one native store. Each source has
 * its own reader and labels its rows: `cli` is the Cursor CLI's per-chat
 * `store.db`; `app` is the Cursor editor's `state.vscdb` (see `appStore.ts`),
 * which is its own `cursorApp` source.
 */
export type CursorConversationSource = 'cli' | 'app';
export const CURSOR_CLI_SOURCE: CursorConversationSource = 'cli';
export const CURSOR_CLI_LINK_DATA = { cursorSource: CURSOR_CLI_SOURCE } as const;
export const CURSOR_CLI_NATIVE_IMPORT_EXCLUSION = {
  key: 'cursorSource',
  value: CURSOR_CLI_LINK_DATA.cursorSource,
} as const;

/**
 * Cursor CLI chat store, observed in CLI 2026.11.05-86047df (undocumented and
 * version-sensitive; see docs/plugin-platform.md, Cursor CLI store):
 * - `meta(key TEXT, value TEXT)`: key `0` holds hex-encoded JSON
 *   `{agentId, name, createdAt, latestRootBlobId, mode, subagentInfo?, ...}`.
 * - `blobs(id TEXT, data BLOB)`: content-addressed (id = SHA-256 hex). The root
 *   blob is a protobuf whose repeated field 1 lists the conversation's message
 *   blob ids in order; each message blob is JSON `{role, content, id?}`.
 * Readers open the database read-only (never `immutable`: live data sits in the
 * WAL until Cursor checkpoints it). They never write the database or its WAL;
 * like any SQLite reader they take WAL read marks in `-shm` and create empty
 * `-wal`/`-shm` files when absent, which does not block Cursor's writer.
 */
export class CursorCliStoreFormatError extends Error {
  readonly code = 'cursor_cli_store_format_unsupported';
  constructor(readonly reason: string) { super(`Unsupported Cursor CLI store format: ${reason}`); }
}

export type CursorCliStoreConversation = Readonly<{
  id: string;
  storePath: string;
  /** `chat` is an interactive CLI chat; `acp` a session created through `agent acp`. */
  origin: 'chat' | 'acp';
  metadataPath: string;
}>;

export type CursorCliStoreHead = Readonly<{
  agentId: string;
  title: string | null;
  createdAtMs: number;
  rootBlobId: string;
  subagentOf: string | null;
}>;

export type CursorCliStoreHeadState = Readonly<{
  v: 1; kind: 'cursor_cli_store_head'; signature: string;
  agentId: string; title: string | null; createdAtMs: number; rootBlobId: string; subagentOf: string | null;
}>;

async function directoryEntries(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  try { const info = await lstat(path); return info.isFile() && !info.isSymbolicLink(); }
  catch (error) { if (isRecord(error) && error.code === 'ENOENT') return false; throw error; }
}

function cursorCliStoreConversation(dir: string, origin: CursorCliStoreConversation['origin']): CursorCliStoreConversation {
  return { id: basename(dir), storePath: join(dir, 'store.db'), origin, metadataPath: join(dir, 'meta.json') };
}

export async function resolveCursorCliStoreHint(home: string, id: string, path: string): Promise<CursorCliStoreConversation | null> {
  const parts = relative(home, path).split(sep);
  const origin = parts.length === 3 && parts[0] === 'acp-sessions' && parts[1] === id ? 'acp'
    : parts.length === 4 && parts[0] === 'chats' && parts[2] === id ? 'chat' : null;
  if (!origin || parts.at(-1) !== 'store.db' || !await isCursorPhysicalFile(path)) return null;
  return cursorCliStoreConversation(dirname(path), origin);
}

/** Store files: interactive chats under `chats/<workspace-md5>/<id>` and ACP sessions under `acp-sessions/<id>`. */
export async function discoverCursorCliStores(homeDir: string, signal: AbortSignal): Promise<Readonly<{
  conversations: readonly CursorCliStoreConversation[]; directories: readonly string[];
}>> {
  const conversations: CursorCliStoreConversation[] = [];
  const directories: string[] = [join(homeDir, 'acp-sessions')];
  const [chatWorkspaces, acpEntries] = await Promise.all([
    directoryEntries(join(homeDir, 'chats')),
    directoryEntries(join(homeDir, 'acp-sessions')),
  ]);
  signal.throwIfAborted();

  const workspaceDirs = chatWorkspaces.filter((workspace) => workspace.isDirectory());
  const chatTargets = (await mapWithConcurrency(workspaceDirs, CURSOR_IO_CONCURRENCY, async (workspace) => {
    signal.throwIfAborted();
    const chats = (await directoryEntries(join(homeDir, 'chats', workspace.name))).filter((chat) => chat.isDirectory());
    return chats.map((chat) => ({ dir: join(homeDir, 'chats', workspace.name, chat.name), origin: 'chat' as const }));
  })).flat();
  const acpTargets = acpEntries
    .filter((session) => session.isDirectory())
    .map((session) => ({ dir: join(homeDir, 'acp-sessions', session.name), origin: 'acp' as const }));

  const targets = [...chatTargets, ...acpTargets];
  await mapWithConcurrency(targets, CURSOR_IO_CONCURRENCY, async ({ dir, origin }) => {
    signal.throwIfAborted();
    directories.push(dir);
    const conversation = cursorCliStoreConversation(dir, origin);
    if (await isRegularFile(conversation.storePath)) conversations.push(conversation);
  });

  conversations.sort((a, b) => a.storePath < b.storePath ? -1 : a.storePath > b.storePath ? 1 : 0);
  return { conversations, directories };
}

/** The database and its WAL: every committed Cursor write changes one of them. */
export function cursorCliStoreWatchFiles(conversation: CursorCliStoreConversation): readonly string[] {
  return [conversation.storePath, `${conversation.storePath}-wal`];
}

export async function readCursorCliStoreSignature(conversation: CursorCliStoreConversation): Promise<string> {
  return readCursorSqliteStoreSignature(conversation.storePath);
}

/** Identity of a Cursor SQLite store and its WAL; shared by the CLI and app readers. */
export async function readCursorSqliteStoreSignature(storePath: string): Promise<string> {
  const db = await stat(storePath, { bigint: true });
  let wal = 'none';
  try {
    const info = await stat(`${storePath}-wal`, { bigint: true });
    // An empty WAL holds no commits; SQLite readers create one when it is absent.
    if (info.size > 0n) wal = `${info.ino}:${info.size}:${info.mtimeNs}`;
  } catch (error) { if (!isRecord(error) || error.code !== 'ENOENT') throw error; }
  return `${db.dev}:${db.ino}:${db.size}:${db.mtimeNs}|${wal}`;
}

function withReadOnlyStore<T>(storePath: string, read: (db: ReturnType<typeof openSqliteDatabaseSync>) => T): T {
  const db = openSqliteDatabaseSync(storePath, { readOnly: true });
  try { return read(db); } finally { db.close(); }
}

function parseHead(value: unknown): CursorCliStoreHead {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(value)) throw new CursorCliStoreFormatError('meta value is not hex');
  let data: unknown;
  try { data = JSON.parse(Buffer.from(value, 'hex').toString('utf8')); } catch { throw new CursorCliStoreFormatError('meta value is not JSON'); }
  if (!isRecord(data) || typeof data.agentId !== 'string' || !data.agentId
    || typeof data.latestRootBlobId !== 'string' || !/^[0-9a-f]{64}$/.test(data.latestRootBlobId)
    || typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt)
    || (data.name !== undefined && typeof data.name !== 'string')) throw new CursorCliStoreFormatError('meta fields');
  const subagent = isRecord(data.subagentInfo) && typeof data.subagentInfo.rootParentAgentId === 'string'
    ? data.subagentInfo.rootParentAgentId : null;
  const title = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null;
  return { agentId: data.agentId, title, createdAtMs: data.createdAt, rootBlobId: data.latestRootBlobId, subagentOf: subagent };
}

function readHeadRow(db: ReturnType<typeof openSqliteDatabaseSync>): CursorCliStoreHead {
  let row: unknown;
  try { row = db.prepare("SELECT value FROM meta WHERE key = '0'").get(); }
  catch { throw new CursorCliStoreFormatError('meta table'); }
  if (!isRecord(row)) throw new CursorCliStoreFormatError('meta row');
  return parseHead(row.value);
}

/** Reuses an unchanged store's head from the host's per-row checkpoint. */
export async function readCursorCliStoreHead(conversation: CursorCliStoreConversation, previous: unknown): Promise<Readonly<{
  head: CursorCliStoreHead; state: CursorCliStoreHeadState;
}>> {
  const signature = await readCursorCliStoreSignature(conversation);
  if (isRecord(previous) && previous.v === 1 && previous.kind === 'cursor_cli_store_head' && previous.signature === signature
    && typeof previous.agentId === 'string' && typeof previous.rootBlobId === 'string' && typeof previous.createdAtMs === 'number'
    && (previous.title === null || typeof previous.title === 'string')
    && (previous.subagentOf === null || typeof previous.subagentOf === 'string')) {
    const head = { agentId: previous.agentId, title: previous.title, createdAtMs: previous.createdAtMs,
      rootBlobId: previous.rootBlobId, subagentOf: previous.subagentOf };
    return { head, state: previous as CursorCliStoreHeadState };
  }
  const head = withReadOnlyStore(conversation.storePath, readHeadRow);
  return { head, state: { v: 1, kind: 'cursor_cli_store_head', signature, ...head } };
}

/** The chat's own `meta.json` may carry its working directory; it is optional. */
export async function readCursorCliStoreWorkingDirectory(conversation: CursorCliStoreConversation): Promise<string | undefined> {
  try {
    const data: unknown = JSON.parse(await readFile(conversation.metadataPath, 'utf8'));
    return isRecord(data) && typeof data.cwd === 'string' && data.cwd.trim() ? data.cwd : undefined;
  } catch { return undefined; }
}

export type CursorCliStoreMessages = Readonly<{ head: CursorCliStoreHead; messageIds: readonly string[]; messages: readonly unknown[] }>;
export type CursorCliStoreIndex = Readonly<{
  head: CursorCliStoreHead;
  messageIds: readonly string[];
  readMessage(id: string): unknown;
}>;

/** Opens the store once to expose its head, root message id list, and lazy per-blob reader. */
export function withReadOnlyCursorCliStoreIndex<T>(
  conversation: CursorCliStoreConversation,
  work: (index: CursorCliStoreIndex) => T,
): T {
  return withReadOnlyStore(conversation.storePath, (db) => {
    const head = readHeadRow(db);
    const blob = db.prepare('SELECT data FROM blobs WHERE id = ?');
    const readBlob = (id: string): Uint8Array => {
      const row: unknown = blob.get(id);
      if (!isRecord(row) || !(row.data instanceof Uint8Array)) throw new CursorCliStoreFormatError('missing blob');
      return row.data;
    };
    let index: ReturnType<typeof createOrderedChatBlobIndex>;
    try { index = createOrderedChatBlobIndex(readBlob, head.rootBlobId); }
    catch (error) {
      if (error instanceof OrderedChatBlobFormatError) throw new CursorCliStoreFormatError(error.reason);
      throw error;
    }
    return work({ head, ...index });
  });
}

/** Reads the conversation at its latest root in one read-only transaction-free pass. */
export function readCursorCliStoreMessages(conversation: CursorCliStoreConversation): CursorCliStoreMessages {
  return withReadOnlyCursorCliStoreIndex(conversation, ({ head, messageIds, readMessage }) => ({
    head,
    messageIds,
    messages: messageIds.map(readMessage),
  }));
}

export type CursorCliDecodedMessage = OrderedChatBlobMessage;

export function decodeCursorCliMessage(value: unknown, itemId: string, createdAtMs: number): CursorCliDecodedMessage {
  return projectOrderedChatBlobMessage('cursor', value, itemId, createdAtMs);
}
