import type { ServerAccountScopeLifetime } from '../scope/serverAccountScope';

// Presentation demand shares the incumbent Account lifetime; retained rows never create demand.
const consumerCounts = new WeakMap<ServerAccountScopeLifetime, number>();
const deferredRunIds = new WeakMap<ServerAccountScopeLifetime, Set<string>>();

export function retainWorkflowRunReadDemand(lifetime: ServerAccountScopeLifetime | null): () => void {
    if (!lifetime?.isCurrent()) return () => {};
    consumerCounts.set(lifetime, (consumerCounts.get(lifetime) ?? 0) + 1);
    let released = false;
    let retirement: { dispose(): void } | null = null;
    const release = () => {
        if (released) return;
        released = true;
        retirement?.dispose();
        const next = (consumerCounts.get(lifetime) ?? 0) - 1;
        if (next > 0) consumerCounts.set(lifetime, next);
        else consumerCounts.delete(lifetime);
    };
    retirement = lifetime.onRetire(release);
    return release;
}

export function readWorkflowRunReadDemand(lifetime: ServerAccountScopeLifetime | null): boolean {
    return !!lifetime?.isCurrent() && (consumerCounts.get(lifetime) ?? 0) > 0;
}

export function markWorkflowRunIdsDeferred(
    lifetime: ServerAccountScopeLifetime | null,
    runIds: readonly string[],
): void {
    if (!lifetime?.isCurrent() || runIds.length === 0) return;
    const deferred = deferredRunIds.get(lifetime) ?? new Set<string>();
    deferredRunIds.set(lifetime, deferred);
    for (const runId of runIds) deferred.add(runId);
}

export function readDeferredWorkflowRunIds(
    lifetime: ServerAccountScopeLifetime | null,
    runIds: readonly string[],
): string[] {
    if (!lifetime?.isCurrent() || runIds.length === 0) return [];
    const deferred = deferredRunIds.get(lifetime);
    if (!deferred || deferred.size === 0) return [];
    const stale: string[] = [];
    const seen = new Set<string>();
    for (const runId of runIds) {
        if (!seen.has(runId) && deferred.has(runId)) {
            seen.add(runId);
            stale.push(runId);
        }
    }
    return stale;
}

export function clearDeferredWorkflowRunIds(
    lifetime: ServerAccountScopeLifetime | null,
    runIds: readonly string[],
): void {
    if (!lifetime || runIds.length === 0) return;
    const deferred = deferredRunIds.get(lifetime);
    if (!deferred || deferred.size === 0) return;
    for (const runId of runIds) deferred.delete(runId);
}
