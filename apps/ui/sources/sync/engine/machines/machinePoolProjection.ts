import { getCachedServerFeaturesSnapshot, retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import {
    captureActiveServerAccountScopeLifetime,
    selectActiveServerAccountScopeForServer,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { createScopedSnapshotLoader } from '@/sync/engine/scope/scopedSnapshotLoader';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { refreshMachinePools } from '@/sync/ops/machinePools';
import { isHomeAdministrationAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

type MachinePoolProjectionTarget = Readonly<{
    key: string;
    serverId: string;
    forceFeatures: boolean;
}>;

const forceFeatureRefreshByServerId = new Set<string>();

// The Pool store, credentials and Actions key a Home by its portable scope id; callers may pass the
// local profile id, so every entry point resolves to the scope id before keying the loader.
const targetFor = (serverIdRaw: string, forceFeatures: boolean): MachinePoolProjectionTarget => {
    const serverId = resolveServerProfileScopeIdForIdentifier(serverIdRaw) || serverIdRaw;
    return { key: serverId, serverId, forceFeatures };
};

const loader = createScopedSnapshotLoader<MachinePoolProjectionTarget>({
    // Focused Pool writes already refresh this owner through the awaited change planner.
    // Preserve Account/configuration and content-free recovery wakes without also replaying
    // every unrelated exact page (or issuing a second refresh for the same Pool write).
    matchesWake: event => isHomeAdministrationAccountChange(event)
        || event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true,
    load: async (target, context) => {
        const forceFeaturesRequested = forceFeatureRefreshByServerId.delete(target.serverId);
        const forceFeatures = target.forceFeatures || forceFeaturesRequested;
        if (forceFeatures) {
            // Features are the Home's answer for this connection: only an unready answer is read again.
            const featureSnapshot = await retryServerFeaturesSnapshot({ serverId: target.serverId });
            const decision = resolveRuntimeFeatureDecisionFromSnapshot({
                featureId: 'machines.pools', settings: storage.getState().settings, snapshot: featureSnapshot,
            });
            // A failed probe leaves this change pending for the next checkpoint replay.
            if (decision?.state === 'unknown') throw new Error(decision.blockerCode, { cause: decision });
            // Missing, malformed and disabled feature state fails closed. Wakes may discover a
            // newly enabled Home, but never send an unsupported Pool Action speculatively.
            if (decision?.state !== 'enabled') return;
            // Discovery can outlast the last observer; the next observer reads the Pools itself.
            if (!context.isCurrent()) return;
        }
        await refreshMachinePools(target.serverId);
        if (!context.isCurrent()) {
            // The answer remains useful as last-known data, but a mutation landed after the request
            // began. Keep it inert until the loader-owned trailing request publishes current rows.
            storage.getState().setMachinePoolListStatus(target.serverId, 'loading');
        }
    },
    shouldLoadOnObserve: (target) => {
        const snapshot = getCachedServerFeaturesSnapshot({ serverId: target.serverId });
        if (
            !snapshot
            || resolveRuntimeFeatureDecisionFromSnapshot({
                featureId: 'machines.pools', settings: storage.getState().settings, snapshot,
            })?.state !== 'enabled'
        ) return false;
        const state = storage.getState();
        return !Array.isArray(state.machinePoolListByServerId[target.serverId])
            || state.machinePoolListStatusByServerId[target.serverId] !== 'idle';
    },
    subscribeRetainedInvalidation: (target, handlers) => {
        const activeScope = selectActiveServerAccountScopeForServer(
            captureActiveServerAccountScopeLifetime()?.scope ?? null,
            target.serverId,
        );
        const accountId = activeScope?.accountId
            ?? storage.getState().machinePoolAccountIdByServerId[target.serverId]
            ?? '';
        return subscribeAccountCatalogInvalidation(
            { scope: activeScope ?? { serverId: target.serverId, accountId } },
            handlers,
        );
    },
    retainFiniteReads: false,
    invalidateServer: (serverId) => {
        storage.getState().setMachinePoolListStatus(serverId, 'loading');
    },
    invalidateTarget: (target) => {
        storage.getState().setMachinePoolListStatus(target.serverId, 'loading');
    },
    onCredentialMutation: (event, target) => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, target.serverId)) return false;
        if (event.kind === 'credentials_removed') {
            // Keep this Account's last-known rows for continuity while withdrawing selection.
            storage.getState().setMachinePoolListStatus(target.serverId, 'signedOut');
            return false;
        }
        // A replacement can select another Account on this Home. Remove the previous Account's
        // private definitions before resolving the new credential through the same loader.
        storage.getState().clearMachinePoolsForServer(target.serverId);
        storage.getState().setMachinePoolListStatus(target.serverId, 'loading');
        forceFeatureRefreshByServerId.add(target.serverId);
        return true;
    },
});

export function observeMachinePoolProjection(serverIdRaw: string): () => void {
    const serverId = serverIdRaw.trim();
    return serverId ? loader.observe(targetFor(serverId, true)) : () => {};
}

/**
 * Explicit command/action invalidation. Unlike a user retry, this guarantees a trailing request
 * when the invalidation lands during an older request, so a change checkpoint cannot acknowledge
 * the pre-change projection.
 */
export function invalidateMachinePoolProjection(
    serverIdRaw: string,
    options: Readonly<{ forceFeatures?: boolean }> = {},
): Promise<void> {
    const serverId = serverIdRaw.trim();
    if (!serverId) return Promise.resolve();
    const target = targetFor(serverId, options.forceFeatures === true);
    if (options.forceFeatures) forceFeatureRefreshByServerId.add(target.serverId);
    return loader.invalidate(target);
}

/** Observation-time hydration and user retry join an already current in-flight request. */
export function refreshMachinePoolProjection(serverIdRaw: string): Promise<void> {
    const serverId = serverIdRaw.trim();
    return serverId ? loader.refresh(targetFor(serverId, false)) : Promise.resolve();
}

export function resetMachinePoolProjectionForTests(): void {
    loader.resetForTests();
    forceFeatureRefreshByServerId.clear();
}
