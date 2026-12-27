import * as React from 'react';

import {
    useConnectedServiceQuotaSummaries,
} from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import {
    loadUsageSummaryWarmCache,
    saveUsageSummaryWarmCache,
} from '@/sync/domains/state/warmCachePersistence';

import { buildUsageSummary, buildUsageSummaryCache, type UsageSummary } from './usageSummaryPresentation';
export { buildUsageSummary, buildUsageSummaryCache, type UsageSummary, type UsageSummaryEntry } from './usageSummaryPresentation';

/**
 * The Account's usage windows (each connected account's quota meters), for the hubs and the
 * sidebar Usage popover. It shows what this launch read, else the last value this device saved with
 * its time, and saves each new read. `load: 'visible'` retains the shared quota observation while
 * the surface is open, revalidating retained data on return. `load: 'cache'` never starts a read.
 * Reads keep the quota owner's exact Account/ref admission; explicit provider refresh stays separate.
 */
export function useUsageSummary(options: Readonly<{ load: 'visible' | 'cache' }>): UsageSummary {
    const readsAllAccounts = options.load === 'visible';
    return useUsageSummaryFromQuota(useConnectedServiceQuotaSummaries({
        fetchPolicy: readsAllAccounts ? 'poll' : 'cache_only',
    }), { readsAllAccounts });
}

/** Project the same retained summary for a surface that already observes quota. */
export function useUsageSummaryFromQuota(
    { summaries, accountsWithoutUsage, quotaProfileKeys }: Pick<ReturnType<typeof useConnectedServiceQuotaSummaries>,
        'summaries' | 'accountsWithoutUsage' | 'quotaProfileKeys'>,
    { readsAllAccounts }: Readonly<{ readsAllAccounts: boolean }>,
): UsageSummary {
    const scope = useActiveServerAccountScope();
    const serverId = scope?.serverId ?? null;
    const accountId = scope?.accountId ?? null;

    const live = React.useMemo(() => buildUsageSummaryCache(summaries), [summaries]);

    React.useEffect(() => {
        if (!readsAllAccounts || !live || !serverId || !accountId) return;
        // Keep the last Account snapshot while the wider set of readings is still arriving.
        if (accountsWithoutUsage.some(account => account.state === 'loading')) return;
        saveUsageSummaryWarmCache(serverId, accountId, live);
    }, [accountId, accountsWithoutUsage, live, readsAllAccounts, serverId]);

    const saved = React.useMemo(
        () => (serverId && accountId ? loadUsageSummaryWarmCache(serverId, accountId) : null),
        [accountId, serverId],
    );

    return React.useMemo(
        () => {
            if (live || !saved || !quotaProfileKeys) {
                return buildUsageSummary({ live, liveSummaries: summaries, saved, accountsWithoutUsage });
            }
            const entries = saved.entries.filter(entry => quotaProfileKeys.has(entry.key));
            return buildUsageSummary({ live, saved: entries.length > 0 ? { ...saved, entries } : null, accountsWithoutUsage });
        },
        [accountsWithoutUsage, live, quotaProfileKeys, saved, summaries],
    );
}
