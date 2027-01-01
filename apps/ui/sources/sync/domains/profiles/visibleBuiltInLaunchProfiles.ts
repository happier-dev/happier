import { listBuiltInSessionPresets, resolveVisibleBuiltInAiLaunchProfilesV1 } from '@happier-dev/protocol/profiles/visibilityV1';
import type { AIBackendProfile } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import type { ProviderSettingsMigrationStateV1 } from '@happier-dev/protocol/providers/settings/v1';
import { projectAiLaunchProfileForLegacyUi } from './aiLaunchProfileCollection';

type VisibleBuiltInLaunchProfile = AIBackendProfile
    & Pick<LaunchProfileV2, 'preferredAgentTargetKey' | 'startsAs' | 'settings' | 'toolCalls'>;

/** UI adapter over the protocol-owned post-demotion evidence policy. */
export function resolveVisibleBuiltInLaunchProfiles(input: Readonly<{
    lastUsedProfile: string | null;
    favoriteProfileIds: readonly string[];
    profileEnabledById: Readonly<Record<string, boolean>>;
    secretBindingsByProfileId: Readonly<Record<string, Readonly<Record<string, string>>>>;
    migration?: ProviderSettingsMigrationStateV1;
}>): VisibleBuiltInLaunchProfile[] {
    const retained = resolveVisibleBuiltInAiLaunchProfilesV1({
        evidence: {
            lastUsedProfile: input.lastUsedProfile,
            favoriteProfileIds: input.favoriteProfileIds,
            profileEnabledById: input.profileEnabledById,
            secretBindingsByProfileId: input.secretBindingsByProfileId,
        },
        migration: input.migration,
    });
    return [...listBuiltInSessionPresets().map(projectAiLaunchProfileForLegacyUi), ...retained];
}
