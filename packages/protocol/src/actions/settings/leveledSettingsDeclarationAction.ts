import { acceptsBotSettingTargetV1 } from '../settingsDeclarationGetInputV1.js';
import { SettingsDeclarationActionOutputSchemasV1 } from '../settingsDeclarationActionFamily.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readSessionBotFromMetadataV1, readSessionBotSettingsV1, SESSION_BOT_SETTING_IDS_V1, SessionBotSettingsChangeV1Schema } from '../../sessions/identity/sessionBotV1.js';
import { readSessionOwnLeveledSettingV1, readSessionStartLeveledSettingV1 } from '../../sessions/metadata/sessionMetadataSchemasV1.js';
import type { LeveledSettingIdV1 } from '../../teams/leveledSettingsV1.js';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { projectStoredAccountSettingsV1 } from '../../account/settings/accountSettings.js';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1AnswerSchema, HomeSessionDefaultsProjectionV1Schema } from '../../home/governance/projection.js';
import { ActionExecuteFailureSchema } from '../actionExecutionResult.js';
import { ProjectSessionDefaultsGetOutputV1Schema } from '../../projects/loadManagedSessionDefaultsContextV1.js';
import { ProjectOrganizationUpdateOutputV1Schema } from '../../projects/projectOrganizationV1.js';
import { ProjectSourcesUpdateOutputV1Schema } from '../../projects/sources/projectSourceV1.js';
import type { ProjectSessionDefaultsLeafV1 } from '../../projects/projectSessionDefaultsStorageV1.js';
import { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, SESSION_BOT_SET_ACTION_ID_V1 } from '../actionIds.js';
import type { LeveledSettingDeclarationV1, SettingsDeclarationTargetV1 } from '../settingsDeclarationGetInputV1.js';
import type { ActionExecutorContext } from '../executor/types.js';
import type { SettingsOwnerActionExecuteV1 } from './settingsOwnerActions.js';
import { sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { HELPER_QUIET_REPORT_SETTING_ID, isLeveledSettingIdV1, LEVELED_SETTINGS_V1, type LeveledSettingDescriptorV1, type LeveledSettingTargetV1, projectStoredAccountLeveledSettingsV1, readLeveledSettingChoiceV1, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import { resolveLeveledSettingV1, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';

export { HELPER_QUIET_REPORT_SETTING_ANCHOR } from '../settingsDeclarationGetInputV1.js';
export { HELPER_QUIET_REPORT_SETTING_ID } from '../../teams/leveledSettingsV1.js';
export type LeveledSettingRevision = number | 'absent';
export type LeveledSettingTarget = Extract<SettingsDeclarationTargetV1, { kind: LeveledSettingDeclarationV1['targetKinds'][number] }>;

export type LeveledSettingActionParams = Readonly<{
  setting: LeveledActionSettingV1;
  execute: SettingsOwnerActionExecuteV1;
  context: ActionExecutorContext;
  actionId: 'settings.get' | 'settings.set' | 'settings.reset';
  memberSettings?: LeveledSettingChoicesV1;
  memberReadFailure?: NonNullable<ManagedSessionDefaultsContext['readFailures']>['member'];
  value?: JsonValue;
}>;

export type LeveledActionSettingV1 = Readonly<{
  anchor: string;
  id: string;
  targetKinds: readonly LeveledSettingTargetV1[];
  descriptor?: LeveledSettingDescriptorV1<JsonValue | undefined>;
}>;

const declarationUnavailable = { ok: false as const, error: 'setting_declaration_unavailable', errorCode: 'setting_declaration_unavailable' };

function readActionSettingDescriptor(setting: LeveledActionSettingV1) {
  return setting.descriptor ?? (isLeveledSettingIdV1(setting.id) ? LEVELED_SETTINGS_V1[setting.id] : undefined);
}

function isLeveledSettingTarget(setting: LeveledActionSettingV1, target: SettingsDeclarationTargetV1): target is LeveledSettingTarget | Extract<SettingsDeclarationTargetV1, { kind: 'bot' }> {
  return target.kind === 'bot'
    ? !setting.descriptor && acceptsBotSettingTargetV1(setting.id)
    : setting.targetKinds.some(kind => kind === target.kind);
}

export function prepareLeveledSettingIntent(setting: LeveledActionSettingV1, input: Readonly<{
  key?: string;
  target?: SettingsDeclarationTargetV1;
  value?: JsonValue;
  expected?: unknown;
  reversal?: unknown;
  expectedSettingsVersion?: number;
  expectedRevision?: LeveledSettingRevision;
}>, deferWorkValidation = false) {
  const { target, expectedSettingsVersion, expectedRevision } = input;
  const refuse = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
  if (input.key !== undefined) return refuse('setting_key_unsupported');
  if (target && !isLeveledSettingTarget(setting, target)) return refuse('setting_target_mismatch');
  if (input.expected !== undefined || input.reversal !== undefined
    || (expectedSettingsVersion !== undefined && (target || expectedRevision !== undefined && expectedSettingsVersion !== expectedRevision))
    || (expectedRevision === 'absent' && target?.kind !== 'project' && (target !== undefined || setting.id === HELPER_QUIET_REPORT_SETTING_ID))) {
    return refuse('setting_conditional_mutation_unsupported');
  }
  const descriptor = readActionSettingDescriptor(setting);
  if (input.value !== undefined && !descriptor && (!target || !deferWorkValidation)) return declarationUnavailable;
  const choice = input.value === undefined ? undefined : descriptor?.read(input.value);
  if (choice && !choice.ok) return refuse('invalid_setting_value');
  return { ok: true as const, target, value: choice?.value ?? input.value, expectedRevision: expectedRevision ?? expectedSettingsVersion };
}

export function resolveLeveledSettingActionValue(setting: LeveledActionSettingV1, context: ManagedSessionDefaultsContext,
  missingSource: keyof NonNullable<ManagedSessionDefaultsContext['readFailures']> = 'member') {
  const descriptor = readActionSettingDescriptor(setting);
  if (!descriptor) {
    const source = context.readFailures?.member ? 'member' : missingSource;
    return { status: 'unavailable' as const, source, failure: context.readFailures?.[source] ?? declarationUnavailable,
      lock: null, groupConflict: false };
  }
  const effective = resolveLeveledSettingV1({ ...context, id: setting.id, descriptor });
  return 'failure' in effective ? { ...effective, failure: ActionExecuteFailureSchema.parse(effective.failure) } : effective;
}

export function readLeveledAccountSettingChoices(raw: Readonly<Record<string, unknown>>) {
  return projectStoredAccountLeveledSettingsV1(projectStoredAccountSettingsV1(raw));
}

export function changeLeveledSettingChoice(setting: LeveledActionSettingV1, choices: LeveledSettingChoicesV1 | undefined, value: JsonValue | undefined) {
  const { id } = setting;
  if (value === undefined ? !choices || !Object.hasOwn(choices, id) : choices && sameStrictJsonValue(choices[id], value)) return choices;
  const next = { ...choices };
  if (value === undefined) delete next[id];
  else next[id] = value;
  return next;
}

export function describeLeveledSettingChoice(setting: LeveledActionSettingV1, choices: LeveledSettingChoicesV1 | undefined,
  revision: Readonly<{ settingsVersion?: number; revision?: LeveledSettingRevision }>, context: ManagedSessionDefaultsContext,
  source: keyof NonNullable<ManagedSessionDefaultsContext['readFailures']> = 'member') {
  const descriptor = readActionSettingDescriptor(setting);
  const choice = descriptor ? readLeveledSettingChoiceV1(choices, setting.id, descriptor)
    : choices && Object.hasOwn(choices, setting.id) ? { ok: false as const } : undefined;
  return { anchor: setting.anchor, ...revision, effective: resolveLeveledSettingActionValue(setting, context, source),
    ...(choice === undefined ? { unset: true as const }
      : !choice.ok ? { unreadable: true as const }
      : choice.value === undefined ? { unset: true as const } : { value: choice.value }) };
}

export function describeLeveledBotSettingChoice(
  setting: Readonly<{ id: LeveledSettingIdV1; anchor: string }>,
  metadata: unknown,
  revision: number,
) {
  const choices = readSessionBotSettingsV1(metadata);
  const choice = readLeveledSettingChoiceV1(choices, setting.id);
  const started = readSessionStartLeveledSettingV1(metadata, setting.id);
  const current = readSessionOwnLeveledSettingV1(metadata, setting.id, { started, choices });
  return {
    anchor: setting.anchor, revision, ...(started ? { started } : {}),
    ...(choice === undefined ? { unset: true as const }
      : !choice.ok ? { unreadable: true as const } : { value: choice.value }),
    effective: {
      ...(current ? { status: 'available' as const, source: current.source, value: current.value }
        : { status: 'unavailable' as const, source: 'bot' }),
      lock: current?.fixed ? { organization: '' } : null, groupConflict: false,
    },
  };
}

export function describeCommittedBotSettingChoice(settings: unknown, metadata: unknown, revision: number) {
  const choices = readRecord(settings);
  const id = SESSION_BOT_SETTING_IDS_V1.find(key => Object.hasOwn(choices, key));
  return id === undefined ? undefined : describeLeveledBotSettingChoice({ id, anchor: LEVELED_SETTINGS_V1[id].settingsAnchor }, metadata, revision);
}

export type ReadBotSettingsMetadata = (sessionId: string, serverId: string, context: ActionExecutorContext) => Promise<
  Readonly<{ ok: true; metadata: Record<string, unknown>; revision: number }>
  | Readonly<{ ok: false; errorCode: string; error: string; effectAttempted?: false }>>;

export async function executeBotSettingDeclaration(params: Pick<LeveledSettingActionParams, 'actionId' | 'context' | 'value'> & Readonly<{
  setting: Pick<LeveledSettingDeclarationV1, 'id' | 'anchor'>;
  target: Extract<SettingsDeclarationTargetV1, { kind: 'bot' }>;
  readMetadata?: ReadBotSettingsMetadata;
  execute?: SettingsOwnerActionExecuteV1;
  expectedRevision?: LeveledSettingRevision;
}>) {
  const { actionId, context, setting, target: { sessionId, serverId }, readMetadata, execute, value, expectedRevision } = params;
  const refuse = (errorCode: string) => ({ ok: false as const, effectAttempted: false as const, errorCode, error: errorCode });
  if (actionId === 'settings.get') {
    if (!readMetadata) return refuse('setting_not_bound');
    const snapshot = await readMetadata(sessionId, serverId, context);
    if (!snapshot.ok) return snapshot;
    if (!readSessionBotFromMetadataV1(snapshot.metadata)) return refuse('setting_target_mismatch');
    return describeLeveledBotSettingChoice(setting, snapshot.metadata, snapshot.revision);
  }
  if (!execute) return refuse('setting_not_bound');
  const change = SessionBotSettingsChangeV1Schema.safeParse({ [setting.id]: value ?? null });
  if (!change.success) return refuse('invalid_setting_value');
  const bot = { kind: 'bot' } as const;
  const result = await execute({ actionId: SESSION_BOT_SET_ACTION_ID_V1, context, input: { sessionId, bot, expectedBot: bot,
    settings: change.data, ...(typeof expectedRevision === 'number' ? { expectedMetadataRevision: expectedRevision } : {}) } });
  if (!result.ok) return result;
  const parsed = SettingsDeclarationActionOutputSchemasV1[actionId].safeParse(readRecord(result.result).setting);
  return parsed.success ? parsed.data : refuse('invalid_response');
}

export async function describeLeveledAccountSettingChoice(setting: LeveledActionSettingV1, choices: LeveledSettingChoicesV1 | undefined,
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
  const { setting, actionId, execute, context, memberSettings, memberReadFailure, value, expectedRevision } = params;
  const describe = (homeDefaults: ManagedSessionDefaultsContext['homeDefaults'], revision?: number) =>
    describeLeveledSettingChoice(setting, homeDefaults?.settings, revision === undefined ? {} : { revision }, {
      homeDefaults, memberDefaults: { settings: memberSettings },
      ...(memberReadFailure ? { readFailures: { member: memberReadFailure } } : {}),
    }, 'home');
  if (actionId === 'settings.get') {
    const result = await execute({ actionId: 'home.governance.get', input: { projection: 'session_defaults' }, context });
    if (!result.ok) return result;
    const { homeDefaults } = HomeSessionDefaultsProjectionV1Schema.parse(result.result);
    return describe(homeDefaults);
  }
  const read = await execute({ actionId: 'home.governance.get', input: {}, context });
  if (!read.ok) return read;
  const { policy } = HomeGovernanceProjectionV1AnswerSchema.parse(read.result);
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
  const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
  if (pending.success) return pending.data;
  const saved = HomeGovernancePolicyProjectionV1Schema.parse(result.result);
  return describe(saved.sessionDefaults, saved.revision);
}

export async function executeLeveledProjectSetting(params: LeveledSettingActionParams & Readonly<{
  target: Extract<LeveledSettingTarget, { kind: 'project' }>;
  expectedRevision?: LeveledSettingRevision;
}>) {
  const { setting, actionId, execute, context, target, memberSettings, memberReadFailure, value, expectedRevision } = params;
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
      ...(memberReadFailure ? { readFailures: { ...snapshot.context.readFailures, member: memberReadFailure } } : {}),
      ...(scope === 'personal-project' ? { personalProjectDefaults: defaults } : { projectDefaults: defaults }) };
    if (failure) return { anchor: setting.anchor, unreadable: true as const,
      effective: resolveLeveledSettingActionValue(setting, effectiveContext, scope) };
    return describeLeveledSettingChoice(setting, defaults?.settings, { revision: current?.revision ?? 'absent' }, effectiveContext, scope);
  };
  if (actionId === 'settings.get') return describe(row);
  if (failure) return failure;
  if (scope === 'personal-project' && (actionId === 'settings.set' || isLeveledSettingIdV1(setting.id))) {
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
    const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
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
  const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
  if (pending.success) return pending.data;
  const write = ProjectSourcesUpdateOutputV1Schema.parse(result.result);
  if (!write.ok) return { ...write, errorCode: write.error, details: write };
  if (write.sessionDefaults) return describe(write.sessionDefaults);
  throw new Error('Project Source writer did not acknowledge the Session defaults edit');
}
