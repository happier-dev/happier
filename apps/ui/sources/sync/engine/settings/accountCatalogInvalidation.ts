import { homeAccountChangeRowsAlreadyHeld, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { subscribeAccountEncryptionModeCacheInvalidation } from '@/sync/api/account/apiAccountEncryptionMode';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import type { ScopedSnapshotRetainedInvalidation } from '@/sync/engine/scope/scopedSnapshotLoader';

/** Retained display catalogs consume existing admission and scope-retirement signals, never connection demand. */
export function subscribeAccountCatalogInvalidation(
    { scope }: Readonly<{ scope: ServerAccountScope }>,
    handlers: ScopedSnapshotRetainedInvalidation,
): () => void {
    const unsubscribeAdmission = subscribeAccountEncryptionModeCacheInvalidation(event => {
        handlers.invalidate(event.reason === 'transport-withdrawal' ? event.reason : undefined);
    }, scope.serverId);
    const lifetime = captureActiveServerAccountScopeLifetime();
    const activeScope = selectActiveServerAccountScopeForServer(lifetime?.scope ?? null, scope.serverId);
    const retirement = lifetime && activeScope?.accountId === scope.accountId
        ? lifetime.onRetire(handlers.retire) : null;
    const unsubscribeProfiles = subscribeServerProfiles(() => {
        if (!getServerProfileById(scope.serverId)) handlers.retire();
    });
    return () => {
        unsubscribeAdmission();
        retirement?.dispose();
        unsubscribeProfiles();
    };
}

/**
 * Account Settings can still hold a catalog's older source. With the catalog's own source keys, a change that is known
 * to touch other settings only is none of its business.
 */
export function accountCatalogSettingsSourceChanged(event: HomeAccountChangeEvent, sourceKeys?: readonly string[]): boolean {
    if (event.entityIds?.includes('self') === true) return true;
    const changedKeys = event.changedAccountSettingsKeys;
    return event.settingsDocumentChange !== undefined
        && (!sourceKeys || !changedKeys || changedKeys.some(key => sourceKeys.includes(key)));
}

/** A feed receipt for the exact revision already held leaves the catalog current. */
export function accountCatalogRowWakeNeedsRead(event: HomeAccountChangeEvent, key: string, revision: number | 'absent' | undefined): boolean {
    return !homeAccountChangeRowsAlreadyHeld(event, id => id === key, () => typeof revision === 'number' ? revision : undefined);
}
