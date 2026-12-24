import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { STORE_COPY_UPDATE_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { RegistryCopyLineageV1Schema, isWave2CommunityPayloadV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useStorage } from '@/sync/domains/state/storageStore';

const NO_KINDS: readonly string[] = Object.freeze([]);
export const heldCopyScope = { settingsScope: true, artifacts: true, artifactsLoaded: true,
    artifactInventoryKindsLoaded: true, artifactInventoryKindsPartial: true } satisfies StorageSubscriptionScope;
export const noSubscription = {} satisfies StorageSubscriptionScope;

/** Where the Account's own document came from in the Store; its header says it, so no body is read. */
export function readStoreCopySource(artifact: DecryptedArtifact) {
    const stored = artifact.rawHeader?.storeCopy;
    return RegistryCopyLineageV1Schema.safeParse(stored && typeof stored === 'object' && 'lineage' in stored ? stored.lineage : null)
        .data?.source ?? null;
}

/**
 * The Account's own copy of the open listing: at this version its button opens it, at an earlier one it updates it, so
 * nobody adds a second one by accident.
 */
export function useHeldStoreCopy(item: RegistryItemV1 | null, enabled: boolean): Readonly<{ artifactId: string; version: string }> | null {
    const payload = item?.payload;
    const updatable = enabled && payload && isWave2CommunityPayloadV1(payload)
        && STORE_COPY_UPDATE_ARTIFACT_KINDS_V1.includes(payload.artifactKind) ? payload : null;
    const kinds = React.useMemo(() => updatable ? [updatable.artifactKind] : NO_KINDS, [updatable?.artifactKind]);
    const held = useStorage(useShallow(state => {
        if (!item || !updatable) return { loaded: false, artifactId: null, version: null };
        const loaded = isArtifactInventoryReady(state, kinds);
        let earlier: Readonly<{ artifactId: string; version: string }> | null = null;
        for (const artifact of Object.values(state.artifacts)) {
            if (artifact.rawHeader?.kind !== updatable.artifactKind || !readArtifactAccessCapabilities(artifact).isOwner) continue;
            const source = readStoreCopySource(artifact);
            if (source?.sourceId !== item.summary.sourceId || source.itemId !== item.summary.itemId) continue;
            if (source.version === updatable.version) return { loaded, artifactId: artifact.id, version: source.version };
            earlier ??= { artifactId: artifact.id, version: source.version };
        }
        return { loaded, artifactId: earlier?.artifactId ?? null, version: earlier?.version ?? null };
    }), updatable ? heldCopyScope : noSubscription);
    useArtifactInventoryRead(updatable !== null && !held.loaded, kinds);
    const { artifactId, version } = held;
    return React.useMemo(() => artifactId && version ? { artifactId, version } : null, [artifactId, version]);
}
