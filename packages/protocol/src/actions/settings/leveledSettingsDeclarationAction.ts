import { projectStoredAccountSettingsV1 } from '../../account/settings/accountSettings.js';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema, HomeSessionDefaultsProjectionV1Schema } from '../../home/governance/projection.js';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema } from '../actionExecutionResult.js';
import { ProjectSessionDefaultsGetOutputV1Schema } from '../../projects/loadManagedSessionDefaultsContextV1.js';
import { ProjectOrganizationUpdateOutputV1Schema } from '../../projects/projectOrganizationV1.js';
import { ProjectSourcesUpdateOutputV1Schema } from '../../projects/sources/projectSourceV1.js';
import type { ProjectSessionDefaultsLeafV1 } from '../../projects/projectSessionDefaultsStorageV1.js';
import { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1 } from '../actionIds.js';
import type { LeveledSettingDeclarationV1, SettingsDeclarationTargetV1 } from '../settingsDeclarationGetInputV1.js';
import type { ActionExecutorContext } from '../executor/types.js';
import type { SettingsOwnerActionExecuteV1 } from './settingsOwnerActions.js';
import { sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { LEVELED_SETTINGS_V1, projectStoredAccountLeveledSettingsV1, readLeveledSettingChoiceV1, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import { resolveLeveledSettingV1, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';

export { HELPER_QUIET_REPORT_SETTING_ANCHOR } from '../settingsDeclarationGetInputV1.js';
export { HELPER_QUIET_REPORT_SETTING_ID } from '../../teams/leveledSettingsV1.js';
export type LeveledSettingRevision = number | 'absent';
export type LeveledSettingTarget = Extract<SettingsDeclarationTargetV1, { kind: LeveledSettingDeclarationV1['targetKinds'][number] }>;

export type LeveledSettingActionParams = Readonly<{
  setting: LeveledSettingDeclarationV1;
  execute: SettingsOwnerActionExecuteV1;
  context: ActionExecutorContext;
  actionId: 'settings.get' | 'settings.set' | 'settings.reset';
  memberSettings?: LeveledSettingChoicesV1;
  value?: JsonValue;
}>;

function isLeveledSettingTarget(setting: LeveledSettingDeclarationV1, target: SettingsDeclarationTargetV1): target is LeveledSettingTarget {
  return setting.targetKinds.some(kind => kind === target.kind);
}

export function prepareLeveledSettingIntent(setting: LeveledSettingDeclarationV1, input: Readonly<{
  key?: string;
  target?: SettingsDeclarationTargetV1;
  value?: JsonValue;
  expected?: unknown;
  reversal?: unknown;
  expectedSettingsVersion?: number;
  expectedRevision?: LeveledSettingRevision;
}>) {
  const { target, expectedSettingsVersion, expectedRevision } = input;
  const refuse = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
  if (input.key !== undefined) return refuse('setting_key_unsupported');
  if (target && !isLeveledSettingTarget(setting, target)) return refuse('setting_target_mismatch');
  if (input.expected !== undefined || input.reversal !== undefined
    || (expectedSettingsVersion !== undefined && (target || expectedRevision !== undefined && expectedSettingsVersion !== expectedRevision))
    || (expectedRevision === 'absent' && target?.kind !== 'project')) {
    return refuse('setting_conditional_mutation_unsupported');
  }
  const choice = input.value === undefined ? undefined : LEVELED_SETTINGS_V1[setting.id].schema.safeParse(input.value);
  if (choice && !choice.success) return refuse('invalid_setting_value');
  return { ok: true as const, target, value: choice?.data, expectedRevision: expectedRevision ?? expectedSettingsVersion };
}

export function resolveLeveledSettingActionValue(setting: LeveledSettingDeclarationV1, context: ManagedSessionDefaultsContext) {
  const effective = resolveLeveledSettingV1({ ...context, id: setting.id });
  return 'failure' in effective ? { ...effective, failure: ActionExecuteFailureSchema.parse(effective.failure) } : effective;
}

export function readLeveledAccountSettingChoices(raw: Readonly<Record<string, unknown>>) {
  return projectStoredAccountLeveledSettingsV1(projectStoredAccountSettingsV1(raw));
}

export function changeLeveledSettingChoice(setting: LeveledSettingDeclarationV1, choices: LeveledSettingChoicesV1 | undefined, value: JsonValue | undefined) {
  const { id } = setting;
  if (value === undefined ? !choices || !Object.hasOwn(choices, id) : choices && sameStrictJsonValue(choices[id], value)) return choices;
  const next = { ...choices };
  if (value === undefined) delete next[id];
  else next[id] = value;
  return next;
}

export function describeLeveledSettingChoice(setting: LeveledSettingDeclarationV1, choices: LeveledSettingChoicesV1 | undefined,
  revision: Readonly<{ settingsVersion?: number; revision?: LeveledSettingRevision }>, context: ManagedSessionDefaultsContext) {
  const choice = readLeveledSettingChoiceV1(choices, setting.id);
  return { anchor: setting.anchor, ...revision, effective: resolveLeveledSettingActionValue(setting, context),
    ...(choice === undefined ? { unset: true as const }
      : !choice.ok ? { unreadable: true as const } : { value: choice.value }) };
}

export async function describeLeveledAccountSettingChoice(setting: LeveledSettingDeclarationV1, choices: LeveledSettingChoicesV1 | undefined,
  settingsVersion: number, readHomeContext: () => Promise<ManagedSessionDefaultsContext>, home?: ManagedSessionDefaultsContext) {
  return describeLeveledSettingChoice(setting, choices, { settingsVersion }, {
    ...(home ?? (choices && Object.hasOwn(choices, setting.id) ? {} : await readHomeContext())),
    memberDefaults: { settings: choices },
  });
}

export async function readLeveledSettingHomeContext(
  execute: SettingsOwnerActionExecuteV1 | undefined, context: ActionExecutorContext,
): Promise<ManagedSessionDefaultsContext> {
  if (!execute) return {};
  const result = await execute({ actionId: 'home.governance.get', input: { projection: 'session_defaults' }, context });
  if (!result.ok) return { readFailures: { home: ActionExecuteFailureSchema.parse(result) } };
  return { homeDefaults: HomeSessionDefaultsProjectionV1Schema.parse(result.result).homeDefaults };
}

export async function executeLeveledHomeSetting(params: LeveledSettingActionParams & Readonly<{ expectedRevision?: number }>) {
  const { setting, actionId, execute, context, memberSettings, value, expectedRevision } = params;
  const describe = (homeDefaults: ManagedSessionDefaultsContext['homeDefaults'], revision?: number) =>
    describeLeveledSettingChoice(setting, homeDefaults?.settings, revision === undefined ? {} : { revision }, {
      homeDefaults, memberDefaults: { settings: memberSettings },
    });
  if (actionId === 'settings.get') {
    const result = await execute({ actionId: 'home.governance.get', input: { projection: 'session_defaults' }, context });
    if (!result.ok) return result;
    const { homeDefaults } = HomeSessionDefaultsProjectionV1Schema.parse(result.result);
    return describe(homeDefaults);
  }
  const read = await execute({ actionId: 'home.governance.get', input: {}, context });
  if (!read.ok) return read;
  const { policy } = HomeGovernanceProjectionV1Schema.parse(read.result);
  const current = policy.sessionDefaults?.settings;
  const settings = changeLeveledSettingChoice(setting, current, value);
  if (settings === current && (expectedRevision === undefined || expectedRevision === policy.revision)) {
    return describe(policy.sessionDefaults, policy.revision);
  }
  const result = await execute({ actionId: 'home.policy.set', context, input: {
    expectedRevision: expectedRevision ?? policy.revision,
    sessionDefaults: { ...policy.sessionDefaults, settings: settings ?? {} },
  } });
  if (!result.ok) return result;
  const pending = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
  if (pending.success) return pending.data;
  const saved = HomeGovernancePolicyProjectionV1Schema.parse(result.result);
  return describe(saved.sessionDefaults, saved.revision);
}

export async function executeLeveledProjectSetting(params: LeveledSettingActionParams & Readonly<{
  target: Extract<LeveledSettingTarget, { kind: 'project' }>;
  expectedRevision?: LeveledSettingRevision;
}>) {
  const { setting, actionId, execute, context, target, memberSettings, value, expectedRevision } = params;
  if (!target.scope || target.scope === 'shared' && !target.sourceId) {
    return { ok: false as const, errorCode: 'setting_target_mismatch', error: 'setting_target_mismatch' };
  }

  const { serverId, projectKey, sourceId } = target;
  const projectRef = { serverId, projectKey };
  const read = await execute({ actionId: PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, context, input: {
    projectRef, ...(sourceId ? { sourceRef: { serverId, sourceId } } : {}),
  } });
  if (!read.ok) return read;
  const snapshot = ProjectSessionDefaultsGetOutputV1Schema.parse(read.result);
  const scope = target.scope === 'personal' ? 'personal-project' : 'project';
  const failure = snapshot.context.readFailures?.[scope];
  const row = scope === 'personal-project' ? snapshot.personalDefaultsRow : snapshot.sourceDefaultsRow;
  const describe = (current: ProjectSessionDefaultsLeafV1 | null) => {
    const defaults = current?.defaults;
    const effectiveContext = { ...snapshot.context, memberDefaults: { ...snapshot.context.memberDefaults, settings: memberSettings },
      ...(scope === 'personal-project' ? { personalProjectDefaults: defaults } : { projectDefaults: defaults }) };
    if (failure) return { anchor: setting.anchor, unreadable: true as const,
      effective: resolveLeveledSettingActionValue(setting, effectiveContext) };
    return describeLeveledSettingChoice(setting, defaults?.settings, { revision: current?.revision ?? 'absent' }, effectiveContext);
  };
  if (actionId === 'settings.get') return describe(row);
  if (failure) return failure;
  if (scope === 'personal-project') {
    const { effective } = describe(row);
    if (effective.source === 'team') {
      if (effective.status === 'unavailable') return effective.failure;
      if (effective.status === 'repair_required') {
        return { ok: false as const, errorCode: 'setting_repair_required', error: 'setting_repair_required', effectAttempted: false };
      }
      if (effective.lock) {
        return { ok: false as const, errorCode: 'setting_fixed_by_team', error: 'setting_fixed_by_team', effectAttempted: false,
          details: { lock: effective.lock } };
      }
    }
  }

  const current = row?.defaults?.settings;
  const settings = changeLeveledSettingChoice(setting, current, value);
  const observedRevision = row?.revision ?? 'absent';
  if (settings === current && (expectedRevision === undefined || expectedRevision === observedRevision)
      && (scope === 'personal-project' || snapshot.canManageSource)) return describe(row);
  const sessionDefaults = { expectedRevision: expectedRevision ?? observedRevision, defaults: { ...row?.defaults, settings: settings ?? {} } };
  if (scope === 'personal-project') {
    const result = await execute({ actionId: 'projects.organization.update', context, input: {
      projectRef, expectedRevision: sessionDefaults.expectedRevision, sessionDefaults,
    } });
    if (!result.ok) return result;
    const pending = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
    if (pending.success) return pending.data;
    const write = ProjectOrganizationUpdateOutputV1Schema.parse(result.result);
    if (!write.ok) return { ok: false as const, error: write.errorCode, errorCode: write.errorCode, details: write };
    if ('sessionDefaults' in write) return describe(write.sessionDefaults);
    throw new Error('Project organization writer did not acknowledge the Session defaults edit');
  }
  if (!snapshot.source) return { ok: false as const, errorCode: 'source_unavailable', error: 'source_unavailable' };
  const result = await execute({ actionId: 'projects.sources.update', context, input: {
    serverId, sourceId: snapshot.source.id, expectedRevision: snapshot.source.revision, patch: { sessionDefaults },
  } });
  if (!result.ok) return result;
  const pending = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
  if (pending.success) return pending.data;
  const write = ProjectSourcesUpdateOutputV1Schema.parse(result.result);
  if (!write.ok) return { ...write, errorCode: write.error, details: write };
  if (write.sessionDefaults) return describe(write.sessionDefaults);
  throw new Error('Project Source writer did not acknowledge the Session defaults edit');
}
