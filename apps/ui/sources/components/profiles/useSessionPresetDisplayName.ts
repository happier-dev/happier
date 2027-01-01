import { useCallback } from 'react';

import { getBuiltInProfile } from '@/sync/domains/profiles/profileUtils';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { readSessionOwnerMetadataStartProvenance } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSavedSessionPreset, readSessionPresetName } from '@/sync/store/useAiLaunchProfiles';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import type { ProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { t } from '@/text';

import { getProfileDisplayName } from './profileDisplay';

type StartProvenance = ReturnType<typeof readSessionOwnerMetadataStartProvenance>;
type SavedPreset = NonNullable<ReturnType<typeof readSavedSessionPreset>>;

/** Only versions both sides name are compared: a Preset saved in another way since then says nothing. */
function startedWithEarlierVersion(started: NonNullable<StartProvenance>['profileRevision'], now: SavedPreset): boolean {
    const pairs = [
        [started?.record, now.profileRecordRevision],
        [started?.artifact?.headerVersion, now.revision?.headerVersion],
        [started?.artifact?.bodyVersion, now.revision?.bodyVersion],
    ].filter((pair): pair is [number, number] => pair[0] !== undefined && pair[1] !== undefined);
    return pairs.some(([then, current]) => then < current) && pairs.every(([then, current]) => then <= current);
}

/** Today's name of a Session's Preset. With `startedWith`, it says when the Session started with an earlier version of it. */
export function useSessionPresetDisplayName(serverId: string | null | undefined, profileId: string | null | undefined,
    startedWith?: StartProvenance): string | null {
    const started = startedWith && startedWith.profileId === profileId ? startedWith.profileRevision : undefined;
    const account = useServerCredentialAccountScopeResolution(profileId ? serverId : null);
    return useProfileCatalogSelection(profileId && account.kind === 'bound' ? account.scope : null,
        useCallback((snapshot: ProfileCatalogSnapshot | null) => {
            if (!profileId) return null;
            const name = readSessionPresetName(snapshot, profileId);
            if (name !== null) {
                const saved = started ? readSavedSessionPreset(snapshot, profileId) : null;
                return saved && startedWithEarlierVersion(started, saved) ? t('sessionInfo.presetEarlierVersion', { name }) : name;
            }
            const builtIn = getBuiltInProfile(profileId);
            return builtIn ? getProfileDisplayName(builtIn) : null;
        }, [profileId, started]));
}
