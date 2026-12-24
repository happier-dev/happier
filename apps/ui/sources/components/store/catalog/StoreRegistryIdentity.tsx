import * as React from 'react';
import { createStore, useStore } from 'zustand';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';

type Identity = Pick<RegistryCatalogItemSummary, 'kind' | 'sourceId' | 'itemId' | 'version' | 'title' | 'brandMark' | 'publisher'>;
const identityKey = (item: Pick<Identity, 'kind' | 'sourceId' | 'itemId'>) =>
    JSON.stringify([item.kind, item.sourceId, item.itemId]);
type IdentityIndex = ReadonlyMap<string, Identity>;
const createIdentityStore = (identities: IdentityIndex) => createStore<IdentityIndex>(() => identities);
const IdentityContext = React.createContext(createIdentityStore(new Map()));

function overlayIdentities(inherited: IdentityIndex, items: readonly Identity[]): IdentityIndex {
    if (!items.length) return inherited;
    const identities = new Map(inherited);
    for (const item of items) identities.set(identityKey(item), item);
    return identities;
}

function matchesVersion(reference: Pick<Identity, 'version'>, identity: Pick<Identity, 'version'>): boolean {
    return !reference.version || !identity.version || reference.version === identity.version;
}

/** Hydration adds listing facts without replacing an authored exact-version selection. */
export function hydrateStoreRegistryIdentity<T extends Identity>(reference: T, identity: T | undefined): T {
    if (!identity || !matchesVersion(reference, identity)) return reference;
    // An unversioned summary has no exact selection to substitute for the curated pin.
    return reference.version && !identity.version ? reference : identity;
}

/** Store identity is the admitted listing summary, shared by directory marks and the selected pane. */
export function StoreRegistryIdentityProvider(props: Readonly<{
    items: readonly Identity[];
    children: React.ReactNode;
}>): React.ReactElement {
    const inherited = useStore(React.useContext(IdentityContext));
    const index = React.useMemo(() => overlayIdentities(inherited, props.items), [inherited, props.items]);
    const [identities] = React.useState(() => createIdentityStore(index));
    React.useLayoutEffect(() => {
        identities.setState(index, true);
    }, [identities, index]);
    return <IdentityContext.Provider value={identities}>{props.children}</IdentityContext.Provider>;
}

export function useStoreRegistryIdentity(reference: MarketplaceCatalogReferenceV1 | null): Identity | null {
    const identities = React.useContext(IdentityContext);
    const key = reference?.type === 'registryItem' ? identityKey(reference) : null;
    return useStore(identities, index => {
        if (key === null || reference?.type !== 'registryItem') return null;
        const identity = index.get(key);
        // A pinned older listing must not silently borrow the current version's artwork.
        return identity && matchesVersion(reference, identity) ? identity : null;
    });
}
