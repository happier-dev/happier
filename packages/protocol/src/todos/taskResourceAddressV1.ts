import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';

/** Closed V1 addresses locate one owner's incumbent todo.<id> row. Home routing is external. */
export const TaskResourceAddressV1Schema = lazyZodSchema(() => z.strictObject({
  ownerAccountId: z.string().check(z.minLength(1)),
  taskId: z.string().check(z.minLength(1), z.refine(id => id !== 'index')),
}));
export type TaskResourceAddressV1 = z.infer<typeof TaskResourceAddressV1Schema>;

/** One string per Task, whoever owns it: two owners can have Tasks with the same id. The owner's share record stores it. */
export const buildTaskAddressKeyV1 = ({ ownerAccountId, taskId }: TaskResourceAddressV1): string => JSON.stringify([ownerAccountId, taskId]);

/** Bare and personal blocker references are relative to the Task owner. */
export function readTaskBlockerAddressV1(blocker: string | TriageEntryRefV1, ownerAccountId: string): TaskResourceAddressV1 | null {
  if (typeof blocker === 'string') return blocker === 'index' ? null : { ownerAccountId, taskId: blocker };
  return isInternalTaskReferenceV1(blocker) && blocker.entryId !== 'index'
    ? { ownerAccountId: internalTaskOwnerAccountIdV1(blocker, ownerAccountId)!, taskId: blocker.entryId } : null;
}

/** Content-free AccountChange identity; the kv change owner retains delivery/cursor semantics. */
export function buildTaskResourceChangeEntityIdV1(address: TaskResourceAddressV1): string {
  return `task:${encodeURIComponent(address.ownerAccountId)}:${encodeURIComponent(address.taskId)}`;
}
export function readTaskResourceChangeEntityIdV1(entityId: string): TaskResourceAddressV1 | null {
  const parts = entityId.split(':');
  if (parts.length !== 3 || parts[0] !== 'task') return null;
  try {
    const parsed = TaskResourceAddressV1Schema.safeParse({ ownerAccountId: decodeURIComponent(parts[1]!), taskId: decodeURIComponent(parts[2]!) });
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
