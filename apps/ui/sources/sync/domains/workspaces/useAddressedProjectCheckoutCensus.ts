import * as React from 'react';

import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useProjectAccountRows } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ProjectAccountRowsSnapshot } from '@/sync/store/domains/projectAccountRows';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

/** Use the addressed Account's existing row owner without switching the active Home. */
export async function withAddressedProjectCheckoutRows<T>(lifetime: ServerAccountScopeLifetime,
    read: (rows: ReturnType<typeof createUiProjectAccountRowsClient>, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!lifetime.isCurrent()) throw new Error('project_account_scope_retired');
    const abort = new AbortController();
    const retirement = lifetime.onRetire(() => abort.abort());
    const request = mergeAbortSignals([signal, abort.signal]);
    try {
        const account = await captureLazyActionAccountContext(lifetime.scope.serverId, request.signal, undefined, lifetime.scope);
        try {
            return await read(createUiProjectAccountRowsClient(account), request.signal);
        } finally { account.dispose(); }
    } finally { request.dispose(); retirement.dispose(); }
}

/** Read the census for an admitted scope without subscribing to a different active Home's rows. */
export function useProjectCheckoutCensus<T>(
    scope: ServerAccountScope | null,
    lifetime: ServerAccountScopeLifetime | null,
    select: (census: Readonly<{ snapshot: ProjectAccountRowsSnapshot | null; pending: boolean }>) => T,
): T {
    const activeScope = useActiveServerAccountScope(undefined, scope !== null);
    const active = areServerAccountScopesEqual(activeScope, scope);
    const activeCensus = useProjectAccountRows(snapshot => select({
        snapshot, pending: snapshot === null || snapshot.status === 'idle' || snapshot.status === 'loading',
    }), active);
    const { result } = useAddressedProjectCheckoutCensus(active ? null : lifetime);
    return active ? activeCensus : select({ snapshot: result?.snapshot ?? null, pending: lifetime !== null && result === null });
}

function readAddressedProjectCheckoutCensus(lifetime: ServerAccountScopeLifetime, signal: AbortSignal) {
    return withAddressedProjectCheckoutRows(lifetime, (rows, signal) => rows.read(signal), signal)
        .catch(() => null);
}

/** Finite Home censuses held only for the lifetime of the open reader. */
export function useAddressedProjectCheckoutCensuses(
    lifetimes: readonly ServerAccountScopeLifetime[],
    held?: Readonly<{ lifetime: ServerAccountScopeLifetime; snapshot: ProjectAccountRowsSnapshot }>,
) {
    const reads = React.useRef(new Map<ServerAccountScopeLifetime, { abort: AbortController; requested: boolean; heldSnapshot?: ProjectAccountRowsSnapshot }>());
    const [results, setResults] = React.useState<ReadonlyMap<ServerAccountScopeLifetime, ProjectAccountRowsSnapshot | null>>(() => new Map());
    React.useEffect(() => {
        const currentReads = reads.current;
        return () => {
            for (const { abort } of currentReads.values()) abort.abort();
            currentReads.clear();
        };
    }, []);
    React.useEffect(() => {
        function track(lifetime: ServerAccountScopeLifetime) {
            const previous = reads.current.get(lifetime);
            if (previous) return previous;
            const abort = new AbortController();
            const read = { abort, requested: false, heldSnapshot: undefined as ProjectAccountRowsSnapshot | undefined };
            reads.current.set(lifetime, read);
            const retirement = lifetime.onRetire(() => {
                abort.abort();
                reads.current.delete(lifetime);
                setResults(previous => {
                    if (!previous.has(lifetime)) return previous;
                    const next = new Map(previous);
                    next.delete(lifetime);
                    return next;
                });
            });
            abort.signal.addEventListener('abort', () => retirement.dispose(), { once: true });
            return read;
        }
        // Keep the opened Home's known names across a focus change, while its addressed read settles.
        if (held?.lifetime.isCurrent() && areServerAccountScopesEqual(held.lifetime.scope, held.snapshot.scope)) {
            track(held.lifetime).heldSnapshot = held.snapshot;
            setResults(previous => previous.get(held.lifetime) === held.snapshot
                ? previous : new Map(previous).set(held.lifetime, held.snapshot));
        }
        for (const lifetime of lifetimes) {
            if (!lifetime.isCurrent()) continue;
            const read = track(lifetime);
            if (read.requested) continue;
            read.requested = true;
            const heldAtRequest = read.heldSnapshot;
            void readAddressedProjectCheckoutCensus(lifetime, read.abort.signal).then(snapshot => {
                if (read.abort.signal.aborted || read.heldSnapshot !== heldAtRequest) return;
                setResults(previous => new Map(previous).set(lifetime, snapshot));
            });
        }
    }, [held, lifetimes]);
    return results;
}

export function useAddressedProjectCheckoutCensus(lifetime: ServerAccountScopeLifetime | null) {
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [result, setResult] = React.useState<{
        lifetime: ServerAccountScopeLifetime;
        attempt: number;
        snapshot: ProjectAccountRowsSnapshot | null;
    } | null>(null);
    React.useEffect(() => {
        if (!lifetime) return;
        const abort = new AbortController();
        const settle = (snapshot: ProjectAccountRowsSnapshot | null) => {
            if (!abort.signal.aborted && lifetime.isCurrent()) setResult({ lifetime, attempt, snapshot });
        };
        void readAddressedProjectCheckoutCensus(lifetime, abort.signal).then(settle);
        return () => abort.abort();
    }, [attempt, lifetime]);
    const updateSnapshot = (update: (snapshot: ProjectAccountRowsSnapshot) => ProjectAccountRowsSnapshot) => {
        setResult(previous => previous?.snapshot && previous.lifetime === lifetime && previous.attempt === attempt
            ? { ...previous, snapshot: update(previous.snapshot) } : previous);
    };
    return { result: result?.lifetime === lifetime && result.attempt === attempt ? result : null, retry, updateSnapshot };
}
