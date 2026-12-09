import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import {
  createExternalSessionUnsupportedTranscriptItem,
  readJsonlFileBackwardPage,
  readJsonlFileForwardLines,
  type JsonlSourceDiagnostic,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { grokFileWithStat, GrokSourceError, readGrokSummary, record, type GrokSession } from './source.js';

export type GrokTranscriptRow = Readonly<{
  item: AgentExternalSessionTranscriptItem;
  text?: string;
  partial?: boolean;
  startOffsetBytes: number;
  endOffsetBytes: number;
}>;

/** Both content search and transcript reads use this exact native projection.
 * XML-looking user text is not evidence of an injected envelope. Keep it
 * verbatim instead of applying upstream's generic hidden-tag/preview stripping. */
export function decodeGrokRecord(value: unknown, offset: number, endOffsetBytes = offset): GrokTranscriptRow | null {
  const id = `grok:byte:${offset}`;
  const createdAtMs = record(value) ? parseTimestampMs(value.timestamp) ?? 0 : 0;
  const unsupported = (): GrokTranscriptRow => ({
    partial: true,
    startOffsetBytes: offset,
    endOffsetBytes,
    item: createExternalSessionUnsupportedTranscriptItem({ agentId: 'grok', id, createdAtMs }),
  });
  if (!record(value) || !['user', 'assistant'].includes(String(value.type))
    || Object.keys(value).some(key => !['type', 'content', 'timestamp'].includes(key))) return unsupported();
  let text: string;
  if (typeof value.content === 'string') text = value.content;
  else if (Array.isArray(value.content)) {
    const pieces: string[] = [];
    for (const block of value.content) {
      if (!record(block)) return unsupported();
      if (block.type === 'text' && typeof block.text === 'string' && Object.keys(block).every(key => key === 'type' || key === 'text')) pieces.push(block.text);
      // Native invocation arguments/name/id are metadata, never prose hits.
      else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string'
        && Object.keys(block).every(key => ['type', 'id', 'name', 'input'].includes(key))) continue;
      else return unsupported();
    }
    text = pieces.join('\n');
  } else return unsupported();
  if (!text) return null;
  const user = value.type === 'user';
  return {
    text,
    startOffsetBytes: offset,
    endOffsetBytes,
    item: {
      id, createdAtMs, messageRole: user ? 'user' : 'agent',
      raw: user
        ? { role: 'user', content: { type: 'text', text } }
        : { role: 'agent', content: { type: 'acp', agentId: 'grok', data: { type: 'message', message: text } } },
    },
  };
}

export function grokFileIdentity(info: BigIntStats): string {
  return `${info.dev.toString()}:${info.ino.toString()}:${info.birthtimeNs.toString()}`;
}
export function grokFileSnapshot(info: BigIntStats): string {
  return `${grokFileIdentity(info)}:${info.size.toString()}:${info.mtimeNs.toString()}:${info.ctimeNs.toString()}`;
}

export async function openGrokHistoryFile(root: string, session: GrokSession, physicalRoot: string) {
  try {
    return await grokFileWithStat(root, session, 'chat_history.jsonl', physicalRoot);
  } catch (error) {
    // Missing bodies within available storage are authoritative absence;
    // unavailable storage and missing/unreadable sidecars are failed reads.
    if (record(error) && error.code === 'ENOENT' && (await stat(physicalRoot).catch(() => null))?.isDirectory()) {
      throw new GrokSourceError('candidate_not_found');
    }
    throw error;
  }
}

/** Bounded backward page scan using readJsonlFileBackwardPage (stateless per line). */
export async function readGrokBackwardPage(params: Readonly<{
  filePath: string;
  endOffsetBytes: number;
  maxItems: number;
  maxSerializedBytes: number;
  signal: AbortSignal;
}>): Promise<Readonly<{
  rows: GrokTranscriptRow[];
  partial: boolean;
  reachedStart: boolean;
  diagnostics?: readonly JsonlSourceDiagnostic[];
}>> {
  const { filePath, maxItems, maxSerializedBytes, signal } = params;
  const rowsReversed: GrokTranscriptRow[] = [];
  const diagnostics: JsonlSourceDiagnostic[] = [];
  let partial = false;
  let end = params.endOffsetBytes;
  let reachedStart = end <= 0;
  let chunkBytes = Math.min(Math.max(64 * 1024, maxSerializedBytes), 512 * 1024);

  while (end > 0 && rowsReversed.length < maxItems + 1) {
    signal.throwIfAborted();
    const page = await readJsonlFileBackwardPage({
      filePath,
      endOffsetBytes: end,
      maxBytes: chunkBytes,
      maxItems: Math.max(maxItems * 2, 32),
      includeMalformedRecords: true,
      signal,
    });
    if (page.diagnostics?.length) {
      partial = true;
      diagnostics.push(...page.diagnostics);
    }
    for (let i = page.items.length - 1; i >= 0; i--) {
      const line = page.items[i]!;
      const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
      if (row) {
        partial ||= row.partial === true;
        rowsReversed.push(row);
      }
    }
    reachedStart = page.reachedStart;
    if (page.nextEndOffsetBytes >= end || reachedStart) break;
    end = page.nextEndOffsetBytes;
    chunkBytes = Math.min(chunkBytes * 2, 1024 * 1024);
  }
  rowsReversed.reverse();
  return {
    rows: rowsReversed,
    partial,
    reachedStart,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

/** Bounded forward page scan using readJsonlFileForwardLines (stateless per line). */
export async function readGrokForwardPage(params: Readonly<{
  filePath: string;
  startOffsetBytes: number;
  fileSize: number;
  maxItems: number;
  maxSerializedBytes: number;
  signal: AbortSignal;
}>): Promise<Readonly<{
  rows: GrokTranscriptRow[];
  partial: boolean;
  reachedEnd: boolean;
  diagnostics?: readonly JsonlSourceDiagnostic[];
}>> {
  const { filePath, fileSize, maxItems, maxSerializedBytes, signal } = params;
  const rows: GrokTranscriptRow[] = [];
  const diagnostics: JsonlSourceDiagnostic[] = [];
  let partial = false;
  let offset = params.startOffsetBytes;
  let reachedEnd = offset >= fileSize;
  let chunkBytes = Math.min(Math.max(64 * 1024, maxSerializedBytes), 512 * 1024);

  while (offset < fileSize && rows.length < maxItems + 1) {
    signal.throwIfAborted();
    const remaining = fileSize - offset;
    const scan = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: offset,
      maxBytes: Math.max(1, Math.min(remaining, chunkBytes)),
      maxItems: Math.max(maxItems * 2, 32),
      maxOversizeLineBytes: Math.max(1, remaining),
      signal,
      onDiagnostic(d) { partial = true; diagnostics.push(d); },
      onLine(line) {
        signal.throwIfAborted();
        const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
        if (row) {
          partial ||= row.partial === true;
          rows.push(row);
        }
      },
    });
    if (scan.truncated) partial = true;
    reachedEnd = scan.reachedEnd;
    if (scan.nextOffsetBytes <= offset || reachedEnd) break;
    offset = scan.nextOffsetBytes;
    chunkBytes = Math.min(chunkBytes * 2, 1024 * 1024);
  }
  return {
    rows,
    partial,
    reachedEnd,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

export async function readGrokTranscript(root: string, session: GrokSession, signal: AbortSignal, preResolvedRoot?: string) {
  const physicalRoot = preResolvedRoot ?? root;
  const { path, info: before } = await openGrokHistoryFile(root, session, physicalRoot);
  await readGrokSummary(root, session, preResolvedRoot);
  const size = Number(before.size);
  const rows: GrokTranscriptRow[] = [];
  let partial = false;
  const page = await readJsonlFileForwardLines({ filePath: path, offsetBytes: 0,
    maxBytes: Math.max(1, size), maxItems: Math.max(1, size), maxOversizeLineBytes: Math.max(1, size),
    signal,
    onDiagnostic: () => { partial = true; },
    onLine(line) { signal.throwIfAborted(); const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
      if (row) { rows.push(row); partial ||= row.partial === true; } },
  });
  signal.throwIfAborted();
  if (grokFileSnapshot(before) !== grokFileSnapshot(await stat(path, { bigint: true }))) throw new GrokSourceError('source_invalid');
  return { rows, ...(page.diagnostics ? { diagnostics: page.diagnostics } : {}), partial: partial || page.truncated || !page.reachedEnd, identity: grokFileIdentity(before) };
}

/** Includes every normalized item (legacy v1 cursor fallback). */
export function grokPrefix(rows: readonly GrokTranscriptRow[], count: number): string {
  const hash = createHash('sha256');
  for (let index = 0; index < count; index++) hash.update(JSON.stringify(rows[index]!.item)).update('\n');
  return hash.digest('base64url');
}
