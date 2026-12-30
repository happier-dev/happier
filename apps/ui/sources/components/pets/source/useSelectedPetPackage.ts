import * as React from 'react';

import {
    BUILT_IN_PET_IDS,
    DEFAULT_BUILT_IN_PET_ID,
} from '@/components/pets/builtIns/builtInPetRegistry';
import {
    resolveSelectedPetPackage,
    type ResolveSelectedPetPackageResult,
    type SelectedPetPackageSource,
} from '@/components/pets/source/resolveSelectedPetPackage';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useStorage, useLocalSetting, usePeripheralFeedDemand, useSetting } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

const EMPTY_PET_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});

export function useSelectedPetPackage(): ResolveSelectedPetPackageResult {
    const petsEnabled = useSetting('petsEnabled');
    const petsSelectedPetRef = useSetting('petsSelectedPetRef');
    const petsEnabledOverride = useLocalSetting('petsEnabledOverride');
    const petsSelectedPetOverride = useLocalSetting('petsSelectedPetOverride');
    const selectedAccountPetId = petsSelectedPetRef.kind === 'accountPet'
        ? petsSelectedPetRef.accountPetId
        : null;
    const accountPetScope = React.useMemo<StorageSubscriptionScope>(
        () => (selectedAccountPetId ? { accountPetsById: [selectedAccountPetId] } : EMPTY_PET_STORAGE_SCOPE),
        [selectedAccountPetId],
    );
    const selectAccountPet = React.useCallback(
        (state: StorageState) => (selectedAccountPetId ? state.accountPetsById[selectedAccountPetId] : undefined),
        [selectedAccountPetId],
    );
    const accountPet = useStorage(selectAccountPet, accountPetScope);
    const selectedLocalPetSourceKey = petsSelectedPetOverride.kind === 'detectedCodexHome'
        || petsSelectedPetOverride.kind === 'happierManagedLocal'
        ? petsSelectedPetOverride.sourceKey
        : null;
    const localPetSourceScope = React.useMemo<StorageSubscriptionScope>(
        () => (selectedLocalPetSourceKey ? { localPetSourcesBySourceKey: [selectedLocalPetSourceKey] } : EMPTY_PET_STORAGE_SCOPE),
        [selectedLocalPetSourceKey],
    );
    const selectLocalPetSource = React.useCallback(
        (state: StorageState) => (selectedLocalPetSourceKey ? state.localPetSourcesBySourceKey[selectedLocalPetSourceKey] : undefined),
        [selectedLocalPetSourceKey],
    );
    const localPetSource = useStorage(selectLocalPetSource, localPetSourceScope);
    const companionDecision = useFeatureDecision('pets.companion');
    const syncDecision = useFeatureDecision('pets.sync');

    const selected = React.useMemo(() => {
        const accountPetSources = new Map<string, SelectedPetPackageSource>(
            (accountPet ? [accountPet] : []).map((pet) => [
                pet.accountPetId,
                {
                    kind: 'accountPet' as const,
                    accountPetId: pet.accountPetId,
                    sourceKey: pet.accountPetId,
                    mediaType: pet.spritesheetAssetRef.mediaType,
                    digest: pet.spritesheetAssetRef.digest,
                    spriteVersionNumber: pet.manifest.spriteVersionNumber,
                },
            ]),
        );
        const detectedCodexHomeBySourceKey = new Map<string, SelectedPetPackageSource>();
        const happierManagedLocalBySourceKey = new Map<string, SelectedPetPackageSource>();
        if (localPetSource && selectedLocalPetSourceKey) {
            const source = localPetSource;
            const entry = {
                kind: source.kind,
                sourceKey: source.sourceKey,
                mediaType: source.mediaType,
                digest: source.digest ?? undefined,
                spriteVersionNumber: source.spriteVersionNumber,
                daemonTarget: source.daemonTarget,
            };
            if (source.kind === 'detectedCodexHome') {
                detectedCodexHomeBySourceKey.set(selectedLocalPetSourceKey, entry);
            } else {
                happierManagedLocalBySourceKey.set(selectedLocalPetSourceKey, entry);
            }
        }

        return resolveSelectedPetPackage({
            companionDecision,
            syncDecision,
            accountSettings: {
                petsEnabled,
                petsSelectedPetRef,
            },
            localSettings: {
                petsEnabledOverride,
                petsSelectedPetOverride,
            },
            sources: {
                accountPetsById: accountPetSources,
                builtInFallbackPetId: DEFAULT_BUILT_IN_PET_ID,
                builtInPetIds: BUILT_IN_PET_IDS,
                detectedCodexHomeBySourceKey,
                happierManagedLocalBySourceKey,
            },
        });
    }, [
        accountPet,
        companionDecision,
        localPetSource,
        petsEnabled,
        petsEnabledOverride,
        petsSelectedPetOverride,
        petsSelectedPetRef,
        selectedLocalPetSourceKey,
        syncDecision,
    ]);
    usePeripheralFeedDemand('accountPets', selected.source?.kind === 'accountPet'
        || (selected.fallback?.reason === 'unknown_pet_source' && selected.fallback.originalRef?.kind === 'accountPet'));
    return selected;
}
