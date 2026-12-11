import type { RemoteHostCatalogSnapshotV1, RemoteHostRecordV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import * as React from 'react';
import { observeRemoteHostCatalog } from '@/sync/engine/settings/remoteHostCatalogEngine';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { canPublishCatalogReceipt, retainCatalogRevision } from './wholeCatalogReceiptOrdering';

export type RemoteHostCatalogSnapshot = Readonly<{
    scope: ServerAccountScope;
    catalog: RemoteHostCatalogSnapshotV1;
    data: readonly RemoteHostRecordV1[] | null;
    stale: boolean;
    revision?: number | 'absent';
}>;
const snapshots = new Map<string, RemoteHostCatalogSnapshot>();
const listeners = new Set<() => void>();
let unsubscribeCredentialChange: (() => void) | null = null;

function teardownCredentialChangeSubscriptionIfEmpty(): void {
    if (snapshots.size > 0 || !unsubscribeCredentialChange) return;
    unsubscribeCredentialChange();
    unsubscribeCredentialChange = null;
}

function ensureCredentialChangeSubscription(): void {
    if (unsubscribeCredentialChange) return;
    unsubscribeCredentialChange = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        let removed = false;
        for (const [scopeKey, entry] of [...snapshots]) {
            if (!areServerProfileIdentifiersEquivalent(entry.scope.serverId, event.serverId)) continue;
            snapshots.delete(scopeKey);
            removed = true;
        }
        teardownCredentialChangeSubscriptionIfEmpty();
        if (removed) for (const listener of [...listeners]) listener();
    });
}
const OMIT_UNDEFINED_MEMBERS = Object.freeze({ omitUndefinedObjectMembers: true as const });
const loading: RemoteHostCatalogSnapshotV1 = Object.freeze({ status: 'loading' });
function publish(next: RemoteHostCatalogSnapshot): void {
    const key = serverAccountScopeKeySuffix(next.scope);
    const previous = snapshots.get(key);
    next = { ...next, revision: next.revision ?? retainCatalogRevision(next.catalog, previous?.revision) };
    if (previous && sameStrictJsonValue(previous, next)) return;
    snapshots.set(key, Object.freeze(next));
    ensureCredentialChangeSubscription();
    for (const listener of [...listeners]) listener();
}
export function subscribeRemoteHostCatalogSnapshots(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
export function getRemoteHostCatalogSnapshot(scope: ServerAccountScope | null | undefined): RemoteHostCatalogSnapshot | null {
    return scope ? snapshots.get(serverAccountScopeKeySuffix(scope)) ?? null : null;
}
export function applyAcknowledgedRemoteHostCatalog(scope: ServerAccountScope, hosts: readonly RemoteHostRecordV1[], revision: number,
    current: boolean): void {
    const previous = getRemoteHostCatalogSnapshot(scope)?.catalog;
    const cleanup = previous?.status === 'ready' || previous?.status === 'partial' ? previous.cleanup : undefined;
    applyRemoteHostCatalogSnapshot(scope, { status: 'ready', hosts, revision, diagnostics: [], ...(cleanup ? { cleanup } : {}) }, current);
}
export function beginRemoteHostCatalogLoad(scope: ServerAccountScope): void {
    publish({ scope, catalog: loading, data: getRemoteHostCatalogSnapshot(scope)?.data ?? null, stale: true });
}
export function applyRemoteHostCatalogSnapshot(scope: ServerAccountScope, catalog: RemoteHostCatalogSnapshotV1, current: boolean): void {
    if (!current || (catalog.status === 'unavailable' && catalog.reason === 'scope-retired')) return;
    const previous = getRemoteHostCatalogSnapshot(scope);
    const refused = catalog.status === 'unavailable' && (isAuthoritativeScopedSnapshotRefusalKind(catalog.reason)
        || ['account-mode-mismatch', 'account-not-found', 'account-inconsistent', 'encryption-material-unavailable'].includes(catalog.reason));
    let data = refused ? null : previous?.data ?? null;
    if (catalog.status === 'ready' || catalog.status === 'partial') {
        if (!canPublishCatalogReceipt({ current, revision: catalog.revision, retainedRevision: previous?.revision })) return;
        const byId = new Map(previous?.data?.map(host => [host.id, host]) ?? []);
        const hosts = catalog.hosts.map(host => {
            const old = byId.get(host.id);
            return old && sameStrictJsonValue(old, host, OMIT_UNDEFINED_MEMBERS) ? old : host;
        });
        data = previous?.data && hosts.length === previous.data.length
            && hosts.every((host, index) => host === previous.data![index]) ? previous.data : Object.freeze(hosts);
        catalog = { ...catalog, hosts: data };
    }
    if (previous && sameStrictJsonValue(previous.catalog, catalog, OMIT_UNDEFINED_MEMBERS)) catalog = previous.catalog;
    // Historical cleanup has its own status; it does not retire an admitted destination.
    publish({ scope, catalog, data, stale: catalog.status !== 'ready' });
}
export function invalidateRemoteHostCatalog(scope: ServerAccountScope): void { beginRemoteHostCatalogLoad(scope); }
export function invalidateRemoteHostCatalogsForServer(serverId: string): void {
    for (const snapshot of snapshots.values()) if (snapshot.scope.serverId === serverId) beginRemoteHostCatalogLoad(snapshot.scope);
}
export function resetRemoteHostCatalogSnapshotsForTests(): void {
    snapshots.clear();
    listeners.clear();
    unsubscribeCredentialChange?.();
    unsubscribeCredentialChange = null;
}

/** Exact Account selector; sibling catalog publications preserve this snapshot identity. */
export function useRemoteHostCatalogSnapshot(scope: ServerAccountScope | null | undefined): RemoteHostCatalogSnapshot | null {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const captured = React.useMemo(() => serverId && accountId ? { serverId, accountId } : null, [serverId, accountId]);
    React.useEffect(() => captured ? observeRemoteHostCatalog(captured) : undefined, [captured]);
    const read = React.useCallback(() => getRemoteHostCatalogSnapshot(captured), [captured]);
    return React.useSyncExternalStore(subscribeRemoteHostCatalogSnapshots, read, read);
}
