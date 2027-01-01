import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { RoleSourceInventoryV1 } from './accountRoleActions.js';

/** A Role that doesn't go along to another person's computer, so a start that names it can say which one and why. */
export const RoleLeftOutV1Schema = lazyZodSchema(() => z.strictObject({
  roleId: z.string().check(z.minLength(1)), name: z.string(), reason: z.enum(['library_document', 'plugin', 'provider_connection', 'unreadable']),
}));
export type RoleLeftOutV1 = Readonly<z.infer<typeof RoleLeftOutV1Schema>>;

import { describeRoleLeftOutV1 } from './roleCopyV1.js';
export { describeRoleLeftOutV1 } from './roleCopyV1.js';

/** The Roles a start can't use, each with its reason: they stayed behind, or their stored content can't be read. */
export function listRolesLeftOutV1(inventory: RoleSourceInventoryV1 | undefined): readonly RoleLeftOutV1[] {
  return [...inventory?.leftOut ?? [], ...(inventory?.diagnostics ?? []).flatMap(diagnostic => diagnostic.source === 'artifact'
    && !inventory?.entries.some(entry => entry.roleId === diagnostic.artifactId)
    ? [{ roleId: diagnostic.artifactId, name: diagnostic.artifactId, reason: 'unreadable' as const }] : [])];
}

/** Only a source that couldn't be asked holds back a start; trying again helps then. An unreadable Role holds back itself. */
export function roleSourcesUnavailableV1(inventory: RoleSourceInventoryV1 | undefined): boolean {
  return !inventory || inventory.diagnostics.some(diagnostic => diagnostic.reason === 'unavailable');
}

export function createRoleLeftOutFailureV1(roleLeftOut: RoleLeftOutV1): ActionExecuteFailure {
  return { ok: false, errorCode: 'role_target_unavailable', error: describeRoleLeftOutV1(roleLeftOut), details: { roleLeftOut }, effectAttempted: false };
}

/** The Role a refusal names, whichever start refused it. */
export function readRoleLeftOutV1(details: unknown): RoleLeftOutV1 | undefined {
  return RoleLeftOutV1Schema.safeParse(details && typeof details === 'object' && 'roleLeftOut' in details ? details.roleLeftOut : undefined).data;
}
