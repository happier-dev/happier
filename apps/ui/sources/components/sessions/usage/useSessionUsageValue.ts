import * as React from 'react';
import { normalizeUsageQuery, resolveUsageScopeDefaultPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageCostTotalBound } from '@happier-dev/protocol/usage/usageCostFacts';

import { usagePageCostCaption } from '@/components/settings/usage/usageCostPresentation';
import { useHomeUsageQueryModel } from '@/components/settings/usage/useHomeUsageQueryModel';
import { useUsageAnalyticsView } from '@/components/settings/usage/widgets/usageBodyKit';
import { usageScopeRefusalCode } from '@/sync/api/account/usageReadFailure';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';

/** Session-scoped accounting value shared by About and other presented Session summaries. */
export function useSessionUsageValue(serverId: string, sessionId: string, accountId?: string) {
    const query = React.useMemo(() => normalizeUsageQuery({
        session: sessionId,
        period: { relative: resolveUsageScopeDefaultPeriod(sessionId) },
        timeZoneOffsetMinutes: -new Date().getTimezoneOffset(),
        includeComparison: false,
        includeQuotaHistory: false,
        includeQuota: false,
        includeSessionEvidence: false,
        includeTranscriptEvidence: false,
        includeWorkEvidence: false,
    }), [sessionId]);
    const model = useHomeUsageQueryModel({ serverId, accountId, query, instanceId: sessionId });
    const view = useUsageAnalyticsView(model.slice, query);
    const coverage = model.slice?.accounting?.coverage;
    const qualifier = (measure: 'tokens' | 'cost') => (measure === 'tokens' ? readUsageCoverageTotalBound(coverage, measure)
        : readUsageCostTotalBound(cost?.accounting, cost?.selection ?? null)) === 'at_least' ? t('usage.board.page.atLeast') : undefined;
    const tokens = view?.hero.totalTokens;
    const cost = view?.pageCost;
    const amount = cost?.amountUsd != null && cost.selection ? formatUsageCost(cost.amountUsd, cost.selection.currency) : null;
    const basis = cost ? usagePageCostCaption(cost, query.sources) : null;
    const error = model.error?.code ?? model.slice?.sources.find(source => source.source === 'accounting')?.errorCode;
    const refusal = error && usageScopeRefusalCode({ source: 'accounting', status: 'error', errorCode: error });
    const errorLabel = refusal ? t('usage.board.page.scopeReadRefused') : error ? t('usage.board.page.readFailedTitle') : undefined;
    const withQualifier = (value: string, measure: 'tokens' | 'cost') => [qualifier(measure), value].filter(Boolean).join(' ');
    // A Session with no recorded tokens and no cost has no usage to show.
    const recorded = (tokens ?? 0) > 0 || amount !== null;
    const tokenLabel = tokens == null || !recorded ? null : withQualifier(t('usage.board.recap.tokensValue', { value: formatTokenCount(tokens) }), 'tokens');
    // The value marks estimates, with the full cost basis in the accessibility label.
    const estimated = cost?.selection?.kind === 'estimated' || cost?.selection?.kind === 'api_equivalent';
    const costLabel = amount === null ? null
        : withQualifier(estimated ? [amount, t('usage.board.page.costBasisShortEstimated')].join(' · ') : amount, 'cost');
    const value = [tokenLabel, costLabel].filter(Boolean).join(' · ');
    const spoken = [tokenLabel, costLabel, basis].filter(Boolean).join(' · ');
    return { value: value || '—', accessibilityDescription: spoken || errorLabel, errorLabel };
}
