import { open, stat, type FileHandle } from 'node:fs/promises';

import { isRecord, parseTimestampMs, PluginError } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentRuntimeJsonValueSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import { fitAgentExternalSessionsTranscriptPage, projectExternalSessionCandidateTitle } from '@happier-dev/plugin-sdk/sessions/external';
import { computeFileBoundaryWitness, createExternalSessionUnsupportedTranscriptItem, readFileHandleRange, readJsonlFileBackwardPage, readJsonlFileForward, readJsonlFileForwardLines } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionTranscriptItem, AgentExternalSessionsInvocation, AgentExternalSessionsPageTranscriptRequest, AgentExternalSessionsReadAfterTranscriptRequest, AgentExternalSessionsReadAfterTranscriptResult, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';

import { readCopilotReportedAutoTierModel } from '../acp/autoTiers.js';
import { resolveCopilotSource, statCopilotSessionFile } from './source.js';

// Copilot event schema v1: official SDK 374b77380700e550a39847445656369412f4005f,
// generated/session-events.ts. Compaction changes model context, not the visible
// historical timeline; persisted snapshot rewind physically rewrites events.jsonl.
const BOOKKEEPING = new Set([
  'session.start', 'session.resume', 'session.shutdown', 'session.info', 'session.error', 'session.warning', 'session.idle',
  'session.title_changed', 'session.model_change', 'session.mode_changed', 'session.plan_changed', 'session.handoff',
  'session.compaction_start', 'session.compaction_complete', 'session.truncation', 'session.context_changed', 'session.usage_info',
  'session.usage_checkpoint', 'session.usage_record', 'session.task_complete', 'session.context_cleared',
  // Persisted by current CLI runs as model instructions and tool declarations.
  'instruction.update', 'session.tool_baseline',
  'system.message', 'assistant.turn_start', 'assistant.turn_end', 'assistant.usage', 'assistant.intent',
  'assistant.reasoning', 'assistant.reasoning_delta', 'assistant.message_delta', 'assistant.message_start',
  'tool.execution_partial_result', 'tool.execution_progress', 'tool.user_requested',
  'hook.start', 'hook.end', 'permission.requested', 'permission.completed', 'abort',
  'subagent.started', 'subagent.completed', 'subagent.failed', 'subagent.configured', 'subagent.selected',
]);

type Snapshot = Readonly<{ v: 1; session: string; identity: string; size: number; modified: string; digest: string; offset: number; tail: number; supported: boolean }>;
export function encodeCopilotCursor(value: Snapshot): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function decodeCursor(raw: string): Snapshot {
  let value: unknown;
  try { value = JSON.parse(Buffer.from(raw, 'base64url').toString()); }
  catch { throw new Error('invalid_request'); }
  if (!isRecord(value) || value.v !== 1 || typeof value.session !== 'string' || typeof value.identity !== 'string'
    || typeof value.modified !== 'string' || typeof value.digest !== 'string' || typeof value.supported !== 'boolean'
    || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0
    || typeof value.tail !== 'number' || !Number.isSafeInteger(value.tail) || value.tail < 0 || value.tail > value.size
    || typeof value.offset !== 'number' || !Number.isSafeInteger(value.offset) || value.offset < 0 || value.offset > value.size) throw new Error('invalid_request');
  return { v: 1, session: value.session, identity: value.identity, modified: value.modified, digest: value.digest,
    size: value.size, offset: value.offset, tail: value.tail, supported: value.supported };
}

type LazyFileHandle = {
  get(): Promise<FileHandle>;
  close(): Promise<void>;
};

function createLazyFileHandle(file: string, signal: AbortSignal): LazyFileHandle {
  let handle: FileHandle | undefined;
  return {
    async get() {
      signal.throwIfAborted();
      handle ??= await open(file, 'r');
      return handle;
    },
    async close() {
      if (handle) {
        const current = handle;
        handle = undefined;
        await current.close();
      }
    },
  };
}

function scannerFs(lazy: LazyFileHandle, signal: AbortSignal, size: number) {
  return {
    async stat() { signal.throwIfAborted(); return { size, mtimeMs: 0 }; },
    async read(_file: string, offset: number, length: number) {
      signal.throwIfAborted();
      const handle = await lazy.get();
      return readFileHandleRange(handle, offset, length, signal);
    },
  };
}

function isCopilotSessionHeader(value: unknown, session: string): boolean {
  return isRecord(value) && value.type === 'session.start' && isRecord(value.data)
    && value.data.version === 1 && value.data.sessionId === session;
}

function isRootCopilotEvent(event: Record<string, unknown>): boolean {
  return event.ephemeral !== true && typeof event.agentId !== 'string';
}

/** Read the native tier, if reported by this open. Resume journals retain earlier activations. */
export const prepareCopilotAutoTierReadback: NonNullable<AgentAcpRuntimeOptions['launchModel']>['prepareReadback'] =
  async ({ environment, resumeProviderSessionId, signal }) => {
    const source = await resolveCopilotSource({ kind: 'copilotHome' }, environment).catch(() => undefined);
    if (!source) return async () => null;
    const { root } = source;
    const previous = resumeProviderSessionId
      ? await statCopilotSessionFile(root, resumeProviderSessionId).catch(() => undefined) : undefined;
    return async providerSessionId => {
      try {
        signal.throwIfAborted();
        const { file, info } = await statCopilotSessionFile(root, providerSessionId);
        // A missing/unreadable baseline cannot establish which bytes are from this resume.
        if (resumeProviderSessionId && (!previous || providerSessionId !== resumeProviderSessionId
          || info.dev !== previous.info.dev || info.ino !== previous.info.ino || info.size <= previous.info.size)) return null;
        const offset = previous?.info.size ?? 0;
        if (offset >= info.size) return null;
        const lazy = createLazyFileHandle(file, signal);
        try {
          let opened = false;
          let modelId: string | null = null;
          const scan = await readJsonlFileForwardLines({
            filePath: file, offsetBytes: offset, maxBytes: info.size - offset, maxItems: info.size - offset,
            fileSystem: scannerFs(lazy, signal, info.size), signal,
            onLine({ value }) {
              if (!isRecord(value) || !isRecord(value.data) || !isRootCopilotEvent(value) || value.checkpoint === true) return;
              if (value.type === 'session.start' || value.type === 'session.resume') {
                opened = value.type === 'session.resume' || value.data.sessionId === providerSessionId;
                modelId = opened ? readCopilotReportedAutoTierModel(value.data.autoTier) : null;
              } else if (opened && value.type === 'session.model_change') {
                modelId = value.data.newModel === 'auto' ? readCopilotReportedAutoTierModel(value.data.autoTier) : null;
              }
            },
          });
          return scan.reachedEnd && !scan.truncated && !scan.diagnostics?.length ? modelId : null;
        } finally { await lazy.close(); }
      } catch {
        return null;
      }
    };
  };

/** Copilot forks strictly before the supplied native event ID. */
export async function readCopilotForkBoundary(
  file: string,
  size: number,
  session: string,
  messageId: string,
  signal: AbortSignal,
): Promise<string | null> {
  const lazy = createLazyFileHandle(file, signal);
  try {
    let invalid = false;
    let hasHeader = false;
    let turnId: string | undefined;
    let turnEnd: string | undefined;
    let successor: string | undefined;
    const scan = await readJsonlFileForwardLines({
      filePath: file, offsetBytes: 0, maxBytes: size, maxItems: size,
      fileSystem: scannerFs(lazy, signal, size), signal,
      onLine({ value }) {
        if (invalid) return;
        if (!hasHeader) {
          hasHeader = isCopilotSessionHeader(value, session);
          invalid = !hasHeader;
          return;
        }
        if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.data)) {
          invalid = true;
          return;
        }
        if (!isRootCopilotEvent(value)) return;
        if (value.type === 'assistant.message' && value.data.messageId === messageId) {
          if (turnId !== undefined || typeof value.data.turnId !== 'string' || !value.data.turnId) invalid = true;
          else turnId = value.data.turnId;
          return;
        }
        if (turnId === undefined || successor !== undefined) return;
        if (!turnEnd && value.type === 'assistant.turn_end') {
          if (value.data.turnId !== turnId || typeof value.id !== 'string' || !value.id) invalid = true;
          else turnEnd = value.id;
          return;
        }
        if (value.type === 'user.message' && turnEnd && typeof value.id === 'string' && value.id) {
          successor = value.id;
          return;
        }
        // The reply must end its turn. After the end, only bookkeeping may precede the next prompt.
        if (value.type === 'assistant.turn_start' || value.type === 'assistant.message' || value.type === 'abort'
          || (turnEnd && !BOOKKEEPING.has(value.type)) || value.type === 'user.message') {
          invalid = true;
        }
      },
    });
    signal.throwIfAborted();
    if (invalid || scan.diagnostics?.length || !scan.reachedEnd || scan.truncated) return null;
    // At the newest completed reply, the end marker is an explicit cut that retains all reply/tool content.
    return successor ?? turnEnd ?? null;
  } finally {
    await lazy.close();
  }
}

export async function readCopilotHeader(file: string, session: string, signal: AbortSignal, size?: number, sharedHandle?: LazyFileHandle, includeTitle = false) {
  const fileSize = size ?? Number((await stat(file)).size);
  const lazy = sharedHandle ?? createLazyFileHandle(file, signal);
  try {
    const headerBytes = Math.max(1, Math.min(fileSize, 64 * 1024));
    const page = await readJsonlFileForward({ filePath: file, offsetBytes: 0, maxItems: includeTitle ? headerBytes : 1,
      maxBytes: headerBytes, maxOversizeLineBytes: Math.max(1, fileSize),
      fileSystem: scannerFs(lazy, signal, fileSize), includeMalformedRecords: true });
    const header = page.items[0]?.value;
    const data = isRecord(header) && isRecord(header.data) ? header.data : null;
    const supported = isCopilotSessionHeader(header, session);
    let title: string | undefined;
    if (includeTitle && supported) {
      // Only use prompts in the same header window. Selected-page display does not scan the rest of the log.
      for (const line of page.items) {
        if (!isRecord(line.value) || line.value.type !== 'user.message') continue;
        const item = projectCopilotEvent(line.value, line.startOffsetBytes, supported);
        const prompt = item?.messageRole === 'user' ? copilotItemText(item) : null;
        if (prompt) title = projectExternalSessionCandidateTitle(prompt, { source: 'prompt' }).trim();
        if (title) break;
      }
    }
    return { supported, ...(title ? { title } : {}),
      ...(isRecord(data?.context) && typeof data.context.cwd === 'string' ? { cwd: data.context.cwd } : {}) };
  } finally {
    if (!sharedHandle) await lazy.close();
  }
}

export async function readCopilotSnapshot(file: string, session: string, invocation: AgentExternalSessionsInvocation, cursor?: string, sharedHandle?: LazyFileHandle) {
  invocation.signal.throwIfAborted();
  const metadata = await stat(file, { bigint: true });
  const identity = `${file}:${metadata.dev}:${metadata.ino}:${metadata.birthtimeNs}`;
  const size = Number(metadata.size);
  const modified = `${metadata.mtimeNs}:${metadata.ctimeNs}`;
  const lazy = sharedHandle ?? createLazyFileHandle(file, invocation.signal);
  try {
    if (cursor) {
      const value = decodeCursor(cursor);
      if (value.session !== session || value.identity !== identity || value.size > size) throw new Error('source_replaced');
      if (value.modified !== modified && await computeFileBoundaryWitness(lazy.get, value.size, invocation.signal) !== value.digest) throw new Error('source_replaced');
      return value;
    }
    const { supported } = await readCopilotHeader(file, session, invocation.signal, size, lazy);
    return { v: 1 as const, session, identity, size, modified, digest: await computeFileBoundaryWitness(lazy.get, size, invocation.signal), offset: size, tail: size, supported };
  } finally {
    if (!sharedHandle) await lazy.close();
  }
}

export function projectCopilotEvent(value: unknown, offset: number, supported: boolean): AgentExternalSessionTranscriptItem | null {
  const record = isRecord(value) ? value : null;
  const id = typeof record?.id === 'string' && record.id ? record.id : `event:${offset}`;
  const createdAtMs = parseTimestampMs(record?.timestamp) ?? 0;
  const unsupported = () => createExternalSessionUnsupportedTranscriptItem({ agentId: 'copilot', id, createdAtMs });
  if (!supported || !record || typeof record.type !== 'string' || !isRecord(record.data)) return unsupported();
  // Ephemeral deltas and child agent events are not a second copy of root text.
  if (!isRootCopilotEvent(record)) return null;
  const data = record.data;
  if (record.type === 'user.message' || record.type === 'assistant.message') {
    if (typeof data.content !== 'string') return unsupported();
    if (!data.content.trim()) return null;
    const user = record.type === 'user.message';
    return { id, localId: id, createdAtMs, messageRole: user ? 'user' : 'agent', raw: user
      ? { role: 'user', content: { type: 'text', text: data.content } }
      : { role: 'agent', content: { type: 'acp', agentId: 'copilot', data: { type: 'message', message: data.content } } } };
  }
  if (record.type === 'tool.execution_start') {
    if (typeof data.toolCallId !== 'string' || typeof data.toolName !== 'string') return unsupported();
    const input = AgentRuntimeJsonValueSchema.safeParse(data.arguments ?? {});
    if (!input.success) return unsupported();
    return { id, localId: id, createdAtMs, messageRole: 'event', raw: { role: 'agent', content: { type: 'acp', agentId: 'copilot', data: {
      type: 'tool-call', callId: data.toolCallId, name: data.toolName, input: input.data,
    } } } };
  }
  if (record.type === 'tool.execution_complete') {
    const result = isRecord(data.result) ? data.result : null;
    const error = isRecord(data.error) ? data.error : null;
    const output = typeof result?.detailedContent === 'string' ? result.detailedContent
      : typeof result?.content === 'string' ? result.content : typeof error?.message === 'string' ? error.message : null;
    if (output === null || typeof data.toolCallId !== 'string') return unsupported();
    return { id, localId: id, createdAtMs, messageRole: 'event', raw: { role: 'agent', content: { type: 'acp', agentId: 'copilot', data: {
      type: 'tool-result', callId: data.toolCallId, output, ...(data.success === false ? { isError: true } : {}),
    } } } };
  }
  return BOOKKEEPING.has(record.type) ? null : unsupported();
}

export function copilotItemText(item: AgentExternalSessionsTranscriptPage['items'][number]): string | null {
  if (item.raw.role === 'user') return item.raw.content.text;
  const content = item.raw.content;
  if (!isRecord(content) || !isRecord(content.data)) return null;
  return content.data.type === 'message' && typeof content.data.message === 'string' ? content.data.message
    : content.data.type === 'tool-result' && typeof content.data.output === 'string' ? content.data.output : null;
}
export function isCopilotUnsupported(item: AgentExternalSessionsTranscriptPage['items'][number]): boolean {
  return item.localId === null;
}

function projectCopilotLines(lines: Awaited<ReturnType<typeof readJsonlFileForward>>['items'], supported: boolean) {
  return lines.flatMap(line => {
    const item = projectCopilotEvent(line.value, line.startOffsetBytes, supported);
    return item ? [{ item, start: line.startOffsetBytes, end: line.endOffsetBytes }] : [];
  });
}

function copilotPageOverflow(): PluginError {
  return new PluginError({ code: 'agent_error', message: 'Copilot history exceeds the requested result byte budget.', retryable: false });
}

function requireReadableCopilotFormat(size: number, supported: boolean): void {
  if (size > 0 && !supported) {
    throw new PluginError({ code: 'format_unsupported', message: 'Copilot native history format is not supported.', retryable: false });
  }
}

export async function pageCopilotTranscript(file: string, request: AgentExternalSessionsPageTranscriptRequest): Promise<AgentExternalSessionsTranscriptPage> {
  const lazy = createLazyFileHandle(file, request.signal);
  try {
    const snapshot = await readCopilotSnapshot(file, request.remoteSessionId, request, request.cursor, lazy);
    requireReadableCopilotFormat(snapshot.size, snapshot.supported);
    const fs = scannerFs(lazy, request.signal, snapshot.size);
    const page = request.direction === 'older'
      ? await readJsonlFileBackwardPage({ filePath: file, endOffsetBytes: snapshot.offset, maxItems: request.maxItems,
        maxBytes: request.maxSerializedBytes, fileSystem: fs, includeMalformedRecords: true })
      : null;
    const forward = page ? null : await readJsonlFileForward({ filePath: file, offsetBytes: request.cursor ? snapshot.offset : 0,
      maxItems: request.maxItems, maxBytes: request.maxSerializedBytes, fileSystem: fs, includeMalformedRecords: true });
    const records = projectCopilotLines(page?.items ?? forward!.items, snapshot.supported);
    const scannedOffset = page?.nextEndOffsetBytes ?? forward!.nextOffsetBytes;
    const stalled = forward !== null && !forward.reachedEnd && scannedOffset === (request.cursor ? snapshot.offset : 0);
    const scanHasMore = page ? !page.reachedStart : !forward!.reachedEnd && !stalled;
    const tornTail = page?.tailOffsetBytes !== null && page?.tailOffsetBytes !== undefined && page.tailOffsetBytes < snapshot.offset;
    const diagnostics = page?.diagnostics ?? forward?.diagnostics;
    await readCopilotSnapshot(file, request.remoteSessionId, request, encodeCopilotCursor(snapshot), lazy);
    const fitted = await fitAgentExternalSessionsTranscriptPage<AgentExternalSessionsTranscriptPage>({
      start: 0, end: records.length, direction: request.direction, maxSerializedBytes: request.maxSerializedBytes,
      build(start, end) {
        const items = records.slice(start, end).map(record => record.item);
        const offset = start > 0 ? records[start]!.start
          : end < records.length ? records[end - 1]!.end + 1 : scannedOffset;
        const hasMore = start > 0 || end < records.length || scanHasMore;
        const tail = page ? (request.cursor ? snapshot.tail : page.tailOffsetBytes ?? snapshot.tail) : offset;
        const partial = stalled || tornTail || items.some(isCopilotUnsupported);
        return { items, nextCursor: hasMore ? encodeCopilotCursor({ ...snapshot, offset, tail }) : null,
          tailCursor: encodeCopilotCursor({ ...snapshot, offset: tail, tail }), hasMore,
          ...(partial || diagnostics?.length ? { diagnostics: [
            ...(diagnostics ?? []),
            ...(partial ? [{ code: 'unsupported_content', severity: 'required' as const, count: 1, positions: [] }] : []),
          ] } : {}) };
      },
    });
    if (!fitted) throw copilotPageOverflow();
    return fitted;
  } finally {
    await lazy.close();
  }
}

export async function readAfterCopilotTranscript(file: string, request: AgentExternalSessionsReadAfterTranscriptRequest): Promise<AgentExternalSessionsReadAfterTranscriptResult> {
  request.signal.throwIfAborted();
  const previous = decodeCursor(request.cursor);
  const metadata = await stat(file, { bigint: true });
  const identity = `${file}:${metadata.dev}:${metadata.ino}:${metadata.birthtimeNs}`;
  const currentSize = Number(metadata.size);
  const modified = `${metadata.mtimeNs}:${metadata.ctimeNs}`;
  if (previous.session !== request.remoteSessionId || previous.identity !== identity || previous.size > currentSize) {
    throw new Error('source_replaced');
  }
  const lazy = createLazyFileHandle(file, request.signal);
  try {
    if (previous.modified !== modified && await computeFileBoundaryWitness(lazy.get, previous.size, request.signal) !== previous.digest) {
      throw new Error('source_replaced');
    }
    const supported = previous.size > 0
      ? previous.supported
      : (await readCopilotHeader(file, request.remoteSessionId, request.signal, currentSize, lazy)).supported;
    requireReadableCopilotFormat(currentSize, supported);
    if (currentSize === previous.offset) return { outcome: 'already_current' as const };
    const page = await readJsonlFileForward({ filePath: file, offsetBytes: previous.offset, maxItems: request.maxItems,
      maxBytes: request.maxSerializedBytes, fileSystem: scannerFs(lazy, request.signal, currentSize), includeMalformedRecords: true });
    const records = projectCopilotLines(page.items, supported);
    const stalled = !page.reachedEnd && page.nextOffsetBytes === previous.offset;
    const currentDigest = previous.size === currentSize && previous.modified === modified
      ? previous.digest
      : await computeFileBoundaryWitness(lazy.get, currentSize, request.signal);
    const after = await stat(file, { bigint: true });
    const afterIdentity = `${file}:${after.dev}:${after.ino}:${after.birthtimeNs}`;
    const afterModified = `${after.mtimeNs}:${after.ctimeNs}`;
    if (afterIdentity !== identity || Number(after.size) < currentSize
      || (afterModified !== modified && await computeFileBoundaryWitness(lazy.get, currentSize, request.signal) !== currentDigest)) {
      throw new Error('source_replaced');
    }
    const nextSnapshot: Snapshot = { v: 1, session: request.remoteSessionId, identity, size: currentSize, modified,
      digest: currentDigest, offset: page.nextOffsetBytes, tail: currentSize, supported };
    const fitted = await fitAgentExternalSessionsTranscriptPage<AgentExternalSessionsReadAfterTranscriptResult>({
      start: 0, end: records.length, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes,
      build(start, end) {
        const items = records.slice(start, end).map(record => record.item);
        const shortened = end < records.length;
        const offset = shortened ? records[end - 1]!.end + 1 : page.nextOffsetBytes;
        const partial = stalled || items.some(isCopilotUnsupported);
        return { outcome: 'advanced', items, nextCursor: encodeCopilotCursor({ ...nextSnapshot, offset }),
          boundary: identity, hasMore: shortened || (!page.reachedEnd && !stalled),
          ...(partial || page.diagnostics?.length ? { diagnostics: [
            ...(page.diagnostics ?? []),
            ...(partial ? [{ code: 'unsupported_content', severity: 'required' as const, count: 1, positions: [] }] : []),
          ] } : {}) };
      },
    });
    if (!fitted) throw copilotPageOverflow();
    return fitted;
  } finally {
    await lazy.close();
  }
}
