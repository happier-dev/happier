import * as React from 'react';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import { storage } from '@/sync/domains/state/storage';
import type { SessionsDomainSlice } from '@/sync/store/types';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ensureSessionMetadataInventoryForServerAccountScope } from '@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { isSessionContentUnsettled } from '@/sync/domains/session/encryptedContentAvailability';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

const EMPTY_SESSION_ADDRESSES: readonly SessionAddress[] = Object.freeze([]);

/** The existing Session inventory, demanded only for the Homes admitted by Search's scope. */
export function useSessionSearchInventory(input: Readonly<{
    bindings: readonly ServerCredentialAccountScopeBinding[];
    discover: boolean;
    /** When false, bindings with already-hydrated store rows reuse them without refetching full/archived pages. */
    discoverHydrated?: boolean;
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
    const undecided = React.useMemo((): readonly SessionAddress[] => {
        if (input.sourceScoped) {
            const targetSessionId = input.sessionId;
            if (!targetSessionId) return EMPTY_SESSION_ADDRESSES;
            let result: SessionAddress[] | null = null;
            for (let i = 0; i < input.bindings.length; i += 1) {
                const serverId = input.bindings[i]!.serverId;
                const serverRows = readSessionListRowsForServerId(rows, serverId);
                const row = serverRows?.[targetSessionId];
                if (row && typeof row.archivedAt !== 'number' && isSessionContentUnsettled(row)) {
                    result ??= [];
                    result.push({ serverId, sessionId: row.id });
                }
            }
            return result ?? EMPTY_SESSION_ADDRESSES;
        }
        let result: SessionAddress[] | null = null;
        for (let i = 0; i < input.bindings.length; i += 1) {
            const serverId = input.bindings[i]!.serverId;
            const serverRows = readSessionListRowsForServerId(rows, serverId);
            if (!serverRows) continue;
            for (const key in serverRows) {
                const row = serverRows[key];
                if (row && typeof row.archivedAt !== 'number' && isSessionContentUnsettled(row)) {
                    result ??= [];
                    result.push({ serverId, sessionId: row.id });
                }
            }
        }
        return result ?? EMPTY_SESSION_ADDRESSES;
    }, [input.bindings, input.sessionId, input.sourceScoped, rows]);
    useSessionContentDemand(undecided, {
        tag: 'search.hydrateSessionRows', hydrate: 'unsettled', contentDemand: 'list-display',
    });

    React.useEffect(() => {
        if (!input.discover || input.bindings.length === 0) {
            setStatus('idle');
            return;
        }
        const currentRows = storage.getState().sessionListRowsByServerId;
        const pendingBindings = input.discoverHydrated === false
            ? input.bindings.filter(binding => {
                const serverRows = readSessionListRowsForServerId(currentRows, binding.serverId);
                return !serverRows || Object.keys(serverRows).length === 0;
            })
            : input.bindings;
        if (pendingBindings.length === 0) {
            setStatus('ready');
            return;
        }
        const controller = new AbortController();
        setStatus('loading');
        void Promise.allSettled(pendingBindings.map(binding => ensureSessionMetadataInventoryForServerAccountScope({
            scope: binding.scope,
            accountLifetime: binding,
            signal: controller.signal,
        }))).then(results => {
            if (!controller.signal.aborted) setStatus(results.some(result => result.status === 'rejected') ? 'error' : 'ready');
        });
        return () => controller.abort();
    }, [input.bindings, input.discover, input.discoverHydrated]);
    return { serverIds, rows, status };
}
