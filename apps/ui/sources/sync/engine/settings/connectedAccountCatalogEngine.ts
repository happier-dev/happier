import { parseConnectedAccountCatalogPhysicalKeyV1, type ConnectedAccountCatalogKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { homeAccountChangeRowsAlreadyHeld } from '@/sync/runtime/orchestration/homeAccountChange';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readConnectedAccountCatalog, type ConnectedAccountCatalogSourceAdmission } from '@/sync/api/account/apiConnectedAccountCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { accountCatalogSettingsSourceChanged, subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { applyConnectedAccountCatalogSnapshot, beginConnectedAccountCatalogLoad, getConnectedAccountCatalogSnapshot } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
type Target = ScopedLoadTarget & ConnectedAccountCatalogSourceAdmission & Readonly<{ scope: ServerAccountScope; catalogKey: ConnectedAccountCatalogKeyV1 }>;
const targetFor = (scope: ServerAccountScope, catalogKey: ConnectedAccountCatalogKeyV1,
    sourceAdmission?: ConnectedAccountCatalogSourceAdmission): Target => ({
    key: `connected-account:${serverAccountScopeKeySuffix(scope)}:${catalogKey}`, serverId: scope.serverId, scope, catalogKey,
    ...(catalogKey === 'purposes' && sourceAdmission?.sourceMachineId?.trim()
        ? { sourceMachineId: sourceAdmission.sourceMachineId.trim() } : {}),
});
const publicationGuards = new Map<string, () => void>();
/** Targets whose last completed read left source or history cleanup pending. */
const sourceCleanupPending = new Set<string>();
type PendingSourceRead = { readonly machineId: string; attempted: boolean };
/** Source-bearing observations waiting for the current read to decide the row. */
const pendingSourceReads = new Map<string, PendingSourceRead>();
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope, catalogKey, sourceMachineId }, context) => {
        const guard = publicationGuards.get(key);
        try { guard?.(); } catch { return; }
        // A genuine wake may already have scheduled the read that can carry the selection.
        const source = pendingSourceReads.get(key);
        if (source) source.attempted = true;
        beginConnectedAccountCatalogLoad(scope, catalogKey);
        return context.readWithMaintenance<Awaited<ReturnType<typeof readConnectedAccountCatalog>>>({
            read: publication => readConnectedAccountCatalog(scope, catalogKey, undefined, guard,
                { ...publication, sourceCleanupPending: sourceCleanupPending.has(key) }, { sourceMachineId: source?.machineId ?? sourceMachineId }),
            publish: (catalog, current) => {
                if (catalog.status === 'ready' && catalog.cleanup) {
                    if (catalog.cleanup.status === 'cleanup-pending') sourceCleanupPending.add(key);
                    else sourceCleanupPending.delete(key);
                }
                try { guard?.(); } catch { return; }
                applyConnectedAccountCatalogSnapshot(scope, catalogKey, catalog, current);
            },
            getPublication: () => getConnectedAccountCatalogSnapshot(scope, catalogKey),
        });
    },
    shouldLoadOnObserve: ({ scope, catalogKey }) => getConnectedAccountCatalogSnapshot(scope, catalogKey)?.status !== 'ready',
    // Advisory wakes schedule a read without withdrawing the admitted snapshot.
    invalidateServer: () => undefined,
    invalidateTarget: ({ scope, catalogKey }, reason) => beginConnectedAccountCatalogLoad(scope, catalogKey, reason !== 'reload'),
    matchesWake: event => event.entityIds === undefined || accountCatalogSettingsSourceChanged(event)
        || event.entityIds.some(id => parseConnectedAccountCatalogPhysicalKeyV1(id) !== null),
    prepareWake: (event, { scope, catalogKey }) => (event.entityIds === undefined || accountCatalogSettingsSourceChanged(event)
        || event.entityIds.some(id => parseConnectedAccountCatalogPhysicalKeyV1(id) === catalogKey))
        // This client's own write echoes back; its acknowledged receipt already holds that revision.
        && !homeAccountChangeRowsAlreadyHeld(event, id => parseConnectedAccountCatalogPhysicalKeyV1(id) === catalogKey,
            () => {
                const held = getConnectedAccountCatalogSnapshot(scope, catalogKey);
                return held && 'revision' in held ? numericRevision(held.revision) : undefined;
            }),
    onCredentialMutation: (_event, { scope, catalogKey }) => {
        applyConnectedAccountCatalogSnapshot(scope, catalogKey, { status: 'unavailable', reason: 'unauthorized' }, true);
        return true;
    },
});
export function observeConnectedAccountCatalog(scope: ServerAccountScope, key: ConnectedAccountCatalogKeyV1,
    sourceAdmission?: ConnectedAccountCatalogSourceAdmission): () => void {
    const target = targetFor(scope, key, sourceAdmission);
    const incumbent = getConnectedAccountCatalogSnapshot(scope, key);
    const pendingSource = pendingSourceReads.get(target.key);
    if (target.sourceMachineId && incumbent?.status !== 'ready' && pendingSource?.machineId !== target.sourceMachineId) {
        const source: PendingSourceRead = { machineId: target.sourceMachineId, attempted: false };
        pendingSourceReads.set(target.key, source);
        const read = incumbent?.status === 'loading' && !pendingSource
            ? finishPurposesReadWithSource(target, source)
            : loader.invalidate(target);
        void read.catch(() => {}).finally(() => {
            if (pendingSourceReads.get(target.key) === source) pendingSourceReads.delete(target.key);
        });
    }
    return loader.observe(target);
}

async function finishPurposesReadWithSource(target: Target, source: PendingSourceRead): Promise<void> {
    const retained = loader.retain(target);
    try {
        // A selected Machine supplies Agent authority for source activation.
        // Let the generic read settle first because a ready row already supplies authority.
        await loader.refresh(target);
        if (!source.attempted && retained.isRetained() && pendingSourceReads.get(target.key) === source
            && getConnectedAccountCatalogSnapshot(target.scope, target.catalogKey)?.status !== 'ready') {
            await loader.invalidate(target);
        }
    } finally {
        retained.release();
    }
}
export function retainAcknowledgedConnectedAccountCatalog(scope: ServerAccountScope, key: ConnectedAccountCatalogKeyV1): void {
    // The successful write supplies the row. Keep its change subscription without creating a reader.
    loader.retain(targetFor(scope, key)).release();
}
export function refreshConnectedAccountCatalog(scope: ServerAccountScope, key: ConnectedAccountCatalogKeyV1,
    sourceAdmission?: ConnectedAccountCatalogSourceAdmission): Promise<void> { return loader.refresh(targetFor(scope, key, sourceAdmission)); }
export function invalidateConnectedAccountCatalogProjection(scope: ServerAccountScope, key: ConnectedAccountCatalogKeyV1): Promise<void> { return loader.invalidate(targetFor(scope, key)); }
export function invalidateConnectedAccountCatalogAfterAcknowledgedMutation(scope: ServerAccountScope, key: ConnectedAccountCatalogKeyV1,
    assertCapturedAccountCurrent: () => void): Promise<void> {
    try { assertCapturedAccountCurrent(); } catch { return Promise.resolve(); }
    const target = targetFor(scope, key);
    publicationGuards.set(target.key, assertCapturedAccountCurrent);
    return loader.invalidate(target).finally(() => {
        if (publicationGuards.get(target.key) === assertCapturedAccountCurrent) publicationGuards.delete(target.key);
    });
}
export function resetConnectedAccountCatalogEngineForTests(): void { loader.resetForTests(); publicationGuards.clear(); sourceCleanupPending.clear(); pendingSourceReads.clear(); }
function numericRevision(revision: number | 'absent' | undefined): number | undefined {
    return typeof revision === 'number' ? revision : undefined;
}
