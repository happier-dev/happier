import { open, stat, type FileHandle } from 'node:fs/promises';
import { parseTimestampMs, PluginError } from '@happier-dev/plugin-sdk';
import { computeFileBoundaryWitness, createExternalSessionUnsupportedTranscriptItem, getFileBoundaryWitnessRanges, hashFileBoundaryWitness, readFileHandleRange, MAX_SOURCE_DIAGNOSTIC_POSITIONS, readJsonlFileBackwardPage, readJsonlFileForwardLines } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { ExternalSessionContentSearchControl, JsonlSourceDiagnostic } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { AgentExternalSessionTranscriptRawRecordSchema, fitAgentExternalSessionsTranscriptPage, isExternalSessionSystemRole } from '@happier-dev/plugin-sdk/sessions/external';
import type { AgentExternalSessionTranscriptItem, AgentExternalSessionsReadAfterTranscriptResult, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { CodeBuddySourceError, isRecord } from './source.js';

const METADATA_HEAD_BYTES = 64 * 1024;
const METADATA_TAIL_BYTES = 256 * 1024;
const RAW_SCAN_CHUNK_BYTES = 256 * 1024;
const COOPERATIVE_REPLAY_STEP_BYTES = 128 * 1024;
const MARKER_RESEND_FORK = Buffer.from('resend-fork-notice', 'utf8');
const MARKER_CONTENT_FILTER = Buffer.from('contentFilterNotice', 'utf8');
const MARKER_OVERLAP_BYTES = Math.max(MARKER_RESEND_FORK.length, MARKER_CONTENT_FILTER.length);

async function scanRawBranchMarkers(file: string, size: number, signal: AbortSignal, sharedHandle?: FileHandle): Promise<Readonly<{ hasBranchMarker: boolean; digest?: string }>> {
  if (size === 0) return { hasBranchMarker: false, digest: hashFileBoundaryWitness(0) };
  const handle = sharedHandle ?? await open(file, 'r');
  try {
    const chunkBuf = Buffer.allocUnsafe(RAW_SCAN_CHUNK_BYTES);
    let overlap = Buffer.alloc(0);
    let offset = 0;
    const { headLength: headTarget, tailLength } = getFileBoundaryWitnessRanges(size);
    const headChunks: Buffer[] = [];
    let headCaptured = 0;
    const tailStart = size - tailLength;
    const tailChunks: Buffer[] = [];
    while (offset < size) {
      signal.throwIfAborted();
      const toRead = Math.min(RAW_SCAN_CHUNK_BYTES, size - offset);
      const { bytesRead } = await handle.read(chunkBuf, 0, toRead, offset);
      if (bytesRead === 0) break;
      const slice = chunkBuf.subarray(0, bytesRead);
      const window = overlap.length > 0 ? Buffer.concat([overlap, slice]) : slice;
      if (window.indexOf(MARKER_RESEND_FORK) !== -1 || window.indexOf(MARKER_CONTENT_FILTER) !== -1) {
        return { hasBranchMarker: true };
      }
      if (headCaptured < headTarget) {
        const take = Math.min(bytesRead, headTarget - headCaptured);
        headChunks.push(Buffer.from(slice.subarray(0, take)));
        headCaptured += take;
      }
      if (tailLength > 0 && offset + bytesRead > tailStart) {
        const localStart = Math.max(0, tailStart - offset);
        tailChunks.push(Buffer.from(slice.subarray(localStart)));
      }
      overlap = bytesRead >= MARKER_OVERLAP_BYTES
        ? Buffer.from(slice.subarray(bytesRead - MARKER_OVERLAP_BYTES))
        : Buffer.from(window.subarray(Math.max(0, window.length - MARKER_OVERLAP_BYTES)));
      offset += bytesRead;
    }
    const head = headChunks.length === 1 ? headChunks[0]! : Buffer.concat(headChunks);
    const tail = tailLength === 0 ? undefined : (tailChunks.length === 1 ? tailChunks[0]! : Buffer.concat(tailChunks));
    return { hasBranchMarker: false, digest: hashFileBoundaryWitness(size, head, tail) };
  } finally {
    if (!sharedHandle) await handle.close();
  }
}

function extractMetadataFromChunk(buffer: Buffer, skipFirstLine: boolean, skipLastLine: boolean, out: { title?: string; cwd?: string }): void {
  const startIdx = skipFirstLine ? (() => { const nl = buffer.indexOf(0x0a); return nl === -1 ? buffer.length : nl + 1; })() : 0;
  const endIdx = skipLastLine ? (() => { const nl = buffer.lastIndexOf(0x0a); return nl === -1 ? startIdx : nl; })() : buffer.length;
  if (endIdx <= startIdx) return;
  const lines = buffer.subarray(startIdx, endIdx).toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (out.title !== undefined && out.cwd !== undefined) return;
    const raw = lines[i]!.trim();
    if (!raw) continue;
    let value: unknown;
    try { value = JSON.parse(raw); } catch { continue; }
    if (!isRecord(value)) continue;
    if (out.cwd === undefined && typeof value.cwd === 'string') out.cwd = value.cwd;
    if (out.title === undefined && value.type === 'summary' && typeof value.summary === 'string') out.title = value.summary;
    if (out.title === undefined && value.type === 'ai-title' && typeof value.aiTitle === 'string') out.title = value.aiTitle;
  }
}

export async function readCodeBuddyMetadata(file: string, signal: AbortSignal, fileSize?: number): Promise<Readonly<{ title?: string; cwd?: string }>> {
  signal.throwIfAborted();
  const size = fileSize ?? Number((await stat(file)).size);
  if (size <= 0) return {};
  const handle = await open(file, 'r');
  try {
    const out: { title?: string; cwd?: string } = {};
    if (size <= METADATA_HEAD_BYTES + METADATA_TAIL_BYTES) {
      const full = await readFileHandleRange(handle, 0, size, signal);
      extractMetadataFromChunk(full, false, false, out);
      return out;
    }
    const tailStart = size - METADATA_TAIL_BYTES;
    const tail = await readFileHandleRange(handle, tailStart, METADATA_TAIL_BYTES, signal);
    extractMetadataFromChunk(tail, true, false, out);
    if (out.title === undefined || out.cwd === undefined) {
      const head = await readFileHandleRange(handle, 0, METADATA_HEAD_BYTES, signal);
      extractMetadataFromChunk(head, false, true, out);
    }
    return out;
  } finally {
    await handle.close();
  }
}

// Pinned native CUSTOM_INPUT_ITEM_TYPES, plus its session-meta storage fact.
const facts = new Set(['custom-title', 'ai-title', 'file-history-snapshot', 'summary', 'topic', 'goal-result', 'goal-progress', 'turn-metrics', 'resend-fork-notice', 'acp-terminal-state', 'request-recovery', 'model-usage', 'credit-usage', 'session-meta']);
const chainTypes = new Set(['message', 'function_call', 'function_call_result', 'function_call_output', 'reasoning']);
type Stamp = { file: string; identity: string; revision: string; size: number; digest: string; replay: { branch: boolean; tip: string | null } };
type Cursor = { v: 2; mode: 'page' | 'tail'; stamp: Stamp; offset: number; expected: string | null; branch: boolean; tip: string | null; pending: boolean };
type ReplayPreparation = { stamp: Stamp; offset: number; hasParent: boolean; hasResend: boolean; hasFilter: boolean; tip: string | null; pending?: string | null };
export type CodeBuddyTranscriptPreparation = { cursor?: string };
type TranscriptPageParams = { file: string; cursor?: string; maxItems: number; maxSerializedBytes: number; signal: AbortSignal;
  preparation?: CodeBuddyTranscriptPreparation; control?: ExternalSessionContentSearchControl;
  onReplayDiagnostic?: (diagnostic: JsonlSourceDiagnostic) => void };
type ProjectedRecord = { item: AgentExternalSessionTranscriptItem; partial: boolean };
type AdvancedTranscript = Extract<AgentExternalSessionsReadAfterTranscriptResult, { outcome: 'advanced' }>;

const unsupportedDiagnostic = { code: 'unsupported_native_record', severity: 'required' as const, count: 1, positions: [] };

function transcriptPageOverflow(): PluginError {
  return new PluginError({ code: 'agent_error', message: 'CodeBuddy result does not fit the supplied result allowance.', retryable: false });
}
export function encodeCursor(value: Cursor): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function decodeCursor(value: string): Cursor {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(value, 'base64url').toString()); } catch { throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy cursor.'); }
  if (!isRecord(parsed) || parsed.v !== 2 || (parsed.mode !== 'page' && parsed.mode !== 'tail') || !isRecord(parsed.stamp)
    || typeof parsed.stamp.file !== 'string' || typeof parsed.stamp.identity !== 'string' || typeof parsed.stamp.revision !== 'string' || typeof parsed.stamp.digest !== 'string'
    || typeof parsed.stamp.size !== 'number' || !Number.isSafeInteger(parsed.stamp.size) || parsed.stamp.size < 0
    || !isRecord(parsed.stamp.replay) || typeof parsed.stamp.replay.branch !== 'boolean' || (parsed.stamp.replay.tip !== null && typeof parsed.stamp.replay.tip !== 'string')
    || typeof parsed.offset !== 'number' || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0 || parsed.offset > parsed.stamp.size
    || typeof parsed.branch !== 'boolean' || (parsed.expected !== null && typeof parsed.expected !== 'string')
    || (parsed.tip !== null && typeof parsed.tip !== 'string') || typeof parsed.pending !== 'boolean') throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy cursor.');
  return { v: 2, mode: parsed.mode, stamp: { file: parsed.stamp.file, identity: parsed.stamp.identity, revision: parsed.stamp.revision, size: parsed.stamp.size, digest: parsed.stamp.digest, replay: { branch: parsed.stamp.replay.branch, tip: parsed.stamp.replay.tip } }, offset: parsed.offset, expected: parsed.expected, branch: parsed.branch, tip: parsed.tip, pending: parsed.pending };
}
async function replayStep(state: ReplayPreparation, signal: AbortSignal, maxBytes: number,
  onDiagnostic?: (diagnostic: JsonlSourceDiagnostic) => void,
  options?: { sharedHandle?: FileHandle; computeDigest?: boolean; cooperativeCap?: boolean }): Promise<boolean> {
  const start = state.offset;
  const { stamp } = state;
  const handle = options?.sharedHandle ?? await open(stamp.file, 'r');
  try {
    const stepBytes = options?.cooperativeCap ? Math.min(maxBytes, COOPERATIVE_REPLAY_STEP_BYTES) : maxBytes;
    const page = await readJsonlFileForwardLines({ filePath: stamp.file, offsetBytes: start, maxBytes: stepBytes,
      maxOversizeLineBytes: Math.max(1, stamp.size), maxItems: Number.MAX_SAFE_INTEGER,
      fileSystem: {
        stat: async () => ({ size: stamp.size, mtimeMs: 0 }),
        read: async (_file, position, length) => readFileHandleRange(handle, position, length, signal),
      },
      ...(onDiagnostic ? { onDiagnostic } : {}),
      onLine: line => {
        signal.throwIfAborted(); const value = line.value; if (!isRecord(value)) return;
        state.hasParent ||= typeof value.parentId === 'string';
        state.hasFilter ||= isRecord(value.providerData) && Boolean(value.providerData.contentFilterNotice);
        if (value.type === 'resend-fork-notice') { state.hasResend = true; state.pending = typeof value.parentId === 'string' ? value.parentId : null; }
        else if (!facts.has(String(value.type))) { delete state.pending; if (typeof value.id === 'string') state.tip = value.id; }
      },
    });
    if (page.nextOffsetBytes <= start && start < stamp.size) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy replay made no progress.');
    state.offset = page.nextOffsetBytes;
    if (options?.computeDigest !== false) {
      stamp.digest = await computeFileBoundaryWitness(handle, state.offset, signal);
    }
    stamp.replay = { branch: state.pending !== undefined || state.hasParent && (state.hasResend || state.hasFilter),
      tip: state.pending === undefined ? state.tip : state.pending };
    return page.reachedEnd;
  } finally {
    if (!options?.sharedHandle) await handle.close();
  }
}
function decodePreparation(cursor: string): ReplayPreparation {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy replay cursor.'); }
  if (!isRecord(parsed) || typeof parsed.page !== 'string' || typeof parsed.hasParent !== 'boolean' || typeof parsed.hasResend !== 'boolean'
    || typeof parsed.hasFilter !== 'boolean' || (parsed.tip !== null && typeof parsed.tip !== 'string')
    || (parsed.pending !== undefined && parsed.pending !== null && typeof parsed.pending !== 'string')) throw new CodeBuddySourceError('invalid_request', 'Invalid CodeBuddy replay cursor.');
  const page = decodeCursor(parsed.page);
  return { stamp: page.stamp, offset: page.offset, hasParent: parsed.hasParent, hasResend: parsed.hasResend, hasFilter: parsed.hasFilter,
    tip: parsed.tip, ...(parsed.pending === undefined ? {} : { pending: parsed.pending }) };
}
function encodePreparation(state: ReplayPreparation): string {
  const { stamp, offset, ...replay } = state;
  return Buffer.from(JSON.stringify({ ...replay, page: encodeCursor({ v: 2, mode: 'page', stamp, offset,
    expected: null, branch: false, tip: null, pending: false }) })).toString('base64url');
}
async function verifyPrefix(stamp: Stamp, size: number, signal: AbortSignal, sharedHandle?: FileHandle): Promise<void> {
  const handle = sharedHandle ?? await open(stamp.file, 'r');
  try {
    const digest = await computeFileBoundaryWitness(handle, size, signal);
    if (digest !== stamp.digest) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy transcript was rewritten.');
  } finally {
    if (!sharedHandle) await handle.close();
  }
}
async function stampFile(file: string, signal: AbortSignal, options: {
  prior?: Stamp; replayStamp?: Stamp; preparation?: CodeBuddyTranscriptPreparation; control?: ExternalSessionContentSearchControl; maxBytes: number;
  onDiagnostic?: (diagnostic: JsonlSourceDiagnostic) => void;
  sharedHandle?: () => Promise<FileHandle>;
}): Promise<Stamp> {
  const { prior, replayStamp, preparation, control, maxBytes, sharedHandle } = options;
  signal.throwIfAborted();
  const info = await stat(file, { bigint: true }).catch((error: unknown) => {
    if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  });
  if (!info?.isFile()) throw new CodeBuddySourceError('source_unavailable', 'CodeBuddy transcript is unavailable.');
  const identity = `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  const revision = `${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  if (prior && (prior.file !== file || prior.identity !== identity || info.size < BigInt(prior.size))) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy transcript was rewritten.');
  // The cursor carries this observation, not a second process-wide cache.
  // Unchanged native files need only stat; changed stats still prove the
  // bounded boundary witness so growth cannot conceal a rewrite of earlier messages.
  if (prior?.revision === revision) return prior;
  if (prior) await verifyPrefix(prior, prior.size, signal, sharedHandle ? await sharedHandle() : undefined);
  const size = prior?.size ?? Number(info.size);
  if (prior) return { ...prior, revision };
  if (replayStamp?.file === file && replayStamp.identity === identity
    && replayStamp.revision === revision && BigInt(replayStamp.size) === info.size) return replayStamp;
  // Native default replay retains ordinary disconnected history. Only an
  // explicit resend/content-filter record selects a parent-chain projection.
  // When neither marker exists in raw bytes (common non-branched session),
  // skip full forward JSON.parse replay completely.
  if (!preparation?.cursor && !options.onDiagnostic) {
    const raw = await scanRawBranchMarkers(file, size, signal, sharedHandle && size > 0 ? await sharedHandle() : undefined);
    if (!raw.hasBranchMarker && raw.digest !== undefined) {
      return { file, identity, revision, size, digest: raw.digest, replay: { branch: false, tip: null } };
    }
  }
  const state: ReplayPreparation = preparation?.cursor ? decodePreparation(preparation.cursor)
    : { stamp: { file, identity, revision, size, digest: '', replay: { branch: false, tip: null } },
      offset: 0, hasParent: false, hasResend: false, hasFilter: false, tip: null };
  if (state.stamp.file !== file || state.stamp.identity !== identity || info.size < BigInt(state.stamp.size))
    throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy transcript changed during replay.');
  if (state.stamp.revision !== revision) {
    await verifyPrefix(state.stamp, state.offset, signal, sharedHandle && !control ? await sharedHandle() : undefined);
    state.stamp.revision = revision;
  }
  if (control) {
    const step = async () => {
      if (state.offset >= state.stamp.size) return true;
      const complete = await replayStep(state, signal, maxBytes, options.onDiagnostic, { cooperativeCap: true });
      if (preparation) preparation.cursor = encodePreparation(state);
      return complete;
    };
    await control.prepare(step);
    return state.stamp;
  }
  const handle = sharedHandle ? await sharedHandle() : await open(file, 'r');
  try {
    while (state.offset < state.stamp.size) {
      const complete = await replayStep(state, signal, maxBytes, options.onDiagnostic, { sharedHandle: handle, computeDigest: false });
      if (complete) break;
    }
    state.stamp.digest = await computeFileBoundaryWitness(handle, state.stamp.size, signal);
    return state.stamp;
  } finally {
    if (!sharedHandle) await handle.close();
  }
}
function textContent(value: unknown): { text: string; partial: boolean } {
  if (typeof value === 'string') return { text: value, partial: false };
  if (!Array.isArray(value)) return { text: '', partial: true };
  let partial = false;
  const text = value.flatMap(block => {
    if (!isRecord(block)) { partial = true; return []; }
    if (['input_text', 'output_text', 'text'].includes(String(block.type)) && typeof block.text === 'string') return [block.text];
    // Native media has no text projection. Unknown blocks must remain visible.
    if (!['input_image', 'input_audio', 'input_file'].includes(String(block.type))) partial = true;
    return [];
  }).join('\n');
  return { text, partial };
}
function project(value: unknown, position: number): ProjectedRecord | null {
  const id = isRecord(value) && typeof value.id === 'string' && value.id ? value.id : `byte:${position}`;
  const createdAtMs = isRecord(value) ? parseTimestampMs(value.timestamp) ?? 0 : 0;
  const unsupported = () => ({ item: createExternalSessionUnsupportedTranscriptItem({ agentId: 'codebuddy', id: `${id}:unsupported`, createdAtMs }), partial: true });
  if (!isRecord(value) || value.version !== undefined || value.schemaVersion !== undefined) return unsupported();
  if (facts.has(String(value.type)) || value.type === 'reasoning') return null;
  if (value.type === 'function_call') {
    if (typeof value.callId !== 'string' || typeof value.name !== 'string' || typeof value.arguments !== 'string') return unsupported();
    let input: unknown;
    try { input = JSON.parse(value.arguments); } catch { return unsupported(); }
    const raw = AgentExternalSessionTranscriptRawRecordSchema.safeParse({
      role: 'agent', content: { type: 'acp', agentId: 'codebuddy',
        data: { type: 'tool-call', callId: value.callId, name: value.name, input } },
    });
    return raw.success ? { partial: false, item: { id, createdAtMs, messageRole: 'event', raw: raw.data } } : unsupported();
  }
  const role = value.type === 'message' && value.role === 'user' ? 'user' : value.type === 'message' && value.role === 'assistant' ? 'agent' : null;
  const tool = value.type === 'function_call_result' || value.type === 'function_call_output';
  if (!role && !tool) {
    if (value.type === 'message' && isExternalSessionSystemRole(value.role)) return null;
    return unsupported();
  }
  const body = textContent(tool && isRecord(value.output) ? [value.output] : tool ? value.output : value.content);
  if (!body.text) return body.partial ? unsupported() : null;
  const item: AgentExternalSessionTranscriptItem = { id, createdAtMs, messageRole: role === 'user' ? 'user' : tool ? 'event' : 'agent',
    ...(role === 'user' ? { userProjection: 'source_fact' as const } : {}),
    raw: role === 'user' ? { role: 'user', content: { type: 'text', text: body.text } }
      : { role: 'agent', content: { type: 'acp', agentId: 'codebuddy', data: tool
        ? { type: 'tool-result', id, callId: typeof value.callId === 'string' ? value.callId : id, output: body.text }
        : { type: 'message', message: body.text } } } };
  return { item, partial: body.partial };
}

/** A bounded backward walk over the native active parent chain. No body cache. */
export async function readCodeBuddyTranscriptWindow(params: TranscriptPageParams, replayStamp?: Stamp) {
  const previous = params.cursor ? decodeCursor(params.cursor) : null;
  if (previous && previous.mode !== 'page') throw new CodeBuddySourceError('invalid_request', 'Expected a CodeBuddy page cursor.');
  let openHandle: FileHandle | undefined;
  const getSharedHandle = async (): Promise<FileHandle> => {
    params.signal.throwIfAborted();
    openHandle ??= await open(params.file, 'r');
    return openHandle;
  };
  try {
    const stamp = await stampFile(params.file, params.signal, { prior: previous?.stamp, replayStamp, preparation: params.preparation,
      control: params.control, maxBytes: params.maxSerializedBytes, onDiagnostic: params.onReplayDiagnostic, sharedHandle: getSharedHandle });
    let offset = previous?.offset ?? stamp.size;
    let expected = previous ? previous.expected : stamp.replay.tip;
    const branch = previous?.branch ?? stamp.replay.branch;
    let tip = previous?.tip ?? null;
    let tornTail = false;
    let title: string | undefined;
    let cwd: string | undefined;
    const newest: Array<ProjectedRecord & { offset: number; expected: string | null }> = [];
    let bytes = 0;
    const sourceDiagnostics: JsonlSourceDiagnostic[] = [];
    const batchMaxBytes = !branch && params.maxItems < Number.MAX_SAFE_INTEGER
      ? Math.min(params.maxSerializedBytes, Math.max(64 * 1024, params.maxItems * 2048))
      : params.maxSerializedBytes;
    const backwardFs = {
      stat: async () => ({ size: stamp.size, mtimeMs: 0 }),
      read: async (_file: string, position: number, length: number) => readFileHandleRange(await getSharedHandle(), position, length, params.signal),
    };
    const maxBatches = batchMaxBytes < params.maxSerializedBytes ? Math.ceil(params.maxSerializedBytes / batchMaxBytes) : 1;
    let batches = 0;
    while (offset > 0 && newest.length < params.maxItems && bytes < params.maxSerializedBytes && batches < maxBatches) {
      batches += 1;
      const page = await readJsonlFileBackwardPage({
        filePath: params.file,
        endOffsetBytes: offset,
        maxBytes: batchMaxBytes,
        maxOversizeLineBytes: params.maxSerializedBytes,
        maxItems: Number.MAX_SAFE_INTEGER,
        includeMalformedRecords: true,
        fileSystem: backwardFs,
      });
      if (page.diagnostics?.length) sourceDiagnostics.push(...page.diagnostics);
      if (offset === stamp.size && page.tailOffsetBytes !== null && page.tailOffsetBytes < offset) tornTail = true;
      if (offset > 0 && page.nextEndOffsetBytes >= offset) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy record exceeds the supplied page allowance.');
      let exhaustedBatch = true;
      for (const line of [...page.items].reverse()) {
        params.signal.throwIfAborted();
        if (newest.length >= params.maxItems || bytes >= params.maxSerializedBytes) { exhaustedBatch = false; break; }
        const value = line.value;
        if (isRecord(value)) {
          if (typeof value.cwd === 'string') cwd ??= value.cwd;
          if (value.type === 'summary' && typeof value.summary === 'string') title ??= value.summary;
          if (value.type === 'ai-title' && typeof value.aiTitle === 'string') title ??= value.aiTitle;
          if (chainTypes.has(String(value.type))) {
            if (branch && (expected === null || value.id !== expected)) { offset = line.startOffsetBytes; continue; }
          }
        }
        const projection = project(value, line.startOffsetBytes);
        const itemBytes = projection ? Buffer.byteLength(JSON.stringify(projection.item)) : 0;
        if (newest.length > 0 && bytes + itemBytes > params.maxSerializedBytes) { exhaustedBatch = false; break; }
        if (itemBytes > params.maxSerializedBytes) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy record exceeds the supplied page allowance.');
        bytes += itemBytes;
        if (branch && isRecord(value) && chainTypes.has(String(value.type)) && typeof value.id === 'string') {
          expected = typeof value.parentId === 'string' ? value.parentId : typeof value.logicalParentId === 'string' ? value.logicalParentId : null;
        }
        offset = line.startOffsetBytes;
        if (projection) {
          newest.push({ ...projection, offset, expected });
          tip ??= projection.item.id;
        }
      }
      if (exhaustedBatch) offset = page.nextEndOffsetBytes;
      else break;
      if (page.reachedStart) break;
    }
    const incompleteChain = offset === 0 && branch && expected !== null && sourceDiagnostics.length === 0;
    await stampFile(params.file, params.signal, { prior: stamp, maxBytes: params.maxSerializedBytes, sharedHandle: getSharedHandle });
    const state: Cursor = { v: 2, mode: 'page', stamp, offset, expected, branch, tip, pending: false };
    const tailCursor = encodeCursor({ ...state, mode: 'tail', offset: stamp.size, expected: null });
    return { records: newest.reverse(), state, nextCursor: offset > 0 ? encodeCursor(state) : null, tailCursor, tornTail,
      incompleteChain, sourceDiagnostics, title, cwd };
  } finally {
    if (openHandle) await openHandle.close();
  }
}

export async function pageCodeBuddyTranscript(params: TranscriptPageParams): Promise<AgentExternalSessionsTranscriptPage & { tailCursor: string }> {
  const { records, state, nextCursor, tailCursor, tornTail, incompleteChain, sourceDiagnostics } = await readCodeBuddyTranscriptWindow(params);
  const fitted = await fitAgentExternalSessionsTranscriptPage<AgentExternalSessionsTranscriptPage & { tailCursor: string }>({
    start: 0, end: records.length, direction: 'older', maxSerializedBytes: params.maxSerializedBytes,
    build(start, end) {
      const retained = records.slice(start, end);
      const first = retained[0];
      const continuation = start > 0 && first
        ? encodeCursor({ ...state, offset: first.offset, expected: first.expected })
        : nextCursor;
      const partial = tornTail || (start === 0 && incompleteChain) || retained.some(record => record.partial);
      return { items: retained.map(record => record.item), nextCursor: continuation, tailCursor, hasMore: continuation !== null,
        ...(partial ? { truncated: true } : {}),
        ...(sourceDiagnostics.length || partial ? { diagnostics: [
          ...sourceDiagnostics, ...(partial ? [unsupportedDiagnostic] : []),
        ] } : {}) };
    },
  });
  if (!fitted) throw transcriptPageOverflow();
  return fitted;
}

export async function readAfterCodeBuddyTranscript(params: { file: string; cursor: string; maxItems: number; maxSerializedBytes: number; signal: AbortSignal }): Promise<AgentExternalSessionsReadAfterTranscriptResult> {
  params.signal.throwIfAborted();
  const previous = decodeCursor(params.cursor);
  if (previous.mode !== 'tail') throw new CodeBuddySourceError('invalid_request', 'Expected a CodeBuddy tail cursor.');
  const info = await stat(params.file, { bigint: true }).catch((error: unknown) => {
    if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  });
  if (!info?.isFile()) return { outcome: 'source_unavailable' } as const;
  const identity = `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  const currentSize = Number(info.size);
  const revision = `${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  if (previous.stamp.file !== params.file || previous.stamp.identity !== identity || currentSize < previous.stamp.size) {
    return { outcome: 'source_replaced' } as const;
  }
  if (currentSize === previous.stamp.size && previous.stamp.revision === revision && !previous.pending) {
    return { outcome: 'already_current' } as const;
  }

  let needsFullReplay = previous.branch || (previous.pending && currentSize === previous.stamp.size);
  const handle = await open(params.file, 'r');
  try {
    if (previous.stamp.revision !== revision) {
      const priorDigest = await computeFileBoundaryWitness(handle, previous.stamp.size, params.signal);
      if (priorDigest !== previous.stamp.digest) return { outcome: 'source_replaced' } as const;
    }
    if (currentSize === previous.stamp.size && !previous.pending) {
      return { outcome: 'already_current' } as const;
    }

    if (!needsFullReplay && currentSize > previous.stamp.size) {
      const records: Array<ProjectedRecord & { offset: number }> = [];
      let bytes = 0;
      let firstSourceDiagnostic: JsonlSourceDiagnostic | undefined;
      let malformedRecordCount = 0;
      const malformedPositions: number[] = [];
      let scanOffset = previous.stamp.size;
      let consumedOffset = previous.stamp.size;
      let stoppedEarly = false;
      let sawTornTail = false;

      const onDiagnostic = (diagnostic: JsonlSourceDiagnostic) => {
        const position = diagnostic.positions[0];
        if (position === undefined || position < previous.stamp.size) return;
        firstSourceDiagnostic ??= diagnostic;
        malformedRecordCount += diagnostic.count;
        if (malformedPositions.length < MAX_SOURCE_DIAGNOSTIC_POSITIONS) malformedPositions.push(position);
      };

      const fs = {
        stat: async () => ({ size: currentSize, mtimeMs: 0 }),
        read: async (_file: string, position: number, length: number) => readFileHandleRange(handle, position, length, params.signal),
      };

      while (scanOffset < currentSize && !stoppedEarly && !needsFullReplay) {
        params.signal.throwIfAborted();
        const chunkPage = await readJsonlFileForwardLines({
          filePath: params.file,
          offsetBytes: scanOffset,
          maxBytes: params.maxSerializedBytes,
          maxOversizeLineBytes: params.maxSerializedBytes,
          maxItems: Number.MAX_SAFE_INTEGER,
          fileSystem: fs,
          onDiagnostic,
        });
        for (const line of chunkPage.items) {
          params.signal.throwIfAborted();
          const isUnterminated = line.endOffsetBytes === currentSize;
          if (isUnterminated && line.value === null && line.rawLine !== 'null') {
            sawTornTail = true;
            stoppedEarly = true;
            break;
          }
          const value = line.value;
          if (isRecord(value) && (value.type === 'resend-fork-notice'
            || (isRecord(value.providerData) && Boolean(value.providerData.contentFilterNotice)))) {
            needsFullReplay = true;
            break;
          }
          const lineNextOffset = isUnterminated ? currentSize : line.endOffsetBytes + 1;
          const projection = project(value, line.startOffsetBytes);
          if (projection) {
            const lineBytes = Buffer.byteLength(JSON.stringify(projection.item));
            if (records.length >= params.maxItems || (records.length > 0 && bytes + lineBytes > params.maxSerializedBytes)) {
              stoppedEarly = true;
              break;
            }
            if (lineBytes > params.maxSerializedBytes) {
              throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy record exceeds the supplied page allowance.');
            }
            records.push({ ...projection, offset: lineNextOffset });
            bytes += lineBytes;
          }
          consumedOffset = lineNextOffset;
        }
        if (needsFullReplay || stoppedEarly) break;
        if (chunkPage.nextOffsetBytes <= scanOffset) break;
        consumedOffset = chunkPage.nextOffsetBytes;
        scanOffset = chunkPage.nextOffsetBytes;
        if (chunkPage.reachedEnd) break;
      }

      if (!needsFullReplay) {
        const cursorAt = (offset: number, tip: string | null, hasMore: boolean, digest: string) => encodeCursor({
          v: 2, mode: 'tail',
          stamp: { file: params.file, identity, revision, size: offset, digest, replay: previous.stamp.replay },
          offset, expected: null, branch: false, tip, pending: hasMore,
        });
        const sourceDiagnostic = firstSourceDiagnostic && {
          ...firstSourceDiagnostic, count: malformedRecordCount, positions: malformedPositions,
        };
        const fitted = await fitAgentExternalSessionsTranscriptPage<AdvancedTranscript>({
          start: 0, end: records.length, direction: 'newer', maxSerializedBytes: params.maxSerializedBytes,
          build(start, end) {
            const shortened = end < records.length;
            const offset = shortened ? records[end - 1]!.offset : stoppedEarly ? consumedOffset : currentSize;
            const hasMore = shortened || (stoppedEarly && !sawTornTail && offset < currentSize);
            const retained = records.slice(start, end);
            const partial = (!shortened && sawTornTail) || retained.some(record => record.partial);
            // All boundary witnesses have the same encoded length. Read the selected boundary once.
            return { outcome: 'advanced', items: retained.map(record => record.item),
              nextCursor: cursorAt(offset, retained.at(-1)?.item.id ?? previous.tip, hasMore, previous.stamp.digest),
              boundary: String(offset), hasMore,
              ...(sourceDiagnostic || partial ? { diagnostics: [
                ...(sourceDiagnostic ? [sourceDiagnostic] : []), ...(partial ? [unsupportedDiagnostic] : []),
              ] } : {}) };
          },
        });
        if (!fitted) throw transcriptPageOverflow();
        const nextOffset = Number(fitted.boundary);
        const nextDigest = await computeFileBoundaryWitness(handle, nextOffset, params.signal);
        const afterInfo = await stat(params.file, { bigint: true }).catch((error: unknown) => {
          if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
          throw error;
        });
        if (!afterInfo?.isFile()) return { outcome: 'source_unavailable' } as const;
        if (`${afterInfo.dev}:${afterInfo.ino}:${afterInfo.birthtimeNs}` !== identity || Number(afterInfo.size) < currentSize) {
          return { outcome: 'source_replaced' } as const;
        }
        return { ...fitted, nextCursor: cursorAt(nextOffset, fitted.items.at(-1)?.id ?? previous.tip, fitted.hasMore, nextDigest) };
      }
    }
  } finally {
    await handle.close();
  }

  const appendedChunks: ProjectedRecord[][] = [];
  let totalAppended = 0;
  let firstSourceDiagnostic: JsonlSourceDiagnostic | undefined;
  let malformedRecordCount = 0;
  const malformedPositions: number[] = [];
  let replayLoss = false;
  let cursor: string | undefined;
  let tailCursor = '';
  let found = previous.tip === null;
  const onReplayDiagnostic = (diagnostic: JsonlSourceDiagnostic) => {
    const position = diagnostic.positions[0];
    if (position === undefined || position < previous.stamp.size) return;
    firstSourceDiagnostic ??= diagnostic;
    malformedRecordCount += diagnostic.count;
    if (malformedPositions.length < MAX_SOURCE_DIAGNOSTIC_POSITIONS) malformedPositions.push(position);
  };
  do {
    const page = await readCodeBuddyTranscriptWindow({ ...params, cursor, onReplayDiagnostic },
      previous.pending ? previous.stamp : undefined);
    replayLoss ||= page.tornTail || page.incompleteChain;
    tailCursor ||= page.tailCursor;
    const index = page.records.findIndex(record => record.item.id === previous.tip);
    if (index >= 0) {
      const slice = page.records.slice(index + 1);
      if (slice.length > 0) { appendedChunks.push(slice); totalAppended += slice.length; }
      found = true;
      break;
    }
    if (page.records.length > 0) { appendedChunks.push(page.records); totalAppended += page.records.length; }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  if (!found) return { outcome: 'source_replaced' } as const;
  const records: ProjectedRecord[] = [];
  let bytes = 0;
  outer: for (let chunkIndex = appendedChunks.length - 1; chunkIndex >= 0; chunkIndex -= 1) {
    const chunk = appendedChunks[chunkIndex]!;
    for (let itemIndex = 0; itemIndex < chunk.length; itemIndex += 1) {
      const record = chunk[itemIndex]!;
      const size = Buffer.byteLength(JSON.stringify(record.item));
      if (records.length >= params.maxItems || (records.length > 0 && bytes + size > params.maxSerializedBytes)) break outer;
      if (size > params.maxSerializedBytes) throw new CodeBuddySourceError('source_discontinuity', 'CodeBuddy record exceeds the supplied page allowance.');
      records.push(record); bytes += size;
    }
  }
  const next = decodeCursor(tailCursor);
  const sourceDiagnostic = firstSourceDiagnostic && {
    ...firstSourceDiagnostic, count: malformedRecordCount, positions: malformedPositions,
  };
  const fitted = await fitAgentExternalSessionsTranscriptPage<AdvancedTranscript>({
    start: 0, end: records.length, direction: 'newer', maxSerializedBytes: params.maxSerializedBytes,
    build(start, end) {
      const retained = records.slice(start, end);
      const hasMore = end < totalAppended;
      const partial = replayLoss || retained.some(record => record.partial);
      const nextCursor = encodeCursor({ ...next, tip: retained.at(-1)?.item.id ?? previous.tip, pending: hasMore });
      return { outcome: 'advanced', items: retained.map(record => record.item), nextCursor, boundary: String(next.stamp.size), hasMore,
        ...(sourceDiagnostic || partial ? { diagnostics: [
          ...(sourceDiagnostic ? [sourceDiagnostic] : []), ...(partial ? [unsupportedDiagnostic] : []),
        ] } : {}) };
    },
  });
  if (!fitted) throw transcriptPageOverflow();
  return fitted;
}
