import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionUnsupportedTranscriptItem, readJsonlFileForwardLines } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { ExternalSessionContentSearchControl } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { admittedPath, fingerprint, KimiStoreError, record, type KimiSession } from './source.js';

const WITNESS_WINDOW_BYTES = 256;

type Entry = {
  id: string; time: number; role: 'user' | 'assistant' | 'tool'; text: string;
  origin?: string; realPrompt: boolean; unsupported?: boolean; unsupportedContent?: boolean;
  calls: { id: string; name: string; input: string }[]; callId?: string; isError?: boolean;
};

export type KimiWireSnapshot = Readonly<{
  dev: string;
  ino: string;
  birthtimeNs: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  byteOffset: number;
  lineCount: number;
  witnessOffset: number;
  lastRecordWitness: string;
  settled: boolean;
}>;

const bookkeeping = new Set(['forked', 'turn.prompt', 'turn.steer', 'turn.cancel', 'config.update',
  'permission.set_mode', 'permission.record_approval_result', 'full_compaction.begin', 'full_compaction.cancel',
  'full_compaction.complete', 'micro_compaction.apply', 'plan_mode.enter', 'plan_mode.cancel', 'plan_mode.exit',
  'swarm_mode.enter', 'swarm_mode.exit', 'tools.register_user_tool', 'tools.unregister_user_tool',
  'tools.set_active_tools', 'tools.update_store', 'usage.record', 'goal.create', 'goal.update', 'goal.clear',
  'changeNotifier.snapshot', 'environment.set_binding', 'llm.tools_snapshot',
  'plugin.session_start', 'profile.bind', 'prompt.completed', 'token_counting.turn_recorded',
  'tool_select.initialized', 'tools.settled', 'turn.ended']);

const wireStepEndFields = [
  'type', 'uuid', 'turnId', 'step', 'usage', 'finishReason', 'messageId',
  'llmFirstTokenLatencyMs', 'llmStreamDurationMs', 'providerFinishReason', 'rawFinishReason',
  'llmClientBlockedMs', 'llmClientConsumeMs', 'llmRequestBuildMs', 'llmServerDecodeMs', 'llmServerFirstTokenMs',
];
const wireContentPartFields = [
  'type', 'uuid', 'turnId', 'step', 'stepUuid', 'part', 'block', 'durationMs', 'startedAt',
];

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('base64url');
}

function sameBigIntStat(
  a: BigIntStats,
  b: BigIntStats,
): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export function kimiWireIdentity(path: string, info: BigIntStats): string {
  return fingerprint([path, info.dev.toString(), info.ino.toString(), info.birthtimeNs.toString()]);
}

function projectEntries(
  entries: readonly Entry[],
  signal: AbortSignal,
  control?: ExternalSessionContentSearchControl,
): AgentExternalSessionTranscriptItem[] {
  const items: AgentExternalSessionTranscriptItem[] = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    control?.checkWork();
    if (entry.origin === 'injection' || entry.origin === 'compaction_summary') continue;
    if (entry.unsupported) {
      items.push(createExternalSessionUnsupportedTranscriptItem({ agentId: 'kimi', id: entry.id, createdAtMs: entry.time }));
      continue;
    }
    const base = { id: entry.id, createdAtMs: entry.time };
    if (entry.role === 'user') items.push({ ...base, messageRole: 'user', userProjection: 'source_fact',
      raw: { role: 'user', content: { type: 'text', text: entry.text } } });
    else if (entry.role === 'tool') items.push({ ...base, raw: { role: 'agent', content: {
      type: 'acp', agentId: 'kimi', data: { type: 'tool-result', callId: entry.callId ?? entry.id, output: entry.text, isError: entry.isError ?? false },
    } } });
    else if (entry.text) items.push({ ...base, messageRole: 'agent', raw: { role: 'agent', content: {
      type: 'acp', agentId: 'kimi', data: { type: 'message', message: entry.text },
    } } });
    for (const [index, call] of entry.calls.entries()) items.push({ ...base, id: `${entry.id}:call:${index}`, raw: {
      role: 'agent', content: { type: 'acp', agentId: 'kimi', data: { type: 'tool-call', callId: call.id, name: call.name, input: call.input } },
    } });
    if (entry.unsupportedContent) items.push(createExternalSessionUnsupportedTranscriptItem({
      agentId: 'kimi', id: `${entry.id}:unsupported`, createdAtMs: entry.time,
    }));
  }
  return items;
}

async function readSlice(path: string, offset: number, length: number, signal: AbortSignal): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  signal.throwIfAborted();
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function createKimiWireReplay(session: KimiSession, appendOnly: boolean) {
  const entries: Entry[] = [];
  const steps = new Map<string, Entry>();
  const pending = new Set<string>();
  const calls = new Set<string>();
  let deferred: Entry[] = [];
  let foldedLength = 0;
  let floor = 0;
  let partial = false;
  let metadata = appendOnly;
  const fieldsKnown = (value: Record<string, unknown>, keys: readonly string[]) => {
    if (Object.keys(value).some(key => !keys.includes(key))) partial = true;
  };
  const push = (entry: Entry) => { entries.push(entry); foldedLength++; };
  const flush = () => { if (!pending.size) { deferred.forEach(push); deferred = []; } };
  const reset = () => { steps.clear(); pending.clear(); deferred = []; };
  const text = (content: unknown): { text: string; unsupported: boolean } => {
    if (!Array.isArray(content)) { partial = true; return { text: '', unsupported: true }; }
    let unsupported = false;
    const body = content.map(part => {
      if (record(part) && part.type === 'text' && typeof part.text === 'string') {
        fieldsKnown(part, ['type', 'text']); return part.text;
      }
      if (record(part) && part.type === 'think' && typeof part.think === 'string') return '';
      partial = true;
      unsupported = true;
      return '';
    }).join('');
    return { text: body, unsupported };
  };
  function add(value: unknown, lineNumber: number) {
    const id = `wire:${lineNumber}`;
    const at = record(value) && typeof value.time === 'number' && Number.isFinite(value.time) ? value.time : session.createdAtMs ?? 0;
    const entry = (role: Entry['role'] = 'assistant'): Entry => ({ id, time: at, role, text: '', realPrompt: false, calls: [] });
    const unsupported = () => { partial = true; push({ ...entry(), unsupported: true }); };
    if (!record(value) || typeof value.type !== 'string') { unsupported(); return; }
    if (value.type === 'metadata') {
      if (appendOnly) { partial = true; return; }
      const version = value.protocol_version;
      const supported = version === '1.4' && value.min_protocol_version === undefined
        || version === '1.5' && (value.min_protocol_version === '1.4' || value.min_protocol_version === '1.5');
      if (metadata || !supported) throw new KimiStoreError('unsupported');
      fieldsKnown(value, ['type', 'time', 'protocol_version', 'min_protocol_version', 'created_at']);
      metadata = true; return;
    }
    if (!metadata) throw new KimiStoreError('unsupported');
    switch (value.type) {
      case 'context.append_message': {
        fieldsKnown(value, ['type', 'time', 'agentId', 'message']);
        const message = value.message;
        if (!record(message) || !['user', 'assistant', 'tool'].includes(String(message.role))) { unsupported(); break; }
        fieldsKnown(message, ['role', 'content', 'toolCalls', 'toolCallId', 'isError', 'origin', 'id']);
        const role = message.role === 'user' ? 'user' : message.role === 'tool' ? 'tool' : 'assistant';
        const origin = record(message.origin) && typeof message.origin.kind === 'string' ? message.origin.kind : undefined;
        const body = text(message.content);
        const next: Entry = { ...entry(role), text: body.text, unsupportedContent: body.unsupported, origin,
          realPrompt: role === 'user' && (origin === undefined || origin === 'user'
            || origin === 'skill_activation' && record(message.origin) && message.origin.trigger === 'user-slash'),
          ...(typeof message.toolCallId === 'string' ? { callId: message.toolCallId } : {}),
          ...(typeof message.isError === 'boolean' ? { isError: message.isError } : {}),
        };
        if (Array.isArray(message.toolCalls)) {
          for (const call of message.toolCalls) {
            if (!record(call) || typeof call.id !== 'string' || typeof call.name !== 'string') { partial = true; continue; }
            fieldsKnown(call, ['type', 'id', 'name', 'arguments']);
            next.calls.push({ id: call.id, name: call.name, input: typeof call.arguments === 'string' ? call.arguments : '' });
            calls.add(call.id);
          }
        }
        if (pending.size) deferred.push(next); else push(next);
        break;
      }
      case 'context.append_loop_event': {
        fieldsKnown(value, ['type', 'time', 'agentId', 'event']);
        const event = value.event;
        if (!record(event)) { unsupported(); break; }
        switch (event.type) {
          case 'step.begin': {
            fieldsKnown(event, ['type', 'uuid', 'turnId', 'step']);
            if (typeof event.uuid !== 'string') { unsupported(); break; }
            const next = entry(); push(next); steps.set(event.uuid, next); break;
          }
          case 'step.end':
            fieldsKnown(event, wireStepEndFields);
            if (typeof event.uuid !== 'string' || !steps.delete(event.uuid)) { unsupported(); break; }
            flush(); break;
          case 'content.part': {
            fieldsKnown(event, wireContentPartFields);
            const step = typeof event.stepUuid === 'string' ? steps.get(event.stepUuid) : undefined;
            if (!step) { unsupported(); break; }
            const body = text([event.part]);
            step.text += body.text; step.unsupportedContent ||= body.unsupported; break;
          }
          case 'tool.call': {
            fieldsKnown(event, ['type', 'uuid', 'turnId', 'step', 'stepUuid', 'toolCallId', 'name', 'args', 'description', 'display']);
            const step = typeof event.stepUuid === 'string' ? steps.get(event.stepUuid) : undefined;
            if (!step || typeof event.toolCallId !== 'string' || typeof event.name !== 'string') { unsupported(); break; }
            step.calls.push({ id: event.toolCallId, name: event.name, input: JSON.stringify(event.args ?? null) });
            calls.add(event.toolCallId); pending.add(event.toolCallId); break;
          }
          case 'tool.result': {
            fieldsKnown(event, ['type', 'parentUuid', 'toolCallId', 'result']);
            if (typeof event.toolCallId !== 'string' || !calls.has(event.toolCallId) || !record(event.result)) { unsupported(); break; }
            fieldsKnown(event.result, ['output', 'isError', 'message']);
            const output = event.result.output;
            const body = typeof output === 'string' ? { text: output, unsupported: false } : text(output);
            push({ ...entry('tool'), callId: event.toolCallId,
              text: body.text, unsupportedContent: body.unsupported, isError: event.result.isError === true });
            pending.delete(event.toolCallId); flush(); break;
          }
          default: unsupported();
        }
        break;
      }
      case 'context.undo': {
        if (appendOnly) { partial = true; break; }
        fieldsKnown(value, ['type', 'time', 'count']);
        if (!Number.isSafeInteger(value.count) || Number(value.count) < 0) { unsupported(); break; }
        if (value.count === 0) break;
        let removed = 0;
        for (let index = entries.length - 1; index >= floor; index--) {
          const message = entries[index]!;
          if (message.origin === 'injection') continue;
          if (message.origin === 'compaction_summary') break;
          entries.splice(index, 1); foldedLength = Math.max(0, foldedLength - 1);
          if (message.realPrompt && ++removed >= Number(value.count)) break;
        }
        reset(); break;
      }
      case 'context.apply_compaction': {
        if (appendOnly) { partial = true; break; }
        fieldsKnown(value, ['type', 'time', 'compactedCount', 'summary', 'tokensBefore', 'tokensAfter']);
        if (!Number.isSafeInteger(value.compactedCount) || Number(value.compactedCount) < 0 || typeof value.summary !== 'string') { unsupported(); break; }
        const tail = Math.max(0, foldedLength - Number(value.compactedCount));
        entries.splice(Math.max(0, entries.length - tail), 0, { ...entry(), text: value.summary, origin: 'compaction_summary' });
        foldedLength = tail + 1; steps.clear(); flush(); break;
      }
      case 'context.clear': {
        if (appendOnly) { partial = true; break; }
        fieldsKnown(value, ['type', 'time']); floor = entries.length; foldedLength = 0; reset(); break;
      }
      default: if (!bookkeeping.has(value.type)) unsupported();
    }
  }
  return {
    add,
    entries,
    markIncomplete: () => { partial = true; },
    get metadata() { return metadata; },
    get partial() { return partial; },
    get settled() { return !partial && steps.size === 0 && pending.size === 0 && deferred.length === 0; },
  };
}

/** Projects the retained native transcript from Kimi Code wire protocols 1.4 and 1.5. */
export async function readKimiTranscript(session: KimiSession, signal: AbortSignal,
  control?: ExternalSessionContentSearchControl): Promise<Readonly<{
  items: AgentExternalSessionTranscriptItem[]; partial: boolean; identity: string; snapshot: KimiWireSnapshot;
}>> {
  signal.throwIfAborted();
  const path = await admittedPath(session.directory, session.wirePath);
  const before = await stat(path, { bigint: true });
  control?.checkWork();
  const rawBuffer = await readFile(path, { signal });
  const after = await stat(path, { bigint: true });
  if (!sameBigIntStat(before, after)) throw new KimiStoreError('source_invalid');
  const raw = rawBuffer.toString('utf8');
  const lines = raw.split('\n');
  const replay = createKimiWireReplay(session, false);
  for (let line = 0; line < lines.length; line++) {
    signal.throwIfAborted();
    control?.checkWork();
    const input = lines[line]!.trim();
    if (!input) continue;
    let value: unknown;
    try { value = JSON.parse(input); }
    catch { replay.markIncomplete(); if (line === lines.length - 1) break; value = null; }
    replay.add(value, line + 1);
  }
  if (!replay.metadata) throw new KimiStoreError('unsupported');
  const items = projectEntries(replay.entries, signal, control);
  const size = rawBuffer.byteLength;
  const endsWithNewline = size > 0 && rawBuffer[size - 1] === 0x0a;
  const witnessOffset = Math.max(0, size - WITNESS_WINDOW_BYTES);
  const lastRecordWitness = sha256Buffer(rawBuffer.subarray(witnessOffset, size));
  return {
    items,
    partial: replay.partial,
    identity: kimiWireIdentity(path, before),
    snapshot: {
      dev: before.dev.toString(),
      ino: before.ino.toString(),
      birthtimeNs: before.birthtimeNs.toString(),
      size,
      mtimeNs: before.mtimeNs.toString(),
      ctimeNs: before.ctimeNs.toString(),
      byteOffset: size,
      lineCount: lines.length - 1,
      witnessOffset,
      lastRecordWitness,
      settled: replay.settled && endsWithNewline,
    },
  };
}

export type KimiDeltaCursorMeta = Readonly<{
  identity: string;
  dev: string;
  ino: string;
  birthtimeNs: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  byteOffset: number;
  lineCount: number;
  witnessOffset: number;
  lastRecordWitness: string;
  settled: boolean;
  atEnd: boolean;
}>;

export type KimiDeltaReadResult =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'delta'; items: AgentExternalSessionTranscriptItem[]; snapshot: KimiWireSnapshot }>
  | Readonly<{ status: 'fallback' }>;

/**
 * Fast-path incremental reader for Kimi wire.jsonl:
 * - Idle fast-path: stat matches unchanged settled EOF -> 0 bytes read.
 * - Append fast-path: verifies tail witness, scans ONLY [byteOffset, size) via
 *   readJsonlFileForwardLines, and projects delta when no undo/compaction/clear
 *   or partial/unsettled state appears. Otherwise returns 'fallback'.
 */
export async function tryReadKimiTranscriptDelta(
  session: KimiSession,
  cursor: KimiDeltaCursorMeta,
  signal: AbortSignal,
): Promise<KimiDeltaReadResult> {
  if (!cursor.settled || !cursor.atEnd || cursor.byteOffset <= 0 || cursor.byteOffset !== cursor.size
    || cursor.witnessOffset !== Math.max(0, cursor.byteOffset - WITNESS_WINDOW_BYTES)) return { status: 'fallback' };
  signal.throwIfAborted();
  const path = await admittedPath(session.directory, session.wirePath);
  const before = await stat(path, { bigint: true });
  if (
    before.dev.toString() !== cursor.dev
    || before.ino.toString() !== cursor.ino
    || before.birthtimeNs.toString() !== cursor.birthtimeNs
    || kimiWireIdentity(path, before) !== cursor.identity
  ) {
    return { status: 'fallback' };
  }
  const currentSize = Number(before.size);
  if (
    currentSize === cursor.size
    && before.mtimeNs.toString() === cursor.mtimeNs
    && before.ctimeNs.toString() === cursor.ctimeNs
  ) {
    return { status: 'idle' };
  }
  if (currentSize <= cursor.byteOffset) return { status: 'fallback' };

  // Verify tail witness (at most 256 bytes) before scanning appended range
  const witnessBuf = await readSlice(path, cursor.witnessOffset, cursor.byteOffset - cursor.witnessOffset, signal);
  if (witnessBuf.byteLength !== cursor.byteOffset - cursor.witnessOffset
    || sha256Buffer(witnessBuf) !== cursor.lastRecordWitness) {
    return { status: 'fallback' };
  }
  const deltaBytes = currentSize - cursor.byteOffset;
  const replay = createKimiWireReplay(session, true);
  let lineNumber = cursor.lineCount;
  let expectedStartOffset = cursor.byteOffset;
  let lastLineEndOffset = cursor.byteOffset;

  const scan = await readJsonlFileForwardLines({
    filePath: path,
    offsetBytes: cursor.byteOffset,
    maxBytes: deltaBytes,
    maxItems: Math.max(1, deltaBytes),
    maxOversizeLineBytes: Math.max(1, deltaBytes),
    signal,
    onDiagnostic() { replay.markIncomplete(); },
    onLine(line) {
      if (replay.partial) return;
      // Blank lines shift stable item IDs, so these appends require full replay.
      if (line.startOffsetBytes !== expectedStartOffset) { replay.markIncomplete(); return; }
      lineNumber += 1;
      expectedStartOffset = line.endOffsetBytes + 1;
      lastLineEndOffset = line.endOffsetBytes;
      replay.add(line.value, lineNumber);
    },
  });
  const after = await stat(path, { bigint: true });
  if (!sameBigIntStat(before, after)) throw new KimiStoreError('source_invalid');
  if (
    !replay.settled
    || scan.truncated
    || !scan.reachedEnd
    || scan.diagnostics?.length
    || lastLineEndOffset >= currentSize
  ) {
    return { status: 'fallback' };
  }
  // Verify trailing newline and compute new tail witness (at most 256 bytes)
  const newWitnessOffset = Math.max(0, currentSize - WITNESS_WINDOW_BYTES);
  const newTailBuf = await readSlice(path, newWitnessOffset, currentSize - newWitnessOffset, signal);
  if (newTailBuf.byteLength !== currentSize - newWitnessOffset || newTailBuf[newTailBuf.byteLength - 1] !== 0x0a) {
    return { status: 'fallback' };
  }
  const items = projectEntries(replay.entries, signal);
  return {
    status: 'delta',
    items,
    snapshot: {
      dev: before.dev.toString(),
      ino: before.ino.toString(),
      birthtimeNs: before.birthtimeNs.toString(),
      size: currentSize,
      mtimeNs: before.mtimeNs.toString(),
      ctimeNs: before.ctimeNs.toString(),
      byteOffset: currentSize,
      lineCount: lineNumber,
      witnessOffset: newWitnessOffset,
      lastRecordWitness: sha256Buffer(newTailBuf),
      settled: true,
    },
  };
}
