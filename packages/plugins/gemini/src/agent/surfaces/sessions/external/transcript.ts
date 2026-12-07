import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsReadAfterDiagnostic, AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionUnsupportedTranscriptItem, readJsonlFileForwardLines, type JsonlScannerFileSystem } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { ExternalSessionContentSearchControl } from '@happier-dev/plugin-sdk/sessions/file-stores';

const WITNESS_BYTES = 1_024;

const PART_ALLOWED_KEYS = new Set([
  'mediaResolution', 'codeExecutionResult', 'executableCode', 'fileData', 'functionCall',
  'functionResponse', 'inlineData', 'text', 'thought', 'thoughtSignature', 'videoMetadata',
]);
const MESSAGE_ALLOWED_KEYS = new Set([
  'id', 'timestamp', 'content', 'displayContent', 'type', 'toolCalls', 'thoughts', 'tokens', 'model',
]);
const PATCH_ITEM_ALLOWED_KEYS = new Set(['id', 'content', 'toolCalls']);
const PATCH_TOOL_ALLOWED_KEYS = new Set(['id', 'result']);
const PATCH_ENVELOPE_ALLOWED_KEYS = new Set(['id', 'content', 'toolCalls', 'updates', 'removeIds', 'orderIds']);
const METADATA_ALLOWED_KEYS = new Set([
  'sessionId', 'projectHash', 'startTime', 'lastUpdated', 'messages',
  'summary', 'memoryScratchpad', 'directories', 'kind',
]);
const TOOL_CALL_ALLOWED_KEYS = new Set([
  'id', 'name', 'args', 'result', 'status', 'timestamp', 'agentId',
  'displayName', 'description', 'resultDisplay', 'renderOutputAsMarkdown',
]);
const REWIND_ONLY_KEYS = new Set(['$rewindTo']);
const PATCH_ONLY_KEYS = new Set(['$patch']);
const SET_ONLY_KEYS = new Set(['$set']);

function hasUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in obj) {
    if (!allowed.has(key)) return true;
  }
  return false;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('base64url');
}

function appendTailRing(ring: Buffer, chunk: Buffer, limit: number): Buffer {
  if (chunk.length >= limit) return Buffer.from(chunk.subarray(chunk.length - limit));
  const combined = ring.length + chunk.length;
  if (combined <= limit) return Buffer.concat([ring, chunk], combined);
  const keepFromRing = limit - chunk.length;
  return Buffer.concat([ring.subarray(ring.length - keepFromRing), chunk], limit);
}

export function geminiGenerationFromStat(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

export type GeminiTranscriptFileMeta = Readonly<{
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  generation: string;
  headWitnessDigest?: string;
  tailWitnessOffset?: number;
  tailWitnessDigest?: string;
}>;

export type GeminiTranscript = Readonly<{
  sessionId: string;
  createdAtMs: number;
  updatedAtMs: number;
  title?: string;
  subagent: boolean;
  items: readonly AgentExternalSessionTranscriptItem[];
  partial: boolean;
  diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
  fileMeta: GeminiTranscriptFileMeta;
}>;

export type GeminiTranscriptMetadata = Readonly<{
  sessionId: string;
  createdAtMs: number;
  updatedAtMs: number;
  title?: string;
  subagent: boolean;
  messageCount: number;
  partial: boolean;
  diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
}>;

export type GeminiTranscriptDeltaResult =
  | Readonly<{ kind: 'fallback' }>
  | Readonly<{
      kind: 'delta';
      items: readonly AgentExternalSessionTranscriptItem[];
      partial: boolean;
      diagnostics?: readonly AgentExternalSessionsReadAfterDiagnostic[];
      fileMeta: GeminiTranscriptFileMeta;
    }>;

export class UnsupportedGeminiTranscript extends Error {
  constructor(message: string, readonly sessionId?: string) { super(message); }
}

function time(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Gemini's PartListUnion text projection, never a generic object stringify. */
function parts(value: unknown): { text: string; partial: boolean } {
  if (typeof value === 'string') return { text: value, partial: false };
  if (value === undefined || value === null) return { text: '', partial: true };
  const values = Array.isArray(value) ? value : [value];
  let partial = false;
  let text = '';
  for (let i = 0; i < values.length; i += 1) {
    const part = values[i];
    if (typeof part === 'string') { text += part; continue; }
    // @google/genai 1.30.0 Part, pinned by Gemini CLI v0.64.0.
    if (isRecord(part)) {
      if (hasUnknownKeys(part, PART_ALLOWED_KEYS)) partial = true;
      if (typeof part.text === 'string' && part.thought !== true) { text += part.text; continue; }
      // Characterized non-text Google GenAI parts are not transcript prose.
      if (part.thought === true || 'inlineData' in part || 'fileData' in part || 'functionCall' in part) continue;
    }
    partial = true;
  }
  return { text, partial };
}

/** Zero-concatenation PartListUnion presence check for metadata listing. */
function partsHasText(value: unknown): { hasText: boolean; partial: boolean } {
  if (typeof value === 'string') return { hasText: value.length > 0, partial: false };
  if (value === undefined || value === null) return { hasText: false, partial: true };
  const values = Array.isArray(value) ? value : [value];
  let partial = false;
  let hasText = false;
  for (let i = 0; i < values.length; i += 1) {
    const part = values[i];
    if (typeof part === 'string') { if (part.length > 0) hasText = true; continue; }
    if (isRecord(part)) {
      if (hasUnknownKeys(part, PART_ALLOWED_KEYS)) partial = true;
      if (typeof part.text === 'string' && part.thought !== true) { if (part.text.length > 0) hasText = true; continue; }
      if (part.thought === true || 'inlineData' in part || 'fileData' in part || 'functionCall' in part) continue;
    }
    partial = true;
  }
  return { hasText, partial };
}

export function geminiItemText(item: AgentExternalSessionTranscriptItem): string | null {
  if (item.raw.role === 'user') return item.raw.content.text;
  const content = item.raw.content;
  const data = isRecord(content) && isRecord(content.data) ? content.data : null;
  if (data?.type === 'message' && typeof data.message === 'string') return data.message;
  return data?.type === 'tool-result' && typeof data.output === 'string' ? data.output : null;
}

function projectGeminiMessage(
  id: string,
  message: Record<string, unknown>,
  createdAtMs: number,
  items: AgentExternalSessionTranscriptItem[],
): boolean {
  let partial = false;
  const createdAt = time(message.timestamp) || createdAtMs;
  if (message.type === 'info' || message.type === 'error' || message.type === 'warning') return false;
  if (message.type !== 'user' && message.type !== 'gemini') {
    items.push(createExternalSessionUnsupportedTranscriptItem({ agentId: 'gemini', id, createdAtMs: createdAt }));
    return true;
  }
  const text = parts(message.displayContent ?? message.content);
  partial ||= text.partial;
  if (text.text) {
    items.push({
      id,
      createdAtMs: createdAt,
      messageRole: message.type === 'user' ? 'user' : 'agent',
      raw: message.type === 'user'
        ? { role: 'user', content: { type: 'text', text: text.text } }
        : { role: 'agent', content: { type: 'acp', agentId: 'gemini', data: { type: 'message', message: text.text } } },
    });
  }
  if (text.partial) {
    items.push(createExternalSessionUnsupportedTranscriptItem({ agentId: 'gemini', id: `${id}:unsupported`, createdAtMs: createdAt }));
  }
  if (message.type === 'gemini' && Array.isArray(message.toolCalls)) {
    for (let t = 0; t < message.toolCalls.length; t += 1) {
      const tool = message.toolCalls[t];
      if (!isRecord(tool) || typeof tool.id !== 'string') { partial = true; continue; }
      if (hasUnknownKeys(tool, TOOL_CALL_ALLOWED_KEYS)) partial = true;
      if (tool.result === undefined || tool.result === null) continue;
      const output = parts(tool.result);
      partial ||= output.partial;
      if (output.text) {
        items.push({
          id: `${id}:tool:${tool.id}`,
          createdAtMs: time(tool.timestamp) || createdAt,
          raw: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'gemini',
              data: { type: 'tool-result', callId: tool.id, output: output.text, isError: tool.status === 'error' },
            },
          },
        });
      }
    }
  }
  return partial;
}

function countGeminiMessageItems(message: Record<string, unknown>): { count: number; partial: boolean } {
  let partial = false;
  let count = 0;
  if (message.type === 'info' || message.type === 'error' || message.type === 'warning') return { count: 0, partial: false };
  if (message.type !== 'user' && message.type !== 'gemini') return { count: 1, partial: true };
  const text = partsHasText(message.displayContent ?? message.content);
  partial ||= text.partial;
  if (text.hasText) count += 1;
  if (text.partial) count += 1;
  if (message.type === 'gemini' && Array.isArray(message.toolCalls)) {
    for (let t = 0; t < message.toolCalls.length; t += 1) {
      const tool = message.toolCalls[t];
      if (!isRecord(tool) || typeof tool.id !== 'string') { partial = true; continue; }
      if (hasUnknownKeys(tool, TOOL_CALL_ALLOWED_KEYS)) partial = true;
      if (tool.result === undefined || tool.result === null) continue;
      const output = partsHasText(tool.result);
      partial ||= output.partial;
      if (output.hasText) count += 1;
    }
  }
  return { count, partial };
}

async function replayGeminiHistory(
  filePath: string,
  signal: AbortSignal,
  control?: ExternalSessionContentSearchControl,
  captureWitnesses = false,
) {
  signal.throwIfAborted();
  const info = await stat(filePath, { bigint: true });
  const fileSize = Number(info.size);
  let metadata: Record<string, unknown> = {};
  let partial = false;
  let diagnostics: GeminiTranscript['diagnostics'];
  const messages = new Map<string, Record<string, unknown>>();

  const put = (value: unknown) => {
    control?.checkWork();
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.type !== 'string') { partial = true; return; }
    if (hasUnknownKeys(value, MESSAGE_ALLOWED_KEYS) || typeof value.timestamp !== 'string') partial = true;
    messages.set(value.id, { ...value });
  };
  const patch = (value: unknown) => {
    control?.checkWork();
    if (!isRecord(value) || typeof value.id !== 'string') { partial = true; return; }
    if (hasUnknownKeys(value, PATCH_ITEM_ALLOWED_KEYS)) partial = true;
    const message = messages.get(value.id);
    if (!message) return;
    if ('content' in value) message.content = value.content;
    if (Array.isArray(value.toolCalls) && Array.isArray(message.toolCalls)) {
      const patches = value.toolCalls;
      const patchById = new Map<unknown, Record<string, unknown>>();
      for (let i = 0; i < patches.length; i += 1) {
        const entry = patches[i];
        if (!isRecord(entry) || hasUnknownKeys(entry, PATCH_TOOL_ALLOWED_KEYS)) partial = true;
        if (isRecord(entry) && !patchById.has(entry.id)) patchById.set(entry.id, entry);
      }
      message.toolCalls = message.toolCalls.map(tool => {
        if (!isRecord(tool)) { partial = true; return tool; }
        const update = patchById.get(tool.id);
        return update && 'result' in update ? { ...tool, result: update.result } : tool;
      });
    }
  };
  const consume = (value: unknown) => {
    signal.throwIfAborted();
    control?.checkWork();
    if (!isRecord(value)) { partial = true; return; }
    const allowed = '$rewindTo' in value ? REWIND_ONLY_KEYS
      : '$patch' in value ? PATCH_ONLY_KEYS
      : '$set' in value ? SET_ONLY_KEYS
      : typeof value.sessionId === 'string' ? METADATA_ALLOWED_KEYS
      : MESSAGE_ALLOWED_KEYS;
    if (hasUnknownKeys(value, allowed)) partial = true;
    // This dialect has no version field. Do not interpret an explicitly
    // versioned future envelope as this unversioned vendor contract.
    if ('version' in value || 'schemaVersion' in value) {
      throw new UnsupportedGeminiTranscript('Unknown Gemini recording dialect',
        typeof value.sessionId === 'string' ? value.sessionId : undefined);
    }
    if (typeof value.$rewindTo === 'string') {
      const ids = [...messages.keys()];
      const index = ids.indexOf(value.$rewindTo);
      for (const id of index < 0 ? ids : ids.slice(index)) messages.delete(id);
    } else if (isRecord(value.$patch)) {
      const update = value.$patch;
      if (typeof update.id === 'string') patch(update);
      if (Array.isArray(update.updates)) for (const item of update.updates) patch(item);
      if (Array.isArray(update.removeIds)) for (const id of update.removeIds) { if (typeof id === 'string') messages.delete(id); else partial = true; }
      if (Array.isArray(update.orderIds)) {
        const ordered = update.orderIds.filter((id): id is string => typeof id === 'string' && messages.has(id));
        const suffix = ordered.map(id => [id, messages.get(id)!] as const);
        for (const id of ordered) messages.delete(id);
        for (const [id, message] of suffix) messages.set(id, message);
      }
      if (hasUnknownKeys(update, PATCH_ENVELOPE_ALLOWED_KEYS)) partial = true;
    } else if (isRecord(value.$set)) {
      const update = value.$set;
      if (hasUnknownKeys(update, METADATA_ALLOWED_KEYS)) partial = true;
      if (Array.isArray(update.messages)) { messages.clear(); for (const item of update.messages) put(item); }
      metadata = { ...metadata, ...update };
    } else if (typeof value.sessionId === 'string') {
      metadata = { ...metadata, ...value };
      if (Array.isArray(value.messages)) for (const item of value.messages) put(item);
    } else if (typeof value.id === 'string') put(value);
    else partial = true;
  };

  control?.checkWork();
  let headWitnessDigest: string | undefined;
  let tailWitnessOffset: number | undefined;
  let tailWitnessDigest: string | undefined;

  if (filePath.endsWith('.json')) {
    let value: unknown;
    try { value = JSON.parse(await readFile(filePath, { encoding: 'utf8', signal })); }
    catch { signal.throwIfAborted(); throw new UnsupportedGeminiTranscript('Unreadable legacy Gemini recording'); }
    if (!isRecord(value) || !Array.isArray(value.messages)) throw new UnsupportedGeminiTranscript('Unknown legacy Gemini recording');
    consume(value);
  } else {
    const bytes = Math.max(1, fileSize);
    if (captureWitnesses) {
      const headChunks: Buffer[] = [];
      let headBytes = 0;
      let tailRing: Buffer = Buffer.alloc(0);
      let readPos = 0;
      const handle = await open(filePath, 'r');
      try {
        const fileSystem: JsonlScannerFileSystem = {
          stat: async () => ({ size: fileSize, mtimeMs: Number(info.mtimeMs) }),
          read: async (_path, position, length) => {
            signal.throwIfAborted();
            if (length <= 0) return Buffer.alloc(0);
            const buf = Buffer.allocUnsafe(length);
            const { bytesRead } = await handle.read(buf, 0, length, position);
            const chunk = buf.subarray(0, bytesRead);
            if (position === readPos && bytesRead > 0) {
              if (headBytes < WITNESS_BYTES) {
                const take = Math.min(bytesRead, WITNESS_BYTES - headBytes);
                headChunks.push(Buffer.from(chunk.subarray(0, take)));
                headBytes += take;
              }
              tailRing = appendTailRing(tailRing, chunk, WITNESS_BYTES);
              readPos += bytesRead;
            }
            return chunk;
          },
        };
        const page = await readJsonlFileForwardLines({
          filePath, offsetBytes: 0, maxBytes: bytes, maxItems: bytes,
          maxOversizeLineBytes: bytes, fileSystem, signal, onLine: line => consume(line.value),
        });
        diagnostics = page.diagnostics;
        partial ||= page.truncated || !page.reachedEnd || !!page.diagnostics?.length;
      } finally {
        await handle.close();
      }
      if (readPos === fileSize) {
        const headBuf = headChunks.length === 1 ? headChunks[0]! : Buffer.concat(headChunks, headBytes);
        headWitnessDigest = sha256(headBuf);
        tailWitnessOffset = Math.max(0, fileSize - tailRing.length);
        tailWitnessDigest = sha256(tailRing);
      }
    } else {
      const page = await readJsonlFileForwardLines({
        filePath, offsetBytes: 0, maxBytes: bytes, maxItems: bytes,
        maxOversizeLineBytes: bytes, signal, onLine: line => consume(line.value),
      });
      diagnostics = page.diagnostics;
      partial ||= page.truncated || !page.reachedEnd || !!page.diagnostics?.length;
    }
  }
  signal.throwIfAborted();
  if (typeof metadata.sessionId !== 'string' || typeof metadata.projectHash !== 'string') {
    throw new UnsupportedGeminiTranscript('Gemini session metadata is unsupported');
  }
  const createdAtMs = time(metadata.startTime) || Number(info.birthtimeMs);
  const updatedAtMs = time(metadata.lastUpdated) || Number(info.mtimeMs);
  const fileMeta: GeminiTranscriptFileMeta = {
    size: fileSize,
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
    generation: geminiGenerationFromStat(info),
    ...(headWitnessDigest !== undefined ? { headWitnessDigest } : {}),
    ...(tailWitnessOffset !== undefined ? { tailWitnessOffset } : {}),
    ...(tailWitnessDigest !== undefined ? { tailWitnessDigest } : {}),
  };
  return {
    sessionId: metadata.sessionId,
    createdAtMs,
    updatedAtMs,
    ...(typeof metadata.summary === 'string' ? { title: metadata.summary } : {}),
    subagent: metadata.kind === 'subagent',
    messages,
    partial,
    diagnostics,
    fileMeta,
  };
}

/** Replay the vendor v0.64.0 writer's patches, checkpoint and inclusive rewind.
 * Both native paging and search consume this one active-history projection. */
export async function readGeminiTranscript(
  filePath: string,
  signal: AbortSignal,
  control?: ExternalSessionContentSearchControl,
  options?: Readonly<{ captureWitnesses?: boolean }>,
): Promise<GeminiTranscript> {
  const replayed = await replayGeminiHistory(filePath, signal, control, options?.captureWitnesses === true);
  let partial = replayed.partial;
  const items: AgentExternalSessionTranscriptItem[] = [];
  for (const [id, message] of replayed.messages) {
    signal.throwIfAborted();
    control?.checkWork();
    if (projectGeminiMessage(id, message, replayed.createdAtMs, items)) partial = true;
  }
  return {
    sessionId: replayed.sessionId,
    createdAtMs: replayed.createdAtMs,
    updatedAtMs: replayed.updatedAtMs,
    ...(replayed.title !== undefined ? { title: replayed.title } : {}),
    subagent: replayed.subagent,
    items,
    partial,
    diagnostics: replayed.diagnostics,
    fileMeta: replayed.fileMeta,
  };
}

/** Lightweight metadata-only replay for listCandidates in !content mode.
 * Avoids allocating ACP item objects and concatenating large message bodies. */
export async function readGeminiTranscriptMetadata(
  filePath: string,
  signal: AbortSignal,
  control?: ExternalSessionContentSearchControl,
): Promise<GeminiTranscriptMetadata> {
  const replayed = await replayGeminiHistory(filePath, signal, control, false);
  let partial = replayed.partial;
  let messageCount = 0;
  for (const message of replayed.messages.values()) {
    signal.throwIfAborted();
    control?.checkWork();
    const counted = countGeminiMessageItems(message);
    messageCount += counted.count;
    if (counted.partial) partial = true;
  }
  return {
    sessionId: replayed.sessionId,
    createdAtMs: replayed.createdAtMs,
    updatedAtMs: replayed.updatedAtMs,
    ...(replayed.title !== undefined ? { title: replayed.title } : {}),
    subagent: replayed.subagent,
    messageCount,
    partial,
    diagnostics: replayed.diagnostics,
  };
}

/** O(deltaBytes) incremental .jsonl append reader for readAfterTranscript.
 * Verifies bounded head & tail witnesses, scans ONLY [previousSize, newSize),
 * and falls back to full replay if any appended line contains $rewindTo/$patch/$set. */
export async function readGeminiTranscriptDelta(
  filePath: string,
  params: Readonly<{
    previousSize: number;
    expectedGeneration: string;
    headWitnessDigest: string;
    tailWitnessOffset: number;
    tailWitnessDigest: string;
    createdAtMs: number;
    signal: AbortSignal;
  }>,
): Promise<GeminiTranscriptDeltaResult> {
  if (!filePath.endsWith('.jsonl')) return { kind: 'fallback' };
  params.signal.throwIfAborted();
  const before = await stat(filePath, { bigint: true });
  const newSize = Number(before.size);
  if (geminiGenerationFromStat(before) !== params.expectedGeneration || newSize <= params.previousSize) {
    return { kind: 'fallback' };
  }

  const handle = await open(filePath, 'r');
  try {
    const headLen = Math.min(WITNESS_BYTES, params.previousSize);
    const headBuf = Buffer.allocUnsafe(headLen);
    if (headLen > 0) {
      const { bytesRead } = await handle.read(headBuf, 0, headLen, 0);
      if (bytesRead !== headLen || sha256(headBuf) !== params.headWitnessDigest) return { kind: 'fallback' };
    }
    const tailLen = params.previousSize - params.tailWitnessOffset;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    if (tailLen > 0) {
      const { bytesRead } = await handle.read(tailBuf, 0, tailLen, params.tailWitnessOffset);
      if (bytesRead !== tailLen || sha256(tailBuf) !== params.tailWitnessDigest) return { kind: 'fallback' };
    }

    const deltaBytes = newSize - params.previousSize;
    let tailRing: Buffer = tailBuf;
    let bytesReadDelta = 0;
    let partial = false;
    let mustFallback = false;
    const appendedMessages = new Map<string, Record<string, unknown>>();

    const fileSystem: JsonlScannerFileSystem = {
      stat: async () => ({ size: newSize, mtimeMs: Number(before.mtimeMs) }),
      read: async (_path, position, length) => {
        params.signal.throwIfAborted();
        if (length <= 0) return Buffer.alloc(0);
        const buf = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buf, 0, length, position);
        const chunk = buf.subarray(0, bytesRead);
        if (bytesRead > 0) {
          tailRing = appendTailRing(tailRing, chunk, WITNESS_BYTES);
          bytesReadDelta += bytesRead;
        }
        return chunk;
      },
    };

    const page = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: params.previousSize,
      maxBytes: deltaBytes,
      maxItems: deltaBytes,
      maxOversizeLineBytes: deltaBytes,
      fileSystem,
      signal: params.signal,
      onLine: line => {
        params.signal.throwIfAborted();
        if (mustFallback) return;
        const value = line.value;
        if (!isRecord(value)) { partial = true; return; }
        // Any rewrite/patch/set/version/sessionId control record requires full replay!
        if ('$rewindTo' in value || '$patch' in value || '$set' in value
          || 'version' in value || 'schemaVersion' in value || typeof value.sessionId === 'string') {
          mustFallback = true;
          return;
        }
        if (typeof value.id !== 'string' || typeof value.type !== 'string') { partial = true; return; }
        if (hasUnknownKeys(value, MESSAGE_ALLOWED_KEYS) || typeof value.timestamp !== 'string') partial = true;
        if (appendedMessages.has(value.id)) {
          mustFallback = true;
          return;
        }
        appendedMessages.set(value.id, value);
      },
    });

    if (mustFallback) return { kind: 'fallback' };
    if (page.truncated || !page.reachedEnd || page.diagnostics?.length) partial = true;

    const after = await stat(filePath, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || bytesReadDelta !== deltaBytes) {
      return { kind: 'fallback' };
    }

    const items: AgentExternalSessionTranscriptItem[] = [];
    for (const [id, message] of appendedMessages) {
      params.signal.throwIfAborted();
      if (projectGeminiMessage(id, message, params.createdAtMs, items)) partial = true;
    }

    return {
      kind: 'delta',
      items,
      partial,
      diagnostics: page.diagnostics,
      fileMeta: {
        size: Number(after.size),
        mtimeNs: after.mtimeNs.toString(),
        ctimeNs: after.ctimeNs.toString(),
        generation: geminiGenerationFromStat(after),
        headWitnessDigest: params.headWitnessDigest,
        tailWitnessOffset: Math.max(0, Number(after.size) - tailRing.length),
        tailWitnessDigest: sha256(tailRing),
      },
    };
  } finally {
    await handle.close();
  }
}
