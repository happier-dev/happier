import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import {
  createExternalSessionUnsupportedTranscriptItem,
  hashExternalSessionTranscriptPrefix,
  readJsonlFileForwardLines,
  scanJsonlTranscriptWindow,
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
  if (!record(value) || (value.type !== 'user' && value.type !== 'assistant')) return unsupported();
  for (const key in value) {
    if (key !== 'type' && key !== 'content' && key !== 'timestamp') return unsupported();
  }
  let text: string;
  if (typeof value.content === 'string') text = value.content;
  else if (Array.isArray(value.content)) {
    const pieces: string[] = [];
    for (const block of value.content) {
      if (!record(block)) return unsupported();
      if (block.type === 'text' && typeof block.text === 'string') {
        for (const key in block) {
          if (key !== 'type' && key !== 'text') return unsupported();
        }
        pieces.push(block.text);
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        // Native invocation arguments/name/id are metadata, never prose hits.
        for (const key in block) {
          if (key !== 'type' && key !== 'id' && key !== 'name' && key !== 'input') return unsupported();
        }
      } else return unsupported();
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
  let partial = false;
  const scan = await scanJsonlTranscriptWindow({
    direction: 'older', filePath, endOffsetBytes: params.endOffsetBytes, maxItems, maxSerializedBytes, signal,
    needsMore: () => rowsReversed.length < maxItems + 1,
    onPage(lines) {
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
        if (row) {
          partial ||= row.partial === true;
          rowsReversed.push(row);
        }
      }
    },
  });
  rowsReversed.reverse();
  return {
    rows: rowsReversed,
    partial: partial || scan.diagnostics.length > 0,
    reachedStart: scan.reachedBoundary,
    ...(scan.diagnostics.length ? { diagnostics: scan.diagnostics } : {}),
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
  let partial = false;
  const scan = await scanJsonlTranscriptWindow({
    direction: 'newer', filePath, startOffsetBytes: params.startOffsetBytes, fileSize, maxItems, maxSerializedBytes, signal,
    needsMore: () => rows.length < maxItems + 1,
    onLine(line) {
      signal.throwIfAborted();
      const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
      if (row) {
        partial ||= row.partial === true;
        rows.push(row);
      }
    },
  });
  return {
    rows,
    partial: partial || scan.truncated || scan.diagnostics.length > 0,
    reachedEnd: scan.reachedBoundary,
    ...(scan.diagnostics.length ? { diagnostics: scan.diagnostics } : {}),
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
  return hashExternalSessionTranscriptPrefix(count, index => rows[index]!.item);
}
