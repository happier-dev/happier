import * as React from 'react';

import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** Resolves presentation's Account mode through the same captured credential on each caller mount. */
export function useCallerHostedHtmlRuntimeAccount(binding: ServerCredentialAccountScopeBinding | null) {
    const resolveMode = React.useCallback(async (signal: AbortSignal) => {
        if (!binding?.isCurrent()) throw new Error('caller_account_unavailable');
        const account = await captureLazyActionAccountContext(binding.serverId, signal);
        try {
            if (account.accountId !== binding.accountId) throw new Error('caller_account_unavailable');
            return await account.resolveAccountMode();
        } finally {
            account.dispose();
        }
    }, [binding]);
    return usePluginSurfaceAccountEncryptionMode({ accountLifetime: binding, resolveMode });
}
