import * as React from 'react';
import { registrySkillReferenceKeyV1, type RegistrySkillReferenceV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { canonicalizeProviderContributionKeyV1 } from '@happier-dev/protocol/providers/contribution-identity';
import type { ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { makeRegistryPublishedAssetPackIdV1 } from '@happier-dev/protocol/registries';

import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { useSkillRegistryMembership } from '@/sync/domains/skills/useSkillsLibrary';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useAcpCatalogData } from '@/sync/store/useAcpCatalog';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';

import { matchInstalledAssetCopy, useInstalledAssetCopies } from './storeAssetsInstalled';

const EMPTY_SERVERS = Object.freeze([]);
const EMPTY_DEFINITIONS = Object.freeze([]);
const EMPTY_CONNECTIONS: ProviderConnectionsCatalogV1['connections'] = [];
const readConnections = (snapshot: ProviderCatalogSnapshot | null) => snapshot?.data?.connections ?? EMPTY_CONNECTIONS;
const registryItemKey = (sourceId: string, itemId: string) => `${sourceId}\0${itemId}`;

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
    const copies = useInstalledAssetCopies(presented);
    return React.useCallback(item => copies.length > 0
        && matchInstalledAssetCopy(copies, makeRegistryPublishedAssetPackIdV1(item), item.version).exact, [copies]);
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
