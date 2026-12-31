import * as React from 'react';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { registrySkillReferenceKeyV1, type RegistrySkillReferenceV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { canonicalizeProviderContributionKeyV1 } from '@happier-dev/protocol/providers/contribution-identity';
import type { ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { makeRegistryPublishedAssetPackIdV1 } from '@happier-dev/protocol/registries';
import { useShallow } from 'zustand/react/shallow';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import { useSkillRegistryMembership } from '@/sync/domains/skills/useSkillsLibrary';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useAcpCatalogData } from '@/sync/store/useAcpCatalog';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';

import { HELD_STORE_COPY_ARTIFACT_KINDS, heldCopyScope, noSubscription, readStoreCopySource } from '../community/useHeldStoreCopy';
import { matchInstalledAssetCopy, useInstalledAssetCopies } from './storeAssetsInstalled';

const NO_COPIES: readonly string[] = Object.freeze([]);
const EMPTY_SERVERS = Object.freeze([]);
const EMPTY_DEFINITIONS = Object.freeze([]);
const EMPTY_CONNECTIONS: ProviderConnectionsCatalogV1['connections'] = [];
const readConnections = (snapshot: ProviderCatalogSnapshot | null) => snapshot?.data?.connections ?? EMPTY_CONNECTIONS;
const registryItemKey = (sourceId: string, itemId: string) => `${sourceId}\0${itemId}`;
const copyItemKey = (kind: RegistryCatalogItemSummary['kind'], sourceId: string, itemId: string) => JSON.stringify([kind, sourceId, itemId]);

// Added is Account membership. Machine placement, reach and attention belong to
// Installed; acquiring them here wakes every catalog row for unrelated Machine arrivals.
export function useMcpAdded(presented: boolean): (item: RegistryCatalogItemSummary) => boolean {
    const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
    const native = useMcpServerCatalogForServer(scope?.serverId, presented, scope);
    const servers = native.value?.servers ?? EMPTY_SERVERS;
    const keys = React.useMemo(() => {
        const indexed = new Set<string>();
        for (const server of servers) {
            const origin = server.origin;
            if (origin?.kind === 'registry') {
                indexed.add(registryItemKey(origin.provenance.sourceId, origin.provenance.itemId));
            }
        }
        return indexed;
    }, [servers]);
    return React.useCallback(item => keys.size > 0 && keys.has(registryItemKey(item.sourceId, item.itemId)), [keys]);
}

export function useSkillAdded(presented: boolean, references: readonly RegistrySkillReferenceV1[]): (item: RegistryCatalogItemSummary) => boolean {
    const lifetime = useActiveServerAccountScopeLifetime() ?? null;
    const keys = useSkillRegistryMembership(lifetime, references, presented);
    return React.useCallback(item => keys.has(registrySkillReferenceKeyV1(item)), [keys]);
}

export function useAgentAdded(presented: boolean): (item: RegistryCatalogItemSummary) => boolean {
    const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
    const catalog = useAcpCatalogData(scope, { enabled: presented });
    const definitions = catalog?.definitions ?? EMPTY_DEFINITIONS;
    const keys = React.useMemo(() => {
        const indexed = new Set<string>();
        for (const definition of definitions) {
            const origin = definition.origin;
            if (origin?.kind === 'registry') {
                indexed.add(registryItemKey(origin.provenance.sourceId, origin.provenance.itemId));
            }
        }
        return indexed;
    }, [definitions]);
    return React.useCallback(item => keys.size > 0 && keys.has(registryItemKey(item.sourceId, item.itemId)), [keys]);
}

/** A listed pack is Added when the Account installed that version; an older copy keeps the listing's own action. */
export function useAssetPackAdded(presented: boolean): (item: RegistryCatalogItemSummary) => boolean {
    const { copies } = useInstalledAssetCopies(presented);
    return React.useCallback(item => copies.length > 0
        && matchInstalledAssetCopy(copies, makeRegistryPublishedAssetPackIdV1(item), item.version).exact, [copies]);
}

/** A Prompt, Role, design and the like is Added while the Account holds its own copy of it, whichever version that is. */
export function useCopyAdded(presented: boolean): (item: RegistryCatalogItemSummary) => boolean {
    const loaded = useStorage(state => presented && isArtifactInventoryReady(state, HELD_STORE_COPY_ARTIFACT_KINDS),
        presented ? heldCopyScope : noSubscription);
    useArtifactInventoryRead(presented && !loaded, HELD_STORE_COPY_ARTIFACT_KINDS);
    const copies = useStorage(useShallow(state => !presented ? NO_COPIES : Object.values(state.artifacts).flatMap(artifact => {
        const source = HELD_STORE_COPY_ARTIFACT_KINDS.includes(String(artifact.rawHeader?.kind)) && readArtifactAccessCapabilities(artifact).isOwner
            ? readStoreCopySource(artifact) : null;
        const kind = source ? getArtifactKindPolicyV1(artifact.rawHeader?.kind).registryKind : undefined;
        return source && kind ? [copyItemKey(kind, source.sourceId, source.itemId)] : [];
    })), presented ? heldCopyScope : noSubscription);
    return React.useCallback(item => copies.includes(copyItemKey(item.kind, item.sourceId, item.itemId)), [copies]);
}

export function useProviderAdded(presented: boolean): (contributionKey: string) => boolean {
    const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
    const connections = useProviderCatalogSelection(readConnections, scope, { enabled: presented });
    const keys = React.useMemo(() => {
        const indexed = new Set<string>();
        for (const connection of connections) {
            if (connection.source.kind === 'contribution') {
                indexed.add(canonicalizeProviderContributionKeyV1(connection.source.contributionKey));
            }
        }
        return indexed;
    }, [connections]);
    return React.useCallback(key => keys.size > 0 && keys.has(canonicalizeProviderContributionKeyV1(key)), [keys]);
}
