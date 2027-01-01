import * as React from 'react';

import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const NO_SCOPE = Object.freeze({ serverId: '', accountId: '' });

/** Look up the people shown by a surface using the viewing Account on its Home. */
export function useHomeAccountProfileRead(
    serverId: string | null | undefined,
    accountIds: readonly string[],
    viewerAccountId?: string,
) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(accountIds.length ? serverId : null);
    const lifetime = viewerAccountId === undefined || binding?.scope.accountId === viewerAccountId ? binding : null;
    const read = useDiscussionParticipantProfiles({
        scope: lifetime?.scope ?? NO_SCOPE,
        roster: null,
        accountIds,
        enabled: lifetime !== null,
        accountLifetime: lifetime,
    });
    return resolution.kind === 'resolving' ? { ...read, status: 'loading' as const } : read;
}

export function useHomeAccountProfiles(
    serverId: string | null | undefined,
    accountIds: readonly string[],
    viewerAccountId?: string,
) {
    return useHomeAccountProfileRead(serverId, accountIds, viewerAccountId).accounts;
}

export function useHomeAccountDisplayName(
    serverId: string | null | undefined,
    accountId: string | null,
    viewerAccountId?: string,
): string | null {
    const accountIds = React.useMemo(() => accountId ? [accountId] : [], [accountId]);
    const accounts = useHomeAccountProfiles(serverId, accountIds, viewerAccountId);
    const profile = accountId ? accounts.get(accountId)?.profile : null;
    return profile ? formatAccountDisplayName(profile) : null;
}
