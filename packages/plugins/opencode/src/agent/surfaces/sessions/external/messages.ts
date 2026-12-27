import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk';
import {
  AgentExternalSessionTranscriptRawRecordSchema,
  type AgentExternalSessionTranscriptItem,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
  mapOpenCodeMessageToTranscriptItem,
} from '../../../runtime/server/transcript/indexedTranscript.js';
import {
  isTerminalOpenCodeToolPartStatus,
} from '../../../runtime/server/foregroundToolTracker.js';
import { readOpenCodeToolPart } from '../../../runtime/server/state.js';
import { buildOpenCodeToolResultOutput } from '../../../runtime/server/toolEvents.js';
import { classifyOpenCodeMessageForProjection } from '../../../runtime/server/transcript/projection/index.js';

export type OpenCodeExternalSessionMessageProjection =
  | Readonly<{
      disposition: 'mapped' | 'unsupported';
      items: readonly AgentExternalSessionTranscriptItem[];
    }>
  | Readonly<{
      disposition: 'known_non_transcript';
      items: readonly [];
    }>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readPartType(part: unknown): string {
  const value = asRecord(part)?.type;
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Parts that carry nothing the transcript shows beyond its text: reasoning is
 * deliberately hidden, text and `step` are in the text projection, and the rest
 * is OpenCode's own record of a turn, written into every answer.
 */
const NON_TRANSCRIPT_PART_TYPES: ReadonlySet<string> = new Set([
  'reasoning', 'text', 'step',
  'step-start', 'step-finish', 'snapshot', 'patch', 'agent', 'retry', 'compaction',
]);

function isNonTranscriptPart(part: unknown): boolean {
  const record = asRecord(part);
  return NON_TRANSCRIPT_PART_TYPES.has(readPartType(part))
    || record?.synthetic === true || record?.ignored === true || record?.internal === true;
}

function projectOpenCodeExternalMessageBody(
  message: unknown,
  providerSessionId: string,
  parts: readonly unknown[],
): AgentExternalSessionTranscriptItem | null {
  const media: NonNullable<AgentExternalSessionTranscriptItem['raw']['media']>[number][] = [];
  const omissions: string[] = [];
  for (const rawPart of parts) {
    if (readPartType(rawPart) !== 'file' || isNonTranscriptPart(rawPart)) continue;
    const part = asRecord(rawPart);
    if (!part) continue;
    const mimeType = typeof part.mime === 'string' ? part.mime.toLowerCase() : '';
    const isImage = mimeType.startsWith('image/');
    const inlineUrlPrefix = `data:${mimeType};base64,`;
    const data = typeof part.data === 'string' ? part.data
      : typeof part.url === 'string' && part.url.startsWith(inlineUrlPrefix)
        ? part.url.slice(inlineUrlPrefix.length)
        : '';
    if (isImage && data && readCanonicalPaddedBase64DecodedLength(data) !== null) {
      media.push({ type: 'image', mimeType, data });
    } else {
      const name = typeof part.filename === 'string' ? part.filename.replace(/[\x00-\x1f\x7f]/gu, ' ').trim() : '';
      const label = isImage ? 'Picture' : 'File';
      omissions.push(`${label} not imported: ${name || (isImage ? 'unnamed picture' : 'unnamed file')}`);
    }
  }
  return mapOpenCodeMessageToTranscriptItem(message, providerSessionId, { media, omissions });
}

/** What a reader says about records it could not show in full. */
export function unsupportedOpenCodeRecordDiagnostics(positions: readonly number[]) {
  return positions.length === 0 ? [] : [{
    code: 'unsupported_record_skipped',
    severity: 'required' as const,
    count: positions.length,
    positions: positions.slice(0, 200),
  }];
}

function buildSemanticItemId(params: Readonly<{
  providerSessionId: string;
  messageId: string;
  callId: string;
  kind: 'tool-call' | 'tool-result';
}>): string {
  const base = `opencode:${encodeURIComponent(params.providerSessionId)}:${encodeURIComponent(params.messageId)}`;
  return `${base}:${params.kind}:${encodeURIComponent(params.callId)}`;
}

function createToolEventItem(params: Readonly<{
  id: string;
  createdAtMs: number;
  data: unknown;
}>): AgentExternalSessionTranscriptItem | null {
  const parsed = AgentExternalSessionTranscriptRawRecordSchema.safeParse({
    role: 'agent',
    content: {
      type: 'acp',
      agentId: 'opencode',
      data: params.data,
    },
  });
  if (!parsed.success) return null;
  return {
    id: params.id,
    localId: params.id,
    createdAtMs: params.createdAtMs,
    messageRole: 'event',
    raw: parsed.data,
  };
}

function projectOpenCodeToolPart(params: Readonly<{
  part: unknown;
  providerSessionId: string;
  messageId: string;
  createdAtMs: number;
}>): readonly AgentExternalSessionTranscriptItem[] | null {
  const toolPart = readOpenCodeToolPart(params.part);
  if (!toolPart) return null;

  const callId = buildSemanticItemId({
    providerSessionId: params.providerSessionId,
    messageId: params.messageId,
    callId: toolPart.callID,
    kind: 'tool-call',
  });
  const call = createToolEventItem({
    id: callId,
    createdAtMs: params.createdAtMs,
    data: {
      type: 'tool-call',
      callId: toolPart.callID,
      name: toolPart.tool,
      input: toolPart.state.input ?? {},
      id: callId,
    },
  });
  if (!call) return null;
  if (!isTerminalOpenCodeToolPartStatus(toolPart.state.status)) return [call];

  const resultId = buildSemanticItemId({
    providerSessionId: params.providerSessionId,
    messageId: params.messageId,
    callId: toolPart.callID,
    kind: 'tool-result',
  });
  const result = createToolEventItem({
    id: resultId,
    createdAtMs: params.createdAtMs,
    data: {
      type: 'tool-result',
      callId: toolPart.callID,
      output: buildOpenCodeToolResultOutput(toolPart),
      id: resultId,
      ...(toolPart.state.status === 'completed' ? {} : { isError: true }),
    },
  });
  return result ? [call, result] : null;
}

/**
 * External history is more faithful than the live/direct text projector: a
 * single accepted OpenCode message may carry both its text and several tool
 * lifecycle facts. Reasoning remains deliberately non-transcript content.
 */
export function projectOpenCodeExternalSessionMessage(
  message: unknown,
  providerSessionId: string,
): OpenCodeExternalSessionMessageProjection {
  const record = asRecord(message);
  const messageProjection = classifyOpenCodeMessageForProjection(message);
  if (
    messageProjection.kind === 'compaction_internal'
    || messageProjection.kind === 'ignored_internal'
  ) {
    return { disposition: 'known_non_transcript', items: [] };
  }
  if (
    messageProjection.kind !== 'user_transcript'
    && messageProjection.kind !== 'assistant_transcript'
  ) {
    return { disposition: 'unsupported', items: [] };
  }

  const items: AgentExternalSessionTranscriptItem[] = [];
  const parts: readonly unknown[] = Array.isArray(record?.parts) ? record.parts : [];
  const textItem = projectOpenCodeExternalMessageBody(message, providerSessionId, parts);
  if (textItem) {
    items.push({
      ...textItem,
      messageRole: messageProjection.kind === 'user_transcript' ? 'user' : 'agent',
    });
  }

  // A part this reader can't show leaves a gap; the rest of the message stays.
  let unsupported = false;
  for (const part of parts) {
    if (readPartType(part) === 'tool') {
      if (messageProjection.kind !== 'assistant_transcript' || !messageProjection.messageId) {
        unsupported = true;
        continue;
      }
      const toolItems = projectOpenCodeToolPart({
        part,
        providerSessionId,
        messageId: messageProjection.messageId,
        createdAtMs: messageProjection.createdAtMs,
      });
      if (toolItems) items.push(...toolItems);
      else unsupported = true;
      continue;
    }
    if (readPartType(part) === 'file' && messageProjection.messageId) continue;
    if (!isNonTranscriptPart(part)) unsupported = true;
  }
  if (unsupported) return { disposition: 'unsupported', items };

  return items.length > 0
    ? { disposition: 'mapped', items }
    : { disposition: 'known_non_transcript', items: [] };
}

export type OpenCodeExternalSessionContentSearchItem = Readonly<{
  id: string;
  text: string;
}>;

export type OpenCodeExternalSessionContentSearchProjection =
  | Readonly<{
      disposition: 'mapped' | 'unsupported';
      items: readonly OpenCodeExternalSessionContentSearchItem[];
    }>
  | Readonly<{
      disposition: 'known_non_transcript';
      items: readonly [];
    }>;

/**
 * Lightweight content-search projection: preserves exact semantic item counts,
 * IDs, searchable text, and `unsupported` classification while skipping full
 * raw-record schema validation on ignored tool parts.
 */
export function projectOpenCodeExternalSessionMessageForContentSearch(
  message: unknown,
  providerSessionId: string,
): OpenCodeExternalSessionContentSearchProjection {
  const record = asRecord(message);
  const messageProjection = classifyOpenCodeMessageForProjection(message);
  if (
    messageProjection.kind === 'compaction_internal'
    || messageProjection.kind === 'ignored_internal'
  ) {
    return { disposition: 'known_non_transcript', items: [] };
  }
  if (
    messageProjection.kind !== 'user_transcript'
    && messageProjection.kind !== 'assistant_transcript'
  ) {
    return { disposition: 'unsupported', items: [] };
  }

  const items: OpenCodeExternalSessionContentSearchItem[] = [];
  const parts: readonly unknown[] = Array.isArray(record?.parts) ? record.parts : [];
  const textItem = projectOpenCodeExternalMessageBody(message, providerSessionId, parts);
  if (textItem) {
    const content = asRecord(textItem.raw.content);
    const data = content?.type === 'acp' ? asRecord(content.data) : null;
    const text = content?.type === 'text' && typeof content.text === 'string'
      ? content.text
      : data?.type === 'message' && typeof data.message === 'string'
        ? data.message
        : '';
    items.push({ id: textItem.id, text });
  }

  // A part this reader can't show leaves a gap; the rest of the message stays.
  let unsupported = false;
  for (const part of parts) {
    if (readPartType(part) === 'tool') {
      if (messageProjection.kind !== 'assistant_transcript' || !messageProjection.messageId) {
        unsupported = true;
        continue;
      }
      const toolPart = readOpenCodeToolPart(part);
      if (!toolPart) {
        unsupported = true;
        continue;
      }
      items.push({
        id: buildSemanticItemId({
          providerSessionId,
          messageId: messageProjection.messageId,
          callId: toolPart.callID,
          kind: 'tool-call',
        }),
        text: '',
      });
      if (isTerminalOpenCodeToolPartStatus(toolPart.state.status)) {
        items.push({
          id: buildSemanticItemId({
            providerSessionId,
            messageId: messageProjection.messageId,
            callId: toolPart.callID,
            kind: 'tool-result',
          }),
          text: '',
        });
      }
      continue;
    }
    if (readPartType(part) === 'file' && messageProjection.messageId) continue;
    if (!isNonTranscriptPart(part)) unsupported = true;
  }
  if (unsupported) return { disposition: 'unsupported', items };

  return items.length > 0
    ? { disposition: 'mapped', items }
    : { disposition: 'known_non_transcript', items: [] };
}

export function mapOpenCodeMessageToExternalSessionItems(
  message: unknown,
  providerSessionId: string,
): readonly AgentExternalSessionTranscriptItem[] {
  return projectOpenCodeExternalSessionMessage(message, providerSessionId).items;
}
