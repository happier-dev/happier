import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ACCOUNT_SETTING_DEFINITIONS, type AccountSettingKey } from '../account/settings/accountSettings.js';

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

/** Work settings that may also stand outside a person's own preferences. The id is the Account setting's key. */
export const LEVELED_SETTINGS_V1 = {
  coordinationHelperQuietReport: accountLeveledSetting('coordinationHelperQuietReport', 'agent', ['home', 'project', 'team', 'group']),
} as const satisfies Readonly<Record<string, Readonly<{ schema: z.ZodMiniType; defaultValue: unknown; scope: LeveledSettingScopeV1 }>>>;
export type LeveledSettingIdV1 = keyof typeof LEVELED_SETTINGS_V1;
export type LeveledSettingValueV1<Id extends LeveledSettingIdV1> = z.infer<(typeof LEVELED_SETTINGS_V1)[Id]['schema']>;

export function isLeveledSettingIdV1(id: string): id is LeveledSettingIdV1 {
  return Object.hasOwn(LEVELED_SETTINGS_V1, id);
}

/**
 * What one place chose, and nothing else. An id or value of a newer release stays in the record; the chooser
 * reads a value through its declaration, and the edit that sets one validates it.
 */
export const LeveledSettingChoicesV1Schema = lazyZodSchema(() =>
  z.record(z.string().check(z.minLength(1)), StrictJsonValueSchema));
export type LeveledSettingChoicesV1 = z.infer<typeof LeveledSettingChoicesV1Schema>;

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
