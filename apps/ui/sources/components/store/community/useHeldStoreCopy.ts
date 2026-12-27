import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { STORE_COPY_UPDATE_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { readStoreArtifactCopyLineageV1, isWave2CommunityPayloadV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';

import { useDestinationGlobalParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { readStoreCopyRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useStorage } from '@/sync/domains/state/storageStore';

type HeldStoreCopy = Readonly<{ artifactId: string; version: string }>;

const NO_KINDS: readonly string[] = Object.freeze([]);
export const heldCopyScope = { settingsScope: true, artifacts: true, artifactsLoaded: true,
    artifactInventoryKindsLoaded: true, artifactInventoryKindsPartial: true } satisfies StorageSubscriptionScope;
export const noSubscription = {} satisfies StorageSubscriptionScope;

/** Where the Account's own document came from in the Store; its header says it, so no body is read. */
export function readStoreCopySource(artifact: DecryptedArtifact) {
    const lineage = readStoreArtifactCopyLineageV1(artifact.rawHeader);
    return lineage && lineage.memberKey === undefined ? lineage.source : null;
}

/**
 * The Account's own copy of the open listing: at this version its button opens it, at an earlier one it updates it, so
 * nobody adds a second one by accident. When Updates opened the listing for one copy it is that one or none, and
 * `resolving` until it is read; otherwise, with several copies, the one at this version.
 */
export function useHeldStoreCopy(item: RegistryItemV1 | null, enabled: boolean): Readonly<{ copy: HeldStoreCopy | null; resolving: boolean }> {
    const payload = item?.payload;
    const updatable = enabled && payload && isWave2CommunityPayloadV1(payload)
        && STORE_COPY_UPDATE_ARTIFACT_KINDS_V1.includes(payload.artifactKind) ? payload : null;
    const reviewed = useDestinationGlobalParamsSelector(readStoreCopyRoute);
    const kinds = React.useMemo(() => updatable ? [updatable.artifactKind] : NO_KINDS, [updatable?.artifactKind]);
    const held = useStorage(useShallow(state => {
        if (!item || !updatable) return { loaded: false, artifactId: null, version: null };
        const loaded = isArtifactInventoryReady(state, kinds);
        let current: HeldStoreCopy | null = null;
        let earlier: HeldStoreCopy | null = null;
        for (const artifact of Object.values(state.artifacts)) {
            if (artifact.rawHeader?.kind !== updatable.artifactKind || !readArtifactAccessCapabilities(artifact).isOwner) continue;
            const source = readStoreCopySource(artifact);
            if (source?.sourceId !== item.summary.sourceId || source.itemId !== item.summary.itemId) continue;
            const copy = { artifactId: artifact.id, version: source.version };
            if (artifact.id === reviewed) return { loaded, ...copy };
            if (source.version === updatable.version) current ??= copy;
            else earlier ??= copy;
        }
        const copy = reviewed ? null : current ?? earlier;
        return { loaded, artifactId: copy?.artifactId ?? null, version: copy?.version ?? null };
    }), updatable ? heldCopyScope : noSubscription);
    const { failed } = useArtifactInventoryRead(updatable !== null && !held.loaded, kinds);
    const { artifactId, version } = held;
    const resolving = updatable !== null && reviewed !== null && artifactId === null && !held.loaded && !failed;
    return React.useMemo(() => ({ copy: artifactId && version ? { artifactId, version } : null, resolving }), [artifactId, version, resolving]);
}
