import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useQualifiedConnectedAccountTargetPresentations } from './useQualifiedConnectedAccountTargetPresentations';

const NO_TARGETS = [] as const;

type SettledInventory = Readonly<{
    accounts: ReturnType<typeof useQualifiedConnectedAccountTargetPresentations>['accounts'];
    status: 'ready' | 'failed';
    errorCode?: string;
}>;

/** The live connected account inventory for the requested Account on this Home. */
export function useScopedConnectedAccounts(scope: ServerAccountScope | null, enabled: boolean) {
    const requested = enabled ? scope : null;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(requested?.serverId);
    const exactBinding = binding && binding.accountId === requested?.accountId ? binding : null;
    const inventory = useQualifiedConnectedAccountTargetPresentations({
        binding: exactBinding, targets: NO_TARGETS, readAccounts: true,
    });
    const status = inventory.resolved ? 'ready'
        : !requested || resolution.kind === 'resolving' || inventory.loading ? 'loading' : 'failed';
    const { accounts, loading } = inventory;
    const errorCode = inventory.error ?? undefined;
    const observers = React.useRef(new Set<(answer: SettledInventory | null) => void>());
    const serverId = requested?.serverId;
    const accountId = requested?.accountId;
    React.useLayoutEffect(() => () => {
        for (const observe of observers.current) observe(null);
    }, [serverId, accountId]);
    React.useLayoutEffect(() => {
        if (loading || status === 'loading') return;
        for (const observe of observers.current) observe({ accounts, status, errorCode });
    }, [accounts, errorCode, loading, status, serverId, accountId]);
    // A Project picker can open before the first answer or during a live refresh.
    // Wait for that publication from the inventory reader, including its failure.
    const read = useEventCallback((expected: ServerAccountScope, signal: AbortSignal): Promise<SettledInventory | null> => {
        if (!requested || !areServerAccountScopesEqual(requested, expected) || signal.aborted) return Promise.resolve(null);
        if (!loading && status === 'ready') return Promise.resolve({ accounts, status });
        if (status === 'failed' && !exactBinding) return Promise.resolve({ accounts, status, errorCode });
        return new Promise(resolve => {
            const cancel = () => observe(null);
            const observe = (answer: SettledInventory | null) => {
                signal.removeEventListener('abort', cancel);
                observers.current.delete(observe);
                resolve(answer);
            };
            observers.current.add(observe);
            signal.addEventListener('abort', cancel, { once: true });
            if (status === 'failed') inventory.refresh();
        });
    });
    return { accounts, status, errorCode, read, retry: inventory.refresh };
}
