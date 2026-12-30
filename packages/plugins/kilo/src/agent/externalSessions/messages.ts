import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionUnsupportedTranscriptItem } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { formatToolPolicyRefusal } from '../permissions/formatToolPolicyRefusal.js';
import {
  confinedChildDir, confinedPath, isId, KILO_IO_CONCURRENCY, parseKiloSqliteJson, readConfinedLeafDocument, record, statConfinedLeaf, supportsKiloTranscript,
  type KiloSession, type KiloStore,
} from './source.js';

export type KiloProjection = Readonly<{ items: readonly AgentExternalSessionTranscriptItem[]; partial: boolean }>;
export type KiloMessageProjection = Readonly<{
  messageId: string;
  items: readonly AgentExternalSessionTranscriptItem[];
  partial: boolean;
  partNames: readonly string[];
}>;

const messageFields = new Set(['id', 'sessionID', 'role', 'time', 'format', 'summary', 'agent', 'model', 'system', 'tools', 'variant',
  'error', 'parentID', 'modelID', 'providerID', 'mode', 'path', 'cost', 'tokens', 'structured', 'finish']);
const partBaseFields = new Set(['id', 'sessionID', 'messageID', 'type']);
const partFields: Readonly<Record<string, readonly string[]>> = {
  text: ['text', 'synthetic', 'ignored', 'time', 'metadata'], tool: ['callID', 'tool', 'state', 'metadata'],
  reasoning: ['text', 'time', 'metadata'], 'step-start': ['snapshot'],
  snapshot: ['snapshot'], patch: ['hash', 'files'], agent: ['name', 'source'], retry: ['attempt', 'error', 'time'],
  compaction: ['auto'], subtask: ['prompt', 'description', 'agent', 'model', 'command'],
};
const toolStateFields = new Set(['status', 'input', 'raw', 'title', 'metadata', 'time', 'output', 'error', 'attachments']);

export type KiloConfinedDirs = Readonly<{
  messageDir: string | null;
  partRoot: string | null;
}>;

export async function resolveKiloSessionDirs(store: KiloStore, session: KiloSession): Promise<KiloConfinedDirs> {
  if (store.database) return { messageDir: null, partRoot: null };
  let messageDir: string | null = null;
  try {
    const msgRoot = await confinedPath(store, join(store.root, 'message'));
    messageDir = await confinedChildDir(msgRoot, session.id);
  } catch (error) {
    if (!record(error) || error.code !== 'ENOENT') throw error;
  }
  let partRoot: string | null = null;
  try {
    partRoot = await confinedPath(store, join(store.root, 'part'));
  } catch (error) {
    if (!record(error) || error.code !== 'ENOENT') throw error;
  }
  return { messageDir, partRoot };
}

export async function messageIds(store: KiloStore, session: KiloSession, dirs?: KiloConfinedDirs): Promise<string[]> {
  if (!supportsKiloTranscript(store, session)) return [];
  if (store.database) {
    return store.database.prepare('SELECT id FROM message WHERE session_id = ? ORDER BY time_created, id')
      .all(session.id).flatMap(row => record(row) && isId(row.id) ? [row.id] : []);
  }
  try {
    const messageDir = dirs ? dirs.messageDir : (await resolveKiloSessionDirs(store, session)).messageDir;
    if (!messageDir) return [];
    return (await readdir(messageDir)).sort()
      .filter(file => file.endsWith('.json') && isId(file.slice(0, -5))).map(file => file.slice(0, -5));
  } catch (error) { if (record(error) && error.code === 'ENOENT') return []; throw error; }
}

export function unsupported(id: string, createdAtMs: number): AgentExternalSessionTranscriptItem {
  return createExternalSessionUnsupportedTranscriptItem({ agentId: 'kilo', id, localId: id, createdAtMs });
}

/** O(1) structural guard replacing Zod safeParse for JSON.parse'd tool inputs. */
function isJsonToolInput(value: unknown): value is JsonValue {
  if (value === null) return true;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return true;
  if (t === 'number') return Number.isFinite(value);
  return t === 'object';
}

export async function listKiloMessagePartFiles(partRoot: string | null, messageId: string): Promise<
  Readonly<{ directory: string; names: readonly string[] }> | null
> {
  if (!partRoot) return null;
  try {
    const directory = await confinedChildDir(partRoot, messageId);
    const names = (await readdir(directory)).filter(name => name.endsWith('.json') && isId(name.slice(0, -5))).sort();
    return { directory, names };
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return null;
    throw error;
  }
}

type NativeKiloPart = Readonly<{ id: string; value: unknown }>;

async function loadKiloMessage(
  store: KiloStore,
  session: KiloSession,
  messageId: string,
  signal: AbortSignal,
  dirs?: KiloConfinedDirs,
): Promise<Readonly<{ info: unknown; parts: readonly NativeKiloPart[] }> | null> {
  if (store.database) {
    const row = store.database.prepare('SELECT data FROM message WHERE session_id = ? AND id = ?').get(session.id, messageId);
    const data = record(row) ? parseKiloSqliteJson(row.data) : null;
    if (!record(data)) return null;
    const info = { ...data, id: messageId, sessionID: session.id };
    const parts = store.database.prepare('SELECT id, data FROM part WHERE message_id = ? AND session_id = ? ORDER BY id')
      .all(messageId, session.id).flatMap(part => {
        if (!record(part) || !isId(part.id)) return [];
        const data = parseKiloSqliteJson(part.data);
        const value = record(data) ? { ...data, id: part.id, messageID: messageId, sessionID: session.id } : null;
        return [{ id: part.id, value }];
      });
    return { info, parts };
  }
  const resolved = dirs ?? await resolveKiloSessionDirs(store, session);
  if (!resolved.messageDir) return null;
  const info = await readConfinedLeafDocument(resolved.messageDir, `${messageId}.json`, signal);
  if (record(info) && info.summary === true) return { info, parts: [] };
  const files = await listKiloMessagePartFiles(resolved.partRoot, messageId);
  if (!files) return { info, parts: [] };
  try {
    const parts = await mapWithConcurrency(files.names, KILO_IO_CONCURRENCY, async (name) => ({
      id: name.slice(0, -5), value: await readConfinedLeafDocument(files.directory, name, signal),
    }), { signal: signal });
    return { info, parts };
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return { info, parts: [] };
    throw error;
  }
}

/** Native MessageV2 from the legacy 1.0.25 and SQLite 7.8.40 writers.
 * The native TUI hides every message at/after revert.messageID, including when
 * partID is present (cli/cmd/tui/routes/session/index.tsx:1076). */
export async function readMessage(
  store: KiloStore,
  session: KiloSession,
  messageId: string,
  signal: AbortSignal,
  dirs?: KiloConfinedDirs,
): Promise<KiloMessageProjection> {
  signal.throwIfAborted();
  if (session.revert && messageId >= session.revert.messageID) {
    return { messageId, items: [], partial: false, partNames: [] };
  }
  const fallback = (): KiloMessageProjection => ({
    messageId,
    items: [unsupported(messageId, session.createdAtMs)],
    partial: true,
    partNames: [],
  });
  const message = await loadKiloMessage(store, session, messageId, signal, dirs);
  if (!message) return fallback();
  const { info, parts } = message;
  if (!record(info) || info.id !== messageId || info.sessionID !== session.id || !record(info.time)
    || Object.keys(info).some(key => !messageFields.has(key))
    || typeof info.time.created !== 'number' || !Number.isFinite(info.time.created)
    || (info.role !== 'user' && info.role !== 'assistant')) return fallback();
  if (info.summary === true) return { messageId, items: [], partial: false, partNames: [] };
  const createdAtMs = info.time.created;
  const items: AgentExternalSessionTranscriptItem[] = [];
  let partial = false;
  for (const { id, value: part } of parts) {
    signal.throwIfAborted();
    const base = { id, localId: id, createdAtMs };
    const unknown = () => { partial = true; items.push(unsupported(id, createdAtMs)); };
    if (!record(part) || part.id !== id || part.messageID !== messageId || part.sessionID !== session.id
      || typeof part.type !== 'string') { unknown(); continue; }
    // Step boundaries have no transcript content. Kilo can add accounting metadata here.
    if (part.type === 'step-finish') continue;
    if (!Object.hasOwn(partFields, part.type)
      || Object.keys(part).some(key => !partBaseFields.has(key) && !partFields[String(part.type)]!.includes(key)
        && !(store.database && key === 'time' && part.type === 'step-start'))) { unknown(); continue; }
    if (part.type !== 'text' && part.type !== 'tool') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      if (part.synthetic === true || part.ignored === true) continue;
      items.push(info.role === 'user'
        ? { ...base, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text: part.text } } }
        : { ...base, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'kilo', data: { type: 'message', message: part.text } } } });
    } else if (part.type === 'tool' && info.role === 'assistant' && record(part.state) && typeof part.callID === 'string' && typeof part.tool === 'string') {
      const state = part.state;
      if (Object.keys(state).some(key => !toolStateFields.has(key))) { unknown(); continue; }
      const rawInput = state.input === undefined ? {} : state.input;
      if (!isJsonToolInput(rawInput)) { unknown(); continue; }
      const callId = `${id}:call`;
      items.push({
        ...base, id: callId, localId: callId, messageRole: 'event',
        raw: {
          role: 'agent',
          content: {
            type: 'acp', agentId: 'kilo',
            data: { type: 'tool-call', id: callId, callId: part.callID, name: part.tool, input: rawInput },
          },
        },
      });
      const output = state.status === 'completed' ? state.output : state.status === 'error' ? state.error : null;
      if (typeof output === 'string') items.push({ ...base, messageRole: 'event', raw: { role: 'agent', content: {
        type: 'acp', agentId: 'kilo', data: { type: 'tool-result', id, callId: part.callID, output: state.status === 'error' ? formatToolPolicyRefusal(output) : output,
          ...(state.status === 'error' ? { isError: true } : {}) },
      } } });
      else if (state.status !== 'pending' && state.status !== 'running') unknown();
    } else unknown();
  }
  if (parts.length === 0) return fallback();
  return { messageId, items, partial, partNames: parts.map(part => `${part.id}.json`) };
}

export async function readTranscript(store: KiloStore, session: KiloSession, signal: AbortSignal): Promise<KiloProjection> {
  if (!supportsKiloTranscript(store, session)) return { items: [unsupported(session.id, session.createdAtMs)], partial: true };
  const dirs = await resolveKiloSessionDirs(store, session);
  const ids = await messageIds(store, session, dirs);
  const projected = await mapWithConcurrency(ids, KILO_IO_CONCURRENCY, id => readMessage(store, session, id, signal, dirs), { signal: signal });
  const items: AgentExternalSessionTranscriptItem[] = [];
  let partial = false;
  for (const page of projected) {
    for (const item of page.items) items.push(item);
    partial ||= page.partial;
  }
  return { items, partial };
}

/**
 * Compute a deterministic lstat-only prefix digest over active messages up to
 * (lastMessageId, lastPartName) with concurrency-16 and zero message/part readFile calls.
 * Also reports any part files in part/<lastMessageId> strictly newer than lastPartName.
 */
export async function computeKiloPrefixStatDigest(params: Readonly<{
  store: KiloStore;
  session: KiloSession;
  activeIds: readonly string[];
  dirs: KiloConfinedDirs;
  lastMessageId: string | null;
  lastPartName: string | null;
  signal: AbortSignal;
}>): Promise<Readonly<{ digest: string; extraPartNamesInLastMsg: readonly string[]; missingLastMsg: boolean }>> {
  const { store, session, activeIds, dirs, lastMessageId, lastPartName, signal } = params;
  if (lastMessageId === null) {
    const hash = createHash('sha256').update('kilo:prefix:empty').digest('base64url');
    return { digest: hash, extraPartNamesInLastMsg: [], missingLastMsg: false };
  }
  const endIdx = activeIds.indexOf(lastMessageId);
  if (endIdx >= 0 && store.database) {
    // Compare the prefix inside the read transaction to catch same-tick edits.
    // The writer updates these completion and accounting fields after the text.
    const lastPartId = lastPartName?.slice(0, -5) ?? null;
    const hash = createHash('sha256').update('kilo:sqlite:prefix:v2\n');
    const rows = store.database.prepare(`
      SELECT m.id,
        CASE WHEN json_valid(m.data)
          THEN json_remove(m.data, '$.time.completed', '$.finish', '$.cost', '$.tokens')
          ELSE m.data END AS message,
        p.id AS partId, p.data AS part
      FROM message AS m
      JOIN message AS boundary ON boundary.id = ? AND boundary.session_id = m.session_id
      LEFT JOIN part AS p ON p.message_id = m.id AND p.session_id = m.session_id
        AND (m.id <> boundary.id OR ? IS NULL OR p.id <= ?)
      WHERE m.session_id = ? AND (m.time_created, m.id) <= (boundary.time_created, boundary.id)
        AND (? IS NULL OR m.id < ?)
      ORDER BY m.time_created, m.id, p.id
    `).iterate(lastMessageId, lastPartId, lastPartId, session.id, session.revert?.messageID ?? null, session.revert?.messageID ?? null);
    for (const row of rows) {
      signal.throwIfAborted();
      hash.update(JSON.stringify(row)).update('\n');
    }
    const extraPartNamesInLastMsg = lastPartId === null ? [] : store.database
      .prepare('SELECT id FROM part WHERE message_id = ? AND session_id = ? AND id > ? ORDER BY id')
      .all(lastMessageId, session.id, lastPartId)
      .flatMap(row => record(row) && isId(row.id) ? [`${row.id}.json`] : []);
    return { digest: hash.digest('base64url'), extraPartNamesInLastMsg, missingLastMsg: false };
  }
  if (endIdx < 0 || !dirs.messageDir) {
    return { digest: '', extraPartNamesInLastMsg: [], missingLastMsg: true };
  }
  const prefixIds = activeIds.slice(0, endIdx + 1);
  let extraPartNamesInLastMsg: string[] = [];

  const perMessage = await mapWithConcurrency(prefixIds, KILO_IO_CONCURRENCY, async (msgId) => {
    const msgStat = await statConfinedLeaf(dirs.messageDir!, `${msgId}.json`);
    const lines: string[] = [
      `m:${msgId}:${msgStat.info.dev}:${msgStat.info.ino}:${msgStat.info.size}:${msgStat.info.mtimeNs}:${msgStat.info.ctimeNs}`,
    ];
    if (!dirs.partRoot) {
      lines.push(`p:${msgId}:missing_root`);
      return lines.join('\n');
    }
    const files = await listKiloMessagePartFiles(dirs.partRoot, msgId);
    if (!files) {
      lines.push(`p:${msgId}:missing`);
      return lines.join('\n');
    }
    const { directory: partDir, names: validNames } = files;
    let includedNames = validNames;
    if (msgId === lastMessageId && lastPartName !== null) {
      includedNames = validNames.filter(name => name <= lastPartName);
      extraPartNamesInLastMsg = validNames.filter(name => name > lastPartName);
    }
    const partStats = await mapWithConcurrency(includedNames, KILO_IO_CONCURRENCY, async (name) => {
      const ps = await statConfinedLeaf(partDir, name);
      return `p:${msgId}/${name}:${ps.info.dev}:${ps.info.ino}:${ps.info.size}:${ps.info.mtimeNs}:${ps.info.ctimeNs}`;
    }, { signal: signal });
    for (const s of partStats) lines.push(s);
    return lines.join('\n');
  }, { signal: signal });

  const hash = createHash('sha256').update('kilo:prefix:v2\n');
  for (const entry of perMessage) hash.update(entry).update('\n');
  return { digest: hash.digest('base64url'), extraPartNamesInLastMsg, missingLastMsg: false };
}

export function searchText(item: AgentExternalSessionTranscriptItem): string | null {
  if (item.raw.role === 'user') return item.raw.content.text;
  const content = item.raw.content;
  if (!record(content) || !record(content.data)) return null;
  if (content.data.type === 'message' && typeof content.data.message === 'string') return content.data.message;
  return content.data.type === 'tool-result' && typeof content.data.output === 'string' ? content.data.output : null;
}
