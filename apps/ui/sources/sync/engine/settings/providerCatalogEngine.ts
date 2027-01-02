import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { PROVIDER_CONNECTIONS_SOURCE_ROOTS_V1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { homeAccountChangeRowsAlreadyHeld, invalidateHomeAccountReadJoins } from '@/sync/runtime/orchestration/homeAccountChange';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readProviderCatalog } from '@/sync/api/account/apiProviderCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { accountCatalogSettingsSourceChanged, subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { homeAccountChangeAffectsPrivateAccountRows } from '@/sync/runtime/orchestration/changesPlanner';
import { applyProviderCatalogSnapshot, beginProviderCatalogLoad, getProviderCatalogSnapshot,
    type ProviderCatalogCryptoAdmission } from '@/sync/store/settings/providerCatalogSnapshot';
type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;
const targetFor = (scope: ServerAccountScope): Target => ({ key: `providers:${serverAccountScopeKeySuffix(scope)}`, serverId: scope.serverId, scope });
const publicationGuards = new Map<string, () => void>();
/** Targets whose last completed read left source or history cleanup pending. */
const sourceCleanupPending = new Set<string>();
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope }, context) => {
        const guard = publicationGuards.get(key);
        try { guard?.(); } catch { return; }
        beginProviderCatalogLoad(scope);
        let cryptoAdmission: ProviderCatalogCryptoAdmission | null = null;
        return context.readWithMaintenance<Awaited<ReturnType<typeof readProviderCatalog>>>({
            read: publication => readProviderCatalog(scope, undefined, guard, { ...publication,
                sourceCleanupPending: sourceCleanupPending.has(key),
                onCryptoAdmission: admission => { cryptoAdmission = admission; },
            }),
            publish: (catalog, current) => {
                if (catalog.status === 'ready' && catalog.cleanup) {
                    if (catalog.cleanup.status === 'cleanup-pending') sourceCleanupPending.add(key);
                    else sourceCleanupPending.delete(key);
                }
                try { guard?.(); } catch { return; }
                applyProviderCatalogSnapshot(scope, catalog, current, cryptoAdmission);
            },
            getPublication: () => getProviderCatalogSnapshot(scope)?.catalog ?? null,
        });
    },
    shouldLoadOnObserve: ({ scope }) => getProviderCatalogSnapshot(scope)?.status !== 'ready',
    // Advisory wakes schedule a read without withdrawing the admitted snapshot.
    invalidateServer: () => undefined,
    invalidateTarget: ({ scope }, reason) => beginProviderCatalogLoad(scope, reason !== 'reload'),
    matchesWake: event => event.entityIds === undefined
        ? homeAccountChangeAffectsPrivateAccountRows(event)
        : accountCatalogSettingsSourceChanged(event, PROVIDER_CONNECTIONS_SOURCE_ROOTS_V1)
            || event.entityIds.includes(PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1),
    // This client's own write echoes back; its acknowledged receipt already holds that revision.
    prepareWake: (event, { scope }) => !homeAccountChangeRowsAlreadyHeld(event,
        id => id === PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, () => numericRevision(getProviderCatalogSnapshot(scope)?.revision)),
    onCredentialMutation: (_event, { scope }) => {
        applyProviderCatalogSnapshot(scope, { status: 'unavailable', reason: 'unauthorized' }, true); return true;
    },
});
export function observeProviderCatalog(scope: ServerAccountScope): () => void { return loader.observe(targetFor(scope)); }
export function retainAcknowledgedProviderCatalog(scope: ServerAccountScope): void {
    // The successful write supplies the row. Keep its change subscription without creating a reader.
    loader.retain(targetFor(scope)).release();
}
export function refreshProviderCatalog(scope: ServerAccountScope, signal?: AbortSignal): Promise<void> {
    return loader.refresh(targetFor(scope), signal);
}
export async function readProviderCatalogForAction(scope: ServerAccountScope, signal?: AbortSignal) {
    await loader.readIfNeeded(targetFor(scope), signal);
    return getProviderCatalogSnapshot(scope)?.catalog ?? { status: 'unavailable', reason: 'authority-not-confirmed' } as const;
}
export async function invalidateProviderCatalogAfterAcknowledgedMutation(scope: ServerAccountScope, assertCurrent: () => void): Promise<void> {
    try { assertCurrent(); } catch { return; }
    // The next edit must not join an older Home row read while the catalog reloads.
    // Retire that transport admission before withdrawing the catalog snapshot.
    invalidateHomeAccountReadJoins(scope.serverId);
    const target = targetFor(scope);
    publicationGuards.set(target.key, assertCurrent);
    return loader.invalidate(target).finally(() => {
        if (publicationGuards.get(target.key) === assertCurrent) publicationGuards.delete(target.key);
    });
}
export function resetProviderCatalogEngineForTests(): void { loader.resetForTests(); publicationGuards.clear(); sourceCleanupPending.clear(); }
function numericRevision(revision: number | 'absent' | undefined): number | undefined {
    return typeof revision === 'number' ? revision : undefined;
}
