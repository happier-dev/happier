import * as React from 'react';
import type { RegistryKindV1 } from '@happier-dev/protocol/registries';
import type { MarketplaceCatalogDiscoveryV1 } from '@happier-dev/protocol/marketplace';
import { useRegistryItems } from '@/registries/useRegistryItems';
import { StoreRegistryIdentityProvider } from './StoreRegistryIdentity';

const NO_SOURCES: readonly string[] = [];

function useKindIdentities(kind: RegistryKindV1, sources: ReadonlyMap<RegistryKindV1, readonly string[]>, presented: boolean) {
    const sourceIds = sources.get(kind) ?? NO_SOURCES;
    return useRegistryItems({ kind, sourceIds }, presented && sourceIds.length > 0).items;
}

/** Discover needs summary identity, never the install payload of every visible choice. */
export function StoreDiscoverRegistryIdentityScope(props: Readonly<{
    items: readonly Pick<MarketplaceCatalogDiscoveryV1['items'][number], 'reference' | 'title'>[];
    presented: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const projection = React.useMemo(() => {
        const sources = new Map<RegistryKindV1, string[]>();
        const items = props.items.flatMap(item => {
            const reference = item.reference;
            if (reference.type !== 'registryItem') return [];
            const sourceIds = sources.get(reference.kind) ?? [];
            if (!sourceIds.includes(reference.sourceId)) sourceIds.push(reference.sourceId);
            sources.set(reference.kind, sourceIds);
            return [{ ...reference, title: item.title }];
        });
        return { sources, items };
    }, [props.items]);
    // Fixed hook order across REGISTRY_KINDS_V1 flattens K+1 nested providers into a single Context provider.
    const skill = useKindIdentities('skill', projection.sources, props.presented);
    const mcpServer = useKindIdentities('mcpServer', projection.sources, props.presented);
    const agent = useKindIdentities('agent', projection.sources, props.presented);
    const plugin = useKindIdentities('plugin', projection.sources, props.presented);
    const app = useKindIdentities('app', projection.sources, props.presented);
    const starter = useKindIdentities('starter', projection.sources, props.presented);
    const browserExtension = useKindIdentities('browserExtension', projection.sources, props.presented);
    const theme = useKindIdentities('theme', projection.sources, props.presented);
    const pet = useKindIdentities('pet', projection.sources, props.presented);
    const designSystem = useKindIdentities('designSystem', projection.sources, props.presented);
    const asset = useKindIdentities('asset', projection.sources, props.presented);
    const allItems = React.useMemo(
        () => [
            ...projection.items,
            ...skill,
            ...mcpServer,
            ...agent,
            ...plugin,
            ...app,
            ...starter,
            ...browserExtension,
            ...theme,
            ...pet,
            ...designSystem,
            ...asset,
        ],
        [projection.items, skill, mcpServer, agent, plugin, app, starter, browserExtension, theme, pet, designSystem, asset],
    );
    return <StoreRegistryIdentityProvider items={allItems}>{props.children}</StoreRegistryIdentityProvider>;
}
