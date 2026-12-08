import type { CapabilitiesInvokeResponse } from '../../capabilities/index.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { defineProtocolJsonValue } from '../../plugins/actions/protocolComposableSchema.js';

/**
 * Wire-level `systemTasks` contract shared between protocol consumers.
 *
 * Ownership boundary:
 * - This module only defines stable schemas, types, and protocol invariants.
 * - It does not own task catalogs, orchestration, execution policy, installers,
 *   CLI invocation details, or any workflow-specific behavior.
 */

export const SYSTEM_TASK_PROTOCOL_VERSION = 1 as const;

type SystemTaskJsonPrimitive = null | string | number | boolean;
export interface SystemTaskJsonObject {
  readonly [key: string]: SystemTaskJsonValue;
}
export type SystemTaskJsonArray = ReadonlyArray<SystemTaskJsonValue>;
export type SystemTaskJsonValue =
  | SystemTaskJsonPrimitive
  | SystemTaskJsonArray
  | SystemTaskJsonObject;

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSystemTaskJsonValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): value is SystemTaskJsonValue {
  if (value === null) {
    return true;
  }

  switch (typeof value) {
    case 'string':
    case 'boolean':
      return true;
    case 'number':
      return Number.isFinite(value);
    case 'object':
      if (seen.has(value)) {
        return false;
      }

      seen.add(value);
      try {
        if (Array.isArray(value)) {
          return value.every((entry) => isSystemTaskJsonValue(entry, seen));
        }

        if (!isPlainJsonObject(value)) {
          return false;
        }

        return Object.values(value).every((entry) => isSystemTaskJsonValue(entry, seen));
      } finally {
        seen.delete(value);
      }
    default:
      return false;
  }
}

export const SystemTaskJsonValueSchema = lazyZodSchema(() => {
  const schema = z.custom<SystemTaskJsonValue>(
    (value): value is SystemTaskJsonValue => isSystemTaskJsonValue(value),
    'Expected a JSON-safe value',
  );
  // Preserve native SystemTask admission while projecting its JSON wire position
  // through the canonical JSON definition, as other Protocol boundary adapters do.
  const jsonSchema = defineProtocolJsonValue().jsonSchema;
  schema._zod.processJSONSchema = (_context, projection) => {
    Object.assign(projection, jsonSchema);
  };
  return schema;
});

export const SystemTaskSpecSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(SYSTEM_TASK_PROTOCOL_VERSION),
  kind: z.string().check(z.minLength(1)),
  params: SystemTaskJsonValueSchema,
}));
export type SystemTaskSpec = z.infer<typeof SystemTaskSpecSchema>;

export const SystemTaskEventSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(SYSTEM_TASK_PROTOCOL_VERSION),
  taskId: z.string().check(z.minLength(1)),
  tsMs: z.number().check(z.int(), z.nonnegative()),
  type: z.string().check(z.minLength(1)),
  stepId: z.optional(z.string().check(z.minLength(1))),
  message: z.optional(z.string().check(z.minLength(1))),
  data: z.optional(SystemTaskJsonValueSchema),
}));
export type SystemTaskEvent = z.infer<typeof SystemTaskEventSchema>;

export const SystemTaskResultErrorSchema = lazyZodSchema(() => z.strictObject({
  code: z.string().check(z.minLength(1)),
  message: z.string().check(z.minLength(1)),
}));
export type SystemTaskResultError = z.infer<typeof SystemTaskResultErrorSchema>;

const SystemTaskSuccessResultSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(SYSTEM_TASK_PROTOCOL_VERSION),
  taskId: z.string().check(z.minLength(1)),
  ok: z.literal(true),
  data: z.optional(SystemTaskJsonValueSchema),
}));

const SystemTaskFailureResultSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(SYSTEM_TASK_PROTOCOL_VERSION),
  taskId: z.string().check(z.minLength(1)),
  ok: z.literal(false),
  error: SystemTaskResultErrorSchema,
}));

export const SystemTaskResultSchema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  SystemTaskSuccessResultSchema,
  SystemTaskFailureResultSchema,
]));
export type SystemTaskResult = z.infer<typeof SystemTaskResultSchema>;

export const REMOTE_CLI_UPDATE_SYSTEM_TASK_KIND_V1 = 'cli.update.v1';

type RemoteCliUpdateCapabilityReply = Readonly<
  { supported: true; response: CapabilitiesInvokeResponse } | { supported: false; reason: 'not-supported' | 'error' }
>;

/** Wait for the updater's own admission. The Machine publishes activation or rollback separately. */
export async function runRemoteCliUpdateTask(
  invoke: (request: { id: 'tool.systemTasks'; method: 'start' | 'wait'; params: Record<string, unknown> }) => Promise<RemoteCliUpdateCapabilityReply>,
): Promise<
  | Readonly<{ kind: 'started' }>
  | Readonly<{ kind: 'failed'; code?: string; message: string }>
  | Readonly<{ kind: 'unknown' }>
> {
  const started = await invoke({ id: 'tool.systemTasks', method: 'start',
    params: { spec: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, kind: REMOTE_CLI_UPDATE_SYSTEM_TASK_KIND_V1, params: {} } } });
  if (!started.supported) return started.reason === 'error'
    ? { kind: 'unknown' } : { kind: 'failed', message: 'Remote CLI update is unavailable' };
  if (!started.response.ok) return { kind: 'failed', code: started.response.error.code, message: started.response.error.message };
  const taskId = (started.response.result as { taskId?: unknown } | null)?.taskId;
  if (typeof taskId !== 'string' || !taskId) return { kind: 'unknown' };

  const waited = await invoke({ id: 'tool.systemTasks', method: 'wait', params: { taskId } });
  if (!waited.supported) return { kind: 'unknown' };
  if (!waited.response.ok) return waited.response.error.code === 'unsupported-method'
    ? { kind: 'unknown' } : { kind: 'failed', code: waited.response.error.code, message: waited.response.error.message };
  const result = SystemTaskResultSchema.safeParse(waited.response.result);
  if (!result.success || result.data.taskId !== taskId) return { kind: 'unknown' };
  return result.data.ok ? { kind: 'started' } : { kind: 'failed', code: result.data.error.code, message: result.data.error.message };
}
