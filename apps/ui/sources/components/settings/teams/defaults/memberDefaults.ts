import {
  resolveManagedSessionDefaults,
  projectManagedSessionDefaultsLayers,
  type ManagedConnectedServiceDefaultV1,
  type ManagedDefaultsV1,
  type ManagedSessionDefaultsV1,
  type ManagedSessionPlacementV1,
  type TeamCapabilitiesV1,
  type TeamPolicySetInputV1,
} from '@happier-dev/protocol/teams';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { SessionModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';

import { NEW_COORDINATOR_SETTING_IDS, WORK_START_SETTING_IDS } from '@/components/settings/levels/offeredLeveledSettings';

/**
 * Whose defaults a "Defaults for members" section edits. The Team's own layer, or
 * one Group's layer; both live in the one Team document `teams.policy.set` writes.
 */
export type MemberDefaultsScope =
  | Readonly<{ kind: 'team' }>
  | Readonly<{ kind: 'group'; groupId: string }>;

type ModelDefault = SessionModelSelectionV1 | SessionModelSelectionV2;
type MemberDefaultsPatch = Pick<
  TeamPolicySetInputV1,
  'managedDefaults' | 'managedTeamDefaults' | 'managedGroupDefaults'
>;

const NO_DEFAULTS: ManagedSessionDefaultsV1 = Object.freeze({});

/** The layer this scope edits, or no defaults ("None" on every row). */
export function readMemberDefaults(
  stored: ManagedDefaultsV1 | null | undefined,
  scope: MemberDefaultsScope,
): ManagedSessionDefaultsV1 {
  const layer =
    scope.kind === 'team' ? stored?.team : stored?.groups[scope.groupId];
  return layer ?? NO_DEFAULTS;
}

/**
 * What a defaults layer sets, for a row that summarizes it before opening the editor: whether it
 * names a Machine, how many Agents carry any default, whether it sets an approval profile or explicit None, and
 * whether it says anything about how agents work, how work starts or what a new coordinator starts with.
 */
export function memberDefaultsSummary(
  defaults: ManagedSessionDefaultsV1,
): Readonly<{ machine: boolean; agents: number; approvalProfile: 'unset' | 'none' | 'set'; work: boolean; workStart: boolean; newCoordinators: boolean }> {
  const settings = Object.keys(defaults.settings ?? {});
  const among = (ids: readonly string[]) => settings.filter(id => ids.includes(id)).length;
  const start = among(WORK_START_SETTING_IDS);
  const newCoordinators = among(NEW_COORDINATOR_SETTING_IDS);
  const agents = new Set<string>([
    ...Object.keys(defaults.permissionModeByAgentTargetKey ?? {}),
    ...Object.keys(defaults.modelByAgentTargetKey ?? {}),
    ...Object.entries(defaults.connectedServicesByAgentTargetKey ?? {})
      .filter(([, services]) => services.length > 0)
      .map(([key]) => key),
  ]);
  const approvalProfile = defaults.approvalProfileId === undefined ? 'unset'
    : defaults.approvalProfileId === null ? 'none' : 'set';
  return { machine: defaults.placement !== undefined, agents: agents.size, approvalProfile,
    work: settings.length > start + newCoordinators, workStart: start > 0, newCoordinators: newCoordinators > 0 };
}

function withAgentEntry<
  K extends
    | 'permissionModeByAgentTargetKey'
    | 'modelByAgentTargetKey'
    | 'connectedServicesByAgentTargetKey',
>(
  defaults: ManagedSessionDefaultsV1,
  field: K,
  agentTargetKey: string,
  value: NonNullable<ManagedSessionDefaultsV1[K]>[string] | undefined,
): ManagedSessionDefaultsV1 {
  const { [agentTargetKey]: _previous, ...others } = (defaults[field] ??
    {}) as Record<string, unknown>;
  const entries =
    value === undefined ? others : { ...others, [agentTargetKey]: value };
  const { [field]: _field, ...rest } = defaults;
  // An empty record is the same answer as no record: keep the stored document minimal.
  return Object.keys(entries).length === 0
    ? rest
    : { ...rest, [field]: entries };
}

export function withPlacement(
  defaults: ManagedSessionDefaultsV1,
  placement: ManagedSessionPlacementV1 | undefined,
): ManagedSessionDefaultsV1 {
  const { placement: _previous, ...rest } = defaults;
  return placement === undefined ? rest : { ...rest, placement };
}

/** Undefined restores inheritance; null deliberately selects no profile at this layer. */
export function withApprovalProfile(
  defaults: ManagedSessionDefaultsV1,
  approvalProfileId: string | null | undefined,
): ManagedSessionDefaultsV1 {
  const { approvalProfileId: _previous, ...rest } = defaults;
  return approvalProfileId === undefined ? rest : { ...rest, approvalProfileId };
}

export function withPermissionMode(
  defaults: ManagedSessionDefaultsV1,
  agentTargetKey: string,
  mode: AgentPermissionIntentV1 | undefined,
): ManagedSessionDefaultsV1 {
  return withAgentEntry(
    defaults,
    'permissionModeByAgentTargetKey',
    agentTargetKey,
    mode,
  );
}

export function withModel(
  defaults: ManagedSessionDefaultsV1,
  agentTargetKey: string,
  model: ModelDefault | undefined,
): ManagedSessionDefaultsV1 {
  return withAgentEntry(
    defaults,
    'modelByAgentTargetKey',
    agentTargetKey,
    model,
  );
}

/** Sets or clears one qualified purpose's default for an Agent; other purposes keep theirs. */
export function withConnectedService(
  defaults: ManagedSessionDefaultsV1,
  agentTargetKey: string,
  purposeKey: string,
  binding: ManagedConnectedServiceDefaultV1 | null,
): ManagedSessionDefaultsV1 {
  const others = (
    defaults.connectedServicesByAgentTargetKey?.[agentTargetKey] ?? []
  ).filter((entry) => qualifiedPurposeKey(entry.purpose) !== purposeKey);
  const next = binding ? [...others, binding] : others;
  return withAgentEntry(
    defaults,
    'connectedServicesByAgentTargetKey',
    agentTargetKey,
    next.length > 0 ? next : undefined,
  );
}

/**
 * The `teams.policy.set` input for one layer. A full Team save repairs an
 * unreadable document. An empty Group layer is removed.
 */
export function buildMemberDefaultsPatch(
  scope: MemberDefaultsScope,
  next: ManagedSessionDefaultsV1,
  repairRequired = false,
): MemberDefaultsPatch {
  if (scope.kind === 'team') {
    return repairRequired
      ? { managedDefaults: { team: next, groups: {} } }
      : { managedTeamDefaults: next };
  }
  return {
    managedGroupDefaults: {
      teamGroupId: scope.groupId,
      defaults: Object.keys(next).length === 0 ? null : next,
    },
  };
}

export type MemberDefaultsAccess =
  | Readonly<{ editable: true }>
  | Readonly<{ editable: false; reason: 'team' | 'group' }>;

/**
 * Who may change these, as the Home decides it for `teams.policy.set`: Team
 * defaults need `manageSettings`; a Group's need `manageGroups` and management
 * of that Group's own roster.
 */
export function memberDefaultsAccess(
  scope: MemberDefaultsScope,
  team: Pick<TeamCapabilitiesV1, 'manageSettings' | 'manageGroups'>,
  group?: Readonly<{ manageNativeMembers: boolean }>,
): MemberDefaultsAccess {
  if (scope.kind === 'team')
    return team.manageSettings
      ? { editable: true }
      : { editable: false, reason: 'team' };
  return team.manageGroups && group?.manageNativeMembers === true
    ? { editable: true }
    : { editable: false, reason: 'group' };
}

export type MemberDefaultsConflicts = Readonly<{
  approvalProfile: boolean;
  placement: boolean;
  permissionMode: boolean;
  model: boolean;
  /** Qualified purpose keys whose Group defaults disagree. */
  connectedServices: ReadonlySet<string>;
}>;

/**
 * Where Groups disagree, read through the one precedence owner: a member in
 * Groups that disagree starts from the next layer instead. On a Group page the
 * question is whether this Group disagrees with any other.
 */
export function memberDefaultsConflicts(
  stored: ManagedDefaultsV1 | null | undefined,
  scope: MemberDefaultsScope,
  agentTargetKey: string,
  homeDefaults?: ManagedSessionDefaultsV1 | null,
): MemberDefaultsConflicts {
  const groupIds = Object.keys(stored?.groups ?? {});
  const comparisons =
    scope.kind === 'team'
      ? [groupIds]
      : groupIds
          .filter((id) => id !== scope.groupId)
          .map((other) => [scope.groupId, other]);
  let placement = false;
  let approvalProfile = false;
  let permissionMode = false;
  let model = false;
  const connectedServices = new Set<string>();
  for (const ids of comparisons) {
    const resolved = resolveManagedSessionDefaults({
      teamDefaults: stored ?? null,
      homeDefaults,
      groupIds: ids,
      agentTargetKey,
    });
    placement ||= resolved.placement.groupConflict;
    approvalProfile ||= resolved.approvalProfileId.groupConflict;
    permissionMode ||= resolved.permissionMode.groupConflict;
    model ||= resolved.model.groupConflict;
    // The reader answers one decision per purpose, in sorted purpose-key order over the
    // layers it was given (here these Groups and the Team). A disagreeing purpose can fall
    // through to no value, so its key is read from that same order.
    const purposeKeys = projectManagedSessionDefaultsLayers({
      teamDefaults: stored ?? null,
      homeDefaults,
      groupIds: ids,
      agentTargetKey,
    }).purposeKeys;
    resolved.connectedServices.forEach((decision, index) => {
      const key = purposeKeys[index];
      if (decision.groupConflict && key) connectedServices.add(key);
    });
  }
  return { approvalProfile, placement, permissionMode, model, connectedServices };
}
