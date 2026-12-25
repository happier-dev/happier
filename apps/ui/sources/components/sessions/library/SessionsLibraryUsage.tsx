import * as React from 'react';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageScopeDefaultPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageCostTotalBound } from '@happier-dev/protocol/usage/usageCostFacts';

import { usagePageCostCaption } from '@/components/settings/usage/usageCostPresentation';
import { useUsageWidgetQueryModel, type UsageWidgetResource } from '@/components/settings/usage/useUsageWidgetResource';
import { useUsageAnalyticsView, type UsageBodyProps } from '@/components/settings/usage/widgets/usageBodyKit';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CollectionCellText } from '@happier-dev/plugin-ui';
import { getUsageQueryResourceStore, resolveUiUsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';
import { usageScopeRefusalCode } from '@/sync/api/account/usageReadFailure';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';

type UsageRead = Pick<UsageWidgetResource, 'entry' | 'lifetime'>;

/** Collection mounts this body only for a physically visible, fitted Usage cell. */
export function SessionsLibraryUsage({ serverId, accountId, sessionId }: Readonly<{
    serverId: string; accountId: string; sessionId: string;
}>) {
    const presented = useLayoutPresentationActive();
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
    const [read, setRead] = React.useState<UsageRead | null>(null);
    React.useEffect(() => {
        if (!presented) return;
        let current = true;
        void resolveUiUsageQueryAccountContext({ serverId, accountId }).then(context => {
            if (!current || !context) return;
            const entry = getUsageQueryResourceStore(context).getEntry({
                hostRead: USAGE_QUERY_ACTION_ID_V1,
                input: projectNativeJsonValueForTransport({ queries: [rows[0].query] }),
            });
            setRead({ entry, lifetime: context.accountLifetime });
        }, () => { if (current) setRead(null); });
        return () => { current = false; };
    }, [serverId, accountId, rows, presented]);
    const model = useUsageWidgetQueryModel(read, sessionId, rows);
    const error = model.error?.code ?? model.slice?.sources.find(source => source.source === 'accounting')?.errorCode;
    const refusal = error && usageScopeRefusalCode({ source: 'accounting', status: 'error', errorCode: error });
    const errorLabel = refusal ? t('usage.board.page.scopeReadRefused') : error ? t('usage.board.page.readFailedTitle') : undefined;
    if (!model.slice) {
        return <CollectionCellText tabular testID="sessions-library:usage"
            accessibilityLabel={errorLabel ?? (model.pending ? t('usage.board.page.loading') : undefined)}>—</CollectionCellText>;
    }
    return <SessionsLibraryUsageValue slice={model.slice} query={rows[0].query} errorLabel={errorLabel} />;
}

function SessionsLibraryUsageValue({ slice, query, errorLabel }: Pick<UsageBodyProps, 'slice' | 'query'> & Readonly<{
    errorLabel: string | undefined;
}>) {
    const view = useUsageAnalyticsView(slice, query);
    const coverage = slice.accounting?.coverage;
    const qualifier = (measure: 'tokens' | 'cost') => (measure === 'tokens' ? readUsageCoverageTotalBound(coverage, measure)
        : readUsageCostTotalBound(cost?.accounting, cost?.selection ?? null)) === 'at_least' ? t('usage.board.page.atLeast') : undefined;
    const tokens = view?.hero.totalTokens;
    const cost = view?.pageCost;
    const amount = cost?.amountUsd != null && cost.selection ? formatUsageCost(cost.amountUsd, cost.selection.currency) : null;
    const basis = cost ? usagePageCostCaption(cost, query.sources) : null;
    const withQualifier = (value: string, measure: 'tokens' | 'cost') => [qualifier(measure), value].filter(Boolean).join(' ');
    // A Session with no recorded tokens and no cost has no usage to say: the cell reads "—" (plan Gate §3).
    const recorded = (tokens ?? 0) > 0 || amount !== null;
    const tokenLabel = tokens == null || !recorded ? null : withQualifier(t('usage.board.recap.tokensValue', { value: formatTokenCount(tokens) }), 'tokens');
    // The cell says tokens and, where there is one, the cost; an estimate says so. The basis stays in the label.
    const estimated = cost?.selection?.kind === 'estimated' || cost?.selection?.kind === 'api_equivalent';
    const costLabel = amount === null ? null
        : withQualifier(estimated ? t('sessionsList.library.costEstimated', { amount }) : amount, 'cost');
    const value = [tokenLabel, costLabel].filter(Boolean).join(' · ');
    const spoken = [tokenLabel, costLabel, basis].filter(Boolean).join(' · ');
    return <CollectionCellText tabular testID="sessions-library:usage" accessibilityLabel={spoken || errorLabel}>
        {value || '—'}
    </CollectionCellText>;
}
