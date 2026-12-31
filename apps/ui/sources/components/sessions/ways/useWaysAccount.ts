import { sameQualifiedConnectedAccountRef, type ReviewedConnectedAccountV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { useConnectedAccountTargetLabel } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

/** The account a place is read with and whose it is, in names. `serviceName` says it when this person can't see that account. */
export function useWaysAccount(reviewed: ReviewedConnectedAccountV1 | null, serverId: string, viewerAccountId: string | null, serviceName: string): string | null {
    const profile = useProfile(value => reviewed ? value.connectedAccountsV4?.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, reviewed.account)) ?? null : null, ['connectedAccountsV4']);
    const account = useConnectedAccountTargetLabel(profile) ?? serviceName;
    const foreign = reviewed && reviewed.ownerAccountId !== viewerAccountId ? reviewed.ownerAccountId : null;
    const owner = useHomeAccountDisplayName(serverId, foreign);
    if (!reviewed) return null;
    return foreign === null ? t('waysToHelp.yours', { account }) : owner ? t('waysToHelp.theirs', { account, owner }) : account;
}
