import {
  resolveTranscriptBodySessionMessageRole,
  type TranscriptBodySessionMessageProtocol,
} from './sessionMessageRole.js';
import { readTranscriptPeerSenderV1, type TranscriptPeerSenderV1 } from './transcriptPeerSenderV1.js';

export const TRANSCRIPT_SECRET_REDACTED = '[redacted]';

/** Whether a stored string contains the transcript secret mask. */
export function containsTranscriptSecretMask(text: string): boolean {
  return text.includes(TRANSCRIPT_SECRET_REDACTED);
}

export type TranscriptBodySemanticRole = 'user' | 'assistant' | 'tool' | 'event' | 'reasoning';

export type TranscriptBodySemanticProjection = Readonly<{
  semanticRole: TranscriptBodySemanticRole;
  kind: string;
  text?: string;
  summary?: string;
  provider?: string;
  sidechainId?: string;
  peer?: TranscriptPeerSenderV1;
  toolName?: string;
  callId?: string;
  /** Actual codec evidence, not rendered summary text or inferred execution. */
  toolCalls?: readonly Readonly<{ callId: string; name: string; input: unknown }>[];
  toolResults?: readonly Readonly<{ callId: string; output: unknown; isError: boolean }>[];
}>;

/** Peer deliveries are readable transcript text and do not answer an input. */
export function isTranscriptAssistantReply(
  projection: TranscriptBodySemanticProjection | null,
): projection is TranscriptBodySemanticProjection & Readonly<{ semanticRole: 'assistant'; text: string; peer?: undefined }> {
  return projection?.semanticRole === 'assistant' && !!projection.text && !projection.peer;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Leading indentation can turn an assistant message into a Markdown code block. */
export function readTranscriptMarkdownText(value: unknown): string | null {
  return typeof value === 'string' ? value.trimEnd() || null : null;
}

function readFirstNonEmptyString(
  record: Record<string, unknown> | null,
  keys: readonly string[],
  readText = readNonEmptyString,
): string | null {
  if (!record) return null;
  for (const key of keys) {
    const text = readText(record[key]);
    if (text) return text;
  }
  return null;
}

function extractTextParts(value: unknown, readText = readNonEmptyString): string | null {
  if (typeof value === 'string') return readText(value);
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const part of value) {
    if (typeof part === 'string') {
      const text = readText(part);
      if (text) parts.push(text);
      continue;
    }
    const record = asRecord(part);
    if (record?.type === 'text') {
      const text = readText(record.text);
      if (text) parts.push(text);
    }
  }
  return readText(parts.join('\n'));
}

function stringifyInline(value: unknown, maxChars: number): string | null {
  try {
    const text = JSON.stringify(value);
    if (!text) return null;
    return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
  } catch {
    return null;
  }
}

function normalizeInlineText(value: unknown): string | null {
  const text = readNonEmptyString(value);
  if (!text) return null;
  return text.replace(/\s+/g, ' ').trim();
}

function summarizeToolInput(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return stringifyInline(value, 200);
  const command = normalizeInlineText(record.command) ?? normalizeInlineText(record.cmd);
  const description = normalizeInlineText(record.description);
  if (description && command) return `${description} - ${command}`;
  return description ?? command ?? stringifyInline(value, 200);
}

function summarizeToolOutput(value: unknown): string | null {
  return extractTextParts(value) ?? stringifyInline(value, 400);
}

function projectAcpLikeData(params: Readonly<{
  data: Record<string, unknown>;
  provider?: string;
  protocol: TranscriptBodySessionMessageProtocol;
  readAssistantText: typeof readNonEmptyString;
}>): TranscriptBodySemanticProjection | null {
  const type = typeof params.data.type === 'string' ? params.data.type : 'unknown_event';
  const sidechainId = readNonEmptyString(params.data.sidechainId);
  const commonFields = {
    ...(params.provider ? { provider: params.provider } : {}),
    ...(sidechainId ? { sidechainId } : {}),
  };

  if (type === 'text') {
    const role = readNonEmptyString(params.data.role);
    if (role === 'system') return null;
    const readText = role === 'user' || role === 'reasoning' ? readNonEmptyString : params.readAssistantText;
    const text = readText(params.data.text);
    if (!text) return null;
    if (role === 'user') return { semanticRole: 'user', kind: 'user_message', text, ...commonFields };
    if (role === 'reasoning') return { semanticRole: 'reasoning', kind: 'reasoning', text, ...commonFields };
    if (role !== null && role !== 'assistant' && role !== 'agent') return null;
    return { semanticRole: 'assistant', kind: 'assistant_message', text, ...commonFields };
  }

  if (type === 'message' || type === 'agent_message') {
    const messageRole = resolveTranscriptBodySessionMessageRole({
      protocol: params.protocol,
      body: params.data,
    });
    const semanticRole = messageRole === 'user' ? 'user' : 'assistant';
    const readText = semanticRole === 'assistant' ? params.readAssistantText : readNonEmptyString;
    const text = readFirstNonEmptyString(params.data, ['message', 'text'], readText);
    if (!text) return null;
    const peer = semanticRole === 'assistant' && params.data.peer !== undefined
      ? readTranscriptPeerSenderV1(params.data.peer) : null;
    return {
      semanticRole,
      kind: semanticRole === 'user' ? 'user_message' : 'assistant_message',
      text,
      ...commonFields,
      ...(peer ? { peer } : {}),
    };
  }
  if (type === 'thinking' || type === 'reasoning' || type === 'agent_reasoning') {
    const text = readFirstNonEmptyString(params.data, ['text', 'message']);
    return { semanticRole: 'reasoning', kind: 'reasoning', ...(text ? { text } : {}), ...commonFields };
  }
  if (type === 'tool-call') {
    // A permission row annotates the call with the same id; the call has its own row.
    if (params.data.permission) return { semanticRole: 'event', kind: 'permission-request', ...commonFields };
    const toolName = readNonEmptyString(params.data.name) ?? undefined;
    const callId = readFirstNonEmptyString(params.data, ['callId', 'call_id', 'id']) ?? undefined;
    const detail = summarizeToolInput(params.data.input);
    return {
      semanticRole: 'tool',
      kind: 'tool_call',
      ...(toolName ? { toolName } : {}),
      ...(callId ? { callId } : {}),
      ...(callId && toolName ? { toolCalls: [{ callId, name: toolName, input: params.data.input }] } : {}),
      ...(detail ? { summary: toolName ? `Tool use (${toolName}): ${detail}` : `Tool use: ${detail}` } : {}),
      ...commonFields,
    };
  }
  if (type === 'tool-result' || type === 'tool-call-result') {
    const callId = readFirstNonEmptyString(params.data, ['callId', 'call_id', 'id']) ?? undefined;
    const output = summarizeToolOutput(params.data.output);
    const isError = params.data.isError === true;
    return {
      semanticRole: 'tool',
      kind: 'tool_result',
      ...(callId ? { callId } : {}),
      ...(callId ? { toolResults: [{ callId, output: params.data.output, isError }] } : {}),
      ...(output ? { summary: isError ? `Tool result (error): ${output}` : `Tool result: ${output}` } : {}),
      ...commonFields,
    };
  }
  if (type === 'file-edit') {
    const description = readNonEmptyString(params.data.description);
    const filePath = readNonEmptyString(params.data.filePath);
    const summary = description && filePath
      ? `File edit: ${description} - ${filePath}`
      : description || filePath
        ? `File edit: ${description ?? filePath}`
        : undefined;
    return { semanticRole: 'tool', kind: 'file_edit', ...(summary ? { summary } : {}), ...commonFields };
  }
  if (type === 'terminal-output') {
    const data = normalizeInlineText(params.data.data);
    return {
      semanticRole: 'tool',
      kind: 'terminal_output',
      ...(data ? { summary: `Terminal output: ${data}` } : {}),
      ...commonFields,
    };
  }
  if (type === 'token_count') {
    return { semanticRole: 'event', kind: 'usage', summary: 'Token count', ...commonFields };
  }
  return { semanticRole: 'event', kind: type || 'unknown_event', ...commonFields };
}

function projectOutputContent(
  content: Record<string, unknown>,
  readAssistantText: typeof readNonEmptyString,
): TranscriptBodySemanticProjection | null {
  const data = asRecord(content.data);
  if (!data) return null;
  if (readNonEmptyString(data.parent_tool_use_id)) return null;
  const directText = readAssistantText(data.text);
  const sidechainId = readNonEmptyString(data.sidechainId);
  const provider = readNonEmptyString(content.agentId) ?? 'claude';
  const commonFields = { provider, ...(sidechainId ? { sidechainId } : {}) };
  if (data.type !== 'assistant' && data.type !== 'user') {
    return directText ? { semanticRole: 'assistant', kind: 'assistant_message', text: directText, ...commonFields } : null;
  }
  const message = asRecord(data.message);
  if (!message) {
    return directText ? { semanticRole: 'assistant', kind: 'assistant_message', text: directText, ...commonFields } : null;
  }
  const messageRole = typeof message.role === 'string' ? message.role : 'unknown';
  const parts = Array.isArray(message.content) ? message.content : [];
  const summaries: string[] = [];
  const toolCalls: NonNullable<TranscriptBodySemanticProjection['toolCalls']>[number][] = [];
  const toolResults: NonNullable<TranscriptBodySemanticProjection['toolResults']>[number][] = [];
  for (const part of parts) {
    const record = asRecord(part);
    if (messageRole === 'assistant' && record?.type === 'tool_use') {
      const toolName = readNonEmptyString(record.name) ?? 'Unknown';
      const detail = summarizeToolInput(record.input);
      const callId = readNonEmptyString(record.id);
      if (callId) toolCalls.push({ callId, name: toolName, input: record.input });
      summaries.push(detail ? `Tool use (${toolName}): ${detail}` : `Tool use (${toolName})`);
    }
    if (messageRole === 'user' && record?.type === 'tool_result') {
      const output = summarizeToolOutput(record.content);
      const callId = readNonEmptyString(record.tool_use_id);
      if (callId) toolResults.push({ callId, output: record.content, isError: record.is_error === true });
      if (output) summaries.push(`Tool result: ${normalizeInlineText(output) ?? output}`);
    }
  }
  const evidence = {
    ...(toolCalls.length ? { toolCalls } : {}),
    ...(toolResults.length ? { toolResults } : {}),
  };
  const text = data.type === 'assistant' ? extractTextParts(message.content, readAssistantText) : null;
  if (text) return { semanticRole: 'assistant', kind: 'assistant_message', text, ...evidence, ...commonFields };
  const summary = summaries.join('\n').trim();
  if (!summary && toolResults.length === 0) return null;
  return {
    semanticRole: 'tool',
    kind: messageRole === 'assistant' ? 'tool_call' : 'tool_result',
    ...(summary ? { summary } : {}),
    ...evidence,
    ...commonFields,
  };
}

/** Canonical neutral semantic projection for supported persisted transcript bodies. */
export function projectTranscriptBodySemanticContent(
  value: unknown,
  options?: Readonly<{ assistantText?: 'markdown' }>,
): TranscriptBodySemanticProjection | null {
  const row = asRecord(value);
  if (!row) return null;
  const role = typeof row.role === 'string' ? row.role : 'unknown';
  const content = asRecord(row.content) ?? row;
  const contentType = typeof content.type === 'string' ? content.type : 'unknown';
  const readAssistantText = options?.assistantText === 'markdown' ? readTranscriptMarkdownText : readNonEmptyString;

  if (contentType === 'text') {
    const isAssistant = role === 'agent' || role === 'assistant';
    const readText = isAssistant ? readAssistantText : readNonEmptyString;
    const text = readText(content.text);
    if (!text) return null;
    const sidechainId = readNonEmptyString(row.sidechainId) ?? readNonEmptyString(content.sidechainId);
    const sidechainFields = sidechainId ? { sidechainId } : {};
    if (role === 'user') return { semanticRole: 'user', kind: 'user_message', text, ...sidechainFields };
    if (isAssistant) {
      return { semanticRole: 'assistant', kind: 'assistant_message', text, ...sidechainFields };
    }
    return null;
  }

  if (contentType === 'event') {
    const data = asRecord(content.data);
    const text = data?.type === 'message' ? readNonEmptyString(data.message) : null;
    return { semanticRole: 'event', kind: contentType, ...(text ? { text } : {}) };
  }

  if (contentType === 'output') return projectOutputContent(content, readAssistantText);

  if (contentType === 'acp' || contentType === 'codex') {
    const data = asRecord(content.data);
    if (!data) return null;
    const provider = readNonEmptyString(content.agentId)
      ?? readNonEmptyString(content.provider)
      ?? (contentType === 'codex' ? 'codex' : undefined);
    return projectAcpLikeData({
      data,
      protocol: contentType,
      readAssistantText,
      ...(provider ? { provider } : {}),
    });
  }

  if (contentType === 'message' || contentType === 'agent_message') {
    const semanticRole = readNonEmptyString(content.role) === 'user' ? 'user' : 'assistant';
    const readText = semanticRole === 'assistant' ? readAssistantText : readNonEmptyString;
    const text = readFirstNonEmptyString(content, ['message', 'text'], readText);
    if (!text) return null;
    const sidechainId = readNonEmptyString(content.sidechainId);
    return {
      semanticRole,
      kind: semanticRole === 'user' ? 'user_message' : 'assistant_message',
      text,
      ...(sidechainId ? { sidechainId } : {}),
    };
  }

  return { semanticRole: 'event', kind: contentType };
}

/** Searchable text uses the same user-visible text/summary decision as transcript consumers. */
export function projectTranscriptBodySearchableText(value: unknown): string {
  const projection = projectTranscriptBodySemanticContent(value);
  return projection?.text ?? projection?.summary ?? '';
}
