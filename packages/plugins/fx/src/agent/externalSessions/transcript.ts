import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { open as openFile, readFile, stat, type FileHandle } from 'node:fs/promises';
import { createExternalSessionUnsupportedTranscriptItem, readJsonlFileForwardLines, type JsonlForwardLine, type JsonlSourceDiagnostic } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';

import { readFxJournalFrame, readFxJournalHeader } from './journal.js';
import { FX_JOURNAL_BLOBS } from './layout.js';
import { FX_IO_CONCURRENCY, fxFile, fxSidecarWitness, FxSourceError, isFxRecord as isRecord, readFxMetadata,
  readFxSessionBlob, resolveFxSessionStore, type FxSessionStore } from './source.js';
import { fxImageUnavailable, fxJournalToolImageBlob, readFxToolImages, readFxUserImages } from './images.js';

const BOUNDARY_WITNESS_BYTES = 8192;

async function readHandleRange(handle: FileHandle, offset: number, length: number, signal: AbortSignal): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  signal.throwIfAborted();
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

async function computeEventsWitness(handle: FileHandle, size: number, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  hash.update(String(size)).update('\0');
  if (size > 0) {
    if (size <= BOUNDARY_WITNESS_BYTES * 2) {
      hash.update(await readHandleRange(handle, 0, size, signal));
    } else {
      hash.update(await readHandleRange(handle, 0, BOUNDARY_WITNESS_BYTES, signal));
      hash.update('\0');
      hash.update(await readHandleRange(handle, size - BOUNDARY_WITNESS_BYTES, BOUNDARY_WITNESS_BYTES, signal));
    }
  }
  return hash.digest('base64url');
}

export type FxTranscriptRow = Readonly<{ item: AgentExternalSessionTranscriptItem & Readonly<{ createdAtMs: number }>; text?: string; unsupported?: true;
  images?: unknown; imageWitness?: string; partial?: boolean; imageUnavailableItem?: AgentExternalSessionTranscriptItem;
  result?: Readonly<{ handle: string; callId: string; failed: boolean; imageHandle?: unknown }> }>;

// Exact v0.0.14 ConversationEvent payload fields. Unknown fields may carry
// new branch/content meaning and cannot be silently treated as old frames.
const FRAME_FIELDS = new Set(['schema_version', 'seq', 'timestamp_ms', 'event']);
const EVENT_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = Object.fromEntries(Object.entries({
  user: ['text', 'images', 'work_id'],
  assistant: ['text', 'provider_replay', 'standalone_response'],
  steering: ['text'],
  tool_call: ['call_id', 'tool_name', 'arguments_json', 'argument_integrity', 'provisional_id', 'provider_result', 'final_identity', 'provenance'],
  tool_result: ['call_id', 'tool_name', 'status', 'artifact_ref', 'tool_image_handle', 'output_bytes', 'stored_bytes', 'completeness',
    'preview', 'provider_native', 'review_feedback', 'created_at_ms', 'permission_feedback', 'committed_file_presentation',
    'command_replay_ref', 'command_replay_bytes', 'command_process_presentation', 'terminal_action_presentation'],
  context_checkpoint: ['covers_through_seq', 'summary'],
  turn_completed: ['files', 'turn_summary'],
  interrupted: ['reason', 'partial_text', 'command_replay_ref', 'command_replay_bytes', 'command_artifact_ref', 'files', 'turn_summary', 'cancellation_origin'],
}).map(([kind, fields]) => [kind, new Set(fields)]));

// Only journal records confirmed to leave the displayed conversation unchanged.
const FX_JOURNAL_BOOKKEEPING = new Set(['set', 'closed', 'snapshot', 'child_spawned', 'child_finished',
  'input_accepted', 'input_delivered', 'input_withdrawn', 'turn_cancelling']);
const FX_JOURNAL_ITEM_BOOKKEEPING = new Set(['recovery', 'model_recovery', 'own_resend', 'turn_closing', 'workspace_capture',
  'author', 'child_report', 'tool_running', 'assistant_running', 'context_note', 'runtime_context', 'toolbox_menu',
  'toolbox_noted', 'turn_effort', 'model_call', 'tool_display_output', 'file_review']);

class FxReplayYield extends Error {}

function textRow(seq: number, createdAtMs: number, text: string, user = false): FxTranscriptRow {
  return { text, item: { id: `fx:${seq}`, createdAtMs, messageRole: user ? 'user' : 'agent',
    raw: user ? { role: 'user', content: { type: 'text', text } }
      : { role: 'agent', content: { type: 'acp', agentId: 'fx', data: { type: 'message', message: text } } } } };
}

function toolRow(seq: number, createdAtMs: number, data: Readonly<Record<string, unknown>>): FxTranscriptRow {
  const type = data.type;
  if (type !== 'tool-call' && type !== 'tool-result') {
    return { unsupported: true,
      item: createExternalSessionUnsupportedTranscriptItem({ agentId: 'fx', id: `fx:${seq}`, createdAtMs }) };
  }
  const raw = {
    role: 'agent' as const,
    content: { type: 'acp', agentId: 'fx', data: { ...data, id: `fx:${seq}` } },
  } as unknown as AgentExternalSessionTranscriptItem['raw'];
  return { item: { id: `fx:${seq}`, createdAtMs, messageRole: 'event', raw } };
}

type FrameParserOptions = Readonly<{
  store: FxSessionStore;
  sessionId: string;
  fileSize: number;
  signal: AbortSignal;
  initialLastSeq: number;
  initialCheckpointCoverage: number;
  initialThroughSeq: number;
  initialLastTurnEndOffset: number;
  deadlineAtMs?: number;
  resumeAfterSeq?: number;
  collectSidecarNames?: Set<string>;
}>;

function createFxFrameParser(options: FrameParserOptions) {
  const items: FxTranscriptRow[] = [];
  let pending: FxTranscriptRow[] = [];
  let pendingAssistant: FxTranscriptRow | null = null;
  let stepRows: { callId: string; row: FxTranscriptRow }[] = [];
  const results = new Map<string, FxTranscriptRow>();
  const calls = new Map<string, string>();
  let open = false;
  let partial = false;
  let lastSeq = options.initialLastSeq;
  let checkpointCoverage = options.initialCheckpointCoverage;
  let throughSeq = options.initialThroughSeq;
  let lastTurnEndOffset = options.initialLastTurnEndOffset;

  const unsupported = (seq: number, createdAtMs: number) => {
    partial = true;
    (open ? pending : items).push({ item: createExternalSessionUnsupportedTranscriptItem({ agentId: 'fx', id: `fx:unsupported:${seq}`, createdAtMs }) });
  };
  const flushAssistant = () => {
    if (pendingAssistant?.text) pending.push(pendingAssistant);
    pendingAssistant = null;
  };

  const consumeEvent = (seq: number, timestamp: number, kind: string, value: unknown, endOffsetBytes: number) => {
    const fields = EVENT_FIELDS[kind];
    if (!isRecord(value) || !fields || Object.keys(value).some(key => !fields.has(key))) {
      unsupported(seq, timestamp); return;
    }
    const text = value.text;
    switch (kind) {
      case 'user': {
        if (open || typeof text !== 'string') { unsupported(seq, timestamp); break; }
        open = true;
        const images = value.images ?? [];
        if (options.collectSidecarNames && Array.isArray(images)) {
          for (const img of images) {
            if (!isRecord(img)) continue;
            if (options.store.kind === 'journal' && typeof img.blob === 'string') {
              options.collectSidecarNames.add(`${FX_JOURNAL_BLOBS}/${img.blob}`);
            } else if (typeof img.snapshot_path === 'string') options.collectSidecarNames.add(img.snapshot_path);
          }
        }
        pending = text || !Array.isArray(images) || images.length
          ? [{ ...textRow(seq, timestamp, text, true), images }] : [];
        break;
      }
      case 'assistant':
        if (!open || calls.size || typeof text !== 'string') { unsupported(seq, timestamp); break; }
        flushAssistant();
        pendingAssistant = textRow(seq, timestamp, text);
        if (value.standalone_response === true) flushAssistant();
        break;
      case 'steering':
        if (!open || calls.size || typeof text !== 'string') { unsupported(seq, timestamp); break; }
        flushAssistant();
        pending.push(textRow(seq, timestamp, text, true));
        break;
      case 'tool_call':
        if (!open || results.size || typeof value.call_id !== 'string' || typeof value.tool_name !== 'string' || calls.has(value.call_id)
          || typeof value.arguments_json !== 'string') {
          unsupported(seq, timestamp); break;
        }
        calls.set(value.call_id, value.tool_name);
        {
          let parsed: unknown;
          try { parsed = JSON.parse(value.arguments_json); } catch { unsupported(seq, timestamp); break; }
          stepRows.push({ callId: value.call_id,
            row: toolRow(seq, timestamp, { type: 'tool-call', callId: value.call_id, name: value.tool_name, input: parsed }) });
        }
        break;
      case 'tool_result': {
        if (!open || typeof value.call_id !== 'string' || calls.get(value.call_id) !== value.tool_name
          || typeof value.artifact_ref !== 'string' || !/^result-[A-Za-z0-9_-]+\.txt$/.test(value.artifact_ref)
          || !['complete', 'partial', 'unknown'].includes(String(value.completeness))
          || !['success', 'failure'].includes(String(value.status))) { unsupported(seq, timestamp); break; }
        if (value.completeness !== 'complete') partial = true;
        if (options.collectSidecarNames) {
          if (options.store.kind === 'journal') {
            const digest = fxJournalResultBlob(value.artifact_ref);
            if (digest) options.collectSidecarNames.add(`${FX_JOURNAL_BLOBS}/${digest}`);
            const imageDigest = fxJournalToolImageBlob(value.tool_image_handle);
            if (imageDigest) options.collectSidecarNames.add(`${FX_JOURNAL_BLOBS}/${imageDigest}`);
          } else {
            options.collectSidecarNames.add(`tool-results/${value.artifact_ref}`);
            if (typeof value.tool_image_handle === 'string') options.collectSidecarNames.add(`tool-results/${value.tool_image_handle}`);
          }
        }
        calls.delete(value.call_id);
        results.set(value.call_id, { ...toolRow(seq, timestamp, { type: 'tool-result', callId: value.call_id, output: '' }),
          result: { handle: value.artifact_ref, callId: value.call_id, failed: value.status === 'failure', imageHandle: value.tool_image_handle } });
        if (!calls.size) {
          flushAssistant();
          for (const call of stepRows) {
            pending.push(call.row);
            const result = results.get(call.callId);
            if (result) pending.push(result);
          }
          stepRows = [];
          results.clear();
        }
        break;
      }
      case 'context_checkpoint':
        if (calls.size || !Number.isSafeInteger(value.covers_through_seq) || Number(value.covers_through_seq) < checkpointCoverage
          || Number(value.covers_through_seq) >= seq || typeof value.summary !== 'string') {
          unsupported(seq, timestamp); break;
        }
        checkpointCoverage = Number(value.covers_through_seq);
        flushAssistant();
        break;
      case 'turn_completed':
      case 'interrupted':
        if (!open || results.size || (kind === 'turn_completed' && calls.size) || (kind === 'interrupted' && calls.size > 1)) {
          unsupported(seq, timestamp); break;
        }
        if (kind === 'interrupted' && calls.size) {
          pendingAssistant = null;
          stepRows = [];
        }
        flushAssistant();
        if (kind === 'interrupted' && typeof value.partial_text === 'string' && value.partial_text) {
          pending.push(textRow(seq, timestamp, value.partial_text));
        }
        if (kind === 'interrupted') {
          if (value.reason !== 'cancelled' && value.reason !== 'failed') { unsupported(seq, timestamp); break; }
          const notice = textRow(seq, timestamp, value.reason);
          pending.push({ ...notice, item: { ...notice.item, id: `fx:${seq}:notice` } });
        }
        items.push(...pending);
        pending = [];
        open = false;
        calls.clear();
        throughSeq = seq;
        lastTurnEndOffset = endOffsetBytes + 1;
        if (seq > (options.resumeAfterSeq ?? 0) && options.deadlineAtMs !== undefined
          && Date.now() >= options.deadlineAtMs && endOffsetBytes + 1 < options.fileSize) throw new FxReplayYield();
        break;
      default: unsupported(seq, timestamp);
    }
  };

  let journalTurn: number | null = null;
  let journalEnd: { kind: 'turn_completed' | 'interrupted'; value: unknown } | null = null;
  let journalBlocked = false;
  const consumeJournal = (line: JsonlForwardLine): void | Promise<void> => {
    if (journalBlocked) return;
    const frame = readFxJournalFrame(line);
    const blockJournal = () => {
      partial = true;
      journalBlocked = true;
      items.push({ item: createExternalSessionUnsupportedTranscriptItem({
        agentId: 'fx', id: `fx:unsupported:${frame?.seq ?? lastSeq + 1}`, createdAtMs: frame?.ts ?? 0,
      }) });
    };
    if (!frame || frame.seq !== lastSeq + 1) return blockJournal();
    lastSeq = frame.seq;
    if (frame.seq === 1) {
      if (!readFxJournalHeader(frame, options.sessionId)) throw new FxSourceError('unsupported');
      return;
    }
    if (FX_JOURNAL_BOOKKEEPING.has(frame.kind)) return;
    const turn = frame.turn;
    if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 1) return blockJournal();
    if (frame.kind === 'turn_started') {
      if (journalTurn !== null) return blockJournal();
      journalTurn = turn;
      return;
    }
    if (journalTurn !== turn) return blockJournal();
    if (frame.kind === 'turn_committed' || frame.kind === 'turn_interrupted') {
      const completed = frame.kind === 'turn_committed';
      if (completed ? journalEnd?.kind !== 'turn_completed' : journalEnd?.kind === 'turn_completed') return blockJournal();
      if (!completed && frame.reason !== 'cancel' && frame.reason !== 'failed') return blockJournal();
      if (open) {
        const termination = journalEnd ?? { kind: 'interrupted', value: { reason: frame.reason === 'cancel' ? 'cancelled' : 'failed' } };
        consumeEvent(frame.seq, frame.ts, termination.kind, termination.value, line.endOffsetBytes);
      }
      journalTurn = null;
      journalEnd = null;
      return;
    }
    if (frame.kind !== 'item' || typeof frame.type !== 'string' || journalEnd !== null) return blockJournal();
    const kind = frame.type;
    if (FX_JOURNAL_ITEM_BOOKKEEPING.has(kind)) return;
    const consumeBody = (value: unknown) => {
      if (kind === 'turn_end' || kind === 'interruption') {
        journalEnd = { kind: kind === 'turn_end' ? 'turn_completed' : 'interrupted', value };
        return;
      }
      if (!EVENT_FIELDS[kind]) return blockJournal();
      consumeEvent(frame.seq, frame.ts, kind, value, line.endOffsetBytes);
    };
    const data = frame.data;
    if (!isRecord(data) || typeof data.$blob !== 'string') return consumeBody(data);
    const digest = data.$blob;
    if (!Array.isArray(frame.blobs) || !frame.blobs.includes(digest)) return blockJournal();
    options.collectSidecarNames?.add(`${FX_JOURNAL_BLOBS}/${digest}`);
    return readFxSessionBlob(options.store.dir, digest, options.signal).then(bytes => {
      let value: unknown;
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { return blockJournal(); }
      consumeBody(value);
    }, () => {
      options.signal.throwIfAborted();
      blockJournal();
    });
  };

  return {
    items,
    markPartial() {
      partial = true;
      if (options.store.kind === 'journal') journalBlocked = true;
    },
    state() { return { partial, lastSeq, checkpointCoverage, throughSeq, lastTurnEndOffset }; },
    onLine(line: JsonlForwardLine): void | Promise<void> {
      options.signal.throwIfAborted();
      // A suffix without its newline belongs to the writer's unfinished tail.
      if (line.endOffsetBytes === options.fileSize) {
        if (options.store.kind === 'legacy') partial = true;
        return;
      }
      if (options.store.kind === 'journal') return consumeJournal(line);
      const frame = line.value;
      if (!isRecord(frame) || !Number.isSafeInteger(frame.seq) || Number(frame.seq) !== lastSeq + 1
        || Object.keys(frame).some(key => !FRAME_FIELDS.has(key))
        || typeof frame.schema_version !== 'number' || ![1, 2, 3].includes(frame.schema_version) || typeof frame.timestamp_ms !== 'number'
        || !Number.isSafeInteger(frame.timestamp_ms) || frame.timestamp_ms < 0
        || !isRecord(frame.event) || Object.keys(frame.event).length !== 1) {
        unsupported(lastSeq + 1, 0);
        if (isRecord(frame) && Number.isSafeInteger(frame.seq)) lastSeq = Number(frame.seq);
        return;
      }
      const seq = Number(frame.seq);
      lastSeq = seq;
      const [kind] = Object.keys(frame.event);
      const value = frame.event[kind!];
      consumeEvent(seq, frame.timestamp_ms, kind!, value, line.endOffsetBytes);

    },
  };
}

/** Read-only counterpart of v0.0.14 ConversationHistoryReader, not model-context replay.
 * Completed turns survive context checkpoints; an unfinished writer tail does not.
 * The SDK scanner owns JSONL framing/UTF-8 and releases each source record immediately.
 */
export async function readFxTranscript(root: string, id: string, signal: AbortSignal,
  scanBounds: Readonly<{ deadlineAtMs?: number; resumeAfterSeq?: number; includeToolResultText?: boolean; canonicalRoot?: string }> = {}) {
  const store = await resolveFxSessionStore(root, id, scanBounds.canonicalRoot);
  if (store.kind === 'legacy') await readFxMetadata(store, id, signal);
  const path = await fxFile(store.dir, store.transcript);
  const before = await stat(path, { bigint: true });
  const beforeSize = Number(before.size);
  const parser = createFxFrameParser({
    store,
    sessionId: id,
    fileSize: beforeSize,
    signal,
    initialLastSeq: 0,
    initialCheckpointCoverage: 0,
    initialThroughSeq: 0,
    initialLastTurnEndOffset: 0,
    deadlineAtMs: scanBounds.deadlineAtMs,
    resumeAfterSeq: scanBounds.resumeAfterSeq,
  });
  let yielded = false;
  let tailWitness = '';
  const handle = await openFile(path, 'r');
  let scan: Readonly<{ truncated: boolean; reachedEnd: boolean; diagnostics?: readonly JsonlSourceDiagnostic[] }>;
  try {
    scan = await readJsonlFileForwardLines({ filePath: path, offsetBytes: 0,
      fileSystem: {
        stat: async () => ({ size: beforeSize, mtimeMs: Number(before.mtimeMs) }),
        read: async (_file, position, length) => readHandleRange(handle, position, length, signal),
      },
      maxBytes: Math.max(1, beforeSize), maxItems: Math.max(1, beforeSize),
      maxOversizeLineBytes: Math.max(1, beforeSize),
      onDiagnostic: () => { parser.markPartial(); },
      onLine: line => parser.onLine(line),
    }).catch((error: unknown) => {
      if (!(error instanceof FxReplayYield)) throw error;
      yielded = true;
      return { truncated: false, reachedEnd: false, diagnostics: undefined };
    });
    const st = parser.state();
    tailWitness = await computeEventsWitness(handle, st.lastTurnEndOffset, signal);
  } finally {
    await handle.close();
  }
  const st = parser.state();
  let partial = st.partial;
  if (!yielded && (scan.truncated || !scan.reachedEnd)) partial = true;
  signal.throwIfAborted();
  const items = parser.items;
  if (scanBounds.includeToolResultText) {
    const resultIndices: number[] = [];
    for (let index = 0; index < items.length; index++) {
      if (items[index]!.result) resultIndices.push(index);
    }
    await mapWithConcurrency(resultIndices, FX_IO_CONCURRENCY, async index => {
      const row = items[index]!;
      let body: string;
      try {
        const bytes = await readFxResultBody(store, row.result!.handle, signal);
        signal.throwIfAborted();
        body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        signal.throwIfAborted();
        body = '[Tool result unavailable]';
        partial = true;
      }
      const data = { type: 'tool-result', callId: row.result!.callId, output: body, isError: row.result!.failed };
      const hydrated = toolRow(Number(row.item.id.slice(3)), row.item.createdAtMs, data);
      items[index] = { ...hydrated, text: body, result: row.result };
    });
  }
  const sidecarWitness = await fxSidecarWitness(store, signal);
  const after = await stat(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || after.size < before.size
    || (after.size === before.size && before.mtimeNs !== after.mtimeNs)) {
    throw new FxSourceError('source_invalid');
  }
  return {
    items,
    ...(scan.diagnostics ? { diagnostics: scan.diagnostics } : {}),
    partial: partial || items.some(row => row.unsupported),
    complete: !yielded,
    throughSeq: st.throughSeq,
    checkpointCoverage: st.checkpointCoverage,
    lastTurnEndOffset: st.lastTurnEndOffset,
    eventsSize: beforeSize,
    eventsMtimeNs: String(before.mtimeNs),
    eventsCtimeNs: String(before.ctimeNs),
    tailWitness,
    sidecarWitness,
    hydrateRow: (row: FxTranscriptRow) => hydrateFxTranscriptRow(store, row, signal),
    identity: `${before.dev}:${before.ino}:${before.birthtimeMs}`,
  };
}

export type FxIncrementalReadResult =
  | Readonly<{ kind: 'already_current' }>
  | Readonly<{ kind: 'source_replaced' }>
  | Readonly<{ kind: 'gap_or_cursor_expired' }>
  | Readonly<{ kind: 'fallback_full' }>
  | Readonly<{ kind: 'read_failed'; diagnostics?: readonly JsonlSourceDiagnostic[] }>
  | Readonly<{
      kind: 'advanced_rows';
      items: readonly FxTranscriptRow[];
      hydrateRow: (row: FxTranscriptRow) => Promise<FxTranscriptRow>;
      identity: string;
      eventsSize: number;
      eventsMtimeNs: string;
      eventsCtimeNs: string;
      throughSeq: number;
      checkpointCoverage: number;
      lastTurnEndOffset: number;
      tailWitness: string;
      sidecarWitness: string;
    }>;

export async function readFxTranscriptIncremental(
  root: string,
  id: string,
  signal: AbortSignal,
  prior: Readonly<{
    identity: string;
    eventsSize: number;
    eventsMtimeNs: string;
    eventsCtimeNs: string;
    throughSeq: number;
    checkpointCoverage: number;
    lastTurnEndOffset: number;
    tailWitness: string;
    sidecarWitness: string;
    partial: boolean;
  }>,
): Promise<FxIncrementalReadResult> {
  const store = await resolveFxSessionStore(root, id);
  if (store.kind === 'legacy') await readFxMetadata(store, id, signal);
  const path = await fxFile(store.dir, store.transcript);
  const before = await stat(path, { bigint: true });
  const beforeSize = Number(before.size);
  const identity = `${before.dev}:${before.ino}:${before.birthtimeMs}`;
  if (identity !== prior.identity) return { kind: 'source_replaced' };
  if (beforeSize < prior.eventsSize || beforeSize < prior.lastTurnEndOffset) return { kind: 'gap_or_cursor_expired' };

  const eventsMtimeNs = String(before.mtimeNs);
  const eventsCtimeNs = String(before.ctimeNs);
  if (beforeSize === prior.eventsSize && eventsMtimeNs === prior.eventsMtimeNs && eventsCtimeNs === prior.eventsCtimeNs && !prior.partial) {
    const currentSidecarWitness = await fxSidecarWitness(store, signal);
    if (currentSidecarWitness === prior.sidecarWitness) return { kind: 'already_current' };
    return { kind: 'fallback_full' };
  }

  if (prior.partial || beforeSize === prior.eventsSize) return { kind: 'fallback_full' };

  const handle = await openFile(path, 'r');
  try {
    const witnessed = await computeEventsWitness(handle, prior.lastTurnEndOffset, signal);
    if (witnessed !== prior.tailWitness) return { kind: 'gap_or_cursor_expired' };

    const newSidecarNames = new Set<string>();
    const parser = createFxFrameParser({
      store,
      sessionId: id,
      fileSize: beforeSize,
      signal,
      initialLastSeq: prior.throughSeq,
      initialCheckpointCoverage: prior.checkpointCoverage,
      initialThroughSeq: prior.throughSeq,
      initialLastTurnEndOffset: prior.lastTurnEndOffset,
      collectSidecarNames: newSidecarNames,
    });
    const deltaBytes = beforeSize - prior.lastTurnEndOffset;
    const scan = await readJsonlFileForwardLines({
      filePath: path,
      offsetBytes: prior.lastTurnEndOffset,
      fileSystem: {
        stat: async () => ({ size: beforeSize, mtimeMs: Number(before.mtimeMs) }),
        read: async (_file, position, length) => readHandleRange(handle, position, length, signal),
      },
      maxBytes: Math.max(1, deltaBytes),
      maxItems: Math.max(1, deltaBytes),
      maxOversizeLineBytes: Math.max(1, deltaBytes),
      onDiagnostic: () => { parser.markPartial(); },
      onLine: line => parser.onLine(line),
    });

    const currentSidecarWitness = await fxSidecarWitness(store, signal);
    if (currentSidecarWitness !== prior.sidecarWitness) {
      if (newSidecarNames.size === 0) return { kind: 'fallback_full' };
      const priorOnlyWitness = await fxSidecarWitness(store, signal, newSidecarNames);
      if (priorOnlyWitness !== prior.sidecarWitness) return { kind: 'fallback_full' };
    }

    const after = await stat(path, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || after.size < before.size
      || (after.size === before.size && before.mtimeNs !== after.mtimeNs)) {
      throw new FxSourceError('source_invalid');
    }

    if (scan.diagnostics?.length) return { kind: 'read_failed', diagnostics: scan.diagnostics };
    const st = parser.state();
    if (st.partial || scan.truncated || !scan.reachedEnd || parser.items.some(row => row.unsupported)) {
      return { kind: 'read_failed' };
    }
    if (parser.items.length === 0) return { kind: 'already_current' };

    const newTailWitness = await computeEventsWitness(handle, st.lastTurnEndOffset, signal);
    return {
      kind: 'advanced_rows',
      items: parser.items,
      hydrateRow: (row: FxTranscriptRow) => hydrateFxTranscriptRow(store, row, signal),
      identity,
      eventsSize: beforeSize,
      eventsMtimeNs,
      eventsCtimeNs,
      throughSeq: st.throughSeq,
      checkpointCoverage: st.checkpointCoverage,
      lastTurnEndOffset: st.lastTurnEndOffset,
      tailWitness: newTailWitness,
      sidecarWitness: currentSidecarWitness,
    };
  } finally {
    await handle.close();
  }
}

/** Only a demanded page/follow row opens its native tool-result and image bodies. */
function fxJournalResultBlob(handle: string): string | undefined {
  return /^result-([a-f0-9]{64})\.txt$/u.exec(handle)?.[1];
}

async function readFxResultBody(store: FxSessionStore, handle: string, signal: AbortSignal): Promise<Buffer> {
  if (store.kind === 'legacy') return readFile(await fxFile(store.dir, 'tool-results', handle), { signal });
  const digest = fxJournalResultBlob(handle);
  if (!digest) throw new FxSourceError('unsupported');
  return readFxSessionBlob(store.dir, digest, signal);
}

async function hydrateFxTranscriptRow(store: FxSessionStore, row: FxTranscriptRow, signal: AbortSignal): Promise<FxTranscriptRow> {
  if (row.images === undefined && !row.result) return row;
  let body = row.text ?? '';
  let textPartial = false;
  if (row.result && row.text === undefined) {
    try {
      const bytes = await readFxResultBody(store, row.result.handle, signal);
      signal.throwIfAborted();
      body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      signal.throwIfAborted();
      body = '[Tool result unavailable]';
      textPartial = true;
    }
  }
  const journal = store.kind === 'journal';
  const images = row.images !== undefined ? await readFxUserImages(store.dir, row.images, signal, journal)
    : await readFxToolImages(store.dir, row.result!.imageHandle, signal, journal);
  const text = images.partial ? fxImageUnavailable(body) : body;
  const seq = Number(row.item.id.slice(3));
  const project = (contentText: string) => row.result
    ? toolRow(seq, row.item.createdAtMs, { type: 'tool-result', callId: row.result.callId, output: contentText, isError: row.result.failed })
    : textRow(seq, row.item.createdAtMs, contentText, true);
  const hydrated = project(text);
  return { ...hydrated, partial: textPartial || images.partial,
    ...(images.media.length ? { item: { ...hydrated.item, raw: { ...hydrated.item.raw, media: images.media } },
      imageUnavailableItem: project(fxImageUnavailable(body)).item } : {}) };
}

/** A normalized prefix witness also catches same-size rewrites and sidecar-only edits. */
export function fxPrefix(rows: readonly FxTranscriptRow[], count: number, sidecarWitness = ''): string {
  const digest = createHash('sha256');
  digest.update(sidecarWitness).update('\0');
  for (let index = 0; index < count; index++) {
    const row = rows[index]!;
    digest.update(JSON.stringify([row.item, row.images, row.result?.handle, row.result?.callId, row.result?.failed, row.result?.imageHandle]));
  }
  return digest.digest('base64url');
}
