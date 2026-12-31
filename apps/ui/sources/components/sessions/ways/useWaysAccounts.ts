import * as React from 'react';
import { sameQualifiedConnectedAccountRef, type ReviewedConnectedAccountV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { useConnectedAccountTargetLabels } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

/** The accounts several places are read with and whose each is, in names. `serviceName` says one this person can't see. */
export function useWaysAccounts(reviewed: readonly ReviewedConnectedAccountV1[], serverId: string, viewerAccountId: string | null, serviceName: string): readonly string[] {
    const connected = useProfile(value => value.connectedAccountsV4, ['connectedAccountsV4']);
    const labels = useConnectedAccountTargetLabels(React.useMemo(() => reviewed.map(({ account }) => connected?.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account)) ?? null), [connected, reviewed]));
    const owners = useHomeAccountProfiles(serverId, React.useMemo(() => [...new Set(reviewed.map(({ ownerAccountId }) => ownerAccountId).filter(id => id !== viewerAccountId))], [reviewed, viewerAccountId]));
    return reviewed.map(({ ownerAccountId }, at) => {
        const account = labels[at] ?? serviceName;
        if (ownerAccountId === viewerAccountId) return t('waysToHelp.yours', { account });
        const profile = owners.get(ownerAccountId)?.profile;
        return profile ? t('waysToHelp.theirs', { account, owner: resolveAccountDisplayName({ profile, accountId: ownerAccountId }).name }) : account;
    });
}
