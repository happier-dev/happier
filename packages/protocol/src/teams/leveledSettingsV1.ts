import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import type { LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';
import { ACCOUNT_SETTING_DEFINITIONS, type AccountSettingKey } from '../account/settings/accountSettings.js';

export { LeveledSettingChoicesV1Schema, type LeveledSettingChoicesV1 } from './leveledSettingChoicesV1.js';

/** Whether a choice counts for the whole job or for the one Agent whose setup is admitted. */
type LeveledSettingScopeV1 = 'job' | 'agent';

type LeveledSettingTargetV1 = 'home' | 'project' | 'team' | 'group';

function accountLeveledSetting<Id extends AccountSettingKey, Scope extends LeveledSettingScopeV1>(
  id: Id, scope: Scope, settingsTargets: readonly LeveledSettingTargetV1[] = [],
) {
  // Resolve lazily: Account settings also consume declarations from this module.
  return {
    get schema(): (typeof ACCOUNT_SETTING_DEFINITIONS)[Id]['mutationSchema'] {
      return ACCOUNT_SETTING_DEFINITIONS[id].mutationSchema;
    },
    get defaultValue(): (typeof ACCOUNT_SETTING_DEFINITIONS)[Id]['default'] {
      return ACCOUNT_SETTING_DEFINITIONS[id].default;
    },
    scope,
    settingsTargets,
  };
}

export const HELPER_QUIET_REPORT_SETTING_ID = 'coordinationHelperQuietReport';

/** Work settings that may also stand outside a person's own preferences. The id is the Account setting's key. */
export const LEVELED_SETTINGS_V1 = {
  [HELPER_QUIET_REPORT_SETTING_ID]: accountLeveledSetting(HELPER_QUIET_REPORT_SETTING_ID, 'agent', ['home', 'project', 'team', 'group']),
  coordinationAutonomousCheckIn: accountLeveledSetting('coordinationAutonomousCheckIn', 'job'),
  coordinationCoordinatorRoleId: accountLeveledSetting('coordinationCoordinatorRoleId', 'job'),
  coordinationCoordinatorKeep: accountLeveledSetting('coordinationCoordinatorKeep', 'job'),
  coordinationCoordinatorSuggestProjectRule: accountLeveledSetting('coordinationCoordinatorSuggestProjectRule', 'job'),
  coordinationCoordinatorSuggestHomeRule: accountLeveledSetting('coordinationCoordinatorSuggestHomeRule', 'job'),
  coordinationCoordinatorAnswersWorkerQuestions: accountLeveledSetting('coordinationCoordinatorAnswersWorkerQuestions', 'agent'),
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
