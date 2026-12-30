import type {
  AgentSessionCompactRequest,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentRuntimeJsonValueSchema, parseMcpToolWireNameV1, readAgentSessionRuntimeRetryAttempt } from '@happier-dev/plugin-sdk/agents/runtime';
import { addSafeEpochMilliseconds } from '@happier-dev/plugin-sdk/connected-accounts';
import { MCP_APP_TOOL_ITEM_META_KEY } from '@happier-dev/plugin-sdk/mcp';
import { redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';

type WithoutHostEnvelope<T> = T extends { sequence: number; sessionId: string; emittedAtMs: number }
  ? Omit<T, 'sequence' | 'sessionId' | 'emittedAtMs'> & Readonly<{ emittedAtMs?: number }>
  : never;
/** Provider-conversation fact before a Happier Session or Execution Run owns its envelope. */
export type PiRuntimeEvent = WithoutHostEnvelope<AgentSessionRuntimeEvent>;

type PiRuntimeEventProjectionContext = Readonly<{
  turnId: string | null;
  agentSessionId: string | null;
  /** The person pressed Stop and Pi is ending this turn. */
  stopping?: boolean;
  nowMs: () => number;
}>;

type ContextCompactionEvent = Extract<PiRuntimeEvent, { kind: 'context-compaction' }>;
type ContextCompactionTrigger = ContextCompactionEvent['trigger'];
type PiContextCompactionPayloadBase = Readonly<{
  compactionId: string;
  trigger: ContextCompactionTrigger;
}>;
export type PiContextCompactionPayload = PiContextCompactionPayloadBase & (
  | Readonly<{ phase: 'started'; tokenCountBefore?: number }>
  | Readonly<{ phase: 'completed'; tokenCountBefore?: number; tokenCountAfter?: number }>
  | Readonly<{ phase: 'cancelled' }>
  | Readonly<{
    phase: 'failed';
    diagnostic: Extract<ContextCompactionEvent, { phase: 'failed' }>['diagnostic'];
  }>
);

type PiContextCompactionPayloadOptions = Readonly<{
  compactionId?: string;
  trigger?: ContextCompactionTrigger;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readRawString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readBoolean(value: unknown): boolean | null {
  return value === true || value === false ? value : null;
}

function readNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function toJson(value: unknown) {
  const parsed = AgentRuntimeJsonValueSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readSuccessfulCompactionResult(value: unknown): Readonly<Record<string, unknown>> | null {
  const result = isRecord(value) ? value : null;
  if (!result) return null;
  if (readRawString(result.summary) === null) return null;
  if (!readString(result.firstKeptEntryId)) return null;
  if (readNonNegativeNumber(result.tokensBefore) === null) return null;
  if (
    Object.prototype.hasOwnProperty.call(result, 'estimatedTokensAfter')
    && readNonNegativeNumber(result.estimatedTokensAfter) === null
  ) return null;
  return result;
}

function baseEvent(context: PiRuntimeEventProjectionContext) {
  return {
    emittedAtMs: context.nowMs(),
  };
}

function turnEventBase(context: PiRuntimeEventProjectionContext) {
  const base = baseEvent(context);
  if (!context.turnId) return null;
  return {
    ...base,
    turnId: context.turnId,
  };
}

function extractToolText(value: unknown): string | null {
  const record = isRecord(value) ? value : null;
  if (!record || !Array.isArray(record.content)) return null;
  let text = '';
  for (const item of record.content) {
    const entry = isRecord(item) ? item : null;
    if (!entry || entry.type !== 'text') continue;
    const chunk = readRawString(entry.text);
    if (chunk === null) continue;
    text += chunk;
  }
  return text.length > 0 ? text : null;
}

export function extractAssistantText(message: unknown): string | null {
  const record = isRecord(message) ? message : null;
  if (!record || record.role !== 'assistant' || !Array.isArray(record.content)) return null;
  let text = '';
  let hasText = false;
  for (const item of record.content) {
    const entry = isRecord(item) ? item : null;
    if (!entry || entry.type !== 'text') continue;
    const chunk = readRawString(entry.text);
    if (chunk !== null) {
      hasText = true;
      text += chunk;
    }
  }
  return hasText ? text : null;
}

function extractAssistantThinking(message: unknown): string | null {
  const record = isRecord(message) ? message : null;
  if (!record || record.role !== 'assistant' || !Array.isArray(record.content)) return null;
  let thinking = '';
  for (const item of record.content) {
    const entry = isRecord(item) ? item : null;
    if (!entry || entry.type !== 'thinking') continue;
    const chunk = readRawString(entry.thinking);
    if (chunk !== null) thinking += chunk;
  }
  return thinking.length > 0 ? thinking : null;
}

function reconcileAuthoritativeText(authoritativeText: string, projectedText: string): string {
  if (authoritativeText.length === 0) return '';
  if (projectedText.length === 0) return authoritativeText;
  // The final copy can lose the blank lines the stream ended with; all of it is already shown.
  if (projectedText.trimEnd() === authoritativeText.trimEnd()) return '';
  return authoritativeText.startsWith(projectedText)
    ? authoritativeText.slice(projectedText.length)
    : `\n\n${authoritativeText}`;
}

function projectMessageEvent(
  record: Readonly<Record<string, unknown>>,
  context: PiRuntimeEventProjectionContext,
): PiRuntimeEvent[] {
  const base = turnEventBase(context);
  if (!base) return [];
  if (readString(record.type) !== 'message_update') return [];
  const assistantMessageEvent = isRecord(record.assistantMessageEvent) ? record.assistantMessageEvent : null;
  const eventType = readString(assistantMessageEvent?.type);
  if (eventType !== 'text_delta' && eventType !== 'thinking_delta') return [];
  const text = readRawString(assistantMessageEvent?.delta);
  if (text === null || text.length === 0) return [];
  return [{
    ...base,
    kind: 'message-delta',
    channel: eventType === 'thinking_delta' ? 'reasoning' : 'assistant',
    text,
  }];
}

function projectToolStartEvent(
  record: Readonly<Record<string, unknown>>,
  context: PiRuntimeEventProjectionContext,
): PiRuntimeEvent[] {
  const base = turnEventBase(context);
  if (!base) return [];
  const toolCallId = readString(record.toolCallId);
  const toolName = readString(record.toolName);
  if (!toolCallId || !toolName) return [];
  return [{
    ...base,
    kind: 'tool-call',
    toolCallId,
    toolName,
    input: toJson(isRecord(record.args) ? record.args : {}),
  }];
}

function projectToolEndEvent(
  record: Readonly<Record<string, unknown>>,
  context: PiRuntimeEventProjectionContext,
): PiRuntimeEvent[] {
  const base = turnEventBase(context);
  if (!base) return [];
  const toolCallId = readString(record.toolCallId);
  const toolName = readString(record.toolName);
  if (!toolCallId || !toolName) return [];
  const isError = readBoolean(record.isError);
  if (isError && context.stopping) {
    // Pi reports a command that Stop ended like a failed one.
    return [{
      ...base, kind: 'tool-result', toolCallId,
      output: toJson({ ...(isRecord(record.result) ? record.result : { content: record.result }), status: 'interrupted' }),
    }];
  }
  const result = record.result;
  const details = isRecord(result) ? result.details : undefined;
  const appResult = !isError && parseMcpToolWireNameV1(toolName) && isRecord(details) && Array.isArray(details.content)
    && isRecord(details._meta) && Object.hasOwn(details._meta, MCP_APP_TOOL_ITEM_META_KEY);
  return [{
    ...base,
    kind: 'tool-result',
    toolCallId,
    output: toJson(appResult ? details : result),
    ...(isError === null ? {} : { isError }),
  }];
}

function projectToolUpdateEvent(
  record: Readonly<Record<string, unknown>>,
  context: PiRuntimeEventProjectionContext,
): PiRuntimeEvent[] {
  const base = turnEventBase(context);
  if (!base) return [];
  const toolCallId = readString(record.toolCallId);
  if (!toolCallId) return [];
  // Every update repeats the whole output so far.
  const text = extractToolText(record.partialResult);
  const toolName = readString(record.toolName);
  if (text === null || !toolName) return [];
  return [{
    ...base,
    kind: 'tool-progress',
    toolCallId,
    progress: { toolName, rawInput: toJson(isRecord(record.args) ? record.args : {}), content: [{ type: 'text', text }] },
  }];
}

function readCompactionTrigger(value: unknown): ContextCompactionTrigger {
  const trigger = readString(value);
  if (trigger === 'manual' || trigger === 'threshold' || trigger === 'overflow') {
    return trigger;
  }
  return 'unknown';
}

function readCompactionPhase(record: Readonly<Record<string, unknown>>): 'started' | 'completed' | 'failed' | 'cancelled' {
  if (record.type === 'compaction_start') return 'started';
  if (record.aborted === true) return 'cancelled';
  return readSuccessfulCompactionResult(record.result) ? 'completed' : 'failed';
}

function readPiCompactionErrorPreview(value: unknown): string {
  const raw = readRawString(value)?.trim();
  if (!raw) return 'Pi compaction ended without a successful result.';
  const jsonStart = raw.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const parsedRecord = isRecord(parsed) ? parsed : null;
      const nestedError = isRecord(parsedRecord?.error) ? parsedRecord.error : null;
      const message = readString(nestedError?.message) ?? readString(parsedRecord?.message);
      if (message) return redactBugReportSensitiveText(message).slice(0, 2_000);
    } catch {
      // Fall through to a stable non-provider-text diagnostic.
    }
  }
  return 'Pi compaction failed; provider details were redacted.';
}

export function buildPiContextCompactionPayload(
  record: unknown,
  options: PiContextCompactionPayloadOptions = {},
): PiContextCompactionPayload | null {
  if (!isRecord(record)) return null;
  const type = readString(record.type);
  if (type !== 'compaction_start' && type !== 'compaction_end') return null;
  const result = readSuccessfulCompactionResult(record.result) ?? {};
  const phase = readCompactionPhase(record);
  const tokenCountBefore = readNonNegativeNumber(result.tokensBefore);
  const tokenCountAfter = readNonNegativeNumber(result.estimatedTokensAfter);
  const common = {
    compactionId: options.compactionId ?? 'pi:context-compaction',
    trigger: options.trigger ?? readCompactionTrigger(record.reason),
  };
  if (phase === 'failed') {
    return {
      ...common,
      phase,
      diagnostic: {
        code: 'pi_compaction_failed',
        severity: 'error',
        message: readPiCompactionErrorPreview(record.errorMessage),
      },
    };
  }
  if (phase === 'cancelled') return { ...common, phase };
  if (phase === 'started') {
    return {
      ...common,
      phase,
      ...(tokenCountBefore === null ? {} : { tokenCountBefore }),
    };
  }
  return {
    ...common,
    phase,
    ...(tokenCountBefore === null ? {} : { tokenCountBefore }),
    ...(tokenCountAfter === null ? {} : { tokenCountAfter }),
  };
}

export function buildPiCompletedContextCompactionPayload(
  record: unknown,
  options: PiContextCompactionPayloadOptions = {},
): PiContextCompactionPayload | null {
  if (!isRecord(record) || readString(record.type) !== 'compaction_end') return null;
  return buildPiContextCompactionPayload(record, options);
}

function projectCompactionEvent(
  record: Readonly<Record<string, unknown>>,
  context: PiRuntimeEventProjectionContext,
  options: PiContextCompactionPayloadOptions = {},
): PiRuntimeEvent[] {
  const base = baseEvent(context);
  if (!base) return [];
  const payload = buildPiContextCompactionPayload(record, options);
  if (!payload) return [];
  const common = {
    ...base,
    kind: 'context-compaction',
    compactionId: payload.compactionId,
    trigger: payload.trigger,
    ...(context.turnId ? { turnId: context.turnId } : {}),
  } as const;
  if (payload.phase === 'failed') return [{ ...common, phase: payload.phase, diagnostic: payload.diagnostic }];
  if (payload.phase === 'cancelled') return [{ ...common, phase: payload.phase }];
  if (payload.phase === 'started') {
    return [{
      ...common,
      phase: payload.phase,
      ...(payload.tokenCountBefore === undefined ? {} : {
        tokenCountBefore: payload.tokenCountBefore,
        tokenCountSource: 'providerReported' as const,
      }),
    }];
  }
  return [{
    ...common,
    phase: payload.phase,
    ...(payload.tokenCountBefore === undefined ? {} : { tokenCountBefore: payload.tokenCountBefore }),
    ...(payload.tokenCountAfter === undefined ? {} : { tokenCountAfter: payload.tokenCountAfter }),
    ...((payload.tokenCountBefore !== undefined || payload.tokenCountAfter !== undefined)
      ? { tokenCountSource: 'providerReported' as const }
      : {}),
  }];
}

type ActivePiCompaction = {
  compactionId: string;
  trigger: ContextCompactionTrigger;
  nativeTrigger: ContextCompactionTrigger;
  terminal: boolean;
};

export function createPiRuntimeEventProjector(onUnreadEvent?: (type: string) => void): Readonly<{
  project(record: unknown, context: PiRuntimeEventProjectionContext): PiRuntimeEvent[];
  expectHostCompaction(request: Pick<AgentSessionCompactRequest, 'compactionId' | 'trigger'>): void;
  clearExpectedHostCompaction(compactionId: string): void;
  resetTurn(): void;
}> {
  let compactionOrdinal = 0;
  let activeCompaction: ActivePiCompaction | null = null;
  let expectedHostCompaction: Pick<AgentSessionCompactRequest, 'compactionId' | 'trigger'> | null = null;
  let accumulatedThinkingText = '';
  const assistantTextByContentIndex = new Map<number, string>();
  let activeAssistantContentIndex = 0;
  let assistantMessageOrdinal = 0;
  let noticeOrdinal = 0;
  let activeAssistantMessageId: string | null = null;

  const clearAssistantSnapshotState = () => {
    assistantTextByContentIndex.clear();
    activeAssistantContentIndex = 0;
    activeAssistantMessageId = null;
  };
  const assistantMessageId = (context: PiRuntimeEventProjectionContext): string => {
    if (!activeAssistantMessageId) {
      assistantMessageOrdinal += 1;
      activeAssistantMessageId = `pi:${context.agentSessionId ?? 'session'}:${context.turnId ?? 'turn'}:assistant:${assistantMessageOrdinal}`;
    }
    return activeAssistantMessageId;
  };
  const readAssistantContentIndex = (value: unknown): number => {
    const index = readNonNegativeNumber(value);
    return index !== null && Number.isInteger(index) ? index : activeAssistantContentIndex;
  };
  const projectSnapshotDelta = (
    channel: 'assistant' | 'reasoning',
    text: string,
    context: PiRuntimeEventProjectionContext,
  ): PiRuntimeEvent[] => {
    const base = turnEventBase(context);
    if (!base || text.length === 0) return [];
    return [{
      ...base,
      kind: 'message-delta',
      channel,
      text,
      ...(channel === 'assistant' ? { messageId: assistantMessageId(context) } : {}),
    }];
  };

  const projectNotice = (text: string | null, context: PiRuntimeEventProjectionContext): PiRuntimeEvent[] => {
    if (!text) return [];
    return [{
      ...baseEvent(context),
      ...(context.turnId ? { turnId: context.turnId } : {}),
      kind: 'transcript-message-committed',
      role: 'assistant',
      messageId: `pi:${context.agentSessionId ?? 'session'}:${context.turnId ?? 'idle'}:note:${++noticeOrdinal}`,
      text,
    }];
  };

  return {
    project(record, context) {
      const raw = isRecord(record) ? record : null;
      const type = readString(raw?.type);
      if (type === 'extension_ui_request' && raw?.method === 'notify') {
        return projectNotice(readRawString(raw.message), context);
      }
      if ((type === 'message_start' || type === 'message_end') && isRecord(raw?.message) && raw.message.role === 'custom') {
        return type === 'message_end' && raw.message.display === true
          ? projectNotice(readRawString(raw.message.content), context)
          : [];
      }
      if (raw && type === 'message_start') {
        if (isRecord(raw.message) && raw.message.role === 'assistant') {
          clearAssistantSnapshotState();
          accumulatedThinkingText = '';
          assistantMessageId(context);
        }
        return [];
      }
      if (raw && type === 'message_update') {
        const assistantMessageEvent = isRecord(raw.assistantMessageEvent)
          ? raw.assistantMessageEvent
          : null;
        const assistantEventType = readString(assistantMessageEvent?.type);
        if (assistantEventType === 'text_start') {
          activeAssistantContentIndex = readAssistantContentIndex(assistantMessageEvent?.contentIndex);
          if (!assistantTextByContentIndex.has(activeAssistantContentIndex)) {
            assistantTextByContentIndex.set(activeAssistantContentIndex, '');
          }
          return [];
        }
        if (assistantEventType === 'text_end') {
          const contentIndex = readAssistantContentIndex(assistantMessageEvent?.contentIndex);
          activeAssistantContentIndex = contentIndex;
          const authoritativeText = readRawString(assistantMessageEvent?.content)
            ?? extractAssistantText(raw.message);
          if (authoritativeText === null) return [];
          const projectedText = assistantTextByContentIndex.get(contentIndex) ?? '';
          // Pi's final message is authoritative. A divergent block is not an appended delta.
          const text = authoritativeText.startsWith(projectedText)
            ? authoritativeText.slice(projectedText.length)
            : '';
          assistantTextByContentIndex.set(contentIndex, authoritativeText);
          return projectSnapshotDelta('assistant', text, context);
        }

        const events = projectPiRuntimeEvents(record, context) ?? [];
        for (const event of events) {
          if (event.kind !== 'message-delta') continue;
          if (event.channel === 'reasoning') {
            accumulatedThinkingText += event.text;
            continue;
          }
          const contentIndex = readAssistantContentIndex(assistantMessageEvent?.contentIndex);
          activeAssistantContentIndex = contentIndex;
          assistantTextByContentIndex.set(
            contentIndex,
            (assistantTextByContentIndex.get(contentIndex) ?? '') + event.text,
          );
        }
        return events.map((event) => event.kind === 'message-delta' && event.channel === 'assistant'
          ? { ...event, messageId: assistantMessageId(context) }
          : event);
      }
      if (raw && type === 'message_end') {
        if (!isRecord(raw.message) || raw.message.role !== 'assistant') return [];
        const fullAssistantText = extractAssistantText(raw.message);
        const hadAssistantText = assistantTextByContentIndex.size > 0;
        const fullThinkingText = extractAssistantThinking(raw.message);
        const projectedThinkingText = accumulatedThinkingText;
        const base = turnEventBase(context);
        const committed: PiRuntimeEvent[] = base && (fullAssistantText !== null || hadAssistantText)
          ? [{ ...base, kind: 'transcript-message-committed', role: 'assistant',
              messageId: assistantMessageId(context), text: fullAssistantText ?? '' }]
          : [];
        const thinkingText = fullThinkingText === null
          ? ''
          : reconcileAuthoritativeText(fullThinkingText, projectedThinkingText);
        // Pi's retry frame follows the failed message end and has no separate message ID.
        const failedMessageId = raw.message.stopReason === 'error' && committed.length > 0
          ? activeAssistantMessageId : null;
        clearAssistantSnapshotState();
        activeAssistantMessageId = failedMessageId;
        accumulatedThinkingText = '';
        return [
          ...committed,
          ...projectSnapshotDelta('reasoning', thinkingText, context),
        ];
      }
      if (raw && type === 'tool_execution_start') {
        clearAssistantSnapshotState();
        accumulatedThinkingText = '';
      }
      if (!raw || (type !== 'compaction_start' && type !== 'compaction_end')) {
        const events = projectPiRuntimeEvents(record, context);
        if (events !== null) {
          const base = type === 'auto_retry_start' && events.length > 0 ? turnEventBase(context) : null;
          if (!base || !activeAssistantMessageId) return events;
          const messageId = activeAssistantMessageId;
          clearAssistantSnapshotState();
          return [{ ...base, kind: 'transcript-message-retracted', messageIds: [messageId] }, ...events];
        }
        if (type) onUnreadEvent?.(type);
        return [];
      }

      const trigger = readCompactionTrigger(raw.reason);
      if (type === 'compaction_start') {
        if (activeCompaction && !activeCompaction.terminal) return [];
        compactionOrdinal += 1;
        activeCompaction = {
          compactionId: expectedHostCompaction?.compactionId
            ?? `pi:${context.agentSessionId ?? 'session'}:${context.turnId ?? 'turn'}:compaction:${compactionOrdinal}`,
          trigger: expectedHostCompaction?.trigger ?? trigger,
          nativeTrigger: trigger,
          terminal: false,
        };
        expectedHostCompaction = null;
        return projectCompactionEvent(raw, context, activeCompaction);
      }

      if (!activeCompaction || activeCompaction.terminal || activeCompaction.nativeTrigger !== trigger) return [];
      const events = projectCompactionEvent(raw, context, activeCompaction);
      activeCompaction.terminal = true;
      return events;
    },
    expectHostCompaction(request) {
      expectedHostCompaction = request;
    },
    clearExpectedHostCompaction(compactionId) {
      if (expectedHostCompaction?.compactionId === compactionId) expectedHostCompaction = null;
    },
    resetTurn() {
      compactionOrdinal = 0;
      activeCompaction = null;
      expectedHostCompaction = null;
      accumulatedThinkingText = '';
      assistantMessageOrdinal = 0;
      clearAssistantSnapshotState();
    },
  };
}

export function readPiProviderTurnId(record: unknown): string | null {
  const raw = isRecord(record) ? record : null;
  if (!raw) return null;
  return readString(raw.turnId ?? raw.id);
}

export function readPiRuntimeRecordType(record: unknown): string | null {
  const raw = isRecord(record) ? record : null;
  return raw ? readString(raw.type) : null;
}

function projectPiRuntimeEvents(
  record: unknown,
  context: PiRuntimeEventProjectionContext,
): PiRuntimeEvent[] | null {
  const raw = isRecord(record) ? record : null;
  if (!raw) return null;
  const type = readString(raw.type);
  if (type === 'auto_retry_start') {
    const base = turnEventBase(context);
    const attempt = readAgentSessionRuntimeRetryAttempt(raw.attempt);
    if (!base || attempt === undefined) return [];
    const delayMs = readNonNegativeNumber(raw.delayMs);
    const nextRetryAtMs = delayMs === null ? null : addSafeEpochMilliseconds(base.emittedAtMs, delayMs);
    return [{ ...base, kind: 'turn-progress',
      retry: { attempt, reason: 'unknown', ...(nextRetryAtMs === null ? {} : { nextRetryAtMs }) } }];
  }
  if (type === 'message_update') return projectMessageEvent(raw, context);
  if (type === 'tool_execution_start') return projectToolStartEvent(raw, context);
  if (type === 'tool_execution_end') return projectToolEndEvent(raw, context);
  if (type === 'tool_execution_update') return projectToolUpdateEvent(raw, context);
  return null;
}
