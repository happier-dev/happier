import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const consumers = new Map<string, { count: number; controller: AbortController; stop?: () => void }>();

export function retainOfflineMachineDaemonStateDemand(
    lifetime: ServerAccountScopeLifetime,
    start: (signal: AbortSignal) => () => void,
): () => void {
    if (!lifetime.isCurrent()) return () => {};
    const key = serverAccountScopeKeySuffix({
        ...lifetime.scope, serverId: resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId),
    });
    let demand = consumers.get(key);
    const first = !demand;
    if (!demand) {
        demand = { count: 0, controller: new AbortController() };
        consumers.set(key, demand);
    }
    const held = demand;
    held.count += 1;
    let released = false;
    let retirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    const release = () => {
        if (released) return;
        released = true;
        retirement?.dispose();
        held.count -= 1;
        if (held.count === 0) {
            consumers.delete(key);
            held.controller.abort();
            held.stop?.();
        }
    };
    retirement = lifetime.onRetire(release);
    if (!released && first) held.stop = start(held.controller.signal);
    return release;
}
