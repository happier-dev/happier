import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { getHomeSettings } from '@/sync/ops/home/homeGovernanceOperations';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { isHomeAdministrationAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    applyHomeSettingsFailure,
    applyHomeSettingsProjection,
    beginHomeSettingsLoad,
    getHomeSettingsSnapshot,
    invalidateHomeSettingsSnapshot,
    invalidateHomeSettingsSnapshotsForServer,
    retireHomeSettingsSnapshot,
} from '@/sync/store/home/governance/homeSettingsSnapshots';

type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;
const targetFor = (scope: ServerAccountScope): Target => ({ key: serverAccountScopeKeySuffix(scope), serverId: scope.serverId, scope });

/** Registry reads share the existing exact-scope wake, single-flight and observer-gap lifecycle. */
const loader = createScopedSnapshotLoader<Target>({
    // Applied settings can change on an external Home restart without a feed row.
    reconnect: 'refresh',
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    async load({ scope }, context) {
        const loading = beginHomeSettingsLoad(scope);
        const outcome = await getHomeSettings({ scope, signal: context.signal });
        // A settings write can adopt a newer admitted projection while this read is in flight.
        if (context.signal.aborted || getHomeSettingsSnapshot(scope) !== loading) return;
        if (outcome.kind === 'succeeded') applyHomeSettingsProjection(scope, outcome.value, context.isCurrent());
        else applyHomeSettingsFailure(scope, outcome.failure);
    },
    shouldLoadOnObserve: ({ scope }) => {
        const current = getHomeSettingsSnapshot(scope);
        return !current || current.stale;
    },
    invalidateServer: invalidateHomeSettingsSnapshotsForServer,
    invalidateTarget: ({ scope }) => invalidateHomeSettingsSnapshot(scope),
    matchesWake: isHomeAdministrationAccountChange,
    onCredentialMutation: (event, { scope }) => {
        retireHomeSettingsSnapshot(scope);
        return event.kind === 'credentials_set';
    },
});

export function observeHomeSettings(scope: ServerAccountScope): () => void {
    return loader.observe(targetFor(scope));
}

export type HomeSettingsRefreshReason = 'reconnected';

/** Explicit refresh trails an older read; reconnect completion joins the wake owner's read. */
export async function refreshHomeSettings(scope: ServerAccountScope, reason?: HomeSettingsRefreshReason): Promise<void> {
    if (reason === 'reconnected') {
        // The consumer can receive the same synchronous wake before the loader's subscriber.
        // Join after wake delivery so the loader owns the deciding read, regardless of mount order.
        await Promise.resolve();
        return loader.refresh(targetFor(scope));
    }
    return loader.invalidate(targetFor(scope));
}

export function resetHomeSettingsEngineForTests(): void {
    loader.resetForTests();
}
