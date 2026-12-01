import type { ServerAccountScopeLifetime } from '../scope/serverAccountScope';

type DemandToken = Readonly<{ kind: 'workflow_run_read' }>;
// Presentation demand shares the incumbent Account lifetime; retained rows never create demand.
const consumers = new WeakMap<ServerAccountScopeLifetime, Set<DemandToken>>();
const deferredRunIds = new WeakMap<ServerAccountScopeLifetime, Set<string>>();

export function retainWorkflowRunReadDemand(lifetime: ServerAccountScopeLifetime | null): () => void {
    if (!lifetime?.isCurrent()) return () => {};
    const demands = consumers.get(lifetime) ?? new Set<DemandToken>();
    consumers.set(lifetime, demands);
    const token: DemandToken = { kind: 'workflow_run_read' };
    demands.add(token);
    const retirement = lifetime.onRetire(() => { demands.delete(token); });
    return () => { retirement.dispose(); demands.delete(token); };
}

export function readWorkflowRunReadDemand(lifetime: ServerAccountScopeLifetime | null): boolean {
    return !!lifetime?.isCurrent() && (consumers.get(lifetime)?.size ?? 0) > 0;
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

export function consumeDeferredWorkflowRunIds(
    lifetime: ServerAccountScopeLifetime | null,
    runIds: readonly string[],
): string[] {
    if (!lifetime?.isCurrent() || runIds.length === 0) return [];
    const deferred = deferredRunIds.get(lifetime);
    if (!deferred || deferred.size === 0) return [];
    const stale: string[] = [];
    for (const runId of runIds) {
        if (deferred.delete(runId)) stale.push(runId);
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
