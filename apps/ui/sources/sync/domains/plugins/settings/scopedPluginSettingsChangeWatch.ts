import { PluginDomainChangeEntrySchema } from '@happier-dev/protocol/changes';
import { readPluginDomainAccountChangeIdentity } from '@happier-dev/protocol/changes/pluginDomain';

import { getActiveServerAccountScope, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import type { ScopedPluginSettingsAccountTarget } from './scopedPluginSettingsAdapter';

export type ScopedPluginSettingsChangeWatch = Readonly<{
    dispose(): void;
}>;

type ActiveScopedPluginSettingsChangeWatch = Readonly<{
    pluginId: string;
    /**
     * The current active Account lifetime establishes this portable target's
     * exact server/account scope. AccountChange itself deliberately carries no
     * credentials, target identity, settings values, or renderer state.
     */
    target: ScopedPluginSettingsAccountTarget;
    lifetime: ActiveServerAccountScopeLifetime;
    observeHome?: true;
    onInvalidated(): void;
}>;

const activeScopedPluginSettingsChangeWatches = new Set<ActiveScopedPluginSettingsChangeWatch>();
const NOOP_WATCH: ScopedPluginSettingsChangeWatch = Object.freeze({ dispose(): void {} });

function observesActiveAccount(watch: ActiveScopedPluginSettingsChangeWatch, active: ServerAccountScope | null | undefined): boolean {
    return !watch.observeHome || areServerAccountScopesEqual(watch.lifetime.scope, active);
}

function notifyWatches(watches: Iterable<ActiveScopedPluginSettingsChangeWatch>): void {
    for (const watch of watches) {
        if (!activeScopedPluginSettingsChangeWatches.has(watch) || !watch.lifetime.isCurrent()) continue;
        try {
            watch.onInvalidated();
        } catch {
            // A presentation callback cannot affect the AccountChange owner,
            // the captured Account lifetime, or a sibling Settings record.
        }
    }
}

/**
 * Registers one content-free, level-triggered AccountChange wakeup for an
 * already admitted Account Settings record. The runtime adapter captures the
 * exact active target/lifetime before reaching this owner; this module merely
 * filters the incumbent AccountChange stream by the closed Settings hint.
 */
export function watchActiveScopedPluginSettingsChanges(input: ActiveScopedPluginSettingsChangeWatch): ScopedPluginSettingsChangeWatch {
    if (!input.lifetime.isCurrent()) return NOOP_WATCH;
    const watch: ActiveScopedPluginSettingsChangeWatch = Object.freeze({
        pluginId: input.pluginId,
        target: input.target,
        lifetime: input.lifetime,
        ...(input.observeHome ? { observeHome: true } : {}),
        onInvalidated: input.onInvalidated,
    });
    let disposed = false;
    let retirement: Readonly<{ dispose(): void }> | null = null;
    let unsubscribeHome: (() => void) | undefined;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        activeScopedPluginSettingsChangeWatches.delete(watch);
        unsubscribeHome?.();
        retirement?.dispose();
        retirement = null;
    };

    activeScopedPluginSettingsChangeWatches.add(watch);
    if (input.observeHome) {
        unsubscribeHome = subscribeHomeAccountChange(event => {
            // Focused Sync already supplies this record's exact change and reset.
            if (observesActiveAccount(watch, getActiveServerAccountScope())) return;
            if (event.changeKinds && !event.changeKinds.includes('pluginDomain')) return;
            if (event.entityIds && !event.entityIds.some(entityId => {
                const identity = readPluginDomainAccountChangeIdentity(entityId);
                return identity === null || (identity?.domain === 'settings' && identity.pluginId === watch.pluginId);
            })) return;
            notifyWatches([watch]);
        }, { serverIds: [input.lifetime.scope.serverId] });
    }
    retirement = input.lifetime.onRetire(dispose);
    if (!input.lifetime.isCurrent()) dispose();
    return Object.freeze({ dispose });
}

/**
 * Called only from the incumbent AccountChange application path. The schema
 * remains closed: malformed rows and every non-Settings plugin domain are not
 * wakeups for this record owner.
 */
export function publishActiveScopedPluginSettingsChanges(changes: readonly unknown[]): void {
    const affected = new Set<ActiveScopedPluginSettingsChangeWatch>();
    const active = getActiveServerAccountScope();
    for (const rawChange of changes) {
        const parsed = PluginDomainChangeEntrySchema.safeParse(rawChange);
        if (
            !parsed.success
            || parsed.data.hint.pluginDomain !== 'settings'
            || parsed.data.hint.scope !== 'account'
        ) {
            continue;
        }
        for (const watch of activeScopedPluginSettingsChangeWatches) {
            if (watch.pluginId === parsed.data.hint.pluginId && observesActiveAccount(watch, active)) affected.add(watch);
        }
    }
    notifyWatches(affected);
}

/** A local CAS acknowledgement wakes the same record consumers as AccountChange. */
export function publishAcknowledgedScopedPluginSettingsChange(input: Readonly<{
    pluginId: string;
    target: ScopedPluginSettingsAccountTarget;
    lifetime: ActiveServerAccountScopeLifetime;
}>): void {
    if (!input.lifetime.isCurrent()) return;
    notifyWatches([...activeScopedPluginSettingsChangeWatches].filter(watch => (
        watch.pluginId === input.pluginId
        && watch.target.serverIdentityId === input.target.serverIdentityId
        && areServerAccountScopesEqual(watch.lifetime.scope, input.lifetime.scope)
    )));
}

/**
 * A successful Account snapshot repair is another level-triggered source of
 * truth. Reuse the existing reset boundary instead of introducing a poller or
 * a second stream.
 */
export function resetActiveScopedPluginSettingsChangeWatches(): void {
    captureActiveScopedPluginSettingsChangeReset()();
}

/** New observations read after the snapshot base and are covered by its subsequent replay. */
export function captureActiveScopedPluginSettingsChangeReset(): () => void {
    const active = getActiveServerAccountScope();
    const watches = [...activeScopedPluginSettingsChangeWatches].filter(watch => observesActiveAccount(watch, active));
    return () => notifyWatches(watches);
}
