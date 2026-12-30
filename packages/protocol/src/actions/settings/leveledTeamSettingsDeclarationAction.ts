import type { JsonValue } from '../../json/strictJsonValue.js';
import { TeamGroupV1Schema } from '../../teams/group.js';
import type { LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import { TeamSummaryV1Schema, type TeamSummaryV1 } from '../../teams/projections.js';
import { TeamPolicySetInputV1Schema } from '../../teams/team.js';
import { ActionApprovalRequestCreatedResultSchema } from '../actionExecutionResult.js';
import type { ActionExecutorContext } from '../executor/types.js';
import type { SettingsDeclarationTargetV1 } from '../settingsDeclarationActionFamily.js';
import {
  changeQuietReportChoice,
  describeQuietReportChoice,
  HELPER_QUIET_REPORT_SETTING_ANCHOR,
  resolveQuietReport,
} from './leveledSettingsDeclarationAction.js';
import type { SettingsOwnerActionExecuteV1 } from './settingsOwnerActions.js';

type TeamSettingTarget = Extract<SettingsDeclarationTargetV1, { kind: 'team' | 'group' }>;

const unavailable = { ok: false as const, error: 'setting_value_unavailable', errorCode: 'setting_value_unavailable' };

function targetChoices(team: TeamSummaryV1, target: TeamSettingTarget) {
  const defaults = team.policy.managedDefaults;
  return target.kind === 'team' ? defaults?.team.settings : defaults?.groups[target.groupId]?.settings;
}

function describeTeamSetting(team: TeamSummaryV1, target: TeamSettingTarget, memberSettings: LeveledSettingChoicesV1 | undefined) {
  const { homeDefaults, managedDefaults, managedDefaultsRevision, managedDefaultsStatus, managedDefaultsGroupReadScope } = team.policy;
  const context = {
    homeDefaults,
    primaryTeamId: team.id,
    teamName: team.name,
    teamDefaults: managedDefaults,
    memberDefaults: { settings: memberSettings },
    groupIds: target.kind === 'group' ? [target.groupId] : team.managedDefaultsGroupIds,
  };
  if (managedDefaultsStatus === 'repair_required') {
    return { anchor: HELPER_QUIET_REPORT_SETTING_ANCHOR, unreadable: true as const,
      effective: resolveQuietReport({ ...context, readFailures: { team: unavailable } }) };
  }
  if (target.kind === 'group' && managedDefaultsGroupReadScope !== 'all' && !team.managedDefaultsGroupIds?.includes(target.groupId)) {
    return { anchor: HELPER_QUIET_REPORT_SETTING_ANCHOR, unreadable: true as const,
      effective: resolveQuietReport({ ...context, readFailures: { group: unavailable } }) };
  }
  return describeQuietReportChoice(targetChoices(team, target), { revision: managedDefaultsRevision }, context);
}

/** Apply a declaration edit through the Team policy writer using the revision of the map read from it. */
export async function executeLeveledTeamSettingDeclaration(params: Readonly<{
  actionId: 'settings.get' | 'settings.set' | 'settings.reset';
  target: TeamSettingTarget;
  execute: SettingsOwnerActionExecuteV1;
  context: ActionExecutorContext;
  memberSettings?: LeveledSettingChoicesV1;
  value?: JsonValue;
  expectedRevision?: number;
}>) {
  const { actionId, execute, context, target, memberSettings, value, expectedRevision } = params;
  const input = { v: 1 as const, teamId: target.teamId, includeManagedDefaultsRevision: true as const };
  const read = await execute({ actionId: 'teams.get', context, input });
  if (!read.ok) return read;
  const pendingRead = ActionApprovalRequestCreatedResultSchema.safeParse(read.result);
  if (pendingRead.success) return pendingRead.data;
  const team = TeamSummaryV1Schema.parse(read.result);
  if (team.id !== target.teamId || team.policy.managedDefaultsRevision === undefined) return unavailable;

  if (actionId === 'settings.get') {
    if (target.kind === 'group') {
      const group = await execute({ actionId: 'teams.groups.get', context, input: { v: 1, teamId: target.teamId, groupId: target.groupId } });
      if (!group.ok) return group;
      const pendingGroup = ActionApprovalRequestCreatedResultSchema.safeParse(group.result);
      if (pendingGroup.success) return pendingGroup.data;
      const found = TeamGroupV1Schema.parse(group.result);
      if (found.id !== target.groupId || found.teamId !== target.teamId) return unavailable;
    }
    return describeTeamSetting(team, target, memberSettings);
  }

  const settings = changeQuietReportChoice(targetChoices(team, target), value) ?? {};
  const write = await execute({ actionId: 'teams.policy.set', context, input: TeamPolicySetInputV1Schema.parse({
    v: 1,
    teamId: target.teamId,
    managedSettings: {
      target: target.kind === 'team' ? { kind: 'team' } : { kind: 'group', groupId: target.groupId },
      settings,
      expectedRevision: expectedRevision ?? team.policy.managedDefaultsRevision,
    },
  }) });
  if (!write.ok) return write;
  const pending = ActionApprovalRequestCreatedResultSchema.safeParse(write.result);
  if (pending.success) return pending.data;
  const updated = TeamSummaryV1Schema.parse(write.result);
  if (updated.id !== target.teamId || updated.policy.managedDefaultsRevision === undefined) return unavailable;
  return describeTeamSetting(updated, target, memberSettings);
}
