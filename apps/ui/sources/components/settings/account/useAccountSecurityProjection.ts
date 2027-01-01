import * as React from 'react';
import type { AccountSecurityGetResponseV1 } from '@happier-dev/protocol/auth/accountSecurity';

import { useAuth } from '@/auth/context/AuthContext';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    captureActiveServerAccountScopeCurrentness,
    getActiveServerAccountScope,
} from '@/sync/domains/scope/activeServerAccountScope';

import { createAccountSecurityActionClient } from './accountSecurityActionClient';
import {
    accountSecurityProjectionScopeKey,
    getLastKnownAccountSecurityProjection,
    hasAccountSecurityProjectionRefreshFailed,
    observeAccountSecurityProjection,
    readAccountSecurityProjection,
} from './accountSecurityProjectionStore';

export type AccountSecurityProjectionState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{
        kind: 'ready';
        projection: AccountSecurityGetResponseV1;
        /** The Account changed, and reading it again failed: these are the values from before. */
        refreshFailed?: boolean;
    }>;

/** Shared presentation state for readers and surfaces fed by an already-mounted reader. */
export function useScopedAccountSecurityProjection(scopeKey: string | null) {
    const [snapshot, setSnapshot] = React.useState<Readonly<{
        scopeKey: string | null;
        value: AccountSecurityProjectionState;
    }> | null>(null);
    const publishProjection = React.useCallback((projection: AccountSecurityGetResponseV1 | null) => {
        const known = projection ?? (scopeKey ? getLastKnownAccountSecurityProjection(scopeKey) : null);
        const refreshFailed = scopeKey !== null && hasAccountSecurityProjectionRefreshFailed(scopeKey);
        setSnapshot((previous) => {
            if (previous?.scopeKey === scopeKey && previous.value.kind === 'ready'
                && previous.value.projection === known && previous.value.refreshFailed === refreshFailed) return previous;
            if (previous?.scopeKey === scopeKey && previous.value.kind === 'unavailable' && !known) return previous;
            return { scopeKey, value: known ? { kind: 'ready', projection: known, refreshFailed } : { kind: 'unavailable' } };
        });
    }, [scopeKey]);
    let state: AccountSecurityProjectionState;
    if (!scopeKey) state = { kind: 'unavailable' };
    else if (snapshot?.scopeKey === scopeKey) state = snapshot.value;
    else {
        const known = getLastKnownAccountSecurityProjection(scopeKey);
        state = known ? { kind: 'ready', projection: known } : { kind: 'loading' };
    }
    return { state, publishProjection };
}

/**
 * The current Home's Account Security facts (encryption mode, sign-in email, password enrollment) for
 * the Account overview, through the shared projection owner (one request per scope, last-known answer
 * first), bound to the active Account and Home: a projection read for one scope is never shown for
 * another. `Account.encryptionMode` here is the authority for "End-to-end encrypted"; key presence is not.
 */
export function useAccountSecurityProjection(): AccountSecurityProjectionState {
    return useAccountSecurityProjectionReader().state;
}

/** Request the shared projection while the surface is presented. */
export function usePresentedAccountSecurityProjectionRefresh(
    scopeKey: string | null,
    read: () => void | (() => void),
): void {
    const presentation = useLayoutPresentationSignal();
    React.useEffect(() => {
        if (!scopeKey) return;
        return followSignal(presentation, shown => {
            if (!shown) return;
            let release: void | (() => void);
            const refresh = () => {
                release?.();
                release = read();
            };
            const stop = observeAccountSecurityProjection(scopeKey, refresh);
            refresh();
            return () => {
                stop();
                release?.();
            };
        });
    }, [presentation, read, scopeKey]);
}

/** The same read, for a surface that says when it failed and asks again. */
export function useAccountSecurityProjectionReader() {
    const auth = useAuth();
    const activeScope = auth.credentials ? getActiveServerAccountScope() : null;
    const serverId = activeScope?.serverId;
    const scopeKey = activeScope
        ? accountSecurityProjectionScopeKey(activeScope.serverId, activeScope.accountId)
        : null;
    const { state, publishProjection } = useScopedAccountSecurityProjection(scopeKey);

    const read = React.useCallback(() => {
        if (!scopeKey || !serverId) return;
        const client = createAccountSecurityActionClient({ resolveServerId: () => serverId });
        const lifetime = captureActiveServerAccountScopeCurrentness();
        let current = true;
        const settled = readAccountSecurityProjection(scopeKey, signal => client.read(signal)).then((projection) => {
            if (!current || !lifetime.isCurrent()) return;
            publishProjection(projection);
        }).catch(() => {
            if (!current || !lifetime.isCurrent()) return;
            // A failed refresh keeps the last-known answer rather than withdrawing rows it showed.
            publishProjection(null);
        });
        return { settled, release: () => { current = false; } };
    }, [publishProjection, scopeKey, serverId]);
    const refresh = React.useCallback(() => read()?.release, [read]);
    usePresentedAccountSecurityProjectionRefresh(scopeKey, refresh);
    const retry = React.useCallback(() => read()?.settled, [read]);

    return { state, retry };
}
