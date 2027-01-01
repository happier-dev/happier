import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';

export const LEVELED_SETTING_TARGETS_V1 = ['home', 'project', 'team', 'group'] as const;
export const LeveledSettingTargetV1Schema = lazyZodSchema(() => z.enum(LEVELED_SETTING_TARGETS_V1));
export type LeveledSettingTargetV1 = z.infer<typeof LeveledSettingTargetV1Schema>;

/**
 * What one place chose, and nothing else. An id or value of a newer release stays in the record; the chooser
 * reads a value through its declaration, and the edit that sets one validates it.
 */
export const LeveledSettingChoicesV1Schema = lazyZodSchema(() =>
  z.record(z.string().check(z.minLength(1)), StrictJsonValueSchema));
export type LeveledSettingChoicesV1 = z.infer<typeof LeveledSettingChoicesV1Schema>;

/** The places a value can come from. A stored failure reads them too, so they stand apart from the chooser's imports. */
export const nearerSourcesV1 = ['request', 'step', 'workflow', 'automation', 'bot', 'preset', 'crew-row', 'role', 'parent'] as const;
export const MANAGED_DEFAULT_SOURCES_V1 = [
  'policy', 'explicit', 'personal-project', 'project', 'member', 'machine', 'group', 'team', 'home', 'none', ...nearerSourcesV1,
] as const;
const leveledSettingDecisionSourcesV1 = [
  ...MANAGED_DEFAULT_SOURCES_V1.filter(source => source !== 'explicit' && source !== 'machine' && source !== 'none'),
  'default',
] as const;

export const LeveledSettingDecisionSourceV1Schema = lazyZodSchema(() => z.enum(leveledSettingDecisionSourcesV1));
