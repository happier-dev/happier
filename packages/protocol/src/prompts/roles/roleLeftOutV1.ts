import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { RoleSourceInventoryV1 } from './accountRoleActions.js';

/** A Role that doesn't go along to another person's computer, so a start that names it can say which one and why. */
export const RoleLeftOutV1Schema = lazyZodSchema(() => z.strictObject({
  roleId: z.string().check(z.minLength(1)), name: z.string(), reason: z.enum(['library_document', 'plugin', 'provider_connection', 'unreadable']),
}));
export type RoleLeftOutV1 = Readonly<z.infer<typeof RoleLeftOutV1Schema>>;

// An unreadable Role has no name to show: it couldn't be read either.
const UNREADABLE_COPY = "The Role you chose can't be read from your Account. Choose another Role, or create this one again.";
const REASON_COPY = {
  library_document: "uses a document from your library, which that Machine can't read. Write its instructions as text, then start a new Session or Workflow.",
  plugin: "comes from one of your plugins, which that Machine can't use. Choose another Role.",
  provider_connection: "uses one of your own Provider connections, which that Machine can't use. Give it another model, then start a new Session or Workflow.",
} as const satisfies Record<Exclude<RoleLeftOutV1['reason'], 'unreadable'>, string>;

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

export function describeRoleLeftOutV1(details: Pick<RoleLeftOutV1, 'name' | 'reason'>): string {
  if (details.reason === 'unreadable') return UNREADABLE_COPY;
  return `The Role “${details.name}” ${REASON_COPY[details.reason]}`;
}

export function createRoleLeftOutFailureV1(roleLeftOut: RoleLeftOutV1): ActionExecuteFailure {
  return { ok: false, errorCode: 'role_target_unavailable', error: describeRoleLeftOutV1(roleLeftOut), details: { roleLeftOut }, effectAttempted: false };
}

/** The Role a refusal names, whichever start refused it. */
export function readRoleLeftOutV1(details: unknown): RoleLeftOutV1 | undefined {
  return RoleLeftOutV1Schema.safeParse(details && typeof details === 'object' && 'roleLeftOut' in details ? details.roleLeftOut : undefined).data;
}
