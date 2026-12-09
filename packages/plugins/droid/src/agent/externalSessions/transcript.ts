import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { readJsonlFileForwardLines, type JsonlScannerFileSystem, type JsonlSourceDiagnostic } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import { DroidReadError } from './source.js';

const HEADER_HEAD_BYTES = 16_384;
const WITNESS_BYTES = 1_024;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

const HEADER_ALLOWED_KEYS = new Set([
  'type', 'id', 'version', 'title', 'owner', 'cwd', 'parent', 'lastCwd', 'organizationId',
  'isSessionTitleManuallySet', 'callingSessionId', 'callingToolUseId', 'forkedAtMessageId', 'hostId',
  'isSessionTitleLoadRetryDisabled',
]);
const MESSAGE_ALLOWED_KEYS = new Set(['type', 'id', 'parentId', 'timestamp', 'message', 'seq']);
const INNER_MESSAGE_ALLOWED_KEYS = new Set([
  'role', 'content', 'visibility', 'hookEventName', 'modelId', 'reasoningEffort', 'systemNotice', 'interactionMode', 'openaiMessageId',
]);
const TURN_OUTCOME_ALLOWED_KEYS = new Set(['type', 'turnId', 'reason', 'resultKind']);
const KNOWN_BLOCKS = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result', 'document', 'image']);

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function digest(value: string | Buffer): string { return createHash('sha256').update(value).digest('base64url'); }
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(value: string): Record<string, unknown> {
  try { const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); if (record(parsed)) return parsed; } catch {}
  throw new DroidReadError('invalid_request', 'Invalid Droid transcript continuation.');
}
export function index(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
export function fileIdentityFromStat(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

type NativeRow = { value: Record<string, unknown>; parentId: string | null; id: string };

export type DroidSessionHeader = Readonly<{
  sessionId: string;
  title?: string;
  cwd?: string;
  updatedAtMs: number;
  headerPartial: boolean;
}>;

export type DroidTranscript = {
  sessionId: string; title?: string; cwd?: string; createdAtMs?: number; updatedAtMs: number;
  items: AgentExternalSessionTranscriptItem[]; texts: string[]; partial: boolean;
  sourceDiagnostics?: readonly JsonlSourceDiagnostic[];
  size: number; mtimeNs: string; ctimeNs: string;
  identity: string; digest: string;
  prefixDigest?: string;
  leafId: string | null;
  headWitnessDigest: string;
  tailWitnessOffset: number;
  tailWitnessDigest: string;
};

export type DroidTranscriptDeltaResult =
  | Readonly<{ kind: 'fallback' }>
  | Readonly<{
      kind: 'delta';
      items: AgentExternalSessionTranscriptItem[];
      partial: boolean;
      sourceDiagnostics?: readonly JsonlSourceDiagnostic[];
      size: number;
      mtimeNs: string;
      ctimeNs: string;
      identity: string;
      leafId: string | null;
      tailWitnessOffset: number;
      tailWitnessDigest: string;
    }>;

function visible(row: NativeRow): boolean {
  const message = row.value.message;
  return record(message) && message.visibility === undefined && message.hookEventName === undefined
    && (message.role === 'user' || message.role === 'assistant');
}
function textBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (let i = 0; i < content.length; i += 1) {
    const part = content[i];
    if (record(part) && part.type === 'text' && typeof part.text === 'string') {
      out = out.length > 0 ? `${out}\n${part.text}` : part.text;
    }
  }
  return out;
}
function hasUnknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in value) {
    if (!allowed.has(key)) return true;
  }
  return false;
}
function normalize(row: NativeRow, fileKey: string): { item: AgentExternalSessionTranscriptItem; text: string }[] {
  if (!visible(row) || !record(row.value.message)) return [];
  const message = row.value.message;
  const createdAtMs = typeof row.value.timestamp === 'string' ? Date.parse(row.value.timestamp) : 0;
  const content = message.content;
  const text = textBlocks(content);
  const base = { createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0 };
  const projected: { item: AgentExternalSessionTranscriptItem; text: string }[] = [];
  if (text.trim()) projected.push({ text, item: { ...base, id: `${fileKey}:${row.id}:text`,
    messageRole: message.role === 'user' ? 'user' : 'agent',
    ...(message.role === 'user' ? { userProjection: 'source_fact' as const } : {}),
    raw: message.role === 'user' ? { role: 'user', content: { type: 'text', text } }
      : { role: 'agent', content: { type: 'acp', agentId: 'droid', data: { type: 'message', message: text } } } } });
  // Tool input, thinking and documents never become searchable prose. A true
  // tool result is a separate canonical tool row, retained for Memory's existing
  // includeToolOutput policy rather than relabelled as a human message.
  if (Array.isArray(content)) for (let partIndex = 0; partIndex < content.length; partIndex += 1) {
    const part = content[partIndex];
    if (!record(part)) continue;
    if (part.type === 'tool_use' && typeof part.name === 'string') {
      const callId = typeof part.id === 'string' ? part.id : row.id;
      projected.push({
        text: '',
        item: {
          ...base,
          id: `${fileKey}:${row.id}:call:${partIndex}`,
          messageRole: 'event',
          raw: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'droid',
              data: { type: 'tool-call', callId, name: part.name, input: (part.input ?? {}) as Record<string, never> },
            },
          } as AgentExternalSessionTranscriptItem['raw'],
        },
      });
      continue;
    }
    if (part.type !== 'tool_result') continue;
    const output = textBlocks(part.content);
    if (!output.trim()) continue;
    projected.push({ text: output, item: { ...base, id: `${fileKey}:${row.id}:tool:${partIndex}`, messageRole: 'event',
      raw: { role: 'agent', content: { type: 'acp', agentId: 'droid', data: {
        type: 'tool-result', callId: typeof part.tool_use_id === 'string' ? part.tool_use_id : row.id,
        output, ...(part.is_error === true ? { isError: true } : {}),
      } } } } });
  }
  return projected;
}

function validateHeader(header: unknown): {
  sessionId: string;
  title?: string;
  cwd?: string;
  headerPartial: boolean;
} {
  if (!record(header) || header.type !== 'session_start' || header.version !== 2 || typeof header.id !== 'string' || !header.id) {
    throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.');
  }
  return {
    sessionId: header.id,
    ...(typeof header.title === 'string' ? { title: header.title } : {}),
    ...(typeof header.cwd === 'string' ? { cwd: header.cwd } : {}),
    headerPartial: hasUnknownKeys(header, HEADER_ALLOWED_KEYS),
  };
}

function validateNativeRow(value: unknown): { row: NativeRow; partial: boolean } | 'bookkeeping' | null {
  if (!record(value)) return null;
  if (value.type === 'agent_turn_outcome') {
    return typeof value.turnId === 'string' && value.turnId.length > 0
      && typeof value.reason === 'string' && typeof value.resultKind === 'string'
      && !hasUnknownKeys(value, TURN_OUTCOME_ALLOWED_KEYS) ? 'bookkeeping' : null;
  }
  if (value.type !== 'message' || typeof value.id !== 'string' || !value.id
    || (value.parentId !== undefined && value.parentId !== null && typeof value.parentId !== 'string') || !record(value.message)) {
    return null;
  }
  const content = value.message.content;
  const role = value.message.role;
  let partial = hasUnknownKeys(value, MESSAGE_ALLOWED_KEYS)
    || hasUnknownKeys(value.message, INNER_MESSAGE_ALLOWED_KEYS)
    || (role !== 'user' && role !== 'assistant')
    || (typeof content !== 'string' && !Array.isArray(content));
  if (!partial && Array.isArray(content)) {
    for (let i = 0; i < content.length; i += 1) {
      const part = content[i];
      if (!record(part) || !KNOWN_BLOCKS.has(String(part.type))) {
        partial = true;
        break;
      }
    }
  }
  return { row: { value, id: value.id, parentId: typeof value.parentId === 'string' ? value.parentId : null }, partial };
}

/** Bounded 16KB head read for fast session-ID location and metadata listing.
 * Falls back to full line-0 scan only if line 0 itself exceeds 16KB. */
export async function readDroidSessionHeader(filePath: string, signal: AbortSignal): Promise<DroidSessionHeader> {
  signal.throwIfAborted();
  const info = await stat(filePath, { bigint: true });
  const fileSize = Number(info.size);
  const updatedAtMs = Math.max(0, Math.trunc(Number(info.mtimeMs)));
  if (fileSize === 0) throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.');
  const headLen = Math.min(fileSize, HEADER_HEAD_BYTES);
  const buf = Buffer.allocUnsafe(headLen);
  const handle = await open(filePath, 'r');
  let bytesRead = 0;
  try {
    signal.throwIfAborted();
    const res = await handle.read(buf, 0, headLen, 0);
    bytesRead = res.bytesRead;
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  const slice = buf.subarray(0, bytesRead);
  const nl = slice.indexOf(0x0a);
  if (nl >= 0 || bytesRead >= fileSize) {
    // Check if there are leading blank lines before line 0
    let start = 0;
    while (start < bytesRead) {
      const nextNl = slice.indexOf(0x0a, start);
      const end = nextNl >= 0 ? nextNl : bytesRead;
      const lineBuf = slice.subarray(start, end);
      let decoded: string;
      try { decoded = UTF8_FATAL.decode(lineBuf).trim(); }
      catch { throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.'); }
      if (decoded.length > 0) {
        let parsed: unknown;
        try { parsed = JSON.parse(decoded); }
        catch { throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.'); }
        const h = validateHeader(parsed);
        return { ...h, updatedAtMs };
      }
      if (nextNl < 0) break;
      start = nextNl + 1;
    }
    if (bytesRead >= fileSize) throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.');
  }
  // Line 0 exceeded 16KB; read full line 0 without truncation.
  let firstValue: unknown;
  await readJsonlFileForwardLines({
    filePath,
    offsetBytes: 0,
    maxBytes: fileSize,
    maxItems: 1,
    maxOversizeLineBytes: fileSize,
    signal,
    onLine: line => { firstValue = line.value; },
  });
  const h = validateHeader(firstValue);
  return { ...h, updatedAtMs };
}

function appendTailRing(ring: Buffer, chunk: Buffer, limit: number): Buffer {
  if (chunk.length >= limit) return Buffer.from(chunk.subarray(chunk.length - limit));
  const combined = ring.length + chunk.length;
  if (combined <= limit) return Buffer.concat([ring, chunk], combined);
  const keepFromRing = limit - chunk.length;
  return Buffer.concat([ring.subarray(ring.length - keepFromRing), chunk], limit);
}

/** Schema 2 is characterized by the pinned 0.170.0 native fixture. Parent links
 * and visibility are semantic authority; upstream's flat fold is not used.
 * Streams in a single pass without retaining raw bytes or parsed line arrays. */
export async function readDroidTranscript(
  filePath: string,
  signal: AbortSignal,
  options?: Readonly<{ prefixDigestAtBytes?: number }>,
): Promise<DroidTranscript> {
  signal.throwIfAborted();
  const before = await stat(filePath, { bigint: true });
  const expectedSize = Number(before.size);
  const prefixTarget = options?.prefixDigestAtBytes !== undefined
    && options.prefixDigestAtBytes >= 0
    && options.prefixDigestAtBytes < expectedSize
    ? options.prefixDigestAtBytes
    : null;

  const fullHash = createHash('sha256');
  const prefixHash = prefixTarget !== null ? createHash('sha256') : null;
  const headChunks: Buffer[] = [];
  let headBytes = 0;
  let tailRing: Buffer = Buffer.alloc(0);
  let totalBytesRead = 0;

  let headerMeta: ReturnType<typeof validateHeader> | null = null;
  let partial = false;
  const rows = new Map<string, NativeRow>();
  let leaf: NativeRow | undefined;

  const handle = await open(filePath, 'r');
  let scanDiagnostics: readonly JsonlSourceDiagnostic[] | undefined;
  let scanReachedEnd = true;
  try {
    const fileSystem: JsonlScannerFileSystem = {
      stat: async () => ({ size: expectedSize, mtimeMs: Number(before.mtimeMs) }),
      read: async (_path, position, length) => {
        signal.throwIfAborted();
        if (length <= 0) return Buffer.alloc(0);
        const buf = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buf, 0, length, position);
        const chunk = buf.subarray(0, bytesRead);
        if (position === totalBytesRead && bytesRead > 0) {
          fullHash.update(chunk);
          if (prefixHash !== null && prefixTarget !== null && totalBytesRead < prefixTarget) {
            const take = Math.min(bytesRead, prefixTarget - totalBytesRead);
            prefixHash.update(chunk.subarray(0, take));
          }
          if (headBytes < WITNESS_BYTES) {
            const need = Math.min(bytesRead, WITNESS_BYTES - headBytes);
            headChunks.push(Buffer.from(chunk.subarray(0, need)));
            headBytes += need;
          }
          tailRing = appendTailRing(tailRing, chunk, WITNESS_BYTES);
          totalBytesRead += bytesRead;
        }
        return chunk;
      },
    };

    const parsed = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: 0,
      maxBytes: expectedSize || 1,
      maxItems: Number.MAX_SAFE_INTEGER,
      maxOversizeLineBytes: expectedSize || 1,
      signal,
      fileSystem,
      onLine: line => {
        signal.throwIfAborted();
        if (headerMeta === null) {
          headerMeta = validateHeader(line.value);
          if (headerMeta.headerPartial) partial = true;
          return;
        }
        const validated = validateNativeRow(line.value);
        if (validated === 'bookkeeping') return;
        if (!validated) { partial = true; return; }
        if (validated.partial) partial = true;
        if (rows.has(validated.row.id)) { partial = true; return; }
        rows.set(validated.row.id, validated.row);
        if (visible(validated.row)) leaf = validated.row;
      },
    });
    scanDiagnostics = parsed.diagnostics;
    scanReachedEnd = parsed.reachedEnd;
    if (parsed.diagnostics?.length || !parsed.reachedEnd || parsed.truncated) partial = true;
  } finally {
    await handle.close();
  }

  const after = await stat(filePath, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
    || before.mtimeNs !== after.mtimeNs || totalBytesRead !== Number(after.size)) {
    throw new DroidReadError('unavailable', 'Droid transcript changed while reading.');
  }
  if (headerMeta === null) {
    throw new DroidReadError('unsupported', 'Droid native transcript version is unsupported.');
  }
  const confirmedHeader = headerMeta as ReturnType<typeof validateHeader>;

  const chain: NativeRow[] = [];
  const visited = new Set<string>();
  let current = leaf;
  while (current) {
    if (visited.has(current.id)) throw new DroidReadError('unsupported', 'Droid native transcript ancestry is cyclic.');
    visited.add(current.id);
    chain.push(current);
    if (current.parentId === null) break;
    const parent = rows.get(current.parentId);
    if (!parent) throw new DroidReadError('unsupported', 'Droid native transcript ancestry is incomplete.');
    current = parent;
  }

  const fileKey = digest(filePath);
  const items: AgentExternalSessionTranscriptItem[] = [];
  const texts: string[] = [];
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const entries = normalize(chain[i]!, fileKey);
    for (let j = 0; j < entries.length; j += 1) {
      items.push(entries[j]!.item);
      texts.push(entries[j]!.text);
    }
  }
  signal.throwIfAborted();

  const fullDigest = fullHash.digest('base64url');
  const headBuf = headChunks.length === 1 ? headChunks[0]! : Buffer.concat(headChunks, headBytes);
  const prefixDigest = options?.prefixDigestAtBytes === undefined
    ? undefined
    : options.prefixDigestAtBytes === expectedSize
      ? fullDigest
      : prefixHash?.digest('base64url');

  return {
    sessionId: confirmedHeader.sessionId,
    ...(confirmedHeader.title !== undefined ? { title: confirmedHeader.title } : {}),
    ...(confirmedHeader.cwd !== undefined ? { cwd: confirmedHeader.cwd } : {}),
    updatedAtMs: Math.max(0, Math.trunc(Number(after.mtimeMs))),
    ...(items[0]?.createdAtMs ? { createdAtMs: items[0].createdAtMs } : {}),
    items,
    texts,
    partial: partial || !scanReachedEnd,
    ...(scanDiagnostics === undefined ? {} : { sourceDiagnostics: scanDiagnostics }),
    size: Number(after.size),
    mtimeNs: after.mtimeNs.toString(),
    ctimeNs: after.ctimeNs.toString(),
    identity: fileIdentityFromStat(after),
    digest: fullDigest,
    ...(prefixDigest !== undefined ? { prefixDigest } : {}),
    leafId: leaf?.id ?? null,
    headWitnessDigest: digest(headBuf),
    tailWitnessOffset: Math.max(0, Number(after.size) - tailRing.length),
    tailWitnessDigest: digest(tailRing),
  };
}

/** O(deltaBytes) incremental append reader. Verifies bounded head & tail witnesses,
 * parses ONLY [previousSize, newSize), and emits directly when appended visible
 * records chain monotonically from previousLeafId. Falls back on fork or rewrite. */
export async function readDroidTranscriptDelta(
  filePath: string,
  params: Readonly<{
    previousSize: number;
    previousLeafId: string | null;
    headWitnessDigest: string;
    tailWitnessOffset: number;
    tailWitnessDigest: string;
    expectedIdentity: string;
    signal: AbortSignal;
  }>,
): Promise<DroidTranscriptDeltaResult> {
  params.signal.throwIfAborted();
  const before = await stat(filePath, { bigint: true });
  const newSize = Number(before.size);
  if (fileIdentityFromStat(before) !== params.expectedIdentity || newSize <= params.previousSize) {
    return { kind: 'fallback' };
  }

  const handle = await open(filePath, 'r');
  try {
    // 1. Verify bounded head & tail witnesses in O(1) I/O
    const headLen = Math.min(WITNESS_BYTES, params.previousSize);
    const headBuf = Buffer.allocUnsafe(headLen);
    if (headLen > 0) {
      const { bytesRead } = await handle.read(headBuf, 0, headLen, 0);
      if (bytesRead !== headLen || digest(headBuf) !== params.headWitnessDigest) return { kind: 'fallback' };
    }
    const tailLen = params.previousSize - params.tailWitnessOffset;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    if (tailLen > 0) {
      const { bytesRead } = await handle.read(tailBuf, 0, tailLen, params.tailWitnessOffset);
      if (bytesRead !== tailLen || digest(tailBuf) !== params.tailWitnessDigest) return { kind: 'fallback' };
    }

    // 2. Scan ONLY appended bytes [previousSize, newSize)
    const deltaBytes = newSize - params.previousSize;
    let tailRing: Buffer = tailBuf;
    let bytesReadDelta = 0;
    let partial = false;
    let mustFallback = false;
    const appendedRows = new Map<string, NativeRow>();
    const monotonicVisible: NativeRow[] = [];
    let currentLeafId = params.previousLeafId;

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

    const parsed = await readJsonlFileForwardLines({
      filePath,
      offsetBytes: params.previousSize,
      maxBytes: deltaBytes,
      maxItems: Number.MAX_SAFE_INTEGER,
      maxOversizeLineBytes: deltaBytes,
      signal: params.signal,
      fileSystem,
      onLine: line => {
        params.signal.throwIfAborted();
        if (mustFallback) return;
        const validated = validateNativeRow(line.value);
        if (validated === 'bookkeeping') return;
        if (!validated) { partial = true; return; }
        if (validated.partial) partial = true;
        const row = validated.row;
        if (appendedRows.has(row.id) || (params.previousLeafId !== null && row.id === params.previousLeafId)) {
          mustFallback = true;
          return;
        }
        appendedRows.set(row.id, row);
        if (visible(row)) {
          // Verify row chains monotonically from currentLeafId (allowing intermediate hidden rows appended in this delta)
          let walkParent: string | null = row.parentId;
          const seen = new Set<string>([row.id]);
          let chains = false;
          while (true) {
            if (walkParent === currentLeafId) { chains = true; break; }
            if (walkParent === null) break;
            if (seen.has(walkParent)) break;
            seen.add(walkParent);
            const intermediate = appendedRows.get(walkParent);
            if (!intermediate || visible(intermediate)) break;
            walkParent = intermediate.parentId;
          }
          if (!chains) {
            mustFallback = true;
            return;
          }
          monotonicVisible.push(row);
          currentLeafId = row.id;
        }
      },
    });

    if (mustFallback) return { kind: 'fallback' };
    if (parsed.diagnostics?.length || !parsed.reachedEnd || parsed.truncated) partial = true;

    const after = await stat(filePath, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || bytesReadDelta !== deltaBytes) {
      throw new DroidReadError('unavailable', 'Droid transcript changed while reading.');
    }

    const items: AgentExternalSessionTranscriptItem[] = [];
    if (monotonicVisible.length > 0) {
      const fileKey = digest(filePath);
      for (let i = 0; i < monotonicVisible.length; i += 1) {
        const entries = normalize(monotonicVisible[i]!, fileKey);
        for (let j = 0; j < entries.length; j += 1) {
          items.push(entries[j]!.item);
        }
      }
    }

    return {
      kind: 'delta',
      items,
      partial,
      ...(parsed.diagnostics === undefined ? {} : { sourceDiagnostics: parsed.diagnostics }),
      size: Number(after.size),
      mtimeNs: after.mtimeNs.toString(),
      ctimeNs: after.ctimeNs.toString(),
      identity: fileIdentityFromStat(after),
      leafId: currentLeafId,
      tailWitnessOffset: Math.max(0, Number(after.size) - tailRing.length),
      tailWitnessDigest: digest(tailRing),
    };
  } finally {
    await handle.close();
  }
}
