/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import { projectNativeJsonValueForTransport } from '../../protocol/strictJsonValue.js';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  type AgentExternalSessionTranscriptItem,
  type AgentExternalSessionsPageTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptResult,
  type AgentExternalSessionsResult,
  type AgentExternalSessionsTranscriptPage,
} from '../../externalSessions.js';
import { createExternalSessionNonTranscriptDiagnostic } from '../external/readDiagnostics.js';
import { fitAgentExternalSessionsTranscriptPage } from '../external/transcriptPage.js';
import { createExternalSessionUnsupportedTranscriptItem, isRecord } from './records.js';

export class OrderedChatBlobFormatError extends Error {
  constructor(readonly reason: string) { super(reason); }
}

function readVarint(bytes: Uint8Array, start: number): readonly [number, number] {
  let value = 0; let shift = 0; let index = start;
  while (index < bytes.length && shift <= 49) {
    const byte = bytes[index++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, index];
    shift += 7;
  }
  throw new OrderedChatBlobFormatError('root blob varint');
}

/** Ordered message blob ids: the root protobuf's repeated field 1, 32 bytes each. */
function readOrderedChatBlobMessageIds(root: Uint8Array): readonly string[] {
  const ids: string[] = [];
  let index = 0;
  while (index < root.length) {
    const [key, afterKey] = readVarint(root, index);
    const field = Math.floor(key / 8); const wire = key % 8;
    index = afterKey;
    if (wire === 0) { index = readVarint(root, index)[1]; continue; }
    if (wire === 1) { index += 8; continue; }
    if (wire === 5) { index += 4; continue; }
    if (wire !== 2) throw new OrderedChatBlobFormatError('root blob wire type');
    const [length, afterLength] = readVarint(root, index);
    const end = afterLength + length;
    if (end > root.length) throw new OrderedChatBlobFormatError('root blob length');
    if (field === 1) {
      if (length !== 32) throw new OrderedChatBlobFormatError('message reference length');
      ids.push(Buffer.from(root.subarray(afterLength, end)).toString('hex'));
    }
    index = end;
  }
  if (index !== root.length) throw new OrderedChatBlobFormatError('root blob trailing bytes');
  return ids;
}

export function createOrderedChatBlobIndex(readBlob: (id: string) => Uint8Array, rootBlobId: string) {
  const messageIds = readOrderedChatBlobMessageIds(readBlob(rootBlobId));
  return {
    messageIds,
    readMessage(id: string): unknown {
      try { return JSON.parse(Buffer.from(readBlob(id)).toString('utf8')) as unknown; } catch { return undefined; }
    },
  };
}

/** Fingerprint an ordered prefix of stable native chat record IDs. */
export const hashOrderedChatRecordPrefix = (ids: readonly string[], end: number) => createHash('sha256').update(ids.slice(0, end).join(',')).digest('base64url');

/** An unchanged native snapshot only proves idleness after its full tail was delivered. */
export function isOrderedChatSnapshotTailCurrent(
  previousSnapshot: string, currentSnapshot: string, atEnd: boolean | undefined,
): boolean {
  return atEnd === true && previousSnapshot === currentSnapshot;
}

export function verifyOrderedChatRecordPrefix(
  ids: readonly string[], cursor: Readonly<{ position: number; prefix: string }>, settled = ids.length,
): boolean {
  return cursor.position <= settled && hashOrderedChatRecordPrefix(ids, cursor.position) === cursor.prefix;
}

export type OrderedChatBlobMessage = Readonly<{ items: readonly AgentExternalSessionTranscriptItem[]; textParts: readonly Readonly<{ id: string; text: string; position: number }>[]; partial: boolean }>;

/**
 * Maps one AI-SDK style message. System prompts and reasoning are not
 * transcript body text; any other unknown shape becomes an unsupported row.
 */
export function projectOrderedChatBlobMessage(agentId: string, value: unknown, itemId: string, createdAtMs: number): OrderedChatBlobMessage {
  const unsupported = (): OrderedChatBlobMessage => ({ partial: true, textParts: [],
    items: [createExternalSessionUnsupportedTranscriptItem({ agentId, id: itemId, createdAtMs })] });
  if (!isRecord(value) || typeof value.role !== 'string') return unsupported();
  if (value.role === 'system') return { items: [], textParts: [], partial: false };
  const parts: readonly unknown[] = typeof value.content === 'string' ? [{ type: 'text', text: value.content }]
    : Array.isArray(value.content) ? value.content : [];
  if (!Array.isArray(value.content) && typeof value.content !== 'string') return unsupported();
  const items: AgentExternalSessionTranscriptItem[] = [];
  const textParts: Array<OrderedChatBlobMessage['textParts'][number]> = [];
  let partial = false;
  parts.forEach((part, index) => {
    const id = parts.length === 1 ? itemId : `${itemId}:${index}`;
    if (!isRecord(part) || typeof part.type !== 'string') { partial = true; items.push(...unsupported().items.map((item) => ({ ...item, id }))); return; }
    if (part.type === 'text' && typeof part.text === 'string' && (value.role === 'user' || value.role === 'assistant')) {
      textParts.push({ id, text: part.text, position: items.length });
      items.push(value.role === 'user'
        ? { id, createdAtMs, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text: part.text } } }
        : { id, createdAtMs, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId, data: { type: 'message', message: part.text } } } });
      return;
    }
    if (part.type === 'reasoning' && value.role === 'assistant') return;
    if (part.type === 'tool-call' && value.role === 'assistant' && typeof part.toolCallId === 'string' && typeof part.toolName === 'string') {
      items.push({ id, createdAtMs, messageRole: 'event', raw: { role: 'agent', content: { type: 'acp', agentId,
        data: { type: 'tool-call', callId: part.toolCallId, name: part.toolName, input: isRecord(part.args) ? projectNativeJsonValueForTransport(part.args) : {} } } } });
      return;
    }
    if (part.type === 'tool-result' && value.role === 'tool' && typeof part.toolCallId === 'string' && typeof part.result === 'string') {
      items.push({ id, createdAtMs, messageRole: 'event', raw: { role: 'agent', content: { type: 'acp', agentId,
        data: { type: 'tool-result', callId: part.toolCallId, output: part.result } } } });
      return;
    }
    partial = true;
    items.push(...unsupported().items.map((item) => ({ ...item, id })));
  });
  return { items, textParts, partial };
}

/** A settled native chat snapshot whose records can be projected on demand. */
export type OrderedChatRecordSnapshot = Readonly<{
  total: number;
  cursor: (position: number, atEnd: boolean) => string;
  readMessage: (index: number) => Pick<OrderedChatBlobMessage, 'items' | 'partial'>;
  overflowMessage: string;
}>;

type OrderedChatRecordWindow = OrderedChatRecordSnapshot & Readonly<{
  request: Pick<AgentExternalSessionsPageTranscriptRequest, 'maxItems' | 'maxSerializedBytes' | 'signal'>;
  position?: number;
}>;

type BuildOrderedChatRecordWindow<T> = (input: Readonly<{
  items: readonly AgentExternalSessionTranscriptItem[];
  cursor: () => string;
  hasMore: boolean;
  recordsRead: number;
  diagnostics?: AgentExternalSessionsTranscriptPage['diagnostics'];
}>) => T;

function orderedWindowDiagnostics(count: number): AgentExternalSessionsTranscriptPage['diagnostics'] {
  return count ? [{ code: 'unsupported_native_record', severity: 'required', count, positions: [] }] : undefined;
}

/** Pages whole native messages without cutting a multi-part message across cursors. */
export function pageOrderedChatRecords(input: OrderedChatRecordWindow & Readonly<{
  request: Pick<AgentExternalSessionsPageTranscriptRequest, 'direction' | 'maxItems' | 'maxSerializedBytes' | 'signal'>;
}>): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  const tailCursor = input.cursor(input.total, true);
  return readOrderedChatRecordWindow(input, input.request.direction !== 'newer', ({ items, cursor, hasMore, diagnostics }) => ({
    items,
    nextCursor: hasMore ? cursor() : null,
    tailCursor,
    hasMore,
    ...(diagnostics ? { diagnostics } : {}),
  }));
}

/** Reads the bounded forward range following a vendor-verified cursor. */
export function readAfterOrderedChatRecords(input: OrderedChatRecordWindow & Readonly<{
  request: Pick<AgentExternalSessionsReadAfterTranscriptRequest, 'maxItems' | 'maxSerializedBytes' | 'signal'>;
  position: number;
  boundary: string;
  /** The source's native root changed without appending and must replace its prior cursor. */
  renewTail?: boolean;
  /** The source cannot continue after a required unsupported-record diagnostic. */
  failOnUnsupportedRecord?: boolean;
}>): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>> {
  if (input.position === input.total && !input.renewTail) return Promise.resolve({ ok: true, value: { outcome: 'already_current' } });
  return readOrderedChatRecordWindow<AgentExternalSessionsReadAfterTranscriptResult>(input, false, ({
    items, cursor, hasMore, recordsRead, diagnostics,
  }) => {
    if (diagnostics && input.failOnUnsupportedRecord && recordsRead > 0) {
      return { outcome: 'read_failed', diagnostics };
    }
    const advanceDiagnostics = diagnostics ?? (items.length === 0 ? [
      recordsRead > 0
        ? createExternalSessionNonTranscriptDiagnostic([], recordsRead)
        : { code: 'native_frontier_renewed', severity: 'benign' as const, count: 1, positions: [] },
    ] : undefined);
    return {
      outcome: 'advanced',
      items,
      nextCursor: cursor(),
      boundary: input.boundary,
      hasMore,
      ...(advanceDiagnostics ? { diagnostics: advanceDiagnostics } : {}),
    };
  });
}

async function readOrderedChatRecordWindow<T>(
  input: OrderedChatRecordWindow,
  older: boolean,
  build: BuildOrderedChatRecordWindow<T>,
): Promise<AgentExternalSessionsResult<T>> {
  const { request, total, position, readMessage, overflowMessage } = input;
  const encode = (offset: number) => input.cursor(offset, offset === total);
  const maxMessages = Math.max(1, request.maxItems);
  const rangeEnd = older ? position ?? total : Math.min(total, (position ?? 0) + maxMessages);
  const rangeStart = older ? Math.max(0, rangeEnd - maxMessages) : position ?? 0;
  const envelopeBytes = Buffer.byteLength(JSON.stringify({
    ok: true as const,
    value: build({ items: [], cursor: () => encode(older ? rangeStart : rangeEnd),
      hasMore: true, recordsRead: 0, diagnostics: orderedWindowDiagnostics(total) }),
  }), 'utf8');

  const selected: Array<ReturnType<typeof readMessage>> = [];
  let itemsBytes = 0;
  let totalItemCount = 0;
  const stepCount = rangeEnd - rangeStart;
  for (let step = 0; step < stepCount; step += 1) {
    request.signal.throwIfAborted();
    const i = older ? rangeEnd - 1 - step : rangeStart + step;
    const decoded = readMessage(i);
    if (totalItemCount + decoded.items.length > request.maxItems) {
      if (selected.length === 0) return createAgentExternalSessionsProducerOverflowFailure(overflowMessage);
      break;
    }
    let sliceBytes = 0;
    for (const item of decoded.items) sliceBytes += Buffer.byteLength(JSON.stringify(item), 'utf8');
    const commaBytes = decoded.items.length === 0 ? 0 : (totalItemCount > 0 ? decoded.items.length : decoded.items.length - 1);
    if (selected.length > 0 && envelopeBytes + itemsBytes + commaBytes + sliceBytes > request.maxSerializedBytes) break;
    selected.push(decoded);
    itemsBytes += commaBytes + sliceBytes;
    totalItemCount += decoded.items.length;
  }

  // Selection is in boundary-first order. The shared fitter removes the
  // farthest group and preserves each native message's complete projection.
  const value = await fitAgentExternalSessionsTranscriptPage({
    start: 0,
    end: selected.length,
    direction: 'newer',
    maxSerializedBytes: request.maxSerializedBytes,
    build(_start, count) {
      const cursorPosition = older ? rangeEnd - count : rangeStart + count;
      const records = selected.slice(0, count);
      if (older) records.reverse();
      const items = records.flatMap(record => record.items);
      const diagnostics = orderedWindowDiagnostics(records.filter(record => record.partial).length);
      return build({ items, cursor: () => encode(cursorPosition),
        hasMore: older ? cursorPosition > 0 : cursorPosition < total, recordsRead: count, diagnostics });
    },
  });
  return value ? { ok: true, value } : createAgentExternalSessionsProducerOverflowFailure(overflowMessage);
}
