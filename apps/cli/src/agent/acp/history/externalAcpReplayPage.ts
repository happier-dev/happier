import { createHash } from 'node:crypto';

import { isRecord } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  fitAgentExternalSessionsTranscriptPage,
  type AgentExternalSessionTranscriptItem,
  type AgentExternalSessionsPageTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptRequest,
  type AgentExternalSessionsReadAfterTranscriptResult,
  type AgentExternalSessionsResult,
  type AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  createExternalSessionUnsupportedTranscriptItem,
  hashOrderedChatRecordPrefix,
  pageOrderedChatRecords,
  verifyOrderedChatRecordPrefix,
} from '@happier-dev/plugin-sdk/sessions/file-stores';

import { extractAcpMediaContentBlocks } from '@/agent/acp/media/extractAcpMediaContentBlocks';

import type { AcpReplayEvent } from './acpReplayCapture';

const digest = (value: string): string => createHash('sha256').update(value).digest('base64url');

function projectReplayEvent(agentId: string, id: string, event: AcpReplayEvent) {
  if (event.type === 'message') {
    const partial = event.content !== undefined;
    const items: AgentExternalSessionTranscriptItem[] = [];
    if (event.text.trim().length > 0) {
      items.push(event.role === 'user'
        ? { id, messageRole: 'user', raw: { role: 'user', content: { type: 'text', text: event.text } } }
        : { id, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId, data: { type: 'message', message: event.text } } } });
    } else if (partial) {
      items.push(createExternalSessionUnsupportedTranscriptItem({ agentId, id: `${id}:content`, createdAtMs: 0 }));
    }
    return { items, partial };
  }
  const toolCallId = event.toolCallId;
  const toolResult = event.type === 'tool_result'
    ? extractAcpMediaContentBlocks(
      event.resolvedOutput !== undefined ? event.resolvedOutput : event.rawOutput ?? event.content ?? null,
      { originSource: 'tool-output', toolCallId },
    )
    : undefined;
  const data: ProtocolJsonValue = event.type === 'tool_call'
    ? {
      type: 'tool-call' as const,
      callId: toolCallId,
      name: (event.toolName ?? event.kind ?? event.title ?? '').trim() || 'tool',
      input: projectNativeJsonValueForTransport(event.resolvedInput ?? event.rawInput ?? {}),
    }
    : {
      type: 'tool-result' as const,
      callId: toolCallId,
      output: projectNativeJsonValueForTransport(toolResult?.contentWithoutMedia ?? null),
      isError: event.status === 'error' || event.status === 'failed' || event.status === 'cancelled',
    };
  return {
    items: [{ id, messageRole: 'event', raw: { role: 'agent', content: { type: 'acp', agentId, data } } }],
    partial: Boolean(toolResult && (toolResult.media.length > 0 || toolResult.diagnostics.length > 0)),
  } satisfies Readonly<{ items: readonly AgentExternalSessionTranscriptItem[]; partial: boolean }>;
}

function readCursor(value: string | undefined, boundary: string): Readonly<{ position: number; prefix: string }> | null {
  if (value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (isRecord(parsed) && parsed.v === 1 && parsed.boundary === boundary
      && typeof parsed.position === 'number' && Number.isSafeInteger(parsed.position) && parsed.position >= 0
      && typeof parsed.prefix === 'string') {
      return { position: parsed.position, prefix: parsed.prefix };
    }
  } catch {
    return null;
  }
  return null;
}

function createReplaySnapshot(agentId: string, boundary: string, replay: readonly AcpReplayEvent[]) {
  // Use only the replay data for the witness. A native title or revision may change
  // independently while the underlying conversation remains an exact append.
  const ids = replay.map((event) => digest(JSON.stringify(event)));
  const cursor = (position: number) => Buffer.from(JSON.stringify({
    v: 1, boundary, position, prefix: hashOrderedChatRecordPrefix(ids, position),
  }), 'utf8').toString('base64url');
  const project = (index: number) => projectReplayEvent(agentId, `acp-replay:${index}:${ids[index]!}`, replay[index]!);
  return { ids, cursor, project };
}

export async function pageExternalAcpReplay(
  agentId: string, boundary: string, replay: readonly AcpReplayEvent[], request: AgentExternalSessionsPageTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  const snapshot = createReplaySnapshot(agentId, boundary, replay);
  const previous = readCursor(request.cursor, boundary);
  if (request.cursor !== undefined && !previous) return { ok: false, code: 'invalid_request' };
  if (previous && !verifyOrderedChatRecordPrefix(snapshot.ids, previous)) return { ok: false, code: 'source_unreachable' };
  return pageOrderedChatRecords({
    request, total: replay.length, cursor: snapshot.cursor, position: previous?.position,
    readMessage: snapshot.project,
    overflowMessage: 'ACP replay item exceeds the External Sessions page byte allowance.',
  });
}

export async function readAfterExternalAcpReplay(
  agentId: string, boundary: string, replay: readonly AcpReplayEvent[], request: AgentExternalSessionsReadAfterTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>> {
  const previous = readCursor(request.cursor, boundary);
  if (!previous) return { ok: true, value: { outcome: 'gap_or_cursor_expired' } };
  const snapshot = createReplaySnapshot(agentId, boundary, replay);
  if (!verifyOrderedChatRecordPrefix(snapshot.ids, previous)) return { ok: true, value: { outcome: 'source_replaced' } };
  if (previous.position === replay.length) return { ok: true, value: { outcome: 'already_current' } };
  const items: ReturnType<typeof projectReplayEvent>[] = [];
  for (let index = previous.position; index < Math.min(replay.length, previous.position + request.maxItems); index++) {
    request.signal.throwIfAborted();
    items.push(snapshot.project(index));
  }
  const result = await fitAgentExternalSessionsTranscriptPage({
    start: 0, end: items.length, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes,
    build: (start, end) => {
      const selected = items.slice(start, end);
      const position = previous.position + end;
      const partial = selected.filter((item) => item.partial).length;
      return {
        outcome: 'advanced' as const,
        items: selected.flatMap((item) => item.items),
        nextCursor: snapshot.cursor(position),
        boundary,
        hasMore: position < replay.length,
        ...(partial ? { diagnostics: [{ code: 'unsupported_native_record', severity: 'required' as const, count: partial, positions: [] }] } : {}),
      };
    },
  });
  return result ? { ok: true, value: result }
    : createAgentExternalSessionsProducerOverflowFailure('ACP replay item exceeds the External Sessions delta byte allowance.');
}
