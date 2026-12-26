import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { createRoleLeftOutFailureV1, type RoleLeftOutV1 } from '../../prompts/roles/roleLeftOutV1.js';
import type { ResolvedRoleV1, ResolvedRolesSnapshotV1 } from '../../prompts/roles/rolesV1.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { CrewRowPresetUnavailableV1Schema, CrewRowV1 } from './crewArtifactV1.js';

export function refuseCrewStartV1(errorCode: string, details?: unknown): ActionExecuteFailure {
  return { ok: false, errorCode, error: errorCode, effectAttempted: false, ...(details === undefined ? {} : { details }) };
}

export function refuseCrewRowPresetV1({ presetId, presetName }: Extract<NonNullable<CrewRowV1['setup']>, { kind: 'preset' }>) {
  return refuseCrewStartV1('target_unavailable', {
    code: 'target_unavailable', reason: 'profile_unavailable', presetId, presetName,
  } satisfies z.infer<typeof CrewRowPresetUnavailableV1Schema>);
}

export function acceptCrewStartRoleV1(roleId: string, role: ResolvedRoleV1 | undefined, rolesLeftOut?: readonly RoleLeftOutV1[]) {
  if (role?.enabled) return { ok: true as const, role };
  const leftOut = rolesLeftOut?.find(entry => entry.roleId === roleId);
  return leftOut ? createRoleLeftOutFailureV1(leftOut) : refuseCrewStartV1('role_target_unavailable', { roleId });
}

/** Decide whether a row can open using just the facts retained by the Session. */
export function readRetainedCrewRowStartV1(
  row: CrewRowV1,
  ports: Readonly<{ roles: ResolvedRolesSnapshotV1; rolesLeftOut?: readonly RoleLeftOutV1[] }>,
) {
  if (row.setup?.kind === 'preset') return refuseCrewRowPresetV1(row.setup);
  if (row.setup?.kind === 'crew') return refuseCrewStartV1('crew_content_unavailable', { crewId: row.setup.crewId });
  return row.roleId ? acceptCrewStartRoleV1(row.roleId, ports.roles[row.roleId], ports.rolesLeftOut)
    : { ok: true as const, role: undefined };
}
