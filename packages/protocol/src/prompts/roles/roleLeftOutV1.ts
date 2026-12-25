import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';

/** A Role that can't work on another person's computer, so a start that names it can say which one and why. */
export const RoleLeftOutV1Schema = lazyZodSchema(() => z.strictObject({
  roleId: z.string().check(z.minLength(1)), name: z.string(), reason: z.enum(['library_document', 'plugin', 'provider_connection']),
}));
export type RoleLeftOutV1 = Readonly<z.infer<typeof RoleLeftOutV1Schema>>;

const REASON_COPY = {
  library_document: "uses a document from your library, which another person's Machine can't read. Write its instructions as text, then start a new Session or Workflow.",
  plugin: "comes from one of your plugins, which another person's Machine can't use. Choose another Role.",
  provider_connection: "uses one of your own Provider connections, which another person's Machine can't use. Give it another model, then start a new Session or Workflow.",
} as const satisfies Record<RoleLeftOutV1['reason'], string>;

export function describeRoleLeftOutV1(details: Pick<RoleLeftOutV1, 'name' | 'reason'>): string {
  return `The Role “${details.name}” ${REASON_COPY[details.reason]}`;
}

export function createRoleLeftOutFailureV1(roleLeftOut: RoleLeftOutV1): ActionExecuteFailure {
  return { ok: false, errorCode: 'role_target_unavailable', error: describeRoleLeftOutV1(roleLeftOut), details: { roleLeftOut }, effectAttempted: false };
}

/** The Role a refusal names, whichever start refused it. */
export function readRoleLeftOutV1(details: unknown): RoleLeftOutV1 | undefined {
  return RoleLeftOutV1Schema.safeParse(details && typeof details === 'object' && 'roleLeftOut' in details ? details.roleLeftOut : undefined).data;
}
