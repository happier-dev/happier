import { createHash } from 'node:crypto';
import { open as openFile, stat, type FileHandle } from 'node:fs/promises';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsReadAfterDiagnostic, AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionUnsupportedTranscriptItem, readJsonlFileForwardLines } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { QwenSourceError, type QwenFile } from './source.js';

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

async function computeQwenWitness(handle: FileHandle, size: number, signal: AbortSignal): Promise<string> {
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

type NativeRecord = Readonly<{ uuid: string; parentUuid: string | null; sessionId: string; timestamp: string;
  type: 'user' | 'assistant' | 'tool_result' | 'system'; subtype?: string; cwd?: string; message?: Record<string, unknown>; systemPayload?: Record<string, unknown> }>;
export type QwenTranscript = Readonly<{
  items: readonly AgentExternalSessionTranscriptItem[]; partial: boolean; identity: string;
  diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
  cwd?: string; title?: string; createdAtMs: number; parentSessionId?: string;
  relativePath: string; size: number; mtimeNs: string; ctimeNs: string; leafUuid: string | null; tailWitness: string;
}>;
const hiddenSystem = new Set(['session_sources_snapshot', 'session_artifact_event', 'session_artifact_snapshot']);
const knownSystem = new Set(['chat_compression', 'slash_command', 'ui_telemetry', 'at_command', 'attribution_snapshot', 'notification',
  'background_task_completed', 'cron', 'mid_turn_user_message', 'realtime_message', 'custom_title', 'parent_session', 'rewind',
  'agent_bootstrap', 'agent_launch_prompt', 'agent_retry', 'agent_session_ready', 'file_history_snapshot', 'session_source', 'session_model',
  'omni_recall', 'session_execution_engine', 'session_approval_mode', 'branch_checkpoint', 'goal_state', 'goal_runtime', 'goal_turn_end',
  'turn_result', 'turn_attempt', 'user_text_elements', 'permission_context_snapshot']);
// ChatRecord in the native v0.25.3 and v0.29 writers. Metadata bags remain opaque: only
// declared display bodies are projected, and newly added fields make coverage partial.
const recordFields = new Set(['daemonPromptId', 'uuid', 'parentUuid', 'sessionId', 'timestamp', 'type', 'subtype', 'provenance',
  'goalContext', 'backgroundTurn', 'deliveredTurn', 'cwd', 'version', 'gitBranch', 'promptId', 'message', 'usageMetadata', 'model',
  'executionContext', 'contextWindowSize', 'toolCallResult', 'systemPayload', 'agentId', 'agentName', 'agentColor', 'isSidechain',
  'agentRunId', 'agentRound', 'externalInputKind', 'externalRecordKey', 'forkedFrom']);
const messageFields = new Set(['role', 'parts']);
// @google/genai 2.6.0 Content/Part, pinned by the vendor's packages/core/package.json.
const partFields = new Set(['mediaResolution', 'codeExecutionResult', 'executableCode', 'fileData', 'functionCall', 'functionResponse',
  'inlineData', 'text', 'thought', 'thoughtSignature', 'videoMetadata', 'toolCall', 'toolResponse', 'partMetadata']);
function hasUnknownFields(value: Record<string, unknown>, known: ReadonlySet<string>): boolean {
  return Object.keys(value).some(key => !known.has(key));
}
export function digestItems(items: readonly AgentExternalSessionTranscriptItem[]): string {
  const hash = createHash('sha256'); for (const item of items) hash.update(JSON.stringify(item)).update('\n'); return hash.digest('base64url');
}
function textOutput(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  // Qwen's functionResponse stores tool output in response.output. Arguments,
  // names, ids, descriptions and arbitrary JSON are never display body text.
  return typeof value.output === 'string' ? value.output : typeof value.content === 'string' ? value.content : null;
}
function project(record: NativeRecord, parts: readonly unknown[]): Readonly<{ text: string; unsupported: boolean }> {
  let unsupported = !record.message || !Array.isArray(record.message.parts);
  const text: string[] = [];
  const payload = record.systemPayload;
  const projectedUser = record.type === 'user' && payload && typeof payload.hookContext === 'string' && typeof payload.displayText === 'string';
  if (projectedUser) text.push(payload.displayText as string);
  for (const part of parts) {
    if (!isRecord(part)) { unsupported = true; continue; }
    unsupported ||= hasUnknownFields(part, partFields);
    if (typeof part.text === 'string') { if (part.thought !== true && !projectedUser) text.push(part.text); }
    else if (isRecord(part.functionResponse)) {
      const output = textOutput(part.functionResponse.response); if (output !== null) text.push(output); else unsupported = true;
    } else if (!isRecord(part.functionCall) && !isRecord(part.inlineData) && !isRecord(part.fileData)) unsupported = true;
  }
  return { text: text.join(''), unsupported };
}

function projectChain(
  chain: readonly { record: NativeRecord; parts: unknown[] }[],
  signal: AbortSignal,
): Readonly<{ items: AgentExternalSessionTranscriptItem[]; partial: boolean; title?: string; parentSessionId?: string }> {
  const items: AgentExternalSessionTranscriptItem[] = [];
  let partial = false;
  let title: string | undefined;
  let parentSessionId: string | undefined;
  for (const { record, parts } of chain) {
    signal.throwIfAborted();
    const createdAtMs = Date.parse(record.timestamp);
    if (!Number.isFinite(createdAtMs)) { partial = true; continue; }
    if (record.type === 'system') {
      if (record.subtype === 'custom_title' && typeof record.systemPayload?.title === 'string') title = record.systemPayload.title;
      if (record.subtype === 'parent_session' && typeof record.systemPayload?.parentSessionId === 'string') parentSessionId = record.systemPayload.parentSessionId;
      continue;
    }
    const projected = project(record, parts); partial ||= projected.unsupported;
    if (projected.text) {
      const user = record.type === 'user';
      items.push({ id: record.uuid, createdAtMs,
        ...(user ? { userProjection: 'source_fact' as const } : {}), raw: user
          ? { role: 'user', content: { type: 'text', text: projected.text } }
          : { role: 'agent', content: { type: 'acp', agentId: 'qwen', data: record.type === 'tool_result'
            ? { type: 'tool-result', callId: parts.flatMap(part => isRecord(part) && isRecord(part.functionResponse) && typeof part.functionResponse.id === 'string'
              ? [part.functionResponse.id] : [])[0] ?? record.uuid, output: projected.text, isError: false }
            : { type: 'message', message: projected.text } } } });
    } else if (projected.unsupported) items.push(createExternalSessionUnsupportedTranscriptItem({ agentId: 'qwen', id: record.uuid, createdAtMs }));
    for (const part of parts) {
      if (!isRecord(part) || !isRecord(part.functionCall)) continue;
      const call = part.functionCall;
      if (typeof call.id !== 'string' || typeof call.name !== 'string') { partial = true; continue; }
      const id = `${record.uuid}:tool:${call.id}`;
      // Parsed from JSONL, so call.args is already a valid StrictJsonValue.
      const raw = {
        role: 'agent' as const,
        content: { type: 'acp', agentId: 'qwen', data: { type: 'tool-call', callId: call.id, name: call.name, input: call.args ?? {} } },
      } as unknown as AgentExternalSessionTranscriptItem['raw'];
      items.push({ id, createdAtMs, raw });
    }
  }
  return { items, partial, ...(title ? { title } : {}), ...(parentSessionId ? { parentSessionId } : {}) };
}

function parseNativeRecord(value: unknown, sessionId: string):
  | Readonly<{ kind: 'skip' }>
  | Readonly<{ kind: 'partial' }>
  | Readonly<{ kind: 'unsupported' }>
  | Readonly<{ kind: 'record'; record: NativeRecord; parts: unknown[]; partial: boolean }> {
  if (!isRecord(value)) return { kind: 'partial' };
  if (typeof value.version !== 'string' || (value.version !== '0.25.3' && !/^0\.29\.\d+$/u.test(value.version))) {
    return { kind: 'unsupported' };
  }
  const partial = hasUnknownFields(value, recordFields) || (isRecord(value.message) && hasUnknownFields(value.message, messageFields));
  if (typeof value.uuid !== 'string' || !value.uuid || (value.parentUuid !== null && typeof value.parentUuid !== 'string')
    || value.sessionId !== sessionId || typeof value.timestamp !== 'string'
    || !['user', 'assistant', 'tool_result', 'system'].includes(String(value.type))) {
    return { kind: 'partial' };
  }
  if (value.type === 'system' && typeof value.subtype === 'string' && hiddenSystem.has(value.subtype)) return { kind: 'skip' };
  if (value.type === 'system' && (!knownSystem.has(String(value.subtype)))) return { kind: 'unsupported' };
  const record: NativeRecord = { uuid: value.uuid, parentUuid: value.parentUuid, sessionId: value.sessionId, timestamp: value.timestamp,
    type: value.type as NativeRecord['type'], ...(typeof value.subtype === 'string' ? { subtype: value.subtype } : {}),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}), ...(isRecord(value.message) ? { message: value.message } : {}),
    ...(isRecord(value.systemPayload) ? { systemPayload: value.systemPayload } : {}) };
  const parts = Array.isArray(record.message?.parts) ? record.message.parts : [];
  return { kind: 'record', record, parts, partial };
}

/** Qwen's final conversation UUID selects the active parent chain. Repeated
 * UUIDs are streaming fragments. Permission snapshots link adjacent records
 * in that chain, but their model-facing parts never enter the visible transcript. */
export async function readQwenTranscript(file: QwenFile, signal: AbortSignal): Promise<QwenTranscript> {
  signal.throwIfAborted();
  const info = await stat(file.path, { bigint: true });
  const size = Number(info.size);
  const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
  const mtimeNs = String(info.mtimeNs);
  const ctimeNs = String(info.ctimeNs);
  const records = new Map<string, { record: NativeRecord; parts: unknown[] }>();
  let leaf: string | null = null; let partial = false; let unsupportedVersion = false;
  let tailWitness = '';
  const handle = await openFile(file.path, 'r');
  let page: Awaited<ReturnType<typeof readJsonlFileForwardLines>>;
  try {
    page = await readJsonlFileForwardLines({ filePath: file.path, offsetBytes: 0, maxBytes: size,
      maxItems: Number.MAX_SAFE_INTEGER, maxOversizeLineBytes: Math.max(1, size),
      fileSystem: {
        stat: async () => ({ size, mtimeMs: Number(info.mtimeMs) }),
        read: async (_file, position, length) => readHandleRange(handle, position, length, signal),
      },
      onDiagnostic: () => { partial = true; },
      onLine(line) {
        signal.throwIfAborted();
        const parsed = parseNativeRecord(line.value, file.sessionId);
        if (parsed.kind === 'skip') return;
        if (parsed.kind === 'unsupported') { unsupportedVersion = true; return; }
        if (parsed.kind === 'partial') { partial = true; return; }
        partial ||= parsed.partial;
        const { record, parts } = parsed;
        const existing = records.get(record.uuid);
        if (existing) {
          if (existing.record.parentUuid !== record.parentUuid || existing.record.type !== record.type) { partial = true; return; }
          existing.parts.push(...parts);
        } else records.set(record.uuid, { record, parts: [...parts] });
        leaf = record.uuid;
      },
    });
    tailWitness = await computeQwenWitness(handle, size, signal);
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  if (unsupportedVersion) throw new QwenSourceError('unsupported', 'Qwen native transcript format is unsupported.');
  partial ||= !page.reachedEnd || page.truncated;
  const leafUuid = leaf;
  const chain: { record: NativeRecord; parts: unknown[] }[] = []; const visited = new Set<string>();
  while (leaf !== null) {
    if (visited.has(leaf)) { partial = true; break; } visited.add(leaf);
    const entry = records.get(leaf); if (!entry) { partial = true; break; }
    chain.push(entry); leaf = entry.record.parentUuid;
  }
  chain.reverse();
  const projected = projectChain(chain, signal);
  partial ||= projected.partial;
  const after = await stat(file.path, { bigint: true });
  if (`${after.dev}:${after.ino}:${after.birthtimeMs}` !== identity || after.size < info.size || (after.size === info.size && after.mtimeNs !== info.mtimeNs))
    throw new QwenSourceError('source_invalid', 'Qwen transcript changed during its read.');
  return {
    items: projected.items,
    partial,
    identity,
    diagnostics: page.diagnostics,
    createdAtMs: projected.items[0]?.createdAtMs ?? Math.trunc(Number(info.birthtimeMs)),
    ...(chain[0]?.record.cwd ? { cwd: chain[0].record.cwd } : {}),
    ...(projected.title ? { title: projected.title } : {}),
    ...(projected.parentSessionId ? { parentSessionId: projected.parentSessionId } : {}),
    relativePath: file.relativePath,
    size,
    mtimeNs,
    ctimeNs,
    leafUuid,
    tailWitness,
  };
}

export type QwenIncrementalReadResult =
  | Readonly<{ kind: 'already_current' }>
  | Readonly<{ kind: 'source_replaced' }>
  | Readonly<{ kind: 'fallback_full' }>
  | Readonly<{ kind: 'read_failed'; diagnostics: readonly AgentExternalSessionsReadAfterDiagnostic[] }>
  | Readonly<{
      kind: 'advanced_rows';
      items: readonly AgentExternalSessionTranscriptItem[];
      partial: boolean;
      identity: string;
      size: number;
      mtimeNs: string;
      ctimeNs: string;
      leafUuid: string | null;
      tailWitness: string;
    }>;

export async function readQwenTranscriptIncremental(
  file: QwenFile,
  signal: AbortSignal,
  prior: Readonly<{ identity: string; size: number; mtimeNs: string; ctimeNs: string; leafUuid: string | null; tailWitness: string; partial: boolean }>,
): Promise<QwenIncrementalReadResult> {
  signal.throwIfAborted();
  const info = await stat(file.path, { bigint: true });
  const currentSize = Number(info.size);
  const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
  const mtimeNs = String(info.mtimeNs);
  const ctimeNs = String(info.ctimeNs);
  if (identity !== prior.identity || currentSize < prior.size) return { kind: 'source_replaced' };
  if (currentSize === prior.size && mtimeNs === prior.mtimeNs && ctimeNs === prior.ctimeNs && !prior.partial) {
    return { kind: 'already_current' };
  }
  if (prior.partial || currentSize === prior.size) return { kind: 'fallback_full' };

  const handle = await openFile(file.path, 'r');
  try {
    const witnessed = await computeQwenWitness(handle, prior.size, signal);
    if (witnessed !== prior.tailWitness) return { kind: 'source_replaced' };

    const appendedChain: { record: NativeRecord; parts: unknown[] }[] = [];
    const appendedByUuid = new Map<string, number>();
    let expectedParent = prior.leafUuid;
    let linear = true;
    let partial = false;
    let unsupportedVersion = false;
    const deltaBytes = currentSize - prior.size;

    const page = await readJsonlFileForwardLines({
      filePath: file.path,
      offsetBytes: prior.size,
      maxBytes: Math.max(1, deltaBytes),
      maxItems: Number.MAX_SAFE_INTEGER,
      maxOversizeLineBytes: Math.max(1, deltaBytes),
      fileSystem: {
        stat: async () => ({ size: currentSize, mtimeMs: Number(info.mtimeMs) }),
        read: async (_file, position, length) => readHandleRange(handle, position, length, signal),
      },
      onDiagnostic: () => { partial = true; },
      onLine(line) {
        signal.throwIfAborted();
        if (!linear) return;
        const parsed = parseNativeRecord(line.value, file.sessionId);
        if (parsed.kind === 'skip') return;
        if (parsed.kind === 'unsupported') { unsupportedVersion = true; return; }
        if (parsed.kind === 'partial') { partial = true; return; }
        partial ||= parsed.partial;
        const { record, parts } = parsed;
        if (record.uuid === prior.leafUuid) {
          // Mutates an already-emitted UUID.
          linear = false;
          return;
        }
        const existingIndex = appendedByUuid.get(record.uuid);
        if (existingIndex !== undefined) {
          const existing = appendedChain[existingIndex]!;
          if (existingIndex !== appendedChain.length - 1 || existing.record.parentUuid !== record.parentUuid || existing.record.type !== record.type) {
            linear = false;
            return;
          }
          existing.parts.push(...parts);
          return;
        }
        if (record.parentUuid !== expectedParent) {
          linear = false;
          return;
        }
        appendedByUuid.set(record.uuid, appendedChain.length);
        appendedChain.push({ record, parts: [...parts] });
        expectedParent = record.uuid;
      },
    });
    signal.throwIfAborted();
    if (unsupportedVersion) throw new QwenSourceError('unsupported', 'Qwen native transcript format is unsupported.');
    if (page.diagnostics?.length) return { kind: 'read_failed', diagnostics: page.diagnostics };
    if (!linear) return { kind: 'fallback_full' };
    partial ||= !page.reachedEnd || page.truncated;
    const projected = projectChain(appendedChain, signal);
    partial ||= projected.partial;

    const after = await stat(file.path, { bigint: true });
    if (`${after.dev}:${after.ino}:${after.birthtimeMs}` !== identity || after.size < info.size || (after.size === info.size && after.mtimeNs !== info.mtimeNs)) {
      throw new QwenSourceError('source_invalid', 'Qwen transcript changed during its read.');
    }
    if (projected.items.length === 0 && !partial) return { kind: 'already_current' };
    const tailWitness = await computeQwenWitness(handle, currentSize, signal);
    return {
      kind: 'advanced_rows',
      items: projected.items,
      partial,
      identity,
      size: currentSize,
      mtimeNs,
      ctimeNs,
      leafUuid: expectedParent,
      tailWitness,
    };
  } finally {
    await handle.close();
  }
}
