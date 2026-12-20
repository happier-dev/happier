import type { ProviderSettingsMigrationStateV1 } from '../providers/settings/v1.js';
import { isCanonicalProviderSavedSecretIdV1 } from '../providers/settings/v1.js';
import type { AIBackendProfile } from './backendProfileSchema.js';
import { SESSION_PRESET_BODY_VERSION, type LaunchProfileV2 } from './v2/schema.js';
import { lazyDefinition } from '../lazyZodSchema.js';
import {
  DEFAULT_BUILT_IN_BACKEND_PROFILES,
  PROVIDER_MIGRATION_SOURCE_PROFILE_IDS,
} from './builtInBackendProfiles.js';
import { projectHistoricalBuiltInAiLaunchProfileV1 } from './historicalCompatibilityV1.js';

export { projectHistoricalBuiltInAiLaunchProfileV1 } from './historicalCompatibilityV1.js';

export const DEFAULT_SESSION_PRESET_ID = 'builtin:code';
const WORK_SESSION_PRESET_ID = 'builtin:work';

type BuiltInPreset = LaunchProfileV2 & Readonly<{ isBuiltIn: true; enabled: true }>;
function builtInPreset(id: string, name: string, choices: Partial<LaunchProfileV2> = {}): BuiltInPreset {
  return {
    ...choices, id, name, v: SESSION_PRESET_BODY_VERSION, isBuiltIn: true, enabled: true,
    createdAt: 0, updatedAt: 0, extraEnvironmentVariables: [], compatibilityByTargetKey: {},
    defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
  };
}
export const BUILT_IN_SESSION_PRESETS = lazyDefinition(() => Object.freeze({
  [DEFAULT_SESSION_PRESET_ID]: builtInPreset(DEFAULT_SESSION_PRESET_ID, 'Code'),
  [WORK_SESSION_PRESET_ID]: builtInPreset(WORK_SESSION_PRESET_ID, 'Work', {
    startsAs: { kind: 'role', roleId: 'assistant' },
    placement: { kind: 'managed' }, toolCalls: 'hidden', codingPromptBehaviorOverrides: { planStepsGuidance: false },
  }),
}));

export function listBuiltInSessionPresets(): readonly BuiltInPreset[] {
  return Object.values(BUILT_IN_SESSION_PRESETS);
}

export function readBuiltInSessionPreset(id: string): BuiltInPreset | undefined {
  return Object.hasOwn(BUILT_IN_SESSION_PRESETS, id) ? BUILT_IN_SESSION_PRESETS[id as keyof typeof BUILT_IN_SESSION_PRESETS] : undefined;
}

export type BuiltInAiLaunchProfileEvidenceV1 = Readonly<{
  lastUsedProfile: string | null;
  favoriteProfileIds: readonly string[];
  profileEnabledById: Readonly<Record<string, boolean>>;
  secretBindingsByProfileId: Readonly<Record<string, Readonly<Record<string, string>>>>;
  persistedProfileIds?: readonly string[];
}>;

/** Canonical post-demotion visibility policy shared by CLI and UI adapters. */
export function resolveVisibleBuiltInAiLaunchProfilesV1(input: Readonly<{
  evidence: BuiltInAiLaunchProfileEvidenceV1;
  migration?: ProviderSettingsMigrationStateV1;
}>): AIBackendProfile[] {
  const exactSecretBindingProfileIds = Object.entries(input.evidence.secretBindingsByProfileId)
    .filter(([, bindings]) => bindings && typeof bindings === 'object' && !Array.isArray(bindings)
      && Object.entries(bindings).some(([, savedSecretId]) => isCanonicalProviderSavedSecretIdV1(savedSecretId)))
    .map(([profileId]) => profileId);
  const evidenceIds = new Set<string>([
    ...(input.evidence.lastUsedProfile ? [input.evidence.lastUsedProfile] : []),
    ...input.evidence.favoriteProfileIds,
    ...Object.entries(input.evidence.profileEnabledById)
      .filter(([, enabled]) => enabled === true)
      .map(([id]) => id),
    ...exactSecretBindingProfileIds,
    ...(input.evidence.persistedProfileIds ?? []),
  ]);
  const completedSourceIds = new Set(
    input.migration?.completedSources.map((outcome) => outcome.sourceProfileId) ?? [],
  );
  const migratableIds = new Set<string>(PROVIDER_MIGRATION_SOURCE_PROFILE_IDS);
  return DEFAULT_BUILT_IN_BACKEND_PROFILES
    .filter((profile) => {
      if (profile.authMode === 'machineLogin') return false;
      if (!evidenceIds.has(profile.id)) return false;
      if (migratableIds.has(profile.id) && completedSourceIds.has(profile.id)) return false;
      return true;
    })
    .map(projectHistoricalBuiltInAiLaunchProfileV1);
}
