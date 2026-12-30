import { useCallback } from 'react';

import { getBuiltInProfile } from '@/sync/domains/profiles/profileUtils';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionPresetName } from '@/sync/store/useAiLaunchProfiles';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import type { ProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';

import { getProfileDisplayName } from './profileDisplay';

export function useSessionPresetDisplayName(serverId: string | null | undefined, profileId: string | null | undefined): string | null {
    const account = useServerCredentialAccountScopeResolution(profileId ? serverId : null);
    return useProfileCatalogSelection(profileId && account.kind === 'bound' ? account.scope : null,
        useCallback((snapshot: ProfileCatalogSnapshot | null) => {
            if (!profileId) return null;
            const name = readSessionPresetName(snapshot, profileId);
            if (name !== null) return name;
            const builtIn = getBuiltInProfile(profileId);
            return builtIn ? getProfileDisplayName(builtIn) : null;
        }, [profileId]));
}
