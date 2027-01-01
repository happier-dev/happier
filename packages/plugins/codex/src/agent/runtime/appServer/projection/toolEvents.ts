import { formatMcpToolWireNameV1, parseMcpToolWireNameV1, tailLiveToolOutput } from '@happier-dev/plugin-sdk/agents/runtime';

import { resolveCodexMcpWireServerName } from '../../../mcp/serverKeys.js';
import { mapCodexRolloutEventToActions } from '../../../rollout/projection/actions.js';
import {
  formatCodexMcpToolSource,
  readCodexMcpToolSource,
} from '../../../rollout/projection/mcpToolSource.js';
import { projectCodexRolloutActions } from '../../../rollout/projection/messages.js';
import { normalizeCodexRolloutToolInput } from '../../../rollout/projection/toolInvocation.js';
import {
  readCodexTerminalOutcome,
  readProviderEventItemRecord,
  readNormalizedProviderEventItemType,
  trimStringValue,
} from '../wire/fields.js';

export type CodexAppServerProjectedToolEvent =
  | Readonly<{
      type: 'tool-call';
      callId: string;
      name: string;
      input: unknown;
      sidechainId: string | null;
    }>
  | Readonly<{
      type: 'tool-result';
      callId: string;
      output: unknown;
      sidechainId: string | null;
      isError?: boolean;
    }>;

/** What a command that still runs has printed: shown in its row, never stored. */
export type CodexAppServerLiveCommandOutput = Readonly<{
  type: 'tool-progress';
  callId: string;
  progress: Readonly<{ toolName: string; rawInput: unknown; content: readonly Readonly<{ type: 'text'; text: string }>[] }>;
  sidechainId: string | null;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readFirstString(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = trimStringValue(record[key]);
    if (value) return value;
  }
  return null;
}

function hasOwn(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function omitKeys(record: Readonly<Record<string, unknown>>, keys: ReadonlySet<string>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!keys.has(key)) next[key] = value;
  }
  return next;
}

function projectResponseItemToolEvents(
  item: Readonly<Record<string, unknown>>,
  keys: InvertedMcpServerKeys | null,
): CodexAppServerProjectedToolEvent[] {
  const projected = projectCodexRolloutActions(
    mapCodexRolloutEventToActions({ type: 'response_item', payload: item }, { debug: false, localControl: false }),
    { sidechainId: null },
  );
  const events = projected.filter((event): event is CodexAppServerProjectedToolEvent => (
    event.type === 'tool-call' || event.type === 'tool-result'
  ));
  return nameToolsByWireKey(events, keys, item);
}

function isFunctionToolItemType(itemType: string | null): boolean {
  return itemType === 'functioncall' || itemType === 'functioncalloutput';
}

function readCommandExecutionToolInput(
  item: Readonly<Record<string, unknown>>,
  command: string | null,
): Record<string, unknown> {
  const input = omitKeys(item, TOOL_INPUT_OMITTED_KEYS);
  if (command) input.cmd = command;
  return input;
}

function readCommandExecutionToolCall(item: Readonly<Record<string, unknown>>): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId) return null;
  const command = readFirstString(item, ['command', 'cmd', 'shellCommand', 'shell_command']);
  return {
    type: 'tool-call',
    callId,
    name: 'Bash',
    input: readCommandExecutionToolInput(item, command),
    sidechainId: null,
  };
}

function readCommandExecutionToolResult(item: Readonly<Record<string, unknown>>): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId) return null;
  const output = item.output ?? item.result ?? (typeof item.aggregatedOutput === 'string'
    ? { ...item, stdout: item.aggregatedOutput } : item);
  const outputRecord = asRecord(output);
  const isError = typeof outputRecord?.exitCode === 'number'
    ? outputRecord.exitCode !== 0
    : typeof outputRecord?.exit_code === 'number'
      ? outputRecord.exit_code !== 0
      : undefined;
  return {
    type: 'tool-result',
    callId,
    output,
    sidechainId: null,
    ...(isError === undefined ? {} : { isError }),
  };
}

const SIGTERM_EXIT_CODE = 143;

/** A command that outlived its turn and was then ended with SIGTERM was stopped, it didn't fail: Stop ends it so. */
function readStoppedCommandResult(event: CodexAppServerProjectedToolEvent): CodexAppServerProjectedToolEvent {
  if (event.type !== 'tool-result') return event;
  const output = asRecord(event.output);
  if (output?.type !== 'commandExecution' || output.exitCode !== SIGTERM_EXIT_CODE) return event;
  const { isError: _failed, ...stopped } = event;
  return { ...stopped, output: { ...output, status: 'interrupted' } };
}

function readMcpToolCallName(
  item: Readonly<Record<string, unknown>>,
  keys: InvertedMcpServerKeys | null,
): string | null {
  const name = readFirstString(item, ['tool', 'toolName', 'tool_name', 'name']);
  if (!name) return null;
  const source = readCodexMcpToolSource(item, name,
    keys ? server => resolveCodexMcpWireServerName(server, keys.wireKeysByNativeKey) : undefined);
  if (!source) return name;
  return keys ? formatMcpToolWireNameV1(source.serverName, source.toolName) : formatCodexMcpToolSource(source);
}

function readMcpToolCallToolCall(
  item: Readonly<Record<string, unknown>>,
  keys: InvertedMcpServerKeys | null,
): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId) return null;
  const name = readMcpToolCallName(item, keys);
  if (!name) return null;

  return {
    type: 'tool-call',
    callId,
    name,
    input: normalizeCodexRolloutToolInput(name, item.arguments ?? item.input ?? {}),
    sidechainId: null,
  };
}

function unwrapMcpToolCallResultOutput(result: unknown): unknown {
  const record = asRecord(result);
  if (!record) return result;
  if (hasOwn(record, 'Ok')) return record.Ok;
  if (hasOwn(record, 'Err')) return record.Err;
  if (hasOwn(record, 'output')) return record.output;
  if (hasOwn(record, 'result')) return record.result;
  return result;
}

function readMcpToolCallToolResult(item: Readonly<Record<string, unknown>>): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId) return null;
  const resultRecord = asRecord(item.result);
  const isError = item.status === 'failed' || (resultRecord !== null && hasOwn(resultRecord, 'Err'));
  const errorMessage = isError ? trimStringValue(asRecord(item.error)?.message) : null;
  const output = hasOwn(item, 'result') ? unwrapMcpToolCallResultOutput(item.result) : omitKeys(item, TOOL_OUTPUT_OMITTED_KEYS);
  return {
    type: 'tool-result',
    callId,
    output: errorMessage || output,
    sidechainId: null,
    ...(isError ? { isError: true } : {}),
  };
}

const TOOL_INPUT_OMITTED_KEYS = new Set([
  'id',
  'itemId',
  'item_id',
  'callId',
  'call_id',
  'type',
  'itemType',
  'item_type',
  'stderr',
  'stdout',
  'aggregatedOutput',
  'aggregated_output',
  'durationMs',
  'exitCode',
  'exit_code',
  'status',
  'success',
  'error',
  'result',
  'output',
  'command',
  'cmd',
  'shellCommand',
  'shell_command',
]);

const TOOL_OUTPUT_OMITTED_KEYS = new Set([
  'id',
  'itemId',
  'item_id',
  'callId',
  'call_id',
  'type',
  'itemType',
  'item_type',
  'auto_approved',
  'changes',
  'arguments',
  'input',
]);

const NATIVE_ACTIVITY_INPUT_OMITTED_KEYS = new Set([...TOOL_INPUT_OMITTED_KEYS, 'agentsStates', 'contentItems', 'completedAtMs']);

function readFileChangeToolCall(item: Readonly<Record<string, unknown>>): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId || !hasOwn(item, 'changes')) return null;
  return {
    type: 'tool-call',
    callId,
    name: 'Patch',
    input: omitKeys(item, TOOL_INPUT_OMITTED_KEYS),
    sidechainId: null,
  };
}

function readFileChangeToolResult(item: Readonly<Record<string, unknown>>): CodexAppServerProjectedToolEvent | null {
  const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
  if (!callId) return null;
  const output = hasOwn(item, 'output') || hasOwn(item, 'result')
    ? item.output ?? item.result
    : omitKeys(item, TOOL_OUTPUT_OMITTED_KEYS);
  return {
    type: 'tool-result',
    callId,
    output,
    sidechainId: null,
    ...(item.status === 'failed' || item.status === 'declined' ? { isError: true } : {}),
  };
}

function projectNativeCodexAppServerToolEvents(params: Readonly<{
  method: string;
  notificationParams: unknown;
}>, keys: InvertedMcpServerKeys | null): CodexAppServerProjectedToolEvent[] {
  const item = readProviderEventItemRecord(params.notificationParams);
  if (!item) return [];

  if (params.method === 'rawResponseItem/completed') {
    return projectResponseItemToolEvents(item, keys);
  }

  const itemType = readNormalizedProviderEventItemType(params.notificationParams);
  if (item.type === 'imageGeneration' && params.method === 'item/completed' && item.status === 'failed') {
    const callId = trimStringValue(item.id);
    if (!callId) return [];
    const output = asRecord(item.failure)?.type === 'usageLimitExceeded'
      ? 'Image generation usage limit reached.'
      : 'Image generation failed.';
    return [
      { type: 'tool-call', callId, name: 'image_generation', input: {}, sidechainId: null },
      { type: 'tool-result', callId, output, isError: true, sidechainId: null },
    ];
  }

  if (isFunctionToolItemType(itemType) && (params.method === 'item/started' || params.method === 'item/completed')) {
    return projectResponseItemToolEvents(item, keys);
  }

  if (itemType === 'subagentactivity' || itemType === 'collabagenttoolcall' || itemType === 'dynamictoolcall') {
    const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
    const name = itemType === 'subagentactivity' ? 'subAgentActivity' : trimStringValue(item.tool);
    if (!callId || !name) return [];
    const input = omitKeys(item, NATIVE_ACTIVITY_INPUT_OMITTED_KEYS);
    const call: CodexAppServerProjectedToolEvent = { type: 'tool-call', callId, name, input, sidechainId: null };
    if (params.method === 'item/started') return [call];
    if (params.method !== 'item/completed') return [];
    // Completion settles this occurrence, never the child thread's lifecycle.
    const output = omitKeys(item, new Set([...TOOL_OUTPUT_OMITTED_KEYS, ...Object.keys(input)]));
    return [call, { type: 'tool-result', callId, output, sidechainId: null,
      ...(typeof item.success === 'boolean' ? { isError: !item.success } : {}) }];
  }

  // Native ThreadItem shapes from codex-cli 0.162.1. History and live
  // notifications share this projection; scoped publication owns deduplication.
  if (itemType === 'websearch' || itemType === 'imageview' || itemType === 'sleep') {
    const callId = readFirstString(item, ['callId', 'call_id', 'id', 'itemId', 'item_id']);
    if (!callId) return [];
    const name = itemType === 'websearch' ? 'WebSearch' : itemType === 'imageview' ? 'view_image' : 'sleep';
    const input = itemType === 'websearch' ? { query: item.query, action: item.action }
      : itemType === 'imageview' ? { path: item.path } : { durationMs: item.durationMs };
    const call: CodexAppServerProjectedToolEvent = { type: 'tool-call', callId, name, input, sidechainId: null };
    if (params.method === 'item/started') {
      // Web search starts with an empty query. Publish the immutable input once it completes.
      return itemType === 'websearch' ? [] : [call];
    }
    if (params.method === 'item/completed') {
      return [call, { type: 'tool-result', callId,
        output: itemType === 'websearch' ? { results: item.results } : {}, sidechainId: null }];
    }
    return [];
  }

  if (itemType === 'mcptoolcall') {
    if (params.method === 'item/started') {
      const event = readMcpToolCallToolCall(item, keys);
      return event ? [event] : [];
    }

    if (params.method === 'item/completed') {
      const call = readMcpToolCallToolCall(item, keys);
      const result = readMcpToolCallToolResult(item);
      return [call, result].filter((event): event is CodexAppServerProjectedToolEvent => event !== null);
    }

    return [];
  }

  if (itemType === 'filechange') {
    if (params.method === 'item/started') {
      const event = readFileChangeToolCall(item);
      return event ? [event] : [];
    }

    if (params.method === 'item/completed') {
      const call = readFileChangeToolCall(item);
      const result = readFileChangeToolResult(item);
      return [call, result].filter((event): event is CodexAppServerProjectedToolEvent => event !== null);
    }

    return [];
  }

  if (itemType !== 'commandexecution') return [];

  if (params.method === 'item/started') {
    const event = readCommandExecutionToolCall(item);
    return event ? [event] : [];
  }

  if (params.method === 'item/completed') {
    const call = readCommandExecutionToolCall(item);
    const result = readCommandExecutionToolResult(item);
    return [call, result].filter((event): event is CodexAppServerProjectedToolEvent => event !== null);
  }

  return [];
}

type RefusedReview = Readonly<{
  reviewId: string;
  /** The item this refusal ends. Absent when the reviewed action has no item, or its item keeps running. */
  itemId: string | null;
  tool: Readonly<{ name: string; input: Record<string, unknown> }>;
  /** Says why in the row itself; `errorMessage` can hold a command's output, which is stored apart. */
  failureReason: string;
}>;

function readReviewedAction(action: Readonly<Record<string, unknown>>, keys: InvertedMcpServerKeys | null): RefusedReview['tool'] {
  const cwd = trimStringValue(action.cwd);
  const command = (value: unknown) => ({ name: 'Bash', input: { command: value, ...(cwd ? { cwd } : {}) } });
  switch (action.type) {
    case 'command': return command(action.command);
    case 'execve': return command(Array.isArray(action.argv) ? action.argv.join(' ') : action.program);
    case 'writeStdin': return command(action.stdin);
    case 'applyPatch': return { name: 'Patch', input: { files: action.files } };
    case 'networkAccess': return { name: 'WebFetch', input: { url: action.target } };
    case 'mcpToolCall': return { name: readMcpToolCallName(action, keys) ?? 'mcp', input: {} };
    default: return { name: 'codex_permissions', input: omitKeys(action, new Set(['type'])) };
  }
}

/**
 * Codex's own approval reviewer refused an action (`item/autoApprovalReview/completed`, Codex CLI 0.177.3).
 * Codex never stores this event and its item carries no reason, so it is read here or lost.
 * An approval and a status this version does not know say nothing.
 */
function readRefusedReview(notificationParams: unknown, keys: InvertedMcpServerKeys | null): RefusedReview | null {
  const record = asRecord(notificationParams);
  const review = asRecord(record?.review);
  const action = asRecord(record?.action);
  const reviewId = trimStringValue(record?.reviewId);
  if (!record || !review || !action || !reviewId) return null;
  const outcome = review.status === 'denied' ? 'refused this'
    : review.status === 'timedOut' ? 'took too long, so this was refused'
      : review.status === 'aborted' ? 'was stopped, so this was refused' : null;
  if (!outcome) return null;
  const risk = ['low', 'medium', 'high', 'critical'].find(level => level === review.riskLevel);
  const rationale = trimStringValue(review.rationale);
  return {
    reviewId,
    itemId: action.type === 'writeStdin' ? null : trimStringValue(record.targetItemId),
    tool: readReviewedAction(action, keys),
    failureReason: `Codex's automatic review ${outcome}${risk ? ` (${risk} risk)` : ''}${rationale ? `: ${rationale}` : '.'}`,
  };
}

type InvertedMcpServerKeys = Readonly<{
  wireKeysByNativeKey: ReadonlyMap<string, string>;
  nativeKeys: ReadonlySet<string>;
}>;

function invertMcpServerKeys(mcpServerKeys: ReadonlyMap<string, string>): InvertedMcpServerKeys {
  const wireKeysByNativeKey = new Map<string, string>();
  const nativeKeys = new Set<string>();
  for (const [wireKey, nativeKey] of mcpServerKeys) {
    wireKeysByNativeKey.set(nativeKey, wireKey);
    nativeKeys.add(nativeKey);
  }
  return { wireKeysByNativeKey, nativeKeys };
}

function projectCodexAppServerToolEventsWithInvertedKeys(
  params: Readonly<{
    method: string;
    notificationParams: unknown;
    mcpServerKeys?: ReadonlyMap<string, string>;
  }>,
  inverted?: InvertedMcpServerKeys | null,
): CodexAppServerProjectedToolEvent[] {
  return projectNativeCodexAppServerToolEvents(params,
    inverted ?? (params.mcpServerKeys ? invertMcpServerKeys(params.mcpServerKeys) : null));
}

function nameToolsByWireKey(
  events: CodexAppServerProjectedToolEvent[],
  resolved: InvertedMcpServerKeys | null,
  item: Readonly<Record<string, unknown>>,
): CodexAppServerProjectedToolEvent[] {
  if (!resolved || !events.some(event => event.type === 'tool-call' && event.name.startsWith('mcp__'))) return events;
  const { wireKeysByNativeKey, nativeKeys } = resolved;
  const namespacedTool = typeof item.namespace === 'string' && item.namespace.startsWith('mcp__')
    ? readMcpToolCallName(item, resolved) : null;
  return events.map(event => {
    if (event.type !== 'tool-call' || !event.name.startsWith('mcp__')) return event;
    if (namespacedTool) return namespacedTool === event.name ? event : { ...event, name: namespacedTool };
    // The shared parser resolves the longest admitted key and excludes the
    // built-in bridge, whose name is also every injected key's prefix.
    const identity = parseMcpToolWireNameV1(event.name, nativeKeys) ?? parseMcpToolWireNameV1(event.name);
    if (!identity) return event;
    const wireName = resolveCodexMcpWireServerName(identity.server, wireKeysByNativeKey);
    return wireName === identity.server ? event : { ...event, name: formatMcpToolWireNameV1(wireName, identity.tool) };
  });
}

export function projectCodexAppServerToolEventsFromNotification(params: Readonly<{
  method: string;
  notificationParams: unknown;
  /** Original SDK record key → native injected key, from the launch owner. */
  mcpServerKeys?: ReadonlyMap<string, string>;
}>): CodexAppServerProjectedToolEvent[] {
  return projectCodexAppServerToolEventsWithInvertedKeys(params);
}

type ToolCall = Extract<CodexAppServerProjectedToolEvent, { type: 'tool-call' }>;
type ToolResult = Extract<CodexAppServerProjectedToolEvent, { type: 'tool-result' }>;

type ScriptCell = {
  call: ToolCall;
  cellId?: string;
  output: unknown[];
  result?: ToolResult;
  childCount: number;
  pendingWaits: number;
  childOutcome?: 'declined' | 'failed';
  nativeCommandChildId?: string;
  nativeCommandResult?: ToolResult;
  deferred: CodexAppServerProjectedToolEvent[];
  commandOutputRelay: boolean;
  published: boolean;
  finished?: boolean;
};

function readScriptStatus(output: unknown): string | undefined {
  // Codex rust-v0.162.1 emits a separate header content item before script output.
  const first = Array.isArray(output) ? asRecord(output[0]) : null;
  const text = typeof output === 'string' ? output : first?.type === 'input_text' ? first.text : null;
  return typeof text === 'string' ? text.split('\n', 1)[0] : undefined;
}

function hasScriptOutput(result: ToolResult): boolean {
  if (result.isError || readScriptStatus(result.output) !== 'Script completed') return true;
  if (Array.isArray(result.output)) return result.output.length > 1;
  return typeof result.output !== 'string' || result.output.trim() !== 'Script completed';
}

function isNativeCommandRelayResult(result: ToolResult, commandResult: ToolResult | undefined): boolean {
  const command = asRecord(commandResult?.output);
  const { output } = result;
  if (result.isError || typeof command?.aggregatedOutput !== 'string'
    || !Array.isArray(output) || output.length !== 2 || asRecord(output[0])?.type !== 'input_text') return false;
  const echoed = asRecord(output[1]);
  return echoed?.type === 'input_text' && echoed.text === command.aggregatedOutput;
}

// Match only the direct native command output relay.
// Unrecognized JavaScript keeps its Script card.
const SCRIPT_LITERAL = String.raw`(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|-?\d+(?:\.\d+)?|true|false|null)`;
const SCRIPT_PROPERTY = String.raw`(?:[\w$]+|"[^"]+"|'[^']+')\s*:\s*${SCRIPT_LITERAL}`;
const SCRIPT_LITERAL_ARGS = String.raw`\(\s*(?:\{\s*(?:${SCRIPT_PROPERTY}(?:\s*,\s*${SCRIPT_PROPERTY})*\s*,?)?\s*\})?\s*\)`;
const COMMAND_OUTPUT_RELAY = new RegExp(
  String.raw`^\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+tools\.exec_command${SCRIPT_LITERAL_ARGS}\s*;\s*text\(\s*\1\.output\s*\)\s*;?\s*$`,
);

/** One admitted turn's typed and raw views describe the same native tools. */
export function createCodexAppServerToolEventProjector(options?: Readonly<{
  /** Original SDK record key → native injected key, from the launch owner. */
  mcpServerKeys?: ReadonlyMap<string, string>;
}>) {
  const defaultMcpServerKeys = options?.mcpServerKeys;
  const defaultInvertedMcpServerKeys = defaultMcpServerKeys ? invertMcpServerKeys(defaultMcpServerKeys) : null;
  let lastMcpServerKeys: ReadonlyMap<string, string> | undefined = defaultMcpServerKeys;
  let lastInvertedMcpServerKeys: InvertedMcpServerKeys | null = defaultInvertedMcpServerKeys;
  const resolveInvertedMcpServerKeys = (mcpServerKeys?: ReadonlyMap<string, string>): InvertedMcpServerKeys | null => {
    const target = mcpServerKeys ?? defaultMcpServerKeys;
    if (!target) return null;
    if (target === defaultMcpServerKeys) return defaultInvertedMcpServerKeys;
    if (target === lastMcpServerKeys) return lastInvertedMcpServerKeys;
    lastMcpServerKeys = target;
    lastInvertedMcpServerKeys = invertMcpServerKeys(target);
    return lastInvertedMcpServerKeys;
  };
  const publishedByScope = new Map<string, Set<string>>();
  const lateResultCallIdsByScope = new Map<string, Set<string>>();
  const scopes = new Map<string, {
    scripts: Map<string, ScriptCell>;
    active: Set<ScriptCell>;
    cells: Map<string, ScriptCell>;
    waits: Map<string, ScriptCell>;
    children: Map<string, ScriptCell>;
  }>();
  const publishedChildParents = new Map<string, string>();
  /** Refusals waiting for their item's result, by turn and item. */
  const refusedReviews = new Map<string, Map<string, RefusedReview>>();
  const projectRefusedReview = (callId: string, { tool, failureReason }: RefusedReview,
    sidechainId: string | null): CodexAppServerProjectedToolEvent[] => [
    { type: 'tool-call', callId, ...tool, sidechainId },
    { type: 'tool-result', callId, output: { failureReason }, isError: true, sidechainId },
  ];
  /** Published commands without a result yet, and the end of what each has printed. */
  const runningCommands = new Map<string, { call: Extract<CodexAppServerProjectedToolEvent, { type: 'tool-call' }>; output: string }>();
  const localKey = (type: string, callId: string) => `${type}:${callId}`;
  const childParentKey = (scopeId: string, callId: string) => `${scopeId.length}:${scopeId}:${callId}`;
  const readBackgroundCommand = (scopeId: string, callId: string) => {
    const command = runningCommands.get(childParentKey(scopeId, callId));
    return asRecord(command?.call.input)?.processId == null ? undefined : command;
  };
  const getOrCreateScopePublished = (scopeId: string): Set<string> => {
    let scopePublished = publishedByScope.get(scopeId);
    if (!scopePublished) {
      scopePublished = new Set<string>();
      publishedByScope.set(scopeId, scopePublished);
    }
    return scopePublished;
  };
  const admit = (scopeId: string, events: CodexAppServerProjectedToolEvent[], raw = false, lateResultOnly = false) => {
    if (events.length === 0) return events;
    if (lateResultOnly && !publishedByScope.has(scopeId)) {
      const pending = lateResultCallIdsByScope.get(scopeId);
      if (!pending) return [];
      return events.filter(event => {
        if (event.type !== 'tool-result' || !pending.has(event.callId)) return false;
        pending.delete(event.callId);
        if (pending.size === 0) lateResultCallIdsByScope.delete(scopeId);
        publishedChildParents.delete(childParentKey(scopeId, event.callId));
        runningCommands.delete(childParentKey(scopeId, event.callId));
        return true;
      });
    }
    const scopePublished = getOrCreateScopePublished(scopeId);
    return events.filter(event => {
      const key = localKey(event.type, event.callId);
      if (scopePublished.has(key)) return false;
      if (raw && event.type === 'tool-result' && !scopePublished.has(localKey('tool-call', event.callId))) return false;
      if (event.type === 'tool-result') {
        publishedChildParents.delete(childParentKey(scopeId, event.callId));
        runningCommands.delete(childParentKey(scopeId, event.callId));
      } else if (event.name === 'Bash') {
        runningCommands.set(childParentKey(scopeId, event.callId), { call: event, output: '' });
      }
      scopePublished.add(key);
      return true;
    });
  };
  const publishScript = (script: ScriptCell, events: CodexAppServerProjectedToolEvent[]) => {
    if (script.published) return;
    script.published = true;
    events.push({
      ...script.call, name: 'Script',
      input: { code: script.call.input, language: 'javascript', origin: 'native', ...(script.cellId ? { cellId: script.cellId } : {}) },
    }, ...script.deferred.map(event => ({ ...event, sidechainId: script.call.callId })));
    script.deferred.length = 0;
  };
  const finishScript = (script: ScriptCell, events: CodexAppServerProjectedToolEvent[], turnCompleted = false) => {
    if (script.finished) return;
    script.finished = true;
    const completedRelay = script.result && script.output.length === 1
      && ((script.childOutcome === 'declined' && !script.result.isError)
        || !hasScriptOutput(script.result) || isNativeCommandRelayResult(script.result, script.nativeCommandResult));
    // A successful turn can end after the native result and a header-only yield.
    // The yielded relay has reported no output beyond the native command.
    const yieldedRelayWithNativeResult = turnCompleted && script.commandOutputRelay
      && script.nativeCommandResult && script.cellId && script.output.length === 0;
    if (script.nativeCommandChildId && script.childCount === 1 && !script.published
      && (completedRelay || yieldedRelayWithNativeResult)) {
      events.push(...script.deferred);
      script.deferred.length = 0;
      return;
    }
    publishScript(script, events);
    if (script.result) {
      events.push({ ...script.result, callId: script.call.callId,
        output: { output: script.output.length <= 1 ? script.output[0] ?? script.result.output : script.output } });
    }
  };
  const projector = {
    hasBackgroundCommands(scopeId: string): boolean {
      for (const callId of lateResultCallIdsByScope.get(scopeId) ?? []) {
        if (readBackgroundCommand(scopeId, callId)) return true;
      }
      return false;
    },
    *stopBackgroundCommands(): IterableIterator<{ scopeId: string; events: ToolResult[] }> {
      for (const [scopeId, callIds] of lateResultCallIdsByScope) {
        const events: ToolResult[] = [];
        for (const callId of callIds) {
          const command = readBackgroundCommand(scopeId, callId);
          if (!command) continue;
          events.push({ type: 'tool-result', callId, sidechainId: command.call.sidechainId,
            output: { status: 'interrupted', ...(command.output ? { stdout: command.output } : {}) } });
        }
        if (events.length) yield { scopeId, events };
      }
    },
    hasToolActivity(scopeId: string): boolean {
      return (publishedByScope.get(scopeId)?.size ?? 0) > 0 || scopes.has(scopeId) || refusedReviews.has(scopeId);
    },
    clear: () => {
      publishedByScope.clear();
      lateResultCallIdsByScope.clear();
      scopes.clear();
      publishedChildParents.clear();
      refusedReviews.clear();
      runningCommands.clear();
    },
    /** Codex reports output in pieces; each result carries the end of everything printed so far. */
    observeCommandOutput(notificationParams: unknown, scopeId: string): CodexAppServerLiveCommandOutput | null {
      const report = asRecord(notificationParams);
      const running = typeof report?.itemId === 'string' ? runningCommands.get(childParentKey(scopeId, report.itemId)) : undefined;
      if (!running || typeof report?.delta !== 'string' || !report.delta) return null;
      running.output = tailLiveToolOutput(running.output + report.delta);
      const { callId, name, input, sidechainId } = running.call;
      return { type: 'tool-progress', callId, sidechainId,
        progress: { toolName: name, rawInput: input, content: [{ type: 'text', text: running.output }] } };
    },
    project(params: Parameters<typeof projectCodexAppServerToolEventsFromNotification>[0] & Readonly<{
      scopeId: string;
      /** A settled turn can finish an already published tool, never introduce a new call. */
      lateResultOnly?: boolean;
    }>): CodexAppServerProjectedToolEvent[] {
      const { scopeId } = params;
      const projected: CodexAppServerProjectedToolEvent[] = [];
      const scope = scopes.get(scopeId);
      if (params.method === 'turn/completed' || params.method === 'turn/interrupted') {
        if (scope) {
          const scopePublished = publishedByScope.get(scopeId);
          const turnCompleted = readCodexTerminalOutcome(params.method, params.notificationParams) === 'completed';
          for (const script of scope.scripts.values()) finishScript(script, projected, turnCompleted);
          for (const [callId, script] of scope.children) {
            if (script.published && callId !== script.nativeCommandChildId && !scopePublished?.has(localKey('tool-result', callId))) {
              publishedChildParents.set(childParentKey(scopeId, callId), script.call.callId);
            }
          }
          scopes.delete(scopeId);
        }
        for (const [callId, refused] of refusedReviews.get(scopeId) ?? []) {
          projected.push(...projectRefusedReview(callId, refused,
            publishedChildParents.get(childParentKey(scopeId, callId)) ?? null));
        }
        refusedReviews.delete(scopeId);
        const admitted = admit(scopeId, projected);
        const scopePublished = publishedByScope.get(scopeId);
        if (scopePublished) {
          let unresolved: Set<string> | undefined;
          for (const entry of scopePublished) {
            if (!entry.startsWith('tool-call:')) continue;
            const callId = entry.slice('tool-call:'.length);
            if (!scopePublished.has(localKey('tool-result', callId))) {
              unresolved ??= new Set();
              unresolved.add(callId);
              if (!readBackgroundCommand(scopeId, callId)) runningCommands.delete(childParentKey(scopeId, callId));
            }
          }
          publishedByScope.delete(scopeId);
          if (unresolved) lateResultCallIdsByScope.set(scopeId, unresolved);
          else lateResultCallIdsByScope.delete(scopeId);
        }
        return admitted;
      }

      if (params.method === 'item/autoApprovalReview/completed') {
        const refused = readRefusedReview(params.notificationParams, resolveInvertedMcpServerKeys(params.mcpServerKeys));
        if (!refused) return [];
        if (refused.itemId && !publishedByScope.get(scopeId)?.has(localKey('tool-result', refused.itemId))) {
          const waiting = refusedReviews.get(scopeId) ?? new Map<string, RefusedReview>();
          refusedReviews.set(scopeId, waiting.set(refused.itemId, refused));
          return [];
        }
        return admit(scopeId, projectRefusedReview(refused.reviewId, refused, null));
      }

      const raw = params.method === 'rawResponseItem/completed';
      const item = raw ? readProviderEventItemRecord(params.notificationParams) : null;
      const id = item ? trimStringValue(item.call_id) : null;
      if (!params.lateResultOnly && id && item) {
        if (item.type === 'custom_tool_call' && item.name === 'exec' && typeof item.input === 'string' && !item.namespace) {
          const scriptScope = scope ?? { scripts: new Map(), active: new Set(), cells: new Map(), waits: new Map(), children: new Map() };
          if (!scriptScope.scripts.has(id) && !publishedByScope.get(scopeId)?.has(localKey('tool-call', id))) {
            const script: ScriptCell = {
              call: { type: 'tool-call', callId: id, name: 'exec', input: item.input, sidechainId: null },
              output: [], childCount: 0, pendingWaits: 0, deferred: [], published: false,
              commandOutputRelay: COMMAND_OUTPUT_RELAY.test(item.input),
            };
            scriptScope.scripts.set(id, script);
            scriptScope.active.add(script);
            scopes.set(scopeId, scriptScope);
          }
          return [];
        }
        if (scope && item.type === 'function_call' && item.name === 'wait' && !item.namespace) {
          let cellId: string | null = null;
          if (typeof item.arguments === 'string') {
            try { cellId = trimStringValue(asRecord(JSON.parse(item.arguments))?.cell_id); } catch { /* Uncorrelated function. */ }
          }
          const script = cellId ? scope.cells.get(cellId) : undefined;
          if (script) {
            if (!scope.waits.has(id)) {
              scope.waits.set(id, script);
              script.pendingWaits += 1;
              if (!script.finished) scope.active.add(script);
            }
            return [];
          }
        }
        const script = item.type === 'custom_tool_call_output' ? scope?.scripts.get(id)
          : item.type === 'function_call_output' ? scope?.waits.get(id) : undefined;
        if (scope && script && !publishedByScope.get(scopeId)?.has(localKey('script-output', id))) {
          getOrCreateScopePublished(scopeId).add(localKey('script-output', id));
          if (item.type === 'function_call_output') script.pendingWaits -= 1;
          const status = readScriptStatus(item.output);
          // Codex reports a declined child again as a generic Script failure. Keep the
          // raw output for inspection and let the child's typed result carry the refusal.
          const isError = status === 'Script terminated'
            || (status?.startsWith('Script failed') && script.childOutcome !== 'declined');
          script.result = { type: 'tool-result', callId: id, sidechainId: null, output: item.output,
            ...(isError ? { isError: true } : {}) };
          const cellId = /^Script running with cell ID (\S+)$/.exec(status ?? '')?.[1];
          if (cellId) {
            script.cellId = cellId;
            scope.cells.set(cellId, script);
            if (script.pendingWaits === 0) scope.active.delete(script);
            // Keep yielded output if the host reported more than a status header.
            if (Array.isArray(item.output) ? item.output.length > 1 : status !== item.output) script.output.push(item.output);
            if (!script.commandOutputRelay || script.output.length) publishScript(script, projected);
          } else {
            scope.active.delete(script);
            script.output.push(item.output);
            finishScript(script, projected);
          }
          return admit(scopeId, projected);
        }
        if (script) return [];
      }

      const activePublished = publishedByScope.get(scopeId);
      const pendingLate = params.lateResultOnly && !activePublished ? lateResultCallIdsByScope.get(scopeId) : undefined;
      for (const native of projectCodexAppServerToolEventsWithInvertedKeys(params, resolveInvertedMcpServerKeys(params.mcpServerKeys))) {
        const refused = native.type === 'tool-result' ? refusedReviews.get(scopeId)?.get(native.callId) : undefined;
        const event = refused && native.type === 'tool-result' ? { ...native, isError: true,
          output: { ...(asRecord(native.output) ?? { output: native.output }), failureReason: refused.failureReason } }
          : params.lateResultOnly ? readStoppedCommandResult(native) : native;
        if (refused) refusedReviews.get(scopeId)?.delete(native.callId);
        if (params.lateResultOnly) {
          if (event.type === 'tool-call') continue;
          if (activePublished ? activePublished.has(localKey(event.type, event.callId)) : !pendingLate?.has(event.callId)) continue;
        } else if (activePublished?.has(localKey(event.type, event.callId))) {
          continue;
        }
        let script = scope?.children.get(event.callId);
        if (event.type === 'tool-call' && scope) {
          if (script) continue;
          // Without a parent ID, a command from a yielded Script may appear under the sole active Script.
          if (scope.active.size === 1) {
            script = scope.active.values().next().value;
          } else if (scope.active.size === 0) {
            for (const candidate of scope.scripts.values()) {
              if (candidate.finished) continue;
              if (script) {
                script = undefined;
                break;
              }
              script = candidate;
            }
          }
          if (script) {
            scope.children.set(event.callId, script);
            script.childCount += 1;
            if (script.commandOutputRelay && script.childCount === 1 && !script.published
              && !raw && readNormalizedProviderEventItemType(params.notificationParams) === 'commandexecution') {
              script.nativeCommandChildId = event.callId;
            }
          }
        }
        if (script && event.type === 'tool-result' && script.childOutcome !== 'failed') {
          const output = asRecord(event.output);
          const commandStatus = output?.type === 'commandExecution' ? output.status : undefined;
          if (commandStatus === 'declined') script.childOutcome = 'declined';
          else if (commandStatus === 'failed' || event.isError) script.childOutcome = 'failed';
        }
        if (!script) {
          const parent = publishedChildParents.get(childParentKey(scopeId, event.callId));
          projected.push(parent ? { ...event, sidechainId: parent } : event);
        } else if (script.nativeCommandChildId === event.callId) {
          if (event.type === 'tool-result' && params.method === 'item/completed') {
            script.nativeCommandResult = event;
          }
          projected.push(event);
        } else {
          publishScript(script, projected);
          projected.push({ ...event, sidechainId: script.call.callId });
        }
      }
      return admit(scopeId, projected, raw, params.lateResultOnly === true);
    },
    *endTransport(output: unknown): IterableIterator<{
      scopeId: string;
      events: CodexAppServerProjectedToolEvent[];
    }> {
      // Flush open scripts before retiring their scopes, as on a native interrupted turn.
      for (const scopeId of new Set([...publishedByScope.keys(), ...scopes.keys()])) {
        const events = projector.project({ method: 'turn/interrupted', notificationParams: null, scopeId });
        if (events.length > 0) yield { scopeId, events };
      }
      for (const [scopeId, callIds] of lateResultCallIdsByScope) {
        const events: ToolResult[] = [];
        for (const callId of callIds) {
          events.push({
            type: 'tool-result', callId, output, isError: true,
            sidechainId: publishedChildParents.get(childParentKey(scopeId, callId)) ?? null,
          });
        }
        yield { scopeId, events };
      }
      projector.clear();
    },
  };
  return projector;
}
