import { ACP_CATALOG_ACCOUNT_ROW_KEY_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readAcpCatalog } from '@/sync/api/account/apiAcpCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { accountCatalogSettingsSourceChanged, accountCatalogRowWakeNeedsRead, subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { applyAcpCatalogSnapshot, beginAcpCatalogLoad, getAcpCatalogSnapshot, invalidateAcpCatalogsForServer, resolveAcpCatalogScope } from '@/sync/store/settings/acpCatalogSnapshot';

type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;
function targetFor(requestedScope: ServerAccountScope): Target {
    const scope = resolveAcpCatalogScope(requestedScope);
    return { key: `acp:${serverAccountScopeKeySuffix(scope)}`, serverId: scope.serverId, scope };
}
const publicationGuards = new Map<string, () => void>();
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope }, context) => {
        const guard = publicationGuards.get(key);
        try { guard?.(); } catch { return; }
        beginAcpCatalogLoad(scope);
        return context.readWithMaintenance<Awaited<ReturnType<typeof readAcpCatalog>>>({
            read: publication => readAcpCatalog(scope, undefined, publication),
            publish: (projection, current, isAccountCurrent) => {
                try { guard?.(); } catch { return; }
                // A wake withdraws freshness, while the captured Account can still admit display data.
                applyAcpCatalogSnapshot(scope, projection.catalog, isAccountCurrent ? isAccountCurrent() : current, projection.cleanup, !current);
            },
            getPublication: () => {
                const snapshot = getAcpCatalogSnapshot(scope);
                // A numeric CAS revision identifies the same immutable ready row
                // across overlapping demand. Withdrawal and newer receipts still
                // replace that identity, and the captured Account guards retirement.
                return snapshot?.catalog.status === 'ready' && typeof snapshot.catalog.revision === 'number'
                    ? snapshot.catalog.revision : snapshot;
            },
        });
    },
    shouldLoadOnObserve: ({ scope }) => getAcpCatalogSnapshot(scope)?.stale !== false,
    invalidateServer: invalidateAcpCatalogsForServer,
    invalidateTarget: ({ scope }) => beginAcpCatalogLoad(scope),
    matchesWake: event => event.entityIds === undefined || event.entityIds.includes(ACP_CATALOG_ACCOUNT_ROW_KEY_V1)
        || accountCatalogSettingsSourceChanged(event, ['acpCatalogSettingsV1']),
    prepareWake: (event, { scope }) => accountCatalogRowWakeNeedsRead(event, ACP_CATALOG_ACCOUNT_ROW_KEY_V1,
        getAcpCatalogSnapshot(scope)?.revision),
    onCredentialMutation: (_event, { scope }) => {
        applyAcpCatalogSnapshot(scope, { status: 'unavailable', reason: 'unauthorized' }, true);
        return true;
    },
});
export function retainAcknowledgedAcpCatalog(scope: ServerAccountScope): void {
    loader.retain(targetFor(scope)).release();
}
export function observeAcpCatalog(scope: ServerAccountScope): () => void { return loader.observe(targetFor(scope)); }
export function refreshAcpCatalog(scope: ServerAccountScope): Promise<void> { return loader.refresh(targetFor(scope)); }
export function invalidateAcpCatalogProjection(scope: ServerAccountScope): Promise<void> { return loader.invalidate(targetFor(scope)); }
export function invalidateAcpCatalogAfterAcknowledgedMutation(scope: ServerAccountScope, assertCapturedAccountCurrent: () => void): Promise<void> {
    try { assertCapturedAccountCurrent(); } catch { return Promise.resolve(); }
    const target = targetFor(scope);
    publicationGuards.set(target.key, assertCapturedAccountCurrent);
    return loader.invalidate(target).finally(() => {
        if (publicationGuards.get(target.key) === assertCapturedAccountCurrent) publicationGuards.delete(target.key);
    });
}
export function resetAcpCatalogEngineForTests(): void { loader.resetForTests(); publicationGuards.clear(); }
