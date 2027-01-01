import * as React from 'react';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatPercent } from '@happier-dev/protocol/usage/usageFormatting';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useConnectedServiceQuotaSummaries } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

const NO_ACCOUNTS: readonly QualifiedConnectedAccountRef[] = [];

/** What this launch already read about that account's limits, and when. It never starts a read. */
export function useStartAccountUsage(
    account: QualifiedConnectedAccountRef, serverId: string | null | undefined,
): Readonly<{ value: string; asOf: string }> | null {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const activeScope = useActiveServerAccountScope();
    // The usage in hand belongs to the Account in front.
    const readable = binding !== null && areServerAccountScopesEqual(binding.scope, activeScope) ? account : undefined;
    const accountRefs = React.useMemo(() => readable ? [readable] : NO_ACCOUNTS, [readable]);
    const { summaries } = useConnectedServiceQuotaSummaries({ fetchPolicy: 'cache_only', accountRefs });
    const summary = readable && summaries.find(row => row.accountId === readable.accountId
        && buildQualifiedPluginContributionKey(row.service) === buildQualifiedPluginContributionKey(readable.service));
    const meter = summary?.primaryMeter;
    if (!summary || !meter || meter.remainingPct === null) return null;
    return {
        value: joinHappierFacts(meter.label, t('connectedServices.quota.remaining', { percent: formatPercent(meter.remainingPct) })),
        asOf: t('settingsOverview.asOf', { time: formatAsOfTime(summary.fetchedAt) }),
    };
}
