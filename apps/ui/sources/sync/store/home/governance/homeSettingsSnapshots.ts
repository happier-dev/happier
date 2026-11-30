import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { retainDeep, retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';

export type HomeSettingsSnapshot = Readonly<{
    scope: ServerAccountScope;
    settings: HomeSettingsProjectionV1 | null;
    loading: boolean;
    failure: HomeActionFailure | null;
    stale: boolean;
}>;

const snapshots = new Map<string, HomeSettingsSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const adoptionListeners = new Map<string, Set<() => void>>();

export function getHomeSettingsSnapshot(scope: ServerAccountScope): HomeSettingsSnapshot | null {
    return snapshots.get(serverAccountScopeKeySuffix(scope)) ?? null;
}

export function subscribeHomeSettingsSnapshots(scope: ServerAccountScope, listener: () => void): () => void {
    return subscribeScoped(listeners, scope, listener);
}

function publish(snapshot: HomeSettingsSnapshot): HomeSettingsSnapshot {
    Object.freeze(snapshot);
    const key = serverAccountScopeKeySuffix(snapshot.scope);
    snapshots.set(key, snapshot);
    for (const listener of [...listeners.get(key) ?? []]) listener();
    return snapshot;
}

export function beginHomeSettingsLoad(scope: ServerAccountScope): HomeSettingsSnapshot {
    const previous = getHomeSettingsSnapshot(scope);
    return publish({ scope, settings: previous?.settings ?? null, loading: true, failure: null, stale: previous?.stale ?? false });
}

function retainEqualSettingsProjection(previous: HomeSettingsProjectionV1, incoming: HomeSettingsProjectionV1): HomeSettingsProjectionV1 {
    const entries = retainKeyedRows(previous.entries, incoming.entries, entry => entry.key, { freeze: false });
    const featureDecisions = incoming.featureDecisions
        ? retainKeyedRows(previous.featureDecisions, incoming.featureDecisions, decision => decision.featureId, { freeze: false })
        : undefined;
    return retainShallow(previous, { ...incoming, entries, ...(featureDecisions && { featureDecisions }) });
}

export function applyHomeSettingsProjection(scope: ServerAccountScope, settings: HomeSettingsProjectionV1, current = true): void {
    const previous = getHomeSettingsSnapshot(scope);
    // A parsed response allocates every entry again, even when only one value changed.
    const retained = previous?.settings ? retainEqualSettingsProjection(previous.settings, settings) : settings;
    if (previous?.settings === retained && !previous.loading && previous.failure === null && previous.stale === !current) return;
    publish({ scope, settings: retained, loading: false, failure: null, stale: !current });
}

export type HomeSettingsWriteReceipt = Readonly<{
    expectedRevision: number;
    changedKeys?: readonly string[];
}>;

const homeNameKey = SERVER_CONFIG.HAPPIER_HOME_DISPLAY_NAME.key;

function affectsSettingsCompanions(
    previous: HomeSettingsSnapshot | null, next: HomeSettingsProjectionV1, receipt?: HomeSettingsWriteReceipt,
): boolean {
    const current = previous?.settings;
    if (!current || previous.stale || previous.failure || !receipt
        || receipt.expectedRevision !== current.revision || next.revision !== current.revision + 1
        || receipt.changedKeys?.length !== 1 || receipt.changedKeys[0] !== homeNameKey) return true;

    const companionInputs = ({ revision: _revision, entries, ...projection }: HomeSettingsProjectionV1) => ({
        ...projection, entries: entries.filter(entry => entry.key !== homeNameKey),
    });
    const before = companionInputs(current);
    return retainDeep(before, companionInputs(next)) !== before;
}

/** Invalidate demanded companions when the accepted write may have changed their inputs. */
export function adoptHomeSettingsProjection(
    scope: ServerAccountScope, settings: HomeSettingsProjectionV1, receipt?: HomeSettingsWriteReceipt,
): void {
    const affected = affectsSettingsCompanions(getHomeSettingsSnapshot(scope), settings, receipt);
    applyHomeSettingsProjection(scope, settings);
    if (affected) for (const listener of [...adoptionListeners.get(serverAccountScopeKeySuffix(scope)) ?? []]) listener();
}

export function subscribeHomeSettingsAdoptions(scope: ServerAccountScope, listener: () => void): () => void {
    return subscribeScoped(adoptionListeners, scope, listener);
}

function subscribeScoped(
    listenersByScope: Map<string, Set<() => void>>,
    scope: ServerAccountScope,
    listener: () => void,
): () => void {
    const key = serverAccountScopeKeySuffix(scope);
    const scoped = listenersByScope.get(key) ?? new Set<() => void>();
    listenersByScope.set(key, scoped);
    scoped.add(listener);
    return () => {
        scoped.delete(listener);
        if (scoped.size === 0 && listenersByScope.get(key) === scoped) listenersByScope.delete(key);
    };
}

/** Credentials no longer admit the old projection, including an in-flight reader's publication. */
export function retireHomeSettingsSnapshot(scope: ServerAccountScope): void {
    const key = serverAccountScopeKeySuffix(scope);
    if (!snapshots.delete(key)) return;
    for (const listener of [...listeners.get(key) ?? []]) listener();
}

export function applyHomeSettingsFailure(scope: ServerAccountScope, failure: HomeActionFailure): void {
    const previous = getHomeSettingsSnapshot(scope);
    const withdrawn = isAuthoritativeScopedSnapshotRefusalKind(failure.kind);
    publish({ scope, settings: withdrawn ? null : previous?.settings ?? null, loading: false, failure, stale: !withdrawn });
}

export function invalidateHomeSettingsSnapshot(scope: ServerAccountScope): void {
    const current = getHomeSettingsSnapshot(scope);
    if (current && !current.stale) publish({ ...current, stale: true });
}

export function invalidateHomeSettingsSnapshotsForServer(serverId: string): void {
    for (const snapshot of snapshots.values()) {
        if (snapshot.scope.serverId === serverId) invalidateHomeSettingsSnapshot(snapshot.scope);
    }
}

export function resetHomeSettingsSnapshotsForTests(): void {
    snapshots.clear();
    listeners.clear();
    adoptionListeners.clear();
}
