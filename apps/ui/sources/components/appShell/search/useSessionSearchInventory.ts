import * as React from 'react';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import type { SessionsDomainSlice } from '@/sync/store/types';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ensureSessionMetadataInventoryForServerAccountScope } from '@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { isSessionContentUnsettled } from '@/sync/domains/session/encryptedContentAvailability';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

/** The existing Session inventory, demanded only for the Homes admitted by Search's scope. */
export function useSessionSearchInventory(input: Readonly<{
    bindings: readonly ServerCredentialAccountScopeBinding[];
    discover: boolean;
    sourceScoped: boolean;
    sessionId: string | null;
}>): Readonly<{
    serverIds: readonly string[];
    rows: SessionsDomainSlice['sessionListRowsByServerId'];
    status: 'idle' | 'loading' | 'ready' | 'error';
}> {
    const serverIds = React.useMemo(() => input.bindings.map(binding => binding.serverId), [input.bindings]);
    const rows = useSessionListRowsByServerId(serverIds);
    const [status, setStatus] = React.useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
    const undecided = React.useMemo(() => input.bindings.flatMap(binding =>
        Object.values(readSessionListRowsForServerId(rows, binding.serverId) ?? {})
            .filter(row => typeof row.archivedAt !== 'number' && isSessionContentUnsettled(row)
                && (!input.sourceScoped || row.id === input.sessionId))
            .map((row): SessionAddress => ({ serverId: binding.serverId, sessionId: row.id }))),
    [input.bindings, input.sessionId, input.sourceScoped, rows]);
    useSessionContentDemand(undecided, {
        tag: 'search.hydrateSessionRows', hydrate: 'unsettled', contentDemand: 'list-display',
    });

    React.useEffect(() => {
        if (!input.discover || input.bindings.length === 0) {
            setStatus('idle');
            return;
        }
        const controller = new AbortController();
        setStatus('loading');
        void Promise.allSettled(input.bindings.map(binding => ensureSessionMetadataInventoryForServerAccountScope({
            scope: binding.scope,
            accountLifetime: binding,
            signal: controller.signal,
        }))).then(results => {
            if (!controller.signal.aborted) setStatus(results.some(result => result.status === 'rejected') ? 'error' : 'ready');
        });
        return () => controller.abort();
    }, [input.bindings, input.discover]);
    return { serverIds, rows, status };
}
