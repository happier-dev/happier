import { z } from 'zod';

import {
  buildDeterministicSessionWorkStateItemId,
  buildVendorSessionWorkStateItemId,
} from '../../sessionWorkState/sessionWorkStateItemIds.js';
import type { SessionWorkStateItemV1, SessionWorkStateStatusV1 } from '../../sessionWorkState/sessionWorkStateV1.js';
import { lazySchema } from '../../lazySchema.js';

const CLAUDE_TASK_TOOL_WORK_STATE_SOURCE_FAMILY = 'claude.task';

export const ClaudeTaskEventSchema = lazySchema(() => z
  .object({
    type: z.string().min(1),
    task_id: z.string().min(1),
    description: z.string().trim().min(1).optional(),
    summary: z.string().trim().min(1).optional(),
    status: z.string().min(1).optional(),
    start_time: z.union([z.string(), z.number()]).optional(),
    end_time: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough());
export type ClaudeTaskEvent = z.infer<typeof ClaudeTaskEventSchema>;

export const ClaudeTodoWriteTodoSchema = lazySchema(() => z
  .object({
    content: z.string().trim().min(1),
    status: z.string().min(1),
    activeForm: z.string().trim().min(1).optional(),
  })
  .passthrough());
export type ClaudeTodoWriteTodo = z.infer<typeof ClaudeTodoWriteTodoSchema>;

export const ClaudeTaskToolInputSchema = lazySchema(() => z
  .object({
    taskId: z.union([z.string(), z.number()]).optional(),
    subject: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    content: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    activeForm: z.string().trim().min(1).optional(),
    status: z.string().trim().min(1).optional(),
  })
  .passthrough());
export type ClaudeTaskToolInput = z.infer<typeof ClaudeTaskToolInputSchema>;

export const ClaudeTaskToolRecordSchema = lazySchema(() => ClaudeTaskToolInputSchema.extend({
  id: z.union([z.string(), z.number()]).optional(),
}));
export type ClaudeTaskToolRecord = z.infer<typeof ClaudeTaskToolRecordSchema>;

function normalizeTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Neutral 7-value Claude activity status. This is the canonical vocabulary every Claude-owned
 * surface (work-state task/todo rows AND workflow run/agent snapshots) projects from, so status
 * normalization can never drift across them. Mirrors `SessionWorkflowAgentStatusV1`.
 */
export type ClaudeActivityStatusSignal =
  | 'pending'
  | 'active'
  | 'complete'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'unknown';

/**
 * The single source of truth for Claude task/subagent/progress status normalization.
 *
 * Accepts the full Claude activity vocabulary across task lifecycle events, Task API tool status,
 * and Dynamic Workflow `workflow_agent.state` values (`done`/`running`/`progress`/...). Both the
 * work-state task mapper (`normalizeClaudeTaskStatus`, which projects `failed` -> `blocked` because
 * work-state has no `failed`) and the CWF2 workflow normalizer delegate here. Do NOT add a parallel
 * status table elsewhere.
 */
export function normalizeClaudeActivityStatusSignal(status: unknown, type?: string): ClaudeActivityStatusSignal {
  const normalizedStatus = typeof status === 'string' ? status.trim().toLowerCase() : status;
  if (
    normalizedStatus === 'completed'
    || normalizedStatus === 'complete'
    || normalizedStatus === 'done'
    || normalizedStatus === 'succeeded'
    || normalizedStatus === 'success'
  ) {
    return 'complete';
  }
  if (
    normalizedStatus === 'stopped'
    || normalizedStatus === 'killed'
    || normalizedStatus === 'aborted'
    || normalizedStatus === 'interrupted'
    || normalizedStatus === 'cancelled'
    || normalizedStatus === 'canceled'
  ) return 'cancelled';
  if (normalizedStatus === 'failed' || normalizedStatus === 'error' || normalizedStatus === 'errored') return 'failed';
  if (normalizedStatus === 'blocked') return 'blocked';
  if (normalizedStatus === 'pending') return 'pending';
  if (
    normalizedStatus === 'running'
    || normalizedStatus === 'active'
    || normalizedStatus === 'in_progress'
    || normalizedStatus === 'progress'
    // The state a Dynamic Workflow agent carries from launch until its first progress tick.
    || normalizedStatus === 'start'
    || normalizedStatus === 'started'
    || type === 'task_started'
    || type === 'task_progress'
  ) {
    return 'active';
  }
  return 'unknown';
}

export function normalizeClaudeAgentSdkProviderTaskId(taskId: unknown): string | null {
  if (typeof taskId !== 'string') return null;
  const normalized = taskId.trim();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeClaudeAgentSdkProviderTaskStatus(status: unknown): string | null {
  if (typeof status !== 'string') return null;
  const normalized = status.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function readClaudeAgentSdkProviderTaskStatus(message: unknown): string | null {
  const record = readClaudeToolResultRecord(message);
  if (!record) return null;
  const directStatus = normalizeClaudeAgentSdkProviderTaskStatus(record.status);
  if (directStatus) return directStatus;

  const patch = record.patch;
  const patchStatus = patch && typeof patch === 'object'
    ? normalizeClaudeAgentSdkProviderTaskStatus((patch as Record<string, unknown>).status) : null;
  return patchStatus ?? readClaudeAgentSdkProviderTaskStatus(record.tool_use_result)
    ?? readClaudeAgentSdkProviderTaskStatus(record.toolUseResult);
}

export function isTerminalClaudeAgentSdkProviderTaskStatus(status: unknown): boolean {
  const signal = normalizeClaudeActivityStatusSignal(status);
  return signal === 'complete' || signal === 'failed' || signal === 'cancelled';
}

/**
 * The statuses with which Claude acknowledges that a subagent was *launched*.
 *
 * These are not outcomes. Claude Code launches the generic subagent tool asynchronously: the tool
 * result returns within milliseconds carrying `{ isAsync: true, status: 'async_launched', agentId,
 * outputFile }`, the agent then runs for as long as its work takes, and the real outcome arrives
 * separately as a `<task-notification>` routed by the same tool-use id.
 */
const CLAUDE_AGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES = new Set(['async_launched', 'remote_launched']);

function readClaudeToolResultRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const first = trimmed[0];
    if (first !== '{' && first !== '[') return null;
    try {
      return readClaudeToolResultRecord(JSON.parse(trimmed) as unknown);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Native Agent replies retain their initial model in the tool result metadata. */
export function readClaudeAgentToolResultModelId(value: unknown): string | null {
  if (typeof value === 'string') return null;
  const record = readClaudeToolResultRecord(value);
  if (!record || record.is_error === true || record.isError === true || record.success === false) return null;
  const model = record.resolvedModel ?? record.model;
  if (typeof model === 'string' && model.trim() && !model.includes('<')) return model.trim();
  return readClaudeAgentToolResultModelId(record.tool_use_result ?? record.toolUseResult);
}

/**
 * Does this tool result merely acknowledge that a subagent was launched?
 *
 * The ONE reader for that question, because two packages must agree on it or the roster tells two
 * stories: the CLI's workflow correlation must not terminalize an agent at launch, and the UI's
 * transcript derivation must not draw a live agent as finished. Both see the same provider fact
 * through different envelopes, so the unwrapping lives here too — the transcript normalizer
 * JSON-encodes the raw `toolUseResult` into a string, while the SDK log converter nests the same
 * object under `tool_use_result`.
 *
 * Tolerant by construction: this shape is undocumented provider internals, so anything unrecognised
 * answers `false` (the pre-existing reading) rather than throwing or reclassifying a real result.
 */
export function isClaudeAsyncAgentLaunchToolResult(value: unknown): boolean {
  const record = readClaudeToolResultRecord(value);
  if (!record) return false;

  const status = normalizeClaudeAgentSdkProviderTaskStatus(record.status);
  if (status !== null && CLAUDE_AGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES.has(status)) return true;

  return isClaudeAsyncAgentLaunchToolResult(record.tool_use_result)
    || isClaudeAsyncAgentLaunchToolResult(record.toolUseResult);
}

function projectClaudeActivitySignalToWorkState(signal: ClaudeActivityStatusSignal): SessionWorkStateStatusV1 {
  // Work-state has no `failed` status; provider failures surface as `blocked`.
  return signal === 'failed' ? 'blocked' : signal;
}

function normalizeClaudeTaskStatus(status: unknown, type: string): SessionWorkStateStatusV1 {
  return projectClaudeActivitySignalToWorkState(normalizeClaudeActivityStatusSignal(status, type));
}

function normalizeClaudeTodoStatus(status: string): SessionWorkStateStatusV1 {
  return projectClaudeActivitySignalToWorkState(normalizeClaudeActivityStatusSignal(status));
}

function normalizeClaudeTaskToolStatus(status: unknown, fallback: SessionWorkStateStatusV1): SessionWorkStateStatusV1 {
  const signal = normalizeClaudeActivityStatusSignal(status);
  return signal === 'unknown' ? fallback : projectClaudeActivitySignalToWorkState(signal);
}

function readTaskToolTitle(record: ClaudeTaskToolInput): string | null {
  return record.subject ?? record.title ?? record.content ?? record.description ?? record.activeForm ?? null;
}

function readTaskToolSummary(record: ClaudeTaskToolInput, title: string): string | null {
  const summary = record.activeForm ?? record.description ?? null;
  return summary && summary !== title ? summary : null;
}

function readTaskToolId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
}

function buildClaudeTaskToolWorkStateItemId(vendorRef: string): string {
  return buildDeterministicSessionWorkStateItemId({
    kind: 'task',
    sourceFamily: CLAUDE_TASK_TOOL_WORK_STATE_SOURCE_FAMILY,
    stableParts: [vendorRef],
  });
}

export function normalizeClaudeTaskEventToWorkStateItem(params: Readonly<{
  backendId: string;
  agentId?: string;
  updatedAt: number;
  event: unknown;
}>): SessionWorkStateItemV1 | null {
  const parsed = ClaudeTaskEventSchema.safeParse(params.event);
  if (!parsed.success) return null;
  const completedAt = normalizeTimestampMs(parsed.data.end_time);
  const startedAt = normalizeTimestampMs(parsed.data.start_time);
  return {
    id: buildVendorSessionWorkStateItemId('task', parsed.data.task_id),
    kind: 'task',
    origin: 'vendor',
    status: normalizeClaudeTaskStatus(parsed.data.status, parsed.data.type),
    title: parsed.data.description ?? parsed.data.summary ?? parsed.data.task_id,
    ...(parsed.data.summary ? { summary: parsed.data.summary } : {}),
    backendId: params.backendId,
    ...(params.agentId ? { agentId: params.agentId } : {}),
    vendorRef: parsed.data.task_id,
    ...(startedAt !== null ? { startedAt } : {}),
    ...(completedAt !== null ? { completedAt } : {}),
    updatedAt: params.updatedAt,
  };
}

export function normalizeClaudeTaskToolUseToWorkStateItem(params: Readonly<{
  backendId: string;
  agentId?: string;
  updatedAt: number;
  toolName: unknown;
  toolUseId?: unknown;
  input: unknown;
}>): SessionWorkStateItemV1 | null {
  if (params.toolName !== 'TaskCreate' && params.toolName !== 'TaskUpdate') return null;
  const parsed = ClaudeTaskToolInputSchema.safeParse(params.input);
  if (!parsed.success) return null;
  if (parsed.data.status === 'deleted') return null;

  const vendorRef = params.toolName === 'TaskCreate'
    ? readTaskToolId(params.toolUseId)
    : readTaskToolId(parsed.data.taskId);
  if (!vendorRef) return null;

  const normalizedVendorRef = params.toolName === 'TaskCreate' ? `tool_use:${vendorRef}` : vendorRef;
  const title = readTaskToolTitle(parsed.data) ?? normalizedVendorRef;
  const summary = readTaskToolSummary(parsed.data, title);

  return {
    id: buildClaudeTaskToolWorkStateItemId(normalizedVendorRef),
    kind: 'task',
    origin: 'vendor',
    status: normalizeClaudeTaskToolStatus(parsed.data.status, params.toolName === 'TaskCreate' ? 'pending' : 'unknown'),
    title,
    ...(summary ? { summary } : {}),
    backendId: params.backendId,
    ...(params.agentId ? { agentId: params.agentId } : {}),
    vendorRef: normalizedVendorRef,
    updatedAt: params.updatedAt,
  };
}

export function normalizeClaudeTaskToolRecordsToWorkStateItems(params: Readonly<{
  backendId: string;
  agentId?: string;
  updatedAt: number;
  tasks: unknown;
}>): SessionWorkStateItemV1[] {
  const tasks = Array.isArray(params.tasks) ? params.tasks : [];
  return tasks.flatMap((task, index): SessionWorkStateItemV1[] => {
    const parsed = ClaudeTaskToolRecordSchema.safeParse(task);
    if (!parsed.success || parsed.data.status === 'deleted') return [];
    const vendorRef = readTaskToolId(parsed.data.id) ?? readTaskToolId(parsed.data.taskId);
    if (!vendorRef) return [];
    const title = readTaskToolTitle(parsed.data) ?? vendorRef;
    const summary = readTaskToolSummary(parsed.data, title);
    return [{
      id: buildClaudeTaskToolWorkStateItemId(vendorRef),
      kind: 'task',
      origin: 'vendor',
      status: normalizeClaudeTaskToolStatus(parsed.data.status, 'unknown'),
      title,
      ...(summary ? { summary } : {}),
      backendId: params.backendId,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      vendorRef,
      order: index,
      updatedAt: params.updatedAt,
    }];
  });
}

export function normalizeClaudeTodoWriteTodosToWorkStateItems(params: Readonly<{
  backendId: string;
  agentId?: string;
  updatedAt: number;
  todos: unknown;
}>): SessionWorkStateItemV1[] {
  const todos = Array.isArray(params.todos) ? params.todos : [];
  return todos.flatMap((todo, index): SessionWorkStateItemV1[] => {
    const parsed = ClaudeTodoWriteTodoSchema.safeParse(todo);
    if (!parsed.success) return [];
    return [{
      id: buildDeterministicSessionWorkStateItemId({
        kind: 'todo',
        sourceFamily: 'claude.todo',
        stableParts: [parsed.data.content, index],
      }),
      kind: 'todo',
      origin: 'vendor',
      status: normalizeClaudeTodoStatus(parsed.data.status),
      title: parsed.data.content,
      ...(parsed.data.activeForm ? { summary: parsed.data.activeForm } : {}),
      backendId: params.backendId,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      order: index,
      updatedAt: params.updatedAt,
    }];
  });
}
