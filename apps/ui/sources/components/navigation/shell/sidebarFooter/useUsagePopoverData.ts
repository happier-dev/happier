import * as React from 'react';

import { useUsageSummaryFromQuota, type UsageSummary } from '@/components/hub/usage/useUsageSummary';
import {
    useConnectedServiceQuotaSummaries,
    type ConnectedServiceAccountNeedingSignIn,
} from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import {
    useConnectedAccountIdentityPrivacy,
    type ConnectedAccountIdentityPresenter,
} from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import type { ConnectedServiceQuotaRecoveryCreditsV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { ProviderAccountSubscriptionV1 } from '@happier-dev/protocol/connect/accountSubscription';

import type { UsagePopoverRefresh } from './usagePopoverRefresh';

/** An account's facts beside its meters: its subscription and its usage resets (this launch's read). */
export type UsagePopoverAccountFacts = Readonly<{
    subscription: ProviderAccountSubscriptionV1 | null;
    recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1 | null;
    quotaExhausted?: boolean;
}>;

/**
 * What the popover shows beside usage: who needs a new sign-in, the keys without limits, and each read
 * account's subscription and usage resets (by usage summary key).
 */
export type SidebarUsageAccountFacts = Readonly<{
    accountsNeedingSignIn: readonly ConnectedServiceAccountNeedingSignIn[];
    keysWithoutLimits: number;
    accounts?: Readonly<Record<string, UsagePopoverAccountFacts>>;
}>;

/** "Hide account emails and IDs" as the popover uses it: the setting, its eye, and the one presenter. */
export type UsagePopoverPrivacy = Readonly<{
    hidden: boolean;
    setHidden: (hidden: boolean) => void;
    present: ConnectedAccountIdentityPresenter;
}>;

/** The data every Usage popover reads (rail and session): usage, the facts beside it, the privacy setting. */
export function useUsagePopoverData(pollAccountKey?: string | null): Readonly<{
    usage: UsageSummary;
    facts: SidebarUsageAccountFacts;
    privacy: UsagePopoverPrivacy;
    refresh: UsagePopoverRefresh;
}> {
    const quota = useConnectedServiceQuotaSummaries({ fetchPolicy: 'poll', pollAccountKey });
    const usage = useUsageSummaryFromQuota(quota, { readsAllAccounts: pollAccountKey === undefined });
    const accounts = React.useMemo(() => {
        const byKey: Record<string, UsagePopoverAccountFacts> = {};
        for (const summary of quota.summaries) {
            byKey[summary.key] = {
                subscription: summary.subscription ?? null,
                recoveryCredits: summary.recoveryCredits,
                quotaExhausted: summary.quotaExhausted,
            };
        }
        return byKey;
    }, [quota.summaries]);
    const facts = React.useMemo((): SidebarUsageAccountFacts => ({
        accountsNeedingSignIn: quota.accountsNeedingSignIn,
        keysWithoutLimits: quota.keysWithoutLimits,
        accounts,
    }), [accounts, quota.accountsNeedingSignIn, quota.keysWithoutLimits]);
    const privacy = useConnectedAccountIdentityPrivacy({ mutation: true });
    const refresh = React.useMemo((): UsagePopoverRefresh => ({
        keys: quota.refreshableKeys,
        loadingByKey: quota.loadingByKey,
        refreshingByKey: quota.refreshingByKey,
        errorsByKey: quota.errorsByKey,
        backoffRetryAtByKey: quota.backoffRetryAtByKey,
        accountIdentities: quota.accountIdentities,
        run: quota.refresh,
    }), [quota.loadingByKey, quota.refreshableKeys, quota.refreshingByKey, quota.errorsByKey, quota.backoffRetryAtByKey, quota.accountIdentities, quota.refresh]);
    return { usage, facts, privacy, refresh };
}
