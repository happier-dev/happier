import * as React from 'react';

import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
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
        void withAddressedProjectCheckoutRows(lifetime, (rows, signal) => rows.read(signal), abort.signal)
            .then(settle, () => settle(null));
        return () => abort.abort();
    }, [attempt, lifetime]);
    return { result: result?.lifetime === lifetime && result.attempt === attempt ? result : null, retry };
}
