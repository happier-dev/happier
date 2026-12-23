import * as React from 'react';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageScopeDefaultPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { usagePageCostCaption } from '@/components/settings/usage/usageCostPresentation';
import { useUsageWidgetQueryModel, type UsageWidgetResource } from '@/components/settings/usage/useUsageWidgetResource';
import { useUsageAnalyticsView } from '@/components/settings/usage/widgets/usageBodyKit';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getUsageQueryResourceStore, resolveUiUsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';
import { usageScopeRefusalCode } from '@/sync/api/account/usageReadFailure';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';

type UsageRead = Pick<UsageWidgetResource, 'entry' | 'lifetime'>;

/** Session-scoped accounting value shared by About and other presented Session summaries. */
export function useSessionUsageValue(serverId: string, sessionId: string, accountId?: string) {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const rows = React.useMemo(() => {
        const query = normalizeUsageQuery({
            session: sessionId,
            period: { relative: resolveUsageScopeDefaultPeriod(sessionId) },
            timeZoneOffsetMinutes: -new Date().getTimezoneOffset(),
            includeComparison: false,
            includeQuotaHistory: false,
            includeQuota: false,
            includeSessionEvidence: false,
            includeTranscriptEvidence: false,
            includeWorkEvidence: false,
        });
        return [{ query, key: getUsageQueryKey(query) }] as const;
    }, [sessionId]);
    const [read, setRead] = React.useState<{ request: object; resource: UsageRead } | null>(null);
    // One request per credential binding and query. Live demand follows presentation inside the query model
    // (`useUsageWidgetResourceSubscription`), so a tab or focus change keeps the shown value and reads nothing again.
    const request = React.useMemo(() => binding && (accountId === undefined || accountId === binding.accountId)
        ? { binding, query: rows[0].query } : null,
    [accountId, binding, rows]);
    React.useEffect(() => {
        if (!request) return;
        let current = true;
        void resolveUiUsageQueryAccountContext(request.binding.scope).then(context => {
            if (!current || !context || !request.binding.isCurrent()) return;
            const entry = getUsageQueryResourceStore(context).getEntry({
                hostRead: USAGE_QUERY_ACTION_ID_V1,
                input: projectNativeJsonValueForTransport({ queries: [request.query] }),
            });
            setRead({ request, resource: { entry, lifetime: context.accountLifetime } });
        }, () => { if (current) setRead(null); });
        return () => { current = false; };
    }, [request]);
    const model = useUsageWidgetQueryModel(request && read?.request === request ? read.resource : null, sessionId, rows);
    const view = useUsageAnalyticsView(model.slice, rows[0].query);
    const coverage = model.slice?.accounting?.coverage;
    const qualifier = (measure: 'tokens' | 'cost') => readUsageCoverageTotalBound(coverage, measure) === 'at_least'
        ? t('usage.board.page.atLeast') : undefined;
    const tokens = view?.hero.totalTokens;
    const cost = view?.pageCost;
    const amount = cost?.amountUsd != null && cost.selection ? formatUsageCost(cost.amountUsd, cost.selection.currency) : null;
    const basis = cost ? usagePageCostCaption(cost, rows[0].query.sources) : null;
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
