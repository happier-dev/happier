import { logger } from '@/ui/logger';

import {
  asRecord,
  extractErrorDetail,
  extractMeta,
  extractToolInput,
  extractToolOutput,
  readTerminalOutputData,
} from '../content';
import type { HandlerContext, HandlerResult, SessionUpdate } from '../types';
import { mergeToolCallSnapshot } from './mergeToolCallSnapshot';
import { isAcpToolCallTerminalStatus, type AcpToolCallSnapshot } from './types';

export type AcpToolCallUpdateSource = 'tool_call' | 'tool_call_update';

function extractTextFromContentBlocks(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const record = asRecord(item);
    const nested = asRecord(record?.content);
    const text = typeof record?.text === 'string'
      ? record.text
      : typeof nested?.text === 'string'
        ? nested.text
        : null;
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join('');
}

function inferToolKind(update: SessionUpdate): string | null {
  const text = extractTextFromContentBlocks(extractToolInput(update));
  if (!text) return null;
  return /^Command:\s*\S+/m.test(text) && /\bExit Code:\s*\d+/m.test(text) ? 'execute' : null;
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeStatus(value: unknown): AcpToolCallSnapshot['status'] | undefined {
  return value === 'pending'
    || value === 'in_progress'
    || isAcpToolCallTerminalStatus(value)
    ? value
    : undefined;
}

function buildSnapshotPatch(params: Readonly<{
  update: SessionUpdate;
  source: AcpToolCallUpdateSource;
  toolCallId: string;
  kind: string;
  status: AcpToolCallSnapshot['status'] | undefined;
  transport: HandlerContext['transport'];
}>): AcpToolCallSnapshot {
  const { update, source, toolCallId, kind, status } = params;
  const patch: Record<string, unknown> = { toolCallId, kind };
  // Only the update that carries a verdict sets it; later updates keep it (merge retains omitted fields).
  const providerMeta = asRecord(update._meta);
  const autoReview = providerMeta ? params.transport.readToolCallAutoReview?.(providerMeta) ?? null : null;
  if (autoReview) patch.autoReview = autoReview;
  const providerToolName = providerMeta ? params.transport.readToolCallName?.(providerMeta) ?? null : null;
  if (providerToolName) patch.providerToolName = providerToolName;
  if (status !== undefined) patch.status = status;
  if (hasOwn(update, 'title')) patch.title = update.title ?? null;
  if (hasOwn(update, 'locations')) patch.locations = update.locations ?? null;
  if (hasOwn(update, 'content')) patch.content = Array.isArray(update.content) ? update.content : null;

  const hasExplicitInput = hasOwn(update, 'rawInput') || hasOwn(update, 'input');
  if (hasExplicitInput || (source === 'tool_call' && hasOwn(update, 'content'))) {
    patch.rawInput = extractToolInput(update);
  }

  const hasExplicitOutput = hasOwn(update, 'rawOutput')
    || hasOwn(update, 'output')
    || hasOwn(update, 'result')
    || hasOwn(update, 'liveContent')
    || hasOwn(update, 'live_content')
    || (source === 'tool_call_update' && update.content != null
      && (!Array.isArray(update.content) || update.content.length > 0));
  const meta = extractMeta(update);
  if (hasExplicitOutput || (
    isAcpToolCallTerminalStatus(status)
    && readTerminalOutputData(meta) === null
    && (Array.isArray(update.rawInput) || Array.isArray(update.input))
  )) {
    patch.rawOutput = extractToolOutput(update);
  }

  if (meta || hasOwn(update, 'meta')) patch._meta = meta;
  return patch as AcpToolCallSnapshot;
}

function withAcpResultMetadata(
  value: unknown,
  snapshot: AcpToolCallSnapshot,
): Record<string, unknown> {
  const acp: Record<string, unknown> = {
    kind: typeof snapshot.kind === 'string' ? snapshot.kind : 'unknown',
  };
  if (typeof snapshot.title === 'string' && snapshot.title.trim()) acp.title = snapshot.title;
  if (Array.isArray(snapshot.locations) && snapshot.locations.length > 0) acp.locations = snapshot.locations;
  if (snapshot._meta) acp.meta = snapshot._meta;
  const record = asRecord(value);
  return record
    ? { ...record, _acp: { ...(asRecord(record._acp) ?? {}), ...acp } }
    : { output: value, _acp: acp };
}

function buildTerminalResult(
  snapshot: AcpToolCallSnapshot,
  terminalData: string | null,
  prior = '',
): Readonly<{ value: unknown; isError?: boolean }> | undefined {
  const { status } = snapshot;
  if (!isAcpToolCallTerminalStatus(status)) return undefined;
  const explicit = hasOwn(snapshot, 'rawOutput');
  if (status === 'completed') {
    if (explicit) return { value: withAcpResultMetadata(snapshot.rawOutput, snapshot) };
    // A final value containing the entire streamed prefix is a snapshot, otherwise it is a delta.
    const stdout = terminalData?.startsWith(prior) ? terminalData : prior + (terminalData ?? '');
    if (!stdout) return undefined;
    return { value: withAcpResultMetadata({ stdout, _terminal: true }, snapshot) };
  }

  if (!explicit && !terminalData) return undefined;
  const detail = explicit ? extractErrorDetail(snapshot.rawOutput) : terminalData;
  const base = detail
    ? { error: detail, status }
    : { error: `Tool call ${status}`, status };
  return {
    isError: true,
    value: withAcpResultMetadata(base, snapshot),
  };
}

function emitTerminalOutputFromMeta(
  data: string,
  offset: number,
  update: SessionUpdate,
  ctx: HandlerContext,
  toolCallId: string,
): void {
  const toolName = ctx.toolCalls.get(toolCallId)?.toolName
    ?? ctx.transport.extractToolNameFromId?.(toolCallId)
    ?? (typeof update.kind === 'string' ? update.kind : 'unknown');
  ctx.emit({
    type: 'tool-result',
    toolName,
    callId: toolCallId,
    result: { stdoutChunk: data, _stream: true, _streamOffset: offset, _terminal: true },
  });
}

export function projectToolCallUpdate(
  incoming: SessionUpdate,
  ctx: HandlerContext,
  source: AcpToolCallUpdateSource,
): HandlerResult {
  if (ctx.transport.shouldProcessToolUpdate?.(incoming, { source }) === false) {
    return { handled: true };
  }
  const update = ctx.transport.sanitizeToolUpdateContent?.(incoming) ?? incoming;
  const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : '';
  if (!toolCallId.trim()) return { handled: false };
  if (ctx.toolCalls.isFinalized(toolCallId)) return { handled: true };

  const previous = ctx.toolCalls.get(toolCallId);
  const incomingStatus = normalizeStatus(update.status);
  const status = incomingStatus
    ?? (source === 'tool_call' ? 'in_progress' : undefined);
  const kind = typeof update.kind === 'string' && update.kind.trim()
    ? update.kind
    : ctx.transport.extractToolNameFromId?.(toolCallId)
      ?? inferToolKind(update)
      ?? (typeof previous?.snapshot.kind === 'string' ? previous.snapshot.kind : 'unknown');
  const patch = buildSnapshotPatch({ update, source, toolCallId, kind, status, transport: ctx.transport });
  const terminalData = readTerminalOutputData(patch._meta);
  const merged = mergeToolCallSnapshot(previous?.snapshot ?? null, patch);
  const wasActive = previous !== null;

  if (!wasActive) {
    ctx.clearIdleTimeout();
    ctx.emit({ type: 'status', status: 'running', toolCallId });
    logger.debug(`[AcpBackend] Tool call started: ${toolCallId} (${kind}) from ${source}`);
  }
  const terminalChunk = source === 'tool_call_update' && !isAcpToolCallTerminalStatus(merged.status)
    ? terminalData ?? undefined
    : undefined;
  const accepted = ctx.toolCalls.observe(patch, {
    terminalChunk,
    terminalResult: buildTerminalResult(merged, terminalData, previous?.terminalStdout),
  });
  if (!accepted) return { handled: true };
  if (terminalChunk) {
    emitTerminalOutputFromMeta(terminalChunk, previous?.terminalStdout?.length ?? 0, update, ctx, toolCallId);
  }

  return {
    handled: true,
    toolCallCountSincePrompt: ctx.toolCallCountSincePrompt + (wasActive ? 0 : 1),
  };
}
