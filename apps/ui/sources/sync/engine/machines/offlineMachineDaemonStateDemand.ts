import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const consumers = new Map<string, number>();

function scopeKey(scope: ServerAccountScope): string {
    return serverAccountScopeKeySuffix({
        ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId),
    });
}

export function hasOfflineMachineDaemonStateDemand(scope: ServerAccountScope | null): boolean {
    return scope !== null && consumers.has(scopeKey(scope));
}

export function readMachineRosterDaemonStateScope(scope: ServerAccountScope | null): 'active' | undefined {
    return hasOfflineMachineDaemonStateDemand(scope) ? undefined : 'active';
}

export function retainOfflineMachineDaemonStateDemand(
    lifetime: ServerAccountScopeLifetime,
    wake: () => void,
): () => void {
    if (!lifetime.isCurrent()) return () => {};
    const key = scopeKey(lifetime.scope);
    const previous = consumers.get(key) ?? 0;
    consumers.set(key, previous + 1);
    let released = false;
    let retirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    const release = () => {
        if (released) return;
        released = true;
        retirement?.dispose();
        const remaining = (consumers.get(key) ?? 1) - 1;
        if (remaining > 0) consumers.set(key, remaining);
        else consumers.delete(key);
    };
    retirement = lifetime.onRetire(release);
    if (!released && previous === 0) wake();
    return release;
}
