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

/** The limit that a start with this model meets first on that account, as this launch already read it. It never starts a read. */
export function useStartAccountUsage(
    account: QualifiedConnectedAccountRef, serverId: string | null | undefined, modelId: string | null,
): Readonly<{ value: string; asOf: string }> | null {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const activeScope = useActiveServerAccountScope();
    // The usage in hand belongs to the Account in front.
    const readable = binding !== null && areServerAccountScopesEqual(binding.scope, activeScope) ? account : undefined;
    const accountRefs = React.useMemo(() => readable ? [readable] : NO_ACCOUNTS, [readable]);
    const { summaries } = useConnectedServiceQuotaSummaries({ fetchPolicy: 'cache_only', accountRefs, modelId });
    const summary = readable && summaries.find(row => row.accountId === readable.accountId
        && buildQualifiedPluginContributionKey(row.service) === buildQualifiedPluginContributionKey(readable.service));
    const now = Date.now();
    // Once a window has started again, what was left of the old one says nothing about this start.
    const meter = summary?.meters.find(({ remainingPct, resetsAt }) => remainingPct !== null && (resetsAt === null || resetsAt > now));
    if (!summary || !meter || meter.remainingPct === null) return null;
    return {
        value: joinHappierFacts(meter.label, t('connectedServices.quota.remaining', { percent: formatPercent(meter.remainingPct) })),
        asOf: t('settingsOverview.asOf', { time: formatAsOfTime(summary.fetchedAt) }),
    };
}
