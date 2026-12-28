import { CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1, CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { connectedMetadataSourceNeedsCleanupV1 } from '@happier-dev/protocol/connect/connectedMetadataCatalogV1';
import { readRetainedAccountSettingsRaw } from './accountSettingsRawSnapshot';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readConnectedMetadataCatalogProjection } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { accountCatalogSettingsSourceChanged, subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { homeAccountChangeAffectsPrivateAccountRows } from '@/sync/runtime/orchestration/changesPlanner';
import { homeAccountChangeRowsAlreadyHeld } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyConnectedMetadataCatalogSnapshot, beginConnectedMetadataCatalogLoad, getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';

type CatalogDemand = 'presentation' | 'all';
type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope; displayOnly?: boolean }>;
const targetFor = (scope: ServerAccountScope): Target => ({ key: `connected-metadata:${serverAccountScopeKeySuffix(scope)}`, serverId: scope.serverId, scope });
const publicationGuards = new Map<string, () => void>();
const fullDemand = new Map<string, number>();
const presentationReads = new Set<string>();
/** Targets whose last completed read left source or history cleanup pending. */
const sourceCleanupPending = new Set<string>();
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope, displayOnly }, context) => {
        const guard = publicationGuards.get(key);
        try { guard?.(); } catch { return; }
        const presentationOnly = !fullDemand.has(key);
        if (presentationOnly) presentationReads.add(key);
        beginConnectedMetadataCatalogLoad(scope);
        await context.readWithMaintenance<Awaited<ReturnType<typeof readConnectedMetadataCatalogProjection>>>({
            read: publication => readConnectedMetadataCatalogProjection(scope, undefined, guard,
                { ...publication, presentationOnly, mayMaintain: () => !displayOnly || context.isObserved(), sourceCleanupPending: sourceCleanupPending.has(key) }),
            publish: (projection, current) => {
                if (projection.cleanup) {
                    if (projection.cleanup.status === 'cleanup-pending') sourceCleanupPending.add(key);
                    else sourceCleanupPending.delete(key);
                }
                try { guard?.(); } catch { return; }
                applyConnectedMetadataCatalogSnapshot(scope, projection, current);
            },
            getPublication: () => getConnectedMetadataCatalog(scope),
        }).finally(() => { if (presentationOnly) presentationReads.delete(key); });
    },
    shouldLoadOnObserve: ({ key, scope, displayOnly }) => {
        const snapshot = getConnectedMetadataCatalog(scope);
        const isCurrentRevision = (row: typeof snapshot.presentation | typeof snapshot.acknowledgements) =>
            row.status === 'ready' || (row.status === 'partial' && typeof row.revision === 'number');
        return !isCurrentRevision(snapshot.presentation) || (fullDemand.has(key) && !isCurrentRevision(snapshot.acknowledgements))
            || (!displayOnly && connectedMetadataSourceNeedsCleanupV1({
                rawSettings: readRetainedAccountSettingsRaw(scope), cleanupPending: sourceCleanupPending.has(key),
            }));
    },
    // Advisory wakes schedule a read without withdrawing the admitted snapshot.
    invalidateServer: () => undefined,
    invalidateTarget: ({ scope }, reason) => beginConnectedMetadataCatalogLoad(scope, reason !== 'reload'),
    matchesWake: event => event.entityIds === undefined ? homeAccountChangeAffectsPrivateAccountRows(event)
        : accountCatalogSettingsSourceChanged(event, [...CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, ...CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1])
            || event.entityIds.some(id => id === CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1
            || id === CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1),
    // This client's own write echoes back; its acknowledged receipt already holds that revision.
    prepareWake: (event, { scope }) => !homeAccountChangeRowsAlreadyHeld(event,
        id => id === CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1 || id === CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1,
        id => id === CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1 ? getConnectedMetadataCatalog(scope).presentationRevision
            : getConnectedMetadataCatalog(scope).acknowledgementsRevision)
        && event.connectedMetadataAffects !== false,
    onCredentialMutation: (_event, { scope }) => {
        applyConnectedMetadataCatalogSnapshot(scope, { presentation: { status: 'unavailable', reason: 'unauthorized' },
            acknowledgements: { status: 'unavailable', reason: 'unauthorized' } }, true);
        return true;
    },
});
function acquireFullDemand(target: Target): () => void {
    const count = fullDemand.get(target.key) ?? 0;
    fullDemand.set(target.key, count + 1);
    if (count === 0 && presentationReads.has(target.key)) void loader.invalidate(target).catch(() => undefined);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const remaining = (fullDemand.get(target.key) ?? 1) - 1;
        if (remaining === 0) fullDemand.delete(target.key);
        else fullDemand.set(target.key, remaining);
    };
}
export function observeConnectedMetadataCatalog(scope: ServerAccountScope, demand: CatalogDemand = 'all'): () => void {
    const target = targetFor(scope);
    const release = demand === 'all' ? acquireFullDemand(target) : undefined;
    const unobserve = loader.observe(target);
    return () => { unobserve(); release?.(); };
}
export function retainAcknowledgedConnectedMetadataCatalog(scope: ServerAccountScope): void {
    // The successful write supplies the row. Keep its change subscription without creating a reader.
    loader.retain(targetFor(scope)).release();
}
export async function readConnectedMetadataCatalogSnapshot(scope: ServerAccountScope, signal?: AbortSignal, demand: CatalogDemand = 'all') {
    const target = { ...targetFor(scope), displayOnly: true };
    const release = demand === 'all' ? acquireFullDemand(target) : undefined;
    const retention = loader.retain(target);
    try {
        await loader.readIfNeeded(target, signal);
        return getConnectedMetadataCatalog(scope);
    } finally { retention.release(); release?.(); }
}
export function refreshConnectedMetadataCatalog(scope: ServerAccountScope): Promise<void> {
    const target = targetFor(scope);
    const release = acquireFullDemand(target);
    return loader.refresh(target).finally(release);
}
export const loadConnectedMetadataCatalog = refreshConnectedMetadataCatalog;
export function invalidateConnectedMetadataCatalogProjection(scope: ServerAccountScope): Promise<void> {
    const target = targetFor(scope);
    const release = acquireFullDemand(target);
    return loader.invalidate(target).finally(release);
}
/** A durable receipt refreshes its captured Account without borrowing a replacement lifetime. */
export function invalidateConnectedMetadataCatalogAfterAcknowledgedMutation(scope: ServerAccountScope, assertCapturedAccountCurrent: () => void): Promise<void> {
    try { assertCapturedAccountCurrent(); } catch { return Promise.resolve(); }
    const target = targetFor(scope);
    publicationGuards.set(target.key, assertCapturedAccountCurrent);
    const release = acquireFullDemand(target);
    return loader.invalidate(target).finally(() => {
        release();
        if (publicationGuards.get(target.key) === assertCapturedAccountCurrent) publicationGuards.delete(target.key);
    });
}
export function resetConnectedMetadataCatalogEngineForTests(): void {
    loader.resetForTests(); publicationGuards.clear(); sourceCleanupPending.clear(); fullDemand.clear(); presentationReads.clear();
}
