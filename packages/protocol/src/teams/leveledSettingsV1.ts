import { APPROVAL_INVOLVEMENT_SETTING_ID, ApprovalInvolvementV1Schema } from '../actions/approvalProfileIdV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import {
  readStoredUsageLimitRecoveryModeV1, USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY,
} from '../account/settings/usageLimitRecoverySettingsV1.js';
import type { LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';
import { DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS } from '../sessions/messages/autonomousExchangeV1.js';

export { USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY } from '../account/settings/usageLimitRecoverySettingsV1.js';
export { LeveledSettingChoicesV1Schema, type LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';

/** Whether a choice counts for the whole job or for the one Agent whose setup is admitted. */
export const LeveledSettingScopeV1Schema = lazyZodSchema(() => z.enum(['job', 'agent']));
export type LeveledSettingScopeV1 = z.infer<typeof LeveledSettingScopeV1Schema>;

export const LEVELED_SETTING_TARGETS_V1 = ['home', 'project', 'team', 'group'] as const;
export const LeveledSettingTargetV1Schema = lazyZodSchema(() => z.enum(LEVELED_SETTING_TARGETS_V1));
export type LeveledSettingTargetV1 = z.infer<typeof LeveledSettingTargetV1Schema>;

export type LeveledSettingChoiceReadV1<Value> = Readonly<{ ok: true; value: Value }> | Readonly<{ ok: false }>;

export type LeveledSettingDescriptorV1<Value> = Readonly<{
  defaultValue: Value;
  scope: LeveledSettingScopeV1;
  settingsTargets: readonly LeveledSettingTargetV1[];
  sessionStartTargets?: readonly SessionStartJobSettingTargetV1[];
  read(value: unknown, fromMember?: boolean): LeveledSettingChoiceReadV1<Value> | undefined;
}>;

const SESSION_START_JOB_SETTING_TARGETS = ['request', 'preset', 'bot'] as const;
type SessionStartJobSettingTargetV1 = typeof SESSION_START_JOB_SETTING_TARGETS[number];

function leveledSetting<Schema extends z.ZodMiniType, Scope extends LeveledSettingScopeV1>(
  schema: Schema, defaultValue: z.output<Schema>, scope: Scope, settingsTargets: readonly LeveledSettingTargetV1[] = [],
  settingsAnchor = '', sessionStartTargets: readonly SessionStartJobSettingTargetV1[] = [],
) {
  return {
    schema, defaultValue, scope, settingsTargets, settingsAnchor, sessionStartTargets,
    read(value: unknown): LeveledSettingChoiceReadV1<z.output<Schema>> {
      const parsed = schema.safeParse(value);
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    },
  };
}

export const COORDINATOR_KEEP_VALUES = ['list_pin', 'none'] as const;
export const COORDINATOR_KEEP_DEFAULT_VALUES = ['suggest', ...COORDINATOR_KEEP_VALUES] as const;

export const HELPER_QUIET_REPORT_SETTING_ID = 'coordinationHelperQuietReport';
export const SESSION_MESSAGE_COLLECT_SETTING_ID = 'sessionMessageCollect';

const leveledIntervalMinutesSchema = z.strictObject({ afterMinutes: z.nullable(z.number().check(z.int(), z.positive())) });
export const SessionMessageCollectV1Schema = leveledIntervalMinutesSchema;
export type SessionMessageCollectV1 = z.infer<typeof SessionMessageCollectV1Schema>;

/** The birth may bind the choice over later private Bot edits. Stored setting choices use the base schema. */
export const SessionMessageCollectBirthV1Schema = z.strictObject({
  ...SessionMessageCollectV1Schema.shape,
  fixedAtBirth: z.optional(z.literal(true)),
});
export type SessionMessageCollectBirthV1 = z.infer<typeof SessionMessageCollectBirthV1Schema>;
export const USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID = 'usageLimitRecoveryPreference';

export const UsageLimitRecoveryPreferenceV1Schema = z.enum(['inherit', 'ask', 'wait', 'switch_then_wait']);
export type UsageLimitRecoveryPreferenceV1 = z.infer<typeof UsageLimitRecoveryPreferenceV1Schema>;

/** Admitted work can preserve the behavior of an older Me preference. */
export const AdmittedUsageLimitRecoveryPreferenceV1Schema = z.union([
  UsageLimitRecoveryPreferenceV1Schema, z.enum(['legacy_ask', 'legacy_auto_wait']),
]);
export type AdmittedUsageLimitRecoveryPreferenceV1 = z.infer<typeof AdmittedUsageLimitRecoveryPreferenceV1Schema>;

/** Work settings that may also stand outside a person's own preferences. The id is the Account setting's key,
 * and Account settings take their schema and default from here. */
export const LEVELED_SETTINGS_V1 = {
  [APPROVAL_INVOLVEMENT_SETTING_ID]: leveledSetting(ApprovalInvolvementV1Schema, 'imp', 'agent'),
  automaticFixRounds: leveledSetting(z.strictObject({ maxRounds: z.nullable(z.int().check(z.gte(0))) }),
    Object.freeze({ maxRounds: 3 }), 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.automaticFixRounds',
    SESSION_START_JOB_SETTING_TARGETS),
  [HELPER_QUIET_REPORT_SETTING_ID]: leveledSetting(leveledIntervalMinutesSchema,
    Object.freeze({ afterMinutes: 10 }), 'agent', LEVELED_SETTING_TARGETS_V1, 'coordination.helperQuietReport'),
  [SESSION_MESSAGE_COLLECT_SETTING_ID]: leveledSetting(SessionMessageCollectV1Schema,
    Object.freeze({ afterMinutes: 2 }), 'agent', LEVELED_SETTING_TARGETS_V1, 'coordination.sessionMessageCollect'),
  coordinationWorkAtOnce: leveledSetting(z.strictObject({ limit: z.nullable(z.int().check(z.positive())) }),
    Object.freeze({ limit: null }), 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.workAtOnce',
    SESSION_START_JOB_SETTING_TARGETS),
  coordinationBigWork: leveledSetting(z.enum(['start_right_away', 'show_plan_first']),
    'start_right_away', 'job', ['home', 'project', 'team', 'group'], 'coordination.bigWork'),
  coordinationSaveAsTasks: leveledSetting(z.enum(['when_it_helps', 'always', 'only_when_i_ask']),
    'when_it_helps', 'job', ['home', 'project', 'team', 'group'], 'coordination.saveAsTasks'),
  [USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID]: {
    ...leveledSetting(UsageLimitRecoveryPreferenceV1Schema, 'inherit', 'job', LEVELED_SETTING_TARGETS_V1,
      'session.providerLimits.usageLimitRecoveryPreference', SESSION_START_JOB_SETTING_TARGETS),
    read(value: unknown, fromMember = false): LeveledSettingChoiceReadV1<AdmittedUsageLimitRecoveryPreferenceV1> | undefined {
      if (value === 'inherit') return undefined;
      const parsed = (fromMember ? AdmittedUsageLimitRecoveryPreferenceV1Schema : UsageLimitRecoveryPreferenceV1Schema).safeParse(value);
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    },
  },
  coordinationAutonomousCheckIn: leveledSetting(z.strictObject({ afterTurns: z.nullable(z.number().check(z.int(), z.positive())) }),
    Object.freeze({ afterTurns: DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS }), 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.autonomousCheckIn',
    SESSION_START_JOB_SETTING_TARGETS),
  coordinationCoordinatorRoleId: leveledSetting(z.string().check(z.minLength(1)), 'orchestrator', 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.newCoordinatorRole'),
  coordinationCoordinatorKeep: leveledSetting(z.enum(COORDINATOR_KEEP_DEFAULT_VALUES), 'suggest', 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.newCoordinatorKeep'),
  coordinationCoordinatorSuggestProjectRule: leveledSetting(z.boolean(), true, 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.suggestProjectRule'),
  coordinationCoordinatorSuggestHomeRule: leveledSetting(z.boolean(), true, 'job', LEVELED_SETTING_TARGETS_V1, 'coordination.suggestHomeRule'),
  coordinationCoordinatorAnswersWorkerQuestions: leveledSetting(z.boolean(), true, 'agent', LEVELED_SETTING_TARGETS_V1, 'coordination.newCoordinatorAnswersWorkerQuestions'),
} as const satisfies Readonly<Record<string, LeveledSettingDescriptorV1<unknown> & Readonly<{ schema: z.ZodMiniType }>>>;
export type LeveledSettingIdV1 = keyof typeof LEVELED_SETTINGS_V1;
export type LeveledSettingValueV1<Id extends LeveledSettingIdV1> = Id extends typeof USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID
  ? AdmittedUsageLimitRecoveryPreferenceV1 : z.infer<(typeof LEVELED_SETTINGS_V1)[Id]['schema']>;

export function isLeveledSettingIdV1(id: string): id is LeveledSettingIdV1 {
  return Object.hasOwn(LEVELED_SETTINGS_V1, id);
}

export const LEVELED_SETTING_IDS_V1 = Object.freeze(Object.keys(LEVELED_SETTINGS_V1).filter(isLeveledSettingIdV1));

export function projectStoredAccountUsageLimitRecoveryPreferenceV1(
  raw: Readonly<Record<string, unknown>>,
): AdmittedUsageLimitRecoveryPreferenceV1 | null | undefined {
  const id = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
  if (Object.hasOwn(raw, id) && raw[id] !== 'inherit') {
    const explicit = UsageLimitRecoveryPreferenceV1Schema.safeParse(raw[id]);
    return explicit.success ? explicit.data : null;
  }
  const mode = readStoredUsageLimitRecoveryModeV1(raw[USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY]);
  if (mode == null) return mode;
  return mode === 'ask' ? 'legacy_ask' : 'legacy_auto_wait';
}

/** Reset the place once, including the old mode that could still supply it. */
export function resetStoredAccountLeveledSettingV1(raw: Readonly<Record<string, unknown>>, id: string) {
  const { [id]: _previous, ...rest }: Record<string, unknown> = raw;
  if (id !== USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID) return rest;
  const legacy = rest[USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY];
  if (legacy === null || typeof legacy !== 'object' || !('mode' in legacy) || !Object.hasOwn(legacy, 'mode')) return rest;
  const { mode: _mode, ...prompts } = legacy;
  if (Object.keys(prompts).length) rest[USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY] = prompts;
  else delete rest[USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY];
  return rest;
}

/** Member choices come from the stored document, before preference defaults are filled. */
export function projectStoredAccountLeveledSettingsV1(
  raw: Readonly<Record<string, unknown>> | undefined, ids: readonly LeveledSettingIdV1[] = LEVELED_SETTING_IDS_V1,
): LeveledSettingChoicesV1 | undefined {
  if (!raw) return undefined;
  const entries = ids.flatMap<readonly [LeveledSettingIdV1, JsonValue]>(id => {
    if (id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID) {
      const choice = projectStoredAccountUsageLimitRecoveryPreferenceV1(raw);
      return choice === undefined ? [] : [[id, choice]];
    }
    if (!Object.hasOwn(raw, id)) return [];
    const stored = StrictJsonValueSchema.safeParse(raw[id]);
    return [[id, stored.success ? stored.data : null] as const];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** `undefined`: nothing chosen here. `ok: false`: something is stored that this release can't read. */
export function readLeveledSettingChoiceV1<Value>(
  choices: LeveledSettingChoicesV1 | undefined, id: string, descriptor: LeveledSettingDescriptorV1<Value>, fromMember?: boolean,
): LeveledSettingChoiceReadV1<Value> | undefined;
export function readLeveledSettingChoiceV1<Id extends LeveledSettingIdV1>(
  choices: LeveledSettingChoicesV1 | undefined, id: Id, descriptor?: undefined, fromMember?: boolean,
): LeveledSettingChoiceReadV1<LeveledSettingValueV1<Id>> | undefined;
export function readLeveledSettingChoiceV1(
  choices: LeveledSettingChoicesV1 | undefined, id: string, descriptor?: LeveledSettingDescriptorV1<unknown>, fromMember?: boolean,
): LeveledSettingChoiceReadV1<unknown> | undefined {
  if (!choices || !Object.hasOwn(choices, id)) return undefined;
  const field = descriptor ?? (isLeveledSettingIdV1(id) ? LEVELED_SETTINGS_V1[id] : undefined);
  return field?.read(choices[id], fromMember);
}
