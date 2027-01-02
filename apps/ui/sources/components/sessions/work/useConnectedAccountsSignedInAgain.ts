import * as React from 'react';

import type { SessionConnectedAccount } from '@/components/sessions/transcript/events/ConnectedAccountReconnect';
import { useQualifiedConnectedAccountProfileSource } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountProfileSource';
import { isConnectedAccountSignedInAgain, resolveRecordedConnectedAccountRef } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const accountKey = ({ accountId, refusedAtMs, serviceId, sessionId }: SessionConnectedAccount) =>
    JSON.stringify([sessionId, serviceId, accountId, refusedAtMs ?? null]);

/**
 * Which of the refused accounts work again, from the Account profile the App keeps current: a helper's own record
 * still names the refusal until its next turn. Only accounts of the reader's own Sessions belong in `refused`.
 */
export function useConnectedAccountsSignedInAgain(
    binding: ServerCredentialAccountScopeBinding | undefined,
    refused: readonly SessionConnectedAccount[],
): (account: SessionConnectedAccount) => boolean {
    const { source } = useQualifiedConnectedAccountProfileSource(binding ?? null, refused.length > 0, true);
    const profiles = source?.connectedAccountsV4;
    const usableKeys = React.useMemo(() => JSON.stringify(refused.filter((account) => {
        const ref = resolveRecordedConnectedAccountRef(account.serviceId, account.accountId);
        return ref !== null && isConnectedAccountSignedInAgain(profiles?.find(candidate => candidate.ref.accountId === ref.accountId
            && candidate.ref.service.pluginId === ref.service.pluginId && candidate.ref.service.localId === ref.service.localId), account.refusedAtMs);
    }).map(accountKey)), [profiles, refused]);
    // The work is projected again only when an account comes back, not on every change of the profile.
    return React.useMemo(() => {
        const usable = new Set<string>(JSON.parse(usableKeys));
        return account => usable.has(accountKey(account));
    }, [usableKeys]);
}
