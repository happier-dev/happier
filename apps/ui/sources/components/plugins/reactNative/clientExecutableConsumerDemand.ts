import { useCallback, useSyncExternalStore } from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type PluginUiExecutableConsumerFamily = 'dragSources' | 'dropTargets' | 'workItems';
const empty: ReadonlySet<string> = new Set();
const scopes = new Map<string, { counts: Map<string, number>; snapshot: ReadonlySet<string> }>();
const listeners = new Set<() => void>();
const scopeKey = (scope: ServerAccountScope) => JSON.stringify([scope.serverId, scope.accountId]);

/** Mounted consumers share one demand per exact contribution, withdrawn by their own lifecycle. */
export function acquirePluginUiExecutableConsumerDemand(scope: ServerAccountScope,
    family: PluginUiExecutableConsumerFamily, qualifiedId: string): () => void {
    const key = scopeKey(scope);
    const owner = scopes.get(key) ?? { counts: new Map<string, number>(), snapshot: empty };
    scopes.set(key, owner);
    const id = `${family}/${qualifiedId}`;
    const publish = () => {
        owner.snapshot = new Set(owner.counts.keys());
        for (const listener of listeners) listener();
    };
    const count = owner.counts.get(id) ?? 0;
    owner.counts.set(id, count + 1);
    if (count === 0) publish();
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const remaining = owner.counts.get(id)! - 1;
        if (remaining > 0) owner.counts.set(id, remaining);
        else {
            owner.counts.delete(id);
            if (owner.counts.size === 0) scopes.delete(key);
            publish();
        }
    };
}

export function readPluginUiExecutableConsumerDemand(scope: ServerAccountScope | null): ReadonlySet<string> {
    return scope ? scopes.get(scopeKey(scope))?.snapshot ?? empty : empty;
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function usePluginUiExecutableConsumerDemand(scope: ServerAccountScope | null): ReadonlySet<string> {
    const read = useCallback(() => readPluginUiExecutableConsumerDemand(scope), [scope]);
    return useSyncExternalStore(subscribe, read, read);
}
