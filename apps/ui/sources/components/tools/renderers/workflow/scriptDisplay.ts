import { readCodexScriptOutputParts } from '@happier-dev/plugins-codex/protocol/scriptOutput';
import {
  ScriptToolInputV2Schema,
  ScriptToolResultV2Schema,
  type ScriptToolInputV2,
  type ScriptToolResultV2,
} from '@happier-dev/protocol/tools/v2';
import type {
  Message,
  ToolCall,
  ToolCallMessage,
} from '@happier-dev/session-core/messages';

import { formatElapsedSecondsNumber } from '@/components/machines/durationWords';
import { t } from '@/text';
import { formatRawResult, readToolResultTextPart } from '@/components/tools/shell/presentation/toolResultDisplayText';

import {
  toolTextBlock,
  type ToolDisplayTextProjector,
} from '../core/toolDisplayTextTypes';

type ScriptCallRecord = NonNullable<ScriptToolResultV2['calls']>[number];

/** One `Script` call as its card, details page and find text read it. */
export type ScriptDisplay = Readonly<{
  title: string | null;
  code: string;
  language: 'javascript' | 'typescript';
  /** The script's returned value, as text; null when it returned nothing. */
  returned: string | null;
  stdout: string | null;
  stderr: string | null;
  error: string | null;
  /** Inner calls in call order: the transcript's child tool calls, else the runner's own call records. */
  calls: readonly ToolCallMessage[];
}>;

const EMPTY_CALLS: readonly ToolCallMessage[] = Object.freeze([]);

function nonEmpty(value: string | undefined | null): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function formatReturned(output: unknown, native: boolean): string | null {
  if (output === undefined || output === null) return null;
  if (typeof output === 'string') return nonEmpty(output);
  try {
    const parts = native ? readCodexScriptOutputParts(output) : null;
    return parts
      ? parts.map(part => readToolResultTextPart(part) ?? formatRawResult(part)).join('\n')
      : formatRawResult(output);
  } catch {
    return String(output);
  }
}

const CALL_STATE: Readonly<
  Record<ScriptCallRecord['status'], ToolCall['state']>
> = {
  running: 'running',
  completed: 'completed',
  error: 'error',
  denied: 'error',
};

/**
 * A runner that executes outside the agent's transcript (`happier tools run`) reports its inner calls as
 * records, not as child tool calls. They become the same tool-call rows, so the card has one row owner;
 * a typed refusal cause rides as the call's result, where the row's refusal reader looks for it.
 */
function callRecordsAsMessages(
  owner: ToolCall,
  records: readonly ScriptCallRecord[],
): readonly ToolCallMessage[] {
  return records.map((record, index) => {
    const id = record.id ?? `${owner.id ?? 'script'}:call:${index}`;
    const result = record.refusalCause ?? record.summary;
    return {
      kind: 'tool-call',
      id,
      localId: null,
      createdAt: owner.createdAt + index,
      children: [],
      tool: {
        id,
        name: record.tool,
        state: CALL_STATE[record.status],
        input: {},
        createdAt: owner.createdAt + index,
        startedAt: null,
        completedAt:
          record.durationMs !== undefined && owner.startedAt !== null
            ? owner.startedAt + record.durationMs
            : null,
        description: record.summary ?? null,
        ...(result !== undefined ? { result } : {}),
      },
    } satisfies ToolCallMessage;
  });
}

/** Parsed, tool-only facts for a `Script` card: independent of streaming child transcript messages. */
export type ScriptToolEnvelope = Readonly<{
  title: string | null;
  code: string;
  language: 'javascript' | 'typescript';
  returned: string | null;
  stdout: string | null;
  stderr: string | null;
  error: string | null;
  recordCalls: readonly ToolCallMessage[];
}>;

const parsedInputCache = new WeakMap<object, ScriptToolInputV2 | null>();
const parsedResultCache = new WeakMap<object, ScriptToolResultV2 | null>();
type CachedEnvelope = Readonly<{
  input: unknown;
  result: unknown;
  state: ToolCall['state'];
  envelope: ScriptToolEnvelope;
}>;
const parsedEnvelopeCache = new WeakMap<ToolCall, CachedEnvelope>();

function parseScriptToolInput(input: unknown): ScriptToolInputV2 | null {
  if (input === null || typeof input !== 'object') {
    const parsed = ScriptToolInputV2Schema.safeParse(input);
    return parsed.success ? parsed.data : null;
  }
  if (parsedInputCache.has(input)) {
    return parsedInputCache.get(input) ?? null;
  }
  const parsed = ScriptToolInputV2Schema.safeParse(input);
  const value = parsed.success ? parsed.data : null;
  parsedInputCache.set(input, value);
  return value;
}

function parseScriptToolResult(result: unknown): ScriptToolResultV2 | null {
  if (result === null || typeof result !== 'object') {
    const parsed = ScriptToolResultV2Schema.safeParse(result);
    return parsed.success ? parsed.data : null;
  }
  if (parsedResultCache.has(result)) {
    return parsedResultCache.get(result) ?? null;
  }
  const parsed = ScriptToolResultV2Schema.safeParse(result);
  const value = parsed.success ? parsed.data : null;
  parsedResultCache.set(result, value);
  return value;
}

export function parseScriptToolEnvelope(tool: ToolCall): ScriptToolEnvelope {
  const cached = parsedEnvelopeCache.get(tool);
  if (
    cached &&
    cached.input === tool.input &&
    cached.result === tool.result &&
    cached.state === tool.state
  ) {
    return cached.envelope;
  }
  const input = parseScriptToolInput(tool.input);
  const result = parseScriptToolResult(tool.result);
  // A provider that reports failure as plain text (not the typed envelope) still reads as the script's error.
  const plainError =
    tool.state === 'error' && typeof tool.result === 'string'
      ? tool.result
      : null;
  const envelope: ScriptToolEnvelope = {
    title: input ? nonEmpty(input.title) : null,
    code: input
      ? input.code
      : typeof tool.input?.code === 'string'
        ? tool.input.code
        : '',
    language: input?.language ?? 'javascript',
    returned: formatReturned(result?.output, input?.origin === 'native'),
    stdout: nonEmpty(result?.stdout),
    stderr: nonEmpty(result?.stderr),
    error: nonEmpty(result?.error) ?? nonEmpty(plainError),
    recordCalls: result?.calls?.length
      ? callRecordsAsMessages(tool, result.calls)
      : EMPTY_CALLS,
  };
  parsedEnvelopeCache.set(tool, {
    input: tool.input,
    result: tool.result,
    state: tool.state,
    envelope,
  });
  return envelope;
}

export function childCalls(
  messages: readonly Message[],
): readonly ToolCallMessage[] {
  let hasToolCall = false;
  for (const message of messages) {
    if (message.kind === 'tool-call') {
      hasToolCall = true;
      break;
    }
  }
  if (!hasToolCall) return EMPTY_CALLS;
  const calls: ToolCallMessage[] = [];
  for (const message of messages) {
    if (message.kind === 'tool-call') calls.push(message);
  }
  return calls;
}

export function readScriptDisplay(
  tool: ToolCall,
  messages: readonly Message[],
): ScriptDisplay {
  const envelope = parseScriptToolEnvelope(tool);
  const children = childCalls(messages);
  return {
    title: envelope.title,
    code: envelope.code,
    language: envelope.language,
    returned: envelope.returned,
    stdout: envelope.stdout,
    stderr: envelope.stderr,
    error: envelope.error,
    calls: children.length > 0 ? children : envelope.recordCalls,
  };
}

/** The header subtitle: how many calls the runner reported, then how long it took once it finished. */
/**
 * How many inner calls the script made: the transcript's child tool calls (native code mode), else the
 * runner's own call records (`happier tools run`). The one counting rule for the header and the body.
 */
export function countScriptCalls(tool: ToolCall, messages: readonly Message[] | undefined): number {
  if (messages) {
    let count = 0;
    for (const message of messages) {
      if (message.kind === 'tool-call') count += 1;
    }
    if (count > 0) return count;
  }
  const result = parseScriptToolResult(tool.result);
  return result?.calls?.length ?? 0;
}

export function formatScriptSubtitle(tool: ToolCall, messages?: readonly Message[]): string | null {
  const count = countScriptCalls(tool, messages);
  const parts: string[] = [];
  if (count > 0) parts.push(t('tools.script.toolCallsCount', { count }));
  if (
    tool.state !== 'running' &&
    tool.startedAt !== null &&
    tool.completedAt !== null &&
    tool.completedAt >= tool.startedAt
  ) {
    parts.push(
      t('tools.common.elapsedSeconds', {
        seconds: formatElapsedSecondsNumber(tool.completedAt - tool.startedAt),
      }),
    );
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export const projectScriptDisplayText: ToolDisplayTextProjector = (
  tool,
  _metadata,
  context,
) => {
  const display = readScriptDisplay(tool, context?.messages ?? []);
  return [
    ...toolTextBlock('tool-script-code', display.code),
    ...toolTextBlock('tool-script-returned', display.returned),
    ...toolTextBlock('tool-stdout', display.stdout),
    ...toolTextBlock('tool-stderr', display.stderr),
    ...toolTextBlock('tool-error', display.error),
  ];
};
