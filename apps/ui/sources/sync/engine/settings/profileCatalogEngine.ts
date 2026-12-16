import { parseProfilePhysicalKey, PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, PROFILE_TRANSFER_ACCOUNT_KV_KEY } from '@happier-dev/protocol/profiles/profileRecordV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { readProfileCatalogProjection } from '@/sync/api/account/apiProfileCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { homeAccountChangeRowsAlreadyHeld } from '@/sync/runtime/orchestration/homeAccountChange';
import { subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { homeAccountChangeAffectsProfileCatalog } from '@/sync/runtime/orchestration/changesPlanner';
import { applyProfileCatalogSnapshot, beginProfileCatalogLoad, getProfileCatalogSnapshot,
    invalidateProfileCatalog, invalidateProfileCatalogsForServer } from '@/sync/store/settings/profileCatalogSnapshot';

type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;
const targetFor = (scope: ServerAccountScope): Target => ({ key: `profiles:${serverAccountScopeKeySuffix(scope)}`, serverId: scope.serverId, scope });
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ scope }, context) => {
        beginProfileCatalogLoad(scope);
        return context.readWithMaintenance<Awaited<ReturnType<typeof readProfileCatalogProjection>>>({
            read: publication => readProfileCatalogProjection(scope, undefined, publication),
            publish: (result, current, isAccountCurrent) => {
                applyProfileCatalogSnapshot(scope, result.catalog, isAccountCurrent?.() ?? current, result.artifactsById, result, current);
            },
            getPublication: () => getProfileCatalogSnapshot(scope),
        });
    },
    shouldLoadOnObserve: ({ scope }) => {
        const snapshot = getProfileCatalogSnapshot(scope);
        return !snapshot || snapshot.stale;
    },
    invalidateServer: invalidateProfileCatalogsForServer,
    invalidateTarget: ({ scope }) => invalidateProfileCatalog(scope),
    // Reuse the planner's exact decision or its conservative kind-only projection.
    matchesWake: homeAccountChangeAffectsProfileCatalog,
    prepareWake: (event, { scope }) => {
        const snapshot = getProfileCatalogSnapshot(scope);
        if (snapshot?.stale || snapshot?.catalog.status !== 'ready'
            || event.changeKinds?.every(kind => kind === 'account') !== true) return true;
        const { catalog } = snapshot;
        return !homeAccountChangeRowsAlreadyHeld(event,
            key => key === PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY || key === PROFILE_TRANSFER_ACCOUNT_KV_KEY
                || parseProfilePhysicalKey(key) !== null,
            key => {
                if (key === PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY) {
                    return typeof catalog.referenceGuardRevision === 'number' ? catalog.referenceGuardRevision : undefined;
                }
                const id = parseProfilePhysicalKey(key);
                return catalog.records.find(row => row.record.id === id)?.revision
                    ?? catalog.tombstones?.find(row => row.id === id)?.revision;
            });
    },
    onCredentialMutation: (_event, { scope }) => {
        applyProfileCatalogSnapshot(scope, { status: 'unavailable', reason: 'unauthorized' }, true);
        return true;
    },
});
export function observeProfileCatalog(scope: ServerAccountScope): () => void { return loader.observe(targetFor(scope)); }
export function refreshProfileCatalog(scope: ServerAccountScope): Promise<void> { return loader.refresh(targetFor(scope)); }
export function invalidateProfileCatalogProjection(scope: ServerAccountScope): Promise<void> { return loader.invalidate(targetFor(scope)); }
export function resetProfileCatalogEngineForTests(): void { loader.resetForTests(); }
