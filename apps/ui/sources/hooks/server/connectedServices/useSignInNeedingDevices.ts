import * as React from 'react';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useQualifiedConnectedAccountTargetPresentations } from './useQualifiedConnectedAccountTargetPresentations';

/** On an end-to-end encrypted Account only the person's devices renew a sign-in, so its Home can rely on a pasted key alone. */
export function signInNeedsDevices(accounts: readonly QualifiedConnectedAccountProfileV4[], ref: QualifiedConnectedAccountRef): boolean {
    return accounts.find(account => sameQualifiedConnectedAccountRef(account.ref, ref))?.kind === 'oauth';
}

/** What the person calls `account` when it is such a sign-in; null when it isn't, isn't known yet, or none is asked about. */
export function useSignInNeedingDevices(binding: ServerCredentialAccountScopeBinding | null, account: QualifiedConnectedAccountRef | null): string | null {
    const key = account ? JSON.stringify([account.service.pluginId, account.service.localId, account.accountId]) : null;
    const targets = React.useMemo(() => account ? [{ key: 'account', target: { kind: 'account' as const, account } }] : [], [key]);
    const { presentationsByKey, accounts } = useQualifiedConnectedAccountTargetPresentations({ binding, targets });
    return account && signInNeedsDevices(accounts, account) ? presentationsByKey.account?.accessibilityLabel ?? account.accountId : null;
}
