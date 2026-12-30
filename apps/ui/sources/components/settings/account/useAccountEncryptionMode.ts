import * as React from 'react';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    readBoundServerCredentials,
    readCurrentServerCredentialAccountScopeResolution,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import {
    fetchAccountEncryptionMode,
    getAccountEncryptionModeCacheRevision,
    getCachedAccountEncryptionIdentity,
    getCachedAccountEncryptionMode,
    subscribeAccountEncryptionModeCacheInvalidation,
} from '@/sync/api/account/apiAccountEncryptionMode';

/**
 * The mode owner's withdrawal revision for one Home. Every mounted mode reader
 * re-reads through the owner when it changes, so each conversion or push the
 * owner publishes reaches the presentation without a remount.
 */
export function useAccountEncryptionModeRevision(serverId: string | null | undefined): number {
    const subscribe = React.useCallback((listener: () => void) =>
        serverId ? subscribeAccountEncryptionModeCacheInvalidation(listener, serverId) : () => {}, [serverId]);
    const getRevision = React.useCallback(() => serverId ? getAccountEncryptionModeCacheRevision(serverId) : 0, [serverId]);
    return React.useSyncExternalStore(subscribe, getRevision, getRevision);
}

function peekScopedAccountEncryptionIdentity(scope: ServerAccountScope) {
    const resolution = readCurrentServerCredentialAccountScopeResolution(scope.serverId);
    if (resolution?.scope.accountId !== scope.accountId) return null;
    const credentials = readBoundServerCredentials(resolution);
    return credentials ? getCachedAccountEncryptionIdentity(credentials, scope.serverId) : null;
}

export function peekScopedAccountEncryptionMode(scope: ServerAccountScope) {
    return peekScopedAccountEncryptionIdentity(scope)?.mode ?? null;
}

/** The Home has finished this Account's encryption upgrade. It never goes back, so no Machine can hold it up any more. */
export function isScopedAccountEncryptionUpgraded(scope: ServerAccountScope): boolean {
    return (peekScopedAccountEncryptionIdentity(scope)?.accountScopedWriteV2At ?? null) !== null;
}

export async function readScopedAccountEncryptionMode(scope: ServerAccountScope, signal: AbortSignal) {
    return await runWithServerRequestAuthorityForServerAccountScope({ scope, signal, activeRequest: serverFetch }, async authority =>
        (await fetchAccountEncryptionMode(authority.context.credentials ?? { token: authority.context.token }, {
            request: authority.request, readTransport: authority.readTransport, signal, usage: 'identity',
        })).mode);
}

/**
 * The selected Account's persisted `encryptionMode` (the authority for "End-to-end encrypted"; key
 * presence is not): the cache owner's last answer at once, then one read through that owner, re-read
 * when it invalidates. `null` until the Account answers; a failed read keeps it unknown.
 */
export function useAccountEncryptionMode(options: Readonly<{
    enabled?: boolean;
    /** A null binding means the requested Account is still unknown. */
    binding?: ServerAccountScopeLifetime | null;
}> = {}): 'e2ee' | 'plain' | null {
    const { binding } = options;
    const enabled = options.enabled !== false;
    const focusedCredentials = useOptionalAuth()?.credentials ?? null;
    const credentials = binding === undefined ? focusedCredentials : null;
    const { serverId } = useActiveServerSnapshot(enabled && credentials !== null);
    const revision = useAccountEncryptionModeRevision(binding === undefined ? serverId : binding?.scope.serverId);
    const [projection, setProjection] = React.useState<Readonly<{
        owner: AuthCredentials | ServerAccountScopeLifetime;
        revision: number;
        mode: 'e2ee' | 'plain';
    }> | null>(null);

    const owner = binding ?? credentials;
    React.useEffect(() => {
        if (!owner || !enabled) {
            setProjection(null);
            return undefined;
        }
        const abort = new AbortController();
        const read = 'scope' in owner ? readScopedAccountEncryptionMode(owner.scope, abort.signal)
            : fetchAccountEncryptionMode(owner).then(result => result.mode);
        void read.then(
            (mode) => { if (!abort.signal.aborted) setProjection({ owner, revision, mode }); },
            // Not answered (offline, unreachable Home): the mode stays unknown; nothing waits on it.
            () => { if (!abort.signal.aborted) setProjection(null); },
        );
        return () => abort.abort();
    }, [enabled, owner, revision]);

    if (!owner || !enabled) return null;
    // A retired Account or owner revision cannot disclose the previous projection
    // while its replacement read is pending or refused.
    return (credentials ? getCachedAccountEncryptionMode(credentials) : null)
        ?? (projection?.owner === owner && projection.revision === revision ? projection.mode : null);
}
