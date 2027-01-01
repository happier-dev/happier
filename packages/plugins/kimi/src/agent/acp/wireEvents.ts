import { z } from 'zod';

import type { AgentAcpCompletionEvidenceOutcome } from '@happier-dev/plugin-sdk/agents/runtime';

import { projectKimiProviderFailure } from './failures.js';
type AcpTurnOutcome = AgentAcpCompletionEvidenceOutcome;
type SessionUpdate = Record<string, unknown>;
type ToolCallContent = Record<string, unknown>;

export type KimiWireEvent =
  | Readonly<{ kind: 'metadata'; version: string }>
  | Readonly<{ kind: 'turn-start'; turnId: string; originKind: string; taskId?: string }>
  | Readonly<{ kind: 'task'; taskId: string; parentToolCallId: string; child?: true }>
  | Readonly<{ kind: 'child-ended'; taskId: string; parentToolCallId: string; status: 'completed' | 'failed' | 'cancelled' }>
  | Readonly<{ kind: 'manual-compaction-start' | 'compaction-end' }>
  | Readonly<{ kind: 'child-spawned'; childId: string; parentToolCallId: string }>
  | Readonly<{
    kind: 'update'; turnId?: string; updates: SessionUpdate[];
    toolCallId?: string; toolCallUuid?: string; parentToolCallUuid?: string;
  }>
  | Readonly<{ kind: 'turn-end'; turnId: string; outcome: AcpTurnOutcome }>;

const identifier = z.string().refine(value => value.trim().length > 0);
const turnIdSchema = z.union([z.number().int().nonnegative(), z.string().regex(/^(0|[1-9]\d*)$/)]).transform(String);
const turnStartSchema = z.object({ turnId: turnIdSchema, origin: z.object({ kind: identifier, taskId: identifier.optional() }) });
const taskSchema = z.object({ info: z.object({
  taskId: identifier, parentToolCallId: identifier, detached: z.literal(true), kind: z.string().optional(), status: z.string().optional(),
}) });
const endedChildSchema = z.object({ info: z.object({
  taskId: identifier, parentToolCallId: identifier, kind: z.literal('agent'), detached: z.literal(true),
  status: z.enum(['completed', 'failed', 'timed_out', 'killed', 'lost']),
}) });
const foregroundChildSchema = z.object({
  parentAgentId: z.literal('main'), runInBackground: z.literal(false), parentToolCallId: identifier,
  subagentId: identifier.refine(id => id !== '.' && id !== '..' && !/[\\/:]/u.test(id)),
});
const turnEndSchema = z.object({
  turnId: turnIdSchema, reason: z.enum(['completed', 'cancelled', 'blocked', 'failed']),
  error: z.object({ code: z.string().optional(), message: z.string().optional() }).optional(),
});
const contentSchema = z.object({
  turnId: turnIdSchema,
  part: z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({ type: z.literal('think'), think: z.string(), hidden: z.boolean().optional() }),
  ]),
});
const tokenCountSchema = z.number().finite().nonnegative();
const stepUsageSchema = z.object({ uuid: identifier, turnId: turnIdSchema, usage: z.object({
  inputOther: tokenCountSchema, output: tokenCountSchema,
  inputCacheRead: tokenCountSchema.optional(), inputCacheCreation: tokenCountSchema,
}) });
const toolCallSchema = z.object({ turnId: turnIdSchema, uuid: identifier, toolCallId: identifier, name: identifier, args: z.unknown(), display: z.unknown().optional() });
const toolResultSchema = z.object({
  parentUuid: identifier, toolCallId: identifier,
  result: z.object({ output: z.unknown(), isError: z.boolean().optional() }),
});
const diffSchema = z.object({ kind: z.enum(['diff', 'file_io']), path: identifier, before: z.string(), after: z.string() });
const planSchema = z.object({ kind: z.literal('todo_list'), items: z.array(z.object({
  title: identifier, status: z.enum(['pending', 'in_progress', 'done', 'completed']),
})).min(1) });
const planReviewSchema = z.object({ kind: z.literal('plan_review'), plan: identifier, path: identifier.optional() });

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Omit native hidden-output markers before projecting tool content into the shared transcript representation. */
function textContent(value: unknown): ToolCallContent[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value) && value.some(part => asRecord(part)?.__kind === 'acp-hide-output')) return [];
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text ? [{ type: 'content', content: { type: 'text', text } }] : [];
}

/** Translate native records without admitting turns; stable step identity prevents replayed usage being counted twice. */
function decodeLoopEvent(event: Record<string, unknown>): KimiWireEvent | null {
  if (event.type === 'content.part') {
    const parsed = contentSchema.safeParse(event);
    if (!parsed.success) return null;
    const { part, turnId } = parsed.data;
    if (part.type === 'think' && part.hidden === true) return null;
    const text = part.type === 'text' ? part.text : part.think;
    return text ? { kind: 'update', turnId, updates: [{
      sessionUpdate: part.type === 'text' ? 'agent_message_chunk' : 'agent_thought_chunk',
      content: { type: 'text', text },
    }] } : null;
  }
  if (event.type === 'step.end') {
    const parsed = stepUsageSchema.safeParse(event);
    if (!parsed.success) return null;
    const { uuid, turnId, usage } = parsed.data;
    // Kimi omits unreported cache reads. Inclusive input and total then remain unknown.
    const inputTokens = usage.inputCacheRead === undefined ? undefined : usage.inputOther + usage.inputCacheRead + usage.inputCacheCreation;
    return { kind: 'update', turnId, updates: [{ sessionUpdate: 'usage_update', key: `kimi-step:${uuid}`, scope: 'turn_delta',
      ...(inputTokens === undefined ? {} : { inputTokens, totalTokens: inputTokens + usage.output }),
      outputTokens: usage.output,
      ...(usage.inputCacheRead === undefined ? {} : { cacheReadTokens: usage.inputCacheRead }),
      cacheWriteTokens: usage.inputCacheCreation,
      accounting: { inputIncludesCache: true },
    }] };
  }
  if (event.type === 'tool.call') {
    const parsed = toolCallSchema.safeParse(event);
    if (!parsed.success) return null;
    const { turnId, uuid, toolCallId, name, args, display } = parsed.data;
    const content = textContent(args);
    const diff = diffSchema.safeParse(display);
    if (diff.success) content.unshift({ type: 'diff', path: diff.data.path, oldText: diff.data.before, newText: diff.data.after });
    const review = planReviewSchema.safeParse(display);
    if (review.success) content.unshift(...textContent(review.data.path ? `Plan saved to: ${review.data.path}\n\n${review.data.plan}` : review.data.plan));
    const updates: SessionUpdate[] = [{ sessionUpdate: 'tool_call', toolCallId, title: name, status: 'in_progress', rawInput: args, content }];
    const plan = planSchema.safeParse(display);
    if (plan.success) updates.push({ sessionUpdate: 'plan', entries: plan.data.items.map(item => ({
      content: item.title, priority: 'medium', status: item.status === 'done' ? 'completed' : item.status,
    })) });
    return { kind: 'update', turnId, toolCallId, toolCallUuid: uuid, updates };
  }
  if (event.type === 'tool.result') {
    const parsed = toolResultSchema.safeParse(event);
    if (!parsed.success) return null;
    const { parentUuid, toolCallId, result } = parsed.data;
    return { kind: 'update', toolCallId, parentToolCallUuid: parentUuid, updates: [{
      sessionUpdate: 'tool_call_update', toolCallId, status: result.isError === true ? 'failed' : 'completed',
      rawOutput: result.output, content: textContent(result.output),
    }] };
  }
  return null;
}

/** Decode one agent's committed records; the reader owns admission and turn correlation. */
export function decodeKimiWireRecord(value: unknown, agentId = 'main'): KimiWireEvent | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.type === 'metadata') {
    const version = identifier.safeParse(record.protocol_version);
    return version.success ? { kind: 'metadata', version: version.data } : null;
  }
  if (record.type === 'subagent.spawned' && agentId === 'main') {
    const parsed = foregroundChildSchema.safeParse(record);
    return parsed.success
      ? { kind: 'child-spawned', childId: parsed.data.subagentId, parentToolCallId: parsed.data.parentToolCallId }
      : null;
  }
  if (record.agentId !== agentId) return null;
  if (agentId === 'main') {
    if (record.type === 'full_compaction.begin' && record.source === 'manual') {
      return { kind: 'manual-compaction-start' };
    }
    if (record.type === 'full_compaction.complete' || record.type === 'full_compaction.cancel') {
      return { kind: 'compaction-end' };
    }
  }
  if (record.type === 'turn.prompt') {
    const parsed = turnStartSchema.safeParse(record);
    if (!parsed.success) return null;
    const { turnId, origin } = parsed.data;
    if (origin.kind === 'task') return origin.taskId ? { kind: 'turn-start', turnId, originKind: origin.kind, taskId: origin.taskId } : null;
    return { kind: 'turn-start', turnId, originKind: origin.kind };
  }
  if (record.type === 'task.started') {
    const parsed = taskSchema.safeParse(record);
    if (!parsed.success) return null;
    const { taskId, parentToolCallId, kind, status } = parsed.data.info;
    return { kind: 'task', taskId, parentToolCallId, ...(kind === 'agent' && status === 'running' ? { child: true as const } : {}) };
  }
  if (record.type === 'task.terminated') {
    const parsed = endedChildSchema.safeParse(record);
    if (!parsed.success) return null;
    const { taskId, parentToolCallId, status } = parsed.data.info;
    return { kind: 'child-ended', taskId, parentToolCallId,
      status: status === 'completed' ? status : status === 'killed' ? 'cancelled' : 'failed' };
  }
  if (record.type === 'turn.ended') {
    const parsed = turnEndSchema.safeParse(record);
    if (!parsed.success) return null;
    const { turnId, reason, error } = parsed.data;
    let outcome: AcpTurnOutcome;
    if (reason === 'completed') outcome = { kind: 'completed' };
    else if (reason === 'cancelled') outcome = { kind: 'cancelled' };
    else if (reason === 'blocked' || error?.code === 'provider.filtered') {
      const message = 'Kimi background turn refused';
      outcome = { kind: 'failed', message, ...(error?.code === 'provider.filtered'
        ? { diagnostic: { code: error.code, severity: 'error' as const, message } } : {}) };
    }
    else {
      const diagnostic = error?.message ? projectKimiProviderFailure(error.message) : null;
      outcome = { kind: 'failed', message: error?.message ?? 'Kimi background turn failed', ...(diagnostic ? { diagnostic } : {}) };
    }
    return { kind: 'turn-end', turnId, outcome };
  }
  if (record.type === 'context.append_loop_event') {
    const event = asRecord(record.event);
    if (!event) return null;
    try {
      return decodeLoopEvent(event);
    } catch {
      // Non-JSON caller input cannot be a persisted wire record.
      return null;
    }
  }
  return null;
}
