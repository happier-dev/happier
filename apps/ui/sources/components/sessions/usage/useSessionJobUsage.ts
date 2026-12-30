import * as React from 'react';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import {
    decideWorkSpendingLimitV1, readWorkUsageTotalV1, workSpendingLimitMeasureV1, type WorkSpendingLimitV1,
} from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { useHomeUsageQueryModel } from '@/components/settings/usage/useHomeUsageQueryModel';

export type SessionJobUsageMember = Readonly<{ sessionId: string; accountId: string; machineId: string | null }>;
type JobMoneyBasis = Extract<WorkSpendingLimitV1['basis'], 'money_billed' | 'value_at_api_prices'>;

/** Use the admitted job membership and qualify the read to the viewer's own Home and Account. */
export function useSessionJobUsage({
    serverId, accountId, jobId, members, omitsJobMembers = false, includeContributions = false, limit, moneyBasis = 'money_billed',
}: Readonly<{
    serverId: string;
    accountId: string;
    jobId: string;
    members: readonly SessionJobUsageMember[];
    omitsJobMembers?: boolean;
    includeContributions?: boolean;
    limit?: WorkSpendingLimitV1;
    moneyBasis?: JobMoneyBasis;
}>) {
    // Members are listed anew whenever a Session of the job changes; the query asks again only when who is in it did.
    const sessionIdsKey = JSON.stringify(members.filter(member => member.accountId === accountId).map(member => member.sessionId));
    const sessionIds = React.useMemo((): string[] => JSON.parse(sessionIdsKey), [sessionIdsKey]);
    const excluded = React.useMemo(() => members.filter(member => member.accountId !== accountId), [accountId, members]);
    const shownBasis = limit && limit.basis !== 'tokens' ? limit.basis : moneyBasis;
    const costMode = workSpendingLimitMeasureV1(shownBasis);
    const offset = limit?.period.kind === 'month' ? limit.period.timeZoneOffsetMinutes : 0;
    const month = limit?.period.kind === 'month' ? resolveUsageBucketBounds('month', Date.now(), offset) : undefined;
    const monthStart = month?.bucketStartMs;
    const monthEnd = month?.bucketEndMs;
    const query = React.useMemo(() => sessionIds.length > 0 ? normalizeUsageQuery({
        session: sessionIds,
        period: monthStart === undefined ? { relative: 'all' } : { startMs: monthStart, endMs: monthEnd },
        timeZoneOffsetMinutes: offset,
        costBasis: costMode,
        includeContributions,
        includeSeries: false,
        includeComparison: false,
        includeQuotaHistory: false,
        includeQuota: false,
        includeSessionEvidence: false,
        includeTranscriptEvidence: false,
        includeWorkEvidence: false,
    }) : null, [costMode, includeContributions, sessionIds, monthStart, monthEnd, offset]);
    const model = useHomeUsageQueryModel({ serverId, accountId, query, instanceId: jobId });
    const accounting = model.slice?.accounting;
    const omitsJobMembersFromTotals = omitsJobMembers || excluded.length > 0;
    return {
        tokens: readWorkUsageTotalV1(accounting, 'tokens', omitsJobMembersFromTotals),
        money: readWorkUsageTotalV1(accounting, costMode, omitsJobMembersFromTotals),
        moneyBasis: shownBasis,
        contributions: accounting?.contributions ?? null,
        excluded,
        decision: limit ? decideWorkSpendingLimitV1(limit, accounting, omitsJobMembersFromTotals) : null,
        /** When the shown accounting was read, where the read says so. */
        readAtMs: model.slice?.sources.find(source => source.source === 'accounting')?.asOfMs ?? null,
        settled: accounting != null || query === null,
        pending: model.pending,
        error: model.error?.code ?? model.slice?.sources.find(source => source.source === 'accounting')?.errorCode,
        refresh: model.refresh,
    };
}
