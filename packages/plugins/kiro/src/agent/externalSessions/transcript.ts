import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import {
  createExternalSessionUnsupportedTranscriptItem,
  readJsonlFileBackwardPage,
  readJsonlFileForwardLines,
  type JsonlSourceDiagnostic,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isRecord, parseTimestampMs } from '@happier-dev/plugin-sdk';
import { confinedKiroFileWithStat, digest, readKiroMetadata, type KiroMetadata } from './source.js';

export type KiroVisibleRow = Readonly<{
  item: AgentExternalSessionTranscriptItem;
  text: string;
  startOffsetBytes: number;
  endOffsetBytes: number;
  indexInLine: number;
  totalInLine: number;
}>;

export type KiroFileSnapshot = Readonly<{
  filePath: string;
  fileIdentity: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
}>;

export type KiroTranscript = Awaited<ReturnType<typeof readKiroTranscript>>;

function knownKeys(record: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(record).every(key => allowed.includes(key));
}

export function kiroFileIdentity(filePath: string, info: BigIntStats): string {
  return digest(`${filePath}:${info.dev.toString()}:${info.ino.toString()}:${info.birthtimeNs.toString()}`);
}

export function kiroFileSnapshot(filePath: string, info: BigIntStats): KiroFileSnapshot {
  return {
    filePath,
    fileIdentity: kiroFileIdentity(filePath, info),
    size: Number(info.size),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
  };
}

function decodeKiroRecordLine(
  id: string,
  record: unknown,
  startOffsetBytes: number,
  endOffsetBytes: number,
  fallbackTime: number,
  tools: Map<string, string>,
  trackMissingTools: boolean,
): Readonly<{ rows: KiroVisibleRow[]; partial: boolean; missingToolUse: boolean }> {
  const pendingRows: Array<{ item: AgentExternalSessionTranscriptItem; text: string }> = [];
  let partial = false;
  let missingToolUse = false;
  const rowId = `kiro-chat-v1:${id}:${startOffsetBytes}`;
  const data = isRecord(record) && isRecord(record.data) ? record.data : null;
  const timestamp = data && isRecord(data.meta) ? parseTimestampMs(data.meta.timestamp) ?? fallbackTime : fallbackTime;
  const unsupported = (itemId: string) => {
    partial = true;
    pendingRows.push({ item: createExternalSessionUnsupportedTranscriptItem({ agentId: 'kiro', id: itemId, createdAtMs: timestamp }), text: '' });
  };
  if (!isRecord(record) || record.version !== 'v1' || !knownKeys(record, ['version', 'kind', 'data'])
    || !data || !knownKeys(data, ['content', 'meta']) || !Array.isArray(data.content)
    || (data.meta !== undefined && (!isRecord(data.meta) || !knownKeys(data.meta, ['timestamp'])))
    || !['Prompt', 'AssistantMessage', 'ToolResults'].includes(String(record.kind))) {
    unsupported(rowId);
  } else {
    let index = 0;
    for (const block of data.content) {
      const itemId = `${rowId}:${index++}`;
      if (!isRecord(block) || !knownKeys(block, ['kind', 'data'])) { unsupported(itemId); continue; }
      if (block.kind === 'thinking') continue;
      if (block.kind === 'text' && typeof block.data === 'string' && record.kind !== 'ToolResults') {
        const text = block.data;
        pendingRows.push({
          text,
          item: record.kind === 'Prompt'
            ? { id: itemId, createdAtMs: timestamp, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text } } }
            : { id: itemId, createdAtMs: timestamp, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'kiro', data: { type: 'message', message: text } } } },
        });
      } else if (block.kind === 'toolUse' && record.kind === 'AssistantMessage' && isRecord(block.data)
        && knownKeys(block.data, ['toolUseId', 'name', 'input'])
        && typeof block.data.toolUseId === 'string' && typeof block.data.name === 'string') {
        const callId = block.data.toolUseId;
        const name = block.data.name;
        tools.set(callId, name);
        pendingRows.push({
          text: '',
          item: {
            id: itemId, createdAtMs: timestamp, messageRole: 'event',
            raw: { role: 'agent', content: { type: 'acp', agentId: 'kiro', data: { type: 'tool-call', callId, name, input: {} } } },
          },
        });
      } else if (block.kind === 'toolResult' && record.kind === 'ToolResults' && isRecord(block.data)
        && knownKeys(block.data, ['toolUseId', 'content'])
        && typeof block.data.toolUseId === 'string' && Array.isArray(block.data.content)) {
        if (!tools.has(block.data.toolUseId)) {
          if (trackMissingTools) {
            missingToolUse = true;
          }
          unsupported(itemId);
          continue;
        }
        const text: string[] = [];
        let unknown = false;
        for (const result of block.data.content) {
          if (isRecord(result) && knownKeys(result, ['kind', 'data']) && result.kind === 'text' && typeof result.data === 'string') text.push(result.data);
          else if (isRecord(result) && knownKeys(result, ['kind', 'data']) && result.kind === 'json') text.push(JSON.stringify(result.data));
          else unknown = true;
        }
        const output = text.join('\n');
        pendingRows.push({
          text: output,
          item: {
            id: itemId, createdAtMs: timestamp, messageRole: 'event',
            raw: { role: 'agent', content: { type: 'acp', agentId: 'kiro', data: { type: 'tool-result', callId: block.data.toolUseId, output } } },
          },
        });
        if (unknown) unsupported(`${itemId}:unsupported`);
      } else unsupported(itemId);
    }
  }
  const totalInLine = pendingRows.length;
  const rows: KiroVisibleRow[] = pendingRows.map((entry, indexInLine) => ({
    ...entry,
    startOffsetBytes,
    endOffsetBytes,
    indexInLine,
    totalInLine,
  }));
  return { rows, partial, missingToolUse };
}

/** The v1 chat-store projection is deliberately independent of the ACP runtime.
 * Tool arguments and private reasoning never become searchable text. */
export async function readKiroTranscript(
  root: string,
  id: string,
  signal: AbortSignal,
  preloadedMetadata?: KiroMetadata,
) {
  const metadata = preloadedMetadata ?? await readKiroMetadata(root, id, signal);
  const transcriptPath = join(root, `${id}.jsonl`);
  let confined: Readonly<{ physical: string; info: BigIntStats }> | null;
  try {
    confined = await confinedKiroFileWithStat(root, transcriptPath, signal);
  } catch (error) {
    if (isRecord(error) && error.code === 'candidate_not_found') confined = null;
    else throw error;
  }
  // Native metadata can precede the first turn. Search remains partial until
  // the body file exists; transcript admission must not claim complete history.
  if (!confined) return { metadata, rows: [] as KiroVisibleRow[], partial: true, missing: true as const, snapshot: null, diagnostics: undefined };
  const filePath = confined.physical;
  const snapshot = kiroFileSnapshot(filePath, confined.info);
  const tools = new Map<string, string>();
  const rows: KiroVisibleRow[] = [];
  let partial = false;
  const fallbackTime = parseTimestampMs(metadata.record.created_at) ?? 0;
  const scan = await readJsonlFileForwardLines({
    filePath, offsetBytes: 0,
    maxBytes: Math.max(1, snapshot.size), maxItems: Math.max(1, snapshot.size),
    maxOversizeLineBytes: Math.max(1, snapshot.size),
    signal,
    onDiagnostic() { partial = true; },
    onLine(line) {
      signal.throwIfAborted();
      const decoded = decodeKiroRecordLine(id, line.value, line.startOffsetBytes, line.endOffsetBytes, fallbackTime, tools, false);
      if (decoded.partial) partial = true;
      for (const row of decoded.rows) rows.push(row);
    },
  });
  signal.throwIfAborted();
  if (!scan.reachedEnd || scan.truncated || scan.diagnostics?.length) partial = true;
  return { metadata, rows, partial, missing: false as const, snapshot, diagnostics: scan.diagnostics };
}

/** Bounded backward window scan for pageTranscript(direction='older').
 * Falls back (returns null) if an in-window ToolResults references a toolUseId
 * declared before the window, so tools.has(toolUseId) remains 100% exact. */
export async function readKiroBackwardWindow(params: Readonly<{
  filePath: string;
  id: string;
  fallbackTime: number;
  endOffsetBytes: number;
  itemOffsetInLine: number;
  maxItems: number;
  maxSerializedBytes: number;
  signal: AbortSignal;
}>): Promise<Readonly<{
  rows: KiroVisibleRow[];
  partial: boolean;
  reachedStart: boolean;
  diagnostics?: readonly JsonlSourceDiagnostic[];
}> | null> {
  const { filePath, id, fallbackTime, maxItems, maxSerializedBytes, signal } = params;
  const diagnostics: JsonlSourceDiagnostic[] = [];
  let partial = false;
  let end = params.endOffsetBytes;
  let reachedStart = end <= 0;

  const collectedLines: Array<{ value: unknown; startOffsetBytes: number; endOffsetBytes: number; limitRows?: number }> = [];
  if (params.itemOffsetInLine > 0) {
    const single = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: params.endOffsetBytes,
      maxBytes: Math.max(64 * 1024, maxSerializedBytes),
      maxItems: 1,
      signal,
      onDiagnostic(d) { partial = true; diagnostics.push(d); },
    });
    const line = single.items[0];
    if (line) {
      collectedLines.push({
        value: line.value,
        startOffsetBytes: line.startOffsetBytes,
        endOffsetBytes: line.endOffsetBytes,
        limitRows: params.itemOffsetInLine,
      });
    }
  }

  let estimatedRows = params.itemOffsetInLine;
  let readChunkBytes = Math.min(Math.max(64 * 1024, maxSerializedBytes), 512 * 1024);

  while (end > 0 && estimatedRows < maxItems + 8) {
    signal.throwIfAborted();
    const page = await readJsonlFileBackwardPage({
      filePath,
      endOffsetBytes: end,
      maxBytes: readChunkBytes,
      maxItems: Math.max(maxItems * 2, 32),
      includeMalformedRecords: true,
      signal,
    });
    if (page.diagnostics?.length) {
      partial = true;
      diagnostics.push(...page.diagnostics);
    }
    if (page.items.length > 0) {
      // page.items are oldest-first; prepend them before earlier collected (newer) lines
      const batch = page.items.map(item => ({
        value: item.value,
        startOffsetBytes: item.startOffsetBytes,
        endOffsetBytes: item.endOffsetBytes,
      }));
      collectedLines.unshift(...batch);
      estimatedRows += batch.length;
    }
    reachedStart = page.reachedStart;
    if (page.nextEndOffsetBytes >= end || reachedStart) break;
    end = page.nextEndOffsetBytes;
    readChunkBytes = Math.min(readChunkBytes * 2, 1024 * 1024);
  }

  // Decode all collected lines in chronological order to resolve intra-window tools
  const tools = new Map<string, string>();
  const rows: KiroVisibleRow[] = [];
  for (const line of collectedLines) {
    const decoded = decodeKiroRecordLine(
      id,
      line.value,
      line.startOffsetBytes,
      line.endOffsetBytes,
      fallbackTime,
      tools,
      !reachedStart,
    );
    if (decoded.missingToolUse && !reachedStart) {
      // A ToolResults references an earlier toolUse outside our backward window;
      // fall back to full forward scan to preserve exact tools.has(toolUseId).
      return null;
    }
    if (decoded.partial) partial = true;
    const slice = line.limitRows !== undefined ? decoded.rows.slice(0, line.limitRows) : decoded.rows;
    for (const row of slice) rows.push(row);
  }

  return {
    rows,
    partial,
    reachedStart,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

/** Bounded forward scan from byteOffset for readAfterTranscript & pageTranscript(direction='newer'). */
export async function readKiroForwardWindow(params: Readonly<{
  filePath: string;
  id: string;
  fallbackTime: number;
  startOffsetBytes: number;
  skipItemsInFirstLine: number;
  fileSize: number;
  maxItems: number;
  maxSerializedBytes: number;
  requireCompleteDiagnostics?: boolean;
  signal: AbortSignal;
}>): Promise<Readonly<{
  rows: KiroVisibleRow[];
  partial: boolean;
  reachedEnd: boolean;
  diagnostics?: readonly JsonlSourceDiagnostic[];
}> | null> {
  const { filePath, id, fallbackTime, fileSize, maxItems, maxSerializedBytes, signal } = params;
  const tools = new Map<string, string>();
  const rows: KiroVisibleRow[] = [];
  const diagnostics: JsonlSourceDiagnostic[] = [];
  let partial = false;
  let offset = params.startOffsetBytes;
  let reachedEnd = offset >= fileSize;
  let isFirstLine = true;
  let chunkBudget = Math.min(Math.max(64 * 1024, maxSerializedBytes * 2), 512 * 1024);

  while (offset < fileSize && (rows.length < maxItems + 1 || params.requireCompleteDiagnostics)) {
    signal.throwIfAborted();
    const remaining = fileSize - offset;
    const readBytes = params.requireCompleteDiagnostics ? remaining : Math.min(remaining, chunkBudget);
    let missingToolUse = false;
    const scan = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: offset,
      maxBytes: Math.max(1, readBytes),
      maxItems: params.requireCompleteDiagnostics ? Math.max(1, remaining) : Math.max(maxItems * 2, 32),
      maxOversizeLineBytes: Math.max(1, remaining),
      signal,
      onDiagnostic(d) { partial = true; diagnostics.push(d); },
      onLine(line) {
        if (missingToolUse) return;
        signal.throwIfAborted();
        const decoded = decodeKiroRecordLine(
          id,
          line.value,
          line.startOffsetBytes,
          line.endOffsetBytes,
          fallbackTime,
          tools,
          params.startOffsetBytes > 0,
        );
        if (decoded.missingToolUse && params.startOffsetBytes > 0) {
          missingToolUse = true;
          return;
        }
        if (decoded.partial) partial = true;
        const startIdx = isFirstLine ? params.skipItemsInFirstLine : 0;
        isFirstLine = false;
        for (let i = startIdx; i < decoded.rows.length; i++) rows.push(decoded.rows[i]!);
      },
    });
    if (missingToolUse) return null;
    if (scan.truncated) partial = true;
    reachedEnd = scan.reachedEnd;
    if (scan.nextOffsetBytes <= offset || reachedEnd) break;
    offset = scan.nextOffsetBytes;
    chunkBudget = Math.min(chunkBudget * 2, 1024 * 1024);
  }

  return {
    rows,
    partial,
    reachedEnd,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
  };
}

/** Prefix digest is source integrity evidence for append vs rewrite (v1 cursor fallback). */
export function kiroPrefixIdentity(transcript: KiroTranscript, end: number) {
  // Metadata titles/activity can change on every turn without replacing the
  // body. Only the actual visible prefix determines append continuity.
  return digest(JSON.stringify(transcript.rows.slice(0, end).map(({ item, text }) => ({ item, text }))));
}
