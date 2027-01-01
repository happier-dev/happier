import { assertNonEscalatingPermissionMode } from '../../actions/permissionPrivilege.js';
import type { RoleArtifactV1, RoleEngineV1 } from './roleArtifactV1.js';
import type { RoleInstructionsV1 } from './roleInstructionsV1.js';
import type { PluginRoleContributionV1, RoleInstructionsOverrideV1, RoleOverrideV1, WorkflowRoleV1, ResolvedRoleV1, ResolvedRolesSnapshotV1 } from './rolesV1.js';
import { readSessionRolesV1, type SessionRolesV1 } from './sessionRolesSnapshot.js';
import { BUILT_IN_ROLES_V1 } from './builtInRolesV1.js';
import { ResolvedRoleV1Schema, type RoleResolutionLayerV1 } from './rolesV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { RoleSourceInventoryV1 } from './accountRoleActions.js';
import { listRolesLeftOutV1, type RoleLeftOutV1 } from './roleLeftOutV1.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import { RoleWorkspaceWritesV1Schema, resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from './roleWorkspaceWritesV1.js';

export type ResolveRoleSelectionV1Input = Readonly<{
  roleId: string;
  roleSourceInventory?: RoleSourceInventoryV1;
  settingsRoles?: Readonly<Record<string, RoleArtifactV1>>;
  settingsOverrides?: Readonly<Record<string, RoleInstructionsOverrideV1>>;
  pluginRoles?: readonly PluginRoleContributionV1[];
  sessionRoles?: SessionRolesV1;
  workflowRoles?: readonly WorkflowRoleV1[];
  runOverrides?: readonly RoleOverrideV1[];
  defaultEngine?: RoleEngineV1;
  availableAgentTargetKeys?: readonly string[];
  /** The available targets that can be kept from changing files, when the host knows it. */
  readOnlyAgentTargetKeys?: readonly string[];
}>;
export type RoleSelectionRefusalV1 = Readonly<{ code: 'role_target_unavailable' | 'role_source_incomplete' | 'target_unavailable';
  roleId: string; agentTargetKey?: string; reason?: 'engine_unavailable'; roleLeftOut?: RoleLeftOutV1 }
  & import('./rolesV1.js').RoleEngineUnavailableDisplayV1>;
export type ResolveRoleSelectionV1Result = Readonly<{ ok: true; selection: ResolvedRoleV1 }> | Readonly<{ ok: false; refusal: RoleSelectionRefusalV1 }>;

/** Complete spawn inventory, resolved by the same per-field owner as live roles. */
export function resolveRolesSnapshotV1(input: Pick<ResolveRoleSelectionV1Input,
  'roleSourceInventory' | 'settingsOverrides' | 'sessionRoles' | 'defaultEngine' | 'availableAgentTargetKeys'>): ResolvedRolesSnapshotV1 {
  const roleIds = new Set([...Object.keys(BUILT_IN_ROLES_V1),
    ...(input.roleSourceInventory?.entries.map(entry => entry.roleId) ?? []),
    ...Object.keys(input.sessionRoles?.sessionRoles ?? {}), ...Object.keys(input.settingsOverrides ?? {})]);
  return Object.fromEntries([...roleIds].flatMap(roleId => {
    const resolved = resolveRoleDefinitionV1({ ...input, roleId });
    return resolved.ok && resolved.selection.enabled ? [[roleId, resolved.selection]] : [];
  }));
}

/** A retained Role provides its write policy without consulting the Account Role source. */
export function readSessionWorkspaceWriteRoleSourceIdV1(metadata: unknown): string | undefined {
  const sessionRoles = readSessionRolesV1(metadata);
  if (!sessionRoles?.roleId || sessionRoles.sessionRoles[sessionRoles.roleId]) return undefined;
  return sessionRoles.roleId;
}

/** Roles may tighten the authored Session ceiling, never relax it or change permission intent. */
export function readSessionWorkspaceWritesV1(
  metadata: unknown,
  layers: Omit<ResolveRoleSelectionV1Input, 'roleId' | 'sessionRoles'> = {},
): RoleWorkspaceWritesV1 | undefined {
  const policy = readSessionWorkspaceWritesPolicyV1(metadata, layers);
  return policy === null ? 'deny' : policy;
}

/** An unselected Role contributes no policy. An unreadable selection returns null. */
export function readSessionWorkspaceWritesPolicyV1(
  metadata: unknown,
  layers: Omit<ResolveRoleSelectionV1Input, 'roleId' | 'sessionRoles'> = {},
): RoleWorkspaceWritesV1 | undefined | null {
  const authored = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'workspaceWrites') : undefined;
  const sessionRoles = readSessionRolesV1(metadata);
  if (!sessionRoles && metadata && typeof metadata === 'object' && 'work' in metadata
    && metadata.work && typeof metadata.work === 'object' && 'sessionRolesV1' in metadata.work) return null;
  let workspaceWrites: RoleWorkspaceWritesV1 | undefined;
  if (sessionRoles?.roleId) {
    const role = resolveRoleSelectionV1({ ...layers, roleId: sessionRoles.roleId, sessionRoles });
    if (!role.ok) return null;
    workspaceWrites = role.selection.workspaceWrites;
  }
  if (authored === undefined || authored === 'allow') return workspaceWrites;
  const parsed = RoleWorkspaceWritesV1Schema.safeParse(authored);
  return resolveWorkspaceWritesV1(parsed.success ? parsed.data : 'deny', workspaceWrites);
}

/** The owner's immediate mode choice can replace the Session limit, subject to the current Role. */
export function ownerPermissionModeReleasesWorkspaceAskV1(metadata: unknown, mode: string): boolean {
  if (!metadata || typeof metadata !== 'object' || Reflect.get(metadata, 'workspaceWrites') !== 'ask') return false;
  const decision = assertNonEscalatingPermissionMode({ callerMode: 'default', requestedMode: mode });
  return !decision.ok && decision.reason === 'permission_escalation_denied';
}

export function applyOwnerPermissionModeWorkspaceWritesV1<T extends object>(
  metadata: T,
  mode: string,
  loadedRole?: Readonly<{ id: string; layers: Omit<ResolveRoleSelectionV1Input, 'roleId' | 'sessionRoles'> }>,
): T {
  if (!ownerPermissionModeReleasesWorkspaceAskV1(metadata, mode)) return metadata;
  const roleId = readSessionWorkspaceWriteRoleSourceIdV1(metadata);
  if (roleId && loadedRole?.id !== roleId) return metadata;
  const withoutSessionLimit = { ...metadata };
  Reflect.deleteProperty(withoutSessionLimit, 'workspaceWrites');
  const rolePolicy = readSessionWorkspaceWritesPolicyV1(withoutSessionLimit, loadedRole?.layers);
  if (rolePolicy === null) return metadata;
  return rolePolicy === 'ask' || rolePolicy === 'deny'
    ? { ...withoutSessionLimit, workspaceWrites: rolePolicy }
    : withoutSessionLimit;
}

/** Resolve the strict declaration, including disabled Roles that remain editable. */
export function resolveRoleDefinitionV1(input: ResolveRoleSelectionV1Input): ResolveRoleSelectionV1Result {
  const builtIn = Object.hasOwn(BUILT_IN_ROLES_V1, input.roleId)
    ? BUILT_IN_ROLES_V1[input.roleId as keyof typeof BUILT_IN_ROLES_V1]
    : undefined;
  const plugin = input.pluginRoles?.find((entry) => `plugin:${entry.pluginId}/${entry.localId}` === input.roleId)?.role;
  const source = builtIn ?? (input.roleSourceInventory
    ? input.roleSourceInventory.entries.find(entry => entry.roleId === input.roleId)?.role
    : input.settingsRoles?.[input.roleId] ?? plugin);
  const inherited = input.sessionRoles?.sessionRoles[input.roleId];
  const pin = input.workflowRoles?.find((entry) => entry.roleId === input.roleId);
  // A Role that stayed behind is refused even when this computer knows a built-in Role with that id.
  const leftOut = listRolesLeftOutV1(input.roleSourceInventory).find(entry => entry.roleId === input.roleId);
  if ((leftOut || !source && input.roleSourceInventory?.status === 'partial')
    && inherited?.roleId !== input.roleId && !(pin && 'name' in pin && 'instructions' in pin)) {
    return { ok: false, refusal: { code: leftOut ? 'role_target_unavailable' : 'role_source_incomplete', roleId: input.roleId,
      ...(leftOut ? { roleLeftOut: leftOut } : {}) } };
  }
  let selection: Partial<ResolvedRoleV1> = source ? { ...source } : {};
  let changedAt: RoleResolutionLayerV1 | undefined;
  const apply = (value: Partial<RoleArtifactV1> & { instructionsOverride?: RoleInstructionsV1 }, layer: RoleResolutionLayerV1) => {
    // Undefined means fall through, not erase. An engine is one role field: its
    // model and effort must never be silently borrowed from a different target.
    for (const field of ['name', 'instructions', 'automations', 'engine', 'runsAs', 'workspaceWrites', 'secondOpinion', 'canDelegateToOtherRoles', 'enabled'] as const) {
      if (value[field] !== undefined) {
        selection = { ...selection, [field]: value[field] };
        changedAt = layer;
      }
    }
    if (value.instructionsOverride !== undefined) {
      selection.instructions = value.instructionsOverride;
      changedAt = layer;
    }
  };
  const settingsOverride = input.settingsOverrides?.[input.roleId];
  if (settingsOverride?.roleId === input.roleId) apply(settingsOverride, 'settings');
  if (inherited?.roleId === input.roleId) apply(inherited, 'session');
  const sessionOverride = input.sessionRoles?.overrides[input.roleId];
  if (sessionOverride?.roleId === input.roleId) apply(sessionOverride, 'session');
  if (pin) apply(pin, 'workflow');
  const run = input.runOverrides?.find((entry) => entry.roleId === input.roleId);
  if (run) apply(run, 'run');
  let defaultEngine = input.defaultEngine;
  if (input.roleId === 'second_opinion' && selection.engine === undefined && defaultEngine) {
    // Configured variants of one Agent are the same family. The host supplies
    // enabled inventory order; changing Agent must not carry its caller's model.
    const family = (key: string) => {
      const target = parseBackendTargetKeyV2(key);
      return target.kind === 'agent' ? buildQualifiedPluginContributionKey(target.identity)
        : buildBackendTargetKeyV2({ kind: 'backend', backendId: target.backendId });
    };
    const callerFamily = family(defaultEngine.agentTargetKey);
    const alternative = input.availableAgentTargetKeys?.find((key) => family(key) !== callerFamily
      // A Hands-off opinion from an Agent that can't be held to it would refuse the whole start.
      && (selection.workspaceWrites !== 'deny' || input.readOnlyAgentTargetKeys?.includes(key) !== false));
    if (alternative) defaultEngine = { agentTargetKey: alternative };
  }
  const parsed = ResolvedRoleV1Schema.safeParse({
    enabled: true, workspaceWrites: 'allow', secondOpinion: 'off',
    ...selection, roleId: input.roleId,
    ...(selection.engine === undefined && defaultEngine ? { engine: defaultEngine } : {}),
    ...(changedAt ? { changedAt } : {}),
  });
  if (!parsed.success) {
    return { ok: false, refusal: { code: 'role_target_unavailable', roleId: input.roleId } };
  }
  return { ok: true, selection: parsed.data };
}

/** Whether a Role runs on an engine it names itself. One that names none runs like the work it is given to. */
export function roleNamesOwnEngineV1(input: Omit<ResolveRoleSelectionV1Input, 'defaultEngine'>): boolean {
  const { sessionRoles } = input;
  // A Session writes its own Agent and model into its copy of a Role that names none, so that copy can't tell.
  const role = resolveRoleDefinitionV1({ ...input, ...(sessionRoles ? { sessionRoles: { ...sessionRoles, sessionRoles: {} } } : {}) });
  // An unreadable Role is left as it is; its own admission says why it can't start.
  return !role.ok || role.selection.engine !== undefined;
}

/** Execution admission keeps disabled definitions and unavailable targets out of live selections. */
export function resolveRoleSelectionV1(input: ResolveRoleSelectionV1Input): ResolveRoleSelectionV1Result {
  const resolved = resolveRoleDefinitionV1(input);
  if (!resolved.ok) return resolved;
  const role = resolved.selection;
  if (!role.enabled) {
    return { ok: false, refusal: { code: 'role_target_unavailable', roleId: input.roleId } };
  }
  if (input.availableAgentTargetKeys && (!role.engine || !input.availableAgentTargetKeys.includes(role.engine.agentTargetKey))) {
    return { ok: false, refusal: { code: 'target_unavailable', reason: 'engine_unavailable', roleId: input.roleId, ...(role.engine ? { agentTargetKey: role.engine.agentTargetKey } : {}) } };
  }
  return { ok: true, selection: role };
}
