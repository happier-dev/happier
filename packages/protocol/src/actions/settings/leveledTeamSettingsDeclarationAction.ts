import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { TeamGroupDetailV1Schema } from '../../teams/group.js';
import type { LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import type { ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { TeamSummaryV1Schema, type TeamSummaryV1 } from '../../teams/projections.js';
import { TeamPolicySetInputV1Schema } from '../../teams/team.js';
import {
  changeLeveledSettingChoice,
  describeLeveledSettingChoice,
  resolveLeveledSettingActionValue,
  type LeveledActionSettingV1,
  type LeveledSettingActionParams,
  type LeveledSettingTarget,
} from './leveledSettingsDeclarationAction.js';

type TeamSettingTarget = Extract<LeveledSettingTarget, { kind: 'team' | 'group' }>;

type MemberReadFailure = NonNullable<ManagedSessionDefaultsContext['readFailures']>['member'];

const unavailable = { ok: false as const, error: 'setting_value_unavailable', errorCode: 'setting_value_unavailable' };

function targetChoices(team: TeamSummaryV1, target: TeamSettingTarget) {
  const defaults = team.policy.managedDefaults;
  return target.kind === 'team' ? defaults?.team.settings : defaults?.groups[target.groupId]?.settings;
}

function describeTeamSetting(setting: LeveledActionSettingV1, team: TeamSummaryV1,
  target: TeamSettingTarget, memberSettings: LeveledSettingChoicesV1 | undefined, memberReadFailure: MemberReadFailure) {
  const { homeDefaults, managedDefaults, managedDefaultsRevision, managedDefaultsStatus, managedDefaultsGroupReadScope } = team.policy;
  const context = {
    homeDefaults,
    primaryTeamId: team.id,
    teamName: team.name,
    teamDefaults: managedDefaults,
    memberDefaults: { settings: memberSettings },
    ...(memberReadFailure ? { readFailures: { member: memberReadFailure } } : {}),
    groupIds: target.kind === 'group' ? [target.groupId] : team.managedDefaultsGroupIds,
  };
  if (managedDefaultsStatus === 'repair_required') {
    return { anchor: setting.anchor, unreadable: true as const,
      effective: resolveLeveledSettingActionValue(setting, { ...context, readFailures: { ...context.readFailures, team: unavailable } }, 'team') };
  }
  if (target.kind === 'group' && managedDefaultsGroupReadScope !== 'all' && !team.managedDefaultsGroupIds?.includes(target.groupId)) {
    return { anchor: setting.anchor, unreadable: true as const,
      effective: resolveLeveledSettingActionValue(setting, { ...context, readFailures: { ...context.readFailures, group: unavailable } }, 'group') };
  }
  return describeLeveledSettingChoice(setting, targetChoices(team, target), { revision: managedDefaultsRevision }, context, target.kind);
}

/** Apply a declaration edit through the Team policy writer using the revision of the map read from it. */
export async function executeLeveledTeamSettingDeclaration(params: LeveledSettingActionParams & Readonly<{
  target: TeamSettingTarget;
  expectedRevision?: number;
}>) {
  const { setting, actionId, execute, context, target, memberSettings, memberReadFailure, value, expectedRevision } = params;
  const input = { v: 1 as const, teamId: target.teamId, includeManagedDefaultsRevision: true as const };
  const read = await execute({ actionId: 'teams.get', context, input });
  if (!read.ok) return read;
  const pendingRead = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(read.result);
  if (pendingRead.success) return pendingRead.data;
  const team = TeamSummaryV1Schema.parse(read.result);
  if (team.id !== target.teamId || team.policy.managedDefaultsRevision === undefined) return unavailable;

  if (actionId === 'settings.get') {
    if (target.kind === 'group') {
      const group = await execute({ actionId: 'teams.groups.get', context, input: { v: 1, teamId: target.teamId, groupId: target.groupId } });
      if (!group.ok) return group;
      const pendingGroup = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(group.result);
      if (pendingGroup.success) return pendingGroup.data;
      const found = TeamGroupDetailV1Schema.parse(group.result);
      if (found.id !== target.groupId || found.teamId !== target.teamId) return unavailable;
    }
    return describeTeamSetting(setting, team, target, memberSettings, memberReadFailure);
  }

  const settings = changeLeveledSettingChoice(setting, targetChoices(team, target), value) ?? {};
  const write = await execute({ actionId: 'teams.policy.set', context, input: TeamPolicySetInputV1Schema.parse({
    v: 1,
    teamId: target.teamId,
    managedSettings: {
      target: target.kind === 'team' ? { kind: 'team' } : { kind: 'group', groupId: target.groupId },
      settings,
      settingId: setting.id,
      expectedRevision: expectedRevision ?? team.policy.managedDefaultsRevision,
    },
  }) });
  if (!write.ok) return write;
  const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(write.result);
  if (pending.success) return pending.data;
  const updated = TeamSummaryV1Schema.parse(write.result);
  if (updated.id !== target.teamId || updated.policy.managedDefaultsRevision === undefined) return unavailable;
  return describeTeamSetting(setting, updated, target, memberSettings, memberReadFailure);
}
