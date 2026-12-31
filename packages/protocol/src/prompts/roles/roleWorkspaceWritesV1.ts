import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** The one persisted and runtime ceiling for workspace writes. */
export const RoleWorkspaceWritesV1Schema = lazyZodSchema(() => z.enum(['allow', 'ask', 'deny']));
export type RoleWorkspaceWritesV1 = z.infer<typeof RoleWorkspaceWritesV1Schema>;

/** The stricter workspace-write ceiling wins. */
export function resolveWorkspaceWritesV1(...values: readonly (RoleWorkspaceWritesV1 | null | undefined)[]): RoleWorkspaceWritesV1 | undefined {
  let result: RoleWorkspaceWritesV1 | undefined;
  for (const value of values) {
    if (value === 'deny') return 'deny';
    if (value === 'ask') result = 'ask';
    else if (value === 'allow' && result === undefined) result = 'allow';
  }
  return result;
}

export function readWorkspaceWritesTighteningV1(
  next: RoleWorkspaceWritesV1 | undefined,
  previous: RoleWorkspaceWritesV1 | undefined,
): RoleWorkspaceWritesV1 | undefined {
  const prior = previous ?? 'allow';
  return next !== prior && resolveWorkspaceWritesV1(next, prior) === next ? next : undefined;
}
