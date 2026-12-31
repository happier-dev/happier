import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import type { LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';
import { DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS } from '../sessions/messages/autonomousExchangeV1.js';

export { LeveledSettingChoicesV1Schema, type LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';

/** Whether a choice counts for the whole job or for the one Agent whose setup is admitted. */
type LeveledSettingScopeV1 = 'job' | 'agent';

type LeveledSettingTargetV1 = 'home' | 'project' | 'team' | 'group';

function leveledSetting<Schema extends z.ZodMiniType, Scope extends LeveledSettingScopeV1>(
  schema: Schema, defaultValue: z.output<Schema>, scope: Scope, settingsTargets: readonly LeveledSettingTargetV1[] = [],
) {
  return { schema, defaultValue, scope, settingsTargets };
}

export const COORDINATOR_KEEP_VALUES = ['list_pin', 'none'] as const;
export const COORDINATOR_KEEP_DEFAULT_VALUES = ['suggest', ...COORDINATOR_KEEP_VALUES] as const;

export const HELPER_QUIET_REPORT_SETTING_ID = 'coordinationHelperQuietReport';

/** Work settings that may also stand outside a person's own preferences. The id is the Account setting's key,
 * and Account settings take their schema and default from here. */
export const LEVELED_SETTINGS_V1 = {
  automaticFixRounds: leveledSetting(z.strictObject({ maxRounds: z.nullable(z.int().check(z.positive())) }),
    Object.freeze({ maxRounds: 3 }), 'job'),
  [HELPER_QUIET_REPORT_SETTING_ID]: leveledSetting(z.strictObject({ afterMinutes: z.nullable(z.int().check(z.positive())) }),
    Object.freeze({ afterMinutes: 10 }), 'agent', ['home', 'project', 'team', 'group']),
  coordinationBigWork: leveledSetting(z.enum(['start_right_away', 'show_plan_first']),
    'start_right_away', 'job', ['home', 'project', 'team', 'group']),
  coordinationSaveAsTasks: leveledSetting(z.enum(['when_it_helps', 'always', 'only_when_i_ask']),
    'when_it_helps', 'job', ['home', 'project', 'team', 'group']),
  coordinationAutonomousCheckIn: leveledSetting(z.strictObject({ afterTurns: z.nullable(z.number().check(z.int(), z.positive())) }),
    Object.freeze({ afterTurns: DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS }), 'job'),
  coordinationCoordinatorRoleId: leveledSetting(z.string().check(z.minLength(1)), 'orchestrator', 'job'),
  coordinationCoordinatorKeep: leveledSetting(z.enum(COORDINATOR_KEEP_DEFAULT_VALUES), 'suggest', 'job'),
  coordinationCoordinatorSuggestProjectRule: leveledSetting(z.boolean(), true, 'job'),
  coordinationCoordinatorSuggestHomeRule: leveledSetting(z.boolean(), true, 'job'),
  coordinationCoordinatorAnswersWorkerQuestions: leveledSetting(z.boolean(), true, 'agent'),
} as const satisfies Readonly<Record<string, Readonly<{ schema: z.ZodMiniType; defaultValue: unknown; scope: LeveledSettingScopeV1 }>>>;
export type LeveledSettingIdV1 = keyof typeof LEVELED_SETTINGS_V1;
export type LeveledSettingValueV1<Id extends LeveledSettingIdV1> = z.infer<(typeof LEVELED_SETTINGS_V1)[Id]['schema']>;

export function isLeveledSettingIdV1(id: string): id is LeveledSettingIdV1 {
  return Object.hasOwn(LEVELED_SETTINGS_V1, id);
}

export const LEVELED_SETTING_IDS_V1 = Object.freeze(Object.keys(LEVELED_SETTINGS_V1).filter(isLeveledSettingIdV1));

/** Member choices come from the stored document, before preference defaults are filled. */
export function projectStoredAccountLeveledSettingsV1(raw: Readonly<Record<string, unknown>> | undefined):
  LeveledSettingChoicesV1 | undefined {
  if (!raw) return undefined;
  const entries = LEVELED_SETTING_IDS_V1.flatMap(id => {
    if (!Object.hasOwn(raw, id)) return [];
    const stored = StrictJsonValueSchema.safeParse(raw[id]);
    return [[id, stored.success ? stored.data : null] as const];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export type LeveledSettingChoiceReadV1<Value> = Readonly<{ ok: true; value: Value }> | Readonly<{ ok: false }>;

/** `undefined`: nothing chosen here. `ok: false`: something is stored that this release can't read. */
export function readLeveledSettingChoiceV1<Id extends LeveledSettingIdV1>(
  choices: LeveledSettingChoicesV1 | undefined, id: Id,
): LeveledSettingChoiceReadV1<LeveledSettingValueV1<Id>> | undefined {
  if (!choices || !Object.hasOwn(choices, id)) return undefined;
  const parsed = z.safeParse(LEVELED_SETTINGS_V1[id].schema, choices[id]);
  return parsed.success ? { ok: true, value: parsed.data as LeveledSettingValueV1<Id> } : { ok: false };
}
