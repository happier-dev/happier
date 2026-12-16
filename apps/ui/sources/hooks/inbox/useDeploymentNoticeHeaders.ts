import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { deploymentNoticeIndexedKindV1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { doesArtifactInventorySelectionMatchHeader, isArtifactInventoryLoaded, isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readAccountNoticeListHeader, type AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { selectArtifactInventoryIds } from '@/sync/store/domains/artifactInventoryIndex';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

const NO_KINDS: readonly string[] = Object.freeze([]);
const NO_NOTICES: readonly AccountNoticeArtifact[] = Object.freeze([]);
const EMPTY_NOTICE_ROWS: readonly DecryptedArtifact[] = Object.freeze([]);
const EMPTY_NOTICE_IDS: readonly string[] = Object.freeze([]);
const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const NOTICE_INDEX_SCOPE: StorageSubscriptionScope = Object.freeze({
    profileScope: true,
    artifactInventoryIndex: true,
});

/** Acquire the existing notice/page association from the Artifact owner, without opening bodies. */
export function useDeploymentNoticeHeaders(scope: ServerAccountScope | null, environmentId: string | null,
    active: boolean, deploymentId?: string) {
    const account = useAccountSettingsScope();
    const admitted = active && scope !== null && areServerAccountScopesEqual(account, scope) && environmentId !== null;
    const selection = React.useMemo(() => admitted && environmentId !== null
        ? [deploymentNoticeIndexedKindV1(environmentId, deploymentId)] : NO_KINDS, [admitted, environmentId, deploymentId]);
    const { failed, retry } = useArtifactInventoryRead(admitted, selection);
    const candidateIds = useStorage(useShallow(state => admitted && areServerAccountScopesEqual(state.profileScope, scope)
        ? selectArtifactInventoryIds(state.artifactInventoryIndex, selection) : EMPTY_NOTICE_IDS),
        admitted ? NOTICE_INDEX_SCOPE : EMPTY_STORAGE_SCOPE);
    const candidateScope = React.useMemo<StorageSubscriptionScope>(() => !admitted ? EMPTY_STORAGE_SCOPE
        : candidateIds.length > 0 ? { profileScope: true, artifacts: candidateIds } : { profileScope: true },
        [admitted, candidateIds]);
    const rows = useStorage(useShallow(state => {
        if (!admitted || !areServerAccountScopesEqual(state.profileScope, scope) || candidateIds.length === 0) return EMPTY_NOTICE_ROWS;
        const matched: DecryptedArtifact[] = [];
        for (const id of candidateIds) {
            const artifact = state.artifacts[id];
            if (!artifact || !doesArtifactInventorySelectionMatchHeader(selection, artifact.rawHeader ?? artifact.header ?? {})) continue;
            matched.push(artifact);
        }
        return matched.length === 0 ? EMPTY_NOTICE_ROWS : matched;
    }), candidateScope);
    const membership = useStorage(state => !admitted || !areServerAccountScopesEqual(state.profileScope, scope) ? 'idle'
        : isArtifactInventoryLoaded(state, selection) ? 'ready' : isArtifactInventoryReady(state, selection) ? 'partial' : 'loading',
        admitted ? undefined : EMPTY_STORAGE_SCOPE);
    const items = React.useMemo(() => {
        if (!scope || rows.length === 0) return NO_NOTICES;
        return rows.flatMap(artifact => {
            if (artifact.sourceServerId !== scope.serverId) return [];
            const header = readAccountNoticeListHeader(artifact, scope.accountId);
            if (!header || header.source.kind !== 'host' || header.source.topic !== 'service_health'
                || !header.page || !('kind' in header.page)) return [];
            const environment = header.page.environment;
            return environment?.environmentId === environmentId && areServerProfileIdentifiersEquivalent(environment.serverId, scope.serverId)
                ? [{ artifact, header }] : [];
        }).sort((a, b) => b.artifact.updatedAt - a.artifact.updatedAt || a.artifact.id.localeCompare(b.artifact.id));
    }, [rows, scope?.serverId, scope?.accountId, environmentId]);
    return { items, membership, failed, retry };
}
