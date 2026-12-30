import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { createRoleLeftOutFailureV1, type RoleLeftOutV1 } from '../../prompts/roles/roleLeftOutV1.js';
import { selectSessionCrewRowsV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import type { ResolvedRoleV1, ResolvedRolesSnapshotV1 } from '../../prompts/roles/rolesV1.js';
import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2,
  readBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import { getProfileDefaultBackendTarget } from '../../profiles/profileCompatibility.js';
import { readRequesterRoleOverridesV1, readRequesterRoleSourcesV1,
  type RequesterRolesV1 } from '../../prompts/roles/requesterRolesV1.js';
import { resolveRolesSnapshotV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { readSessionStartTargetChoiceV1 } from '../creation/resolveSessionStartV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { prepareRunOwnAgentsV1, RestrictedStartLaunchProfileV1Schema, RestrictedRunStartContentV1Schema } from '../creation/restrictedSessionStartValuesV1.js';
import type { RunOwnAgentV1 } from '../creation/restrictedStartAgentV1.js';
import { RunStartContentOmissionsV1Schema } from '../messages/sessionCapabilityNoticeV1.js';
import { RunStartEnvironmentSelectorV1Schema } from '../../workflows/workflowRunSignInsV1.js';
import type { CrewRowPresetUnavailableV1Schema, CrewRowV1 } from './crewArtifactV1.js';

export const RetainedCrewRunSetupV1Schema = lazyZodSchema(() => z.strictObject({
  agentTargetKey: BackendTargetKeyV2Schema,
  environment: z.strictObject({
    selection: RunStartEnvironmentSelectorV1Schema,
    values: z.record(z.string(), z.string()),
    launchProfile: RestrictedStartLaunchProfileV1Schema,
  }),
  content: z.optional(RestrictedRunStartContentV1Schema),
  omissions: z.optional(RunStartContentOmissionsV1Schema),
}));
export type RetainedCrewRunSetupV1 = z.infer<typeof RetainedCrewRunSetupV1Schema>;

export const RetainedCrewRunStartsV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  rowId: z.string(),
  presetId: z.string(),
  start: z.union([RetainedCrewRunSetupV1Schema, ActionExecuteFailureSchema]),
})));
export type RetainedCrewRunStartsV1 = z.infer<typeof RetainedCrewRunStartsV1Schema>;

export function readRetainedCrewRunSetupV1(starts: RetainedCrewRunStartsV1 | undefined, rowId: string, presetId: string):
  RetainedCrewRunSetupV1 | ActionExecuteFailure | undefined {
  return starts?.find(entry => entry.rowId === rowId && entry.presetId === presetId)?.start;
}

export async function prepareRetainedCrewRunStartsV1(
  session: import('../../prompts/roles/sessionRolesSnapshot.js').SessionRolesV1 | undefined,
  requesterRoles: RequesterRolesV1 | undefined,
  parent: PersistedBackendTargetRefV2 | undefined,
  agentReads: Pick<Parameters<typeof prepareRunOwnAgentsV1>[1], 'readAgentDefinition' | 'readSavedSecretValues'>,
  prepare: (input: Readonly<{ presetId: string; roleId?: string;
    selectTarget: (profile: RetainedCrewRunSetupV1['environment']['launchProfile']) =>
      Readonly<{ agentTargetKey: RetainedCrewRunSetupV1['agentTargetKey']; backendTarget: PersistedBackendTargetRefV2 }> | undefined }>) =>
    Promise<RetainedCrewRunSetupV1 | ActionExecuteFailure | null | undefined>,
): Promise<Readonly<{ crewStarts?: RetainedCrewRunStartsV1; runOwnAgents?: RunOwnAgentV1[] }>> {
  const overrides = readRequesterRoleOverridesV1(requesterRoles);
  const roles = resolveRolesSnapshotV1({ roleSourceInventory: readRequesterRoleSourcesV1(requesterRoles),
    settingsOverrides: overrides.status === 'ready' ? overrides.overrides : undefined });
  const parentKey = parent ? buildBackendTargetKeyV2(parent) : undefined;
  const selectTarget = (setup: Parameters<typeof getProfileDefaultBackendTarget>[0] | undefined, roleId?: string) => {
    const rowTarget = setup && getProfileDefaultBackendTarget(setup);
    const choice = readSessionStartTargetChoiceV1<string>({
      row: rowTarget ? buildBackendTargetKeyV2(rowTarget) : undefined,
      role: roleId && Object.hasOwn(roles, roleId) ? roles[roleId].engine?.agentTargetKey : undefined,
      parent: parentKey,
    });
    const agentTargetKey = readBackendTargetKeyV2(choice?.value);
    return agentTargetKey ? { agentTargetKey, backendTarget: parseBackendTargetKeyV2(agentTargetKey) } : undefined;
  };
  const rows = selectSessionCrewRowsV1(session);
  const starts = await Promise.all(rows.flatMap(({ rowId, setup, roleId }) =>
    setup?.kind === 'preset' ? [(async () => ({
      rowId, presetId: setup.presetId,
      start: await prepare({ presetId: setup.presetId, roleId, selectTarget: profile => selectTarget(profile, roleId) })
        ?? refuseCrewRowPresetV1(setup),
    }))()] : []));
  const crewStarts = starts.length > 0 ? RetainedCrewRunStartsV1Schema.parse(starts) : undefined;

  const lead = parentKey ? parseBackendTargetKeyV2(parentKey) : undefined;
  const leadDefinitionId = lead?.kind === 'agent' ? lead.definitionId : undefined;
  const ownTargets = rows.flatMap(row => {
    const retained = readRetainedCrewRowStartV1(row, { roles, crewStarts });
    if (!retained.ok) return [];
    const target = retained.preset ? parseBackendTargetKeyV2(retained.preset.agentTargetKey)
      : selectTarget(row.setup?.kind === 'custom' ? row.setup.setup : undefined, row.roleId)?.backendTarget;
    return target?.kind === 'agent' && target.definitionId && target.definitionId !== leadDefinitionId ? [target] : [];
  });
  const own = await prepareRunOwnAgentsV1(ownTargets, { ...agentReads, required: false, skipUnavailableSecrets: true });
  return { ...(crewStarts ? { crewStarts } : {}),
    ...(own.ok && own.ownAgents.length ? { runOwnAgents: own.ownAgents } : {}) };
}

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
  ports: Readonly<{ roles: ResolvedRolesSnapshotV1; rolesLeftOut?: readonly RoleLeftOutV1[]; crewStarts?: RetainedCrewRunStartsV1 }>,
): ActionExecuteFailure | Readonly<{ ok: true; role: ResolvedRoleV1 | undefined; preset: RetainedCrewRunSetupV1 | undefined }> {
  const setup = row.setup;
  const preset = setup?.kind === 'preset' ? readRetainedCrewRunSetupV1(ports.crewStarts, row.rowId, setup.presetId) : undefined;
  if (setup?.kind === 'preset' && !preset) return refuseCrewRowPresetV1(setup);
  if (preset && 'ok' in preset) return preset;
  if (row.setup?.kind === 'crew') return refuseCrewStartV1('crew_content_unavailable', { crewId: row.setup.crewId });
  const role = row.roleId ? acceptCrewStartRoleV1(row.roleId, ports.roles[row.roleId], ports.rolesLeftOut)
    : { ok: true as const, role: undefined };
  return role.ok ? { ...role, preset } : role;
}
