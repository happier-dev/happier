import * as React from 'react';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { resolveActivityAttentionDeliveryPlan } from '@/activity/delivery/resolveActivityAttentionDeliveryPlan';
import { HOME_WIDGET_ACTIVITY_DELIVERY_SETTING_KEYS, useExactHomeAccountSettings } from '@/activity/delivery/useExactHomeAccountSettings';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { resolveActivitySurfaceHiddenKinds } from '@/activity/attention/resolveActivitySurfacePolicy';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { useReviewList } from '@/components/reviews/useReviewList';
import { usagePageCostTrend } from '@/components/settings/usage/usageCostPresentation';
import { useUsageWidgetBodyModel, useUsageWidgetResource } from '@/components/settings/usage/useUsageWidgetResource';
import { projectUsagePlans } from '@/components/settings/usage/widgets/plans/usagePlansModel';
import { buildUsageWidgetQueryPlan } from '@/components/settings/usage/widgets/usageWidgetBatch';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getUsagePeriodDefinition } from '@/sync/api/account/usagePeriods';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveUsageShownCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';

import { projectHomeWidgetCumulativeCost, projectHomeWidgetFleetData, projectHomeWidgetQuota, projectHomeWidgetReviewQueueData } from './homeWidgetAccountData';
import { homeWidgetListRowLimit, type HomeWidgetSubject } from './homeWidgetData';
import { useHomeWidgetWorkflowSubjects } from './useHomeWidgetWorkflowSubjects';
import { useHomeWidgetStatusSubjects } from './useHomeWidgetStatusSubjects';
import { useHomeWidgetGithubSubjects } from './useHomeWidgetGithubSubjects';
import { useHomeWidgetMetricSubjects } from './useHomeWidgetMetricSubjects';

const periods = ['today', '30days'] as const;
type Period = typeof periods[number];
const reviewQuery = { limit: homeWidgetListRowLimit };

function usageId(scope: ServerAccountScope, period: Period): string {
    return activityItemInstanceKey(scope, JSON.stringify(['usage', 'spend', period]));
}

function limitsId(scope: ServerAccountScope): string {
    return activityItemInstanceKey(scope, JSON.stringify(['usage', 'limits']));
}

function projectLimitsSubject(scope: ServerAccountScope,
    model: ReturnType<typeof useUsageWidgetBodyModel>, now: number): HomeWidgetSubject {
    const slice = model.slice;
    const title = t('usage.widgets.usage_capacity');
    const tightest = slice && projectUsagePlans(slice.quota, now, slice.pools, slice.sources).tightest;
    const window = tightest?.window;
    const meter = window && window.remainingFraction !== null
        ? projectHomeWidgetQuota({ ...window, remainingFraction: window.remainingFraction }) : null;
    return {
        kind: 'usage', id: limitsId(scope), title, subtitle: '', source: '', glyph: 'chart.bar',
        recency: tightest?.account.observedAtMs ?? 0, privacy: 'status_only', unit: { kind: 'percent' },
        state: model.pending || model.freshness === 'stale' || tightest?.stale || tightest?.provisional
            ? 'stale' : meter ? 'ok' : 'empty',
        window: { start: meter?.data.meter.start ?? 0, end: meter?.data.meter.resetAt ?? 0, label: title },
        ...(meter ?? { data: { template: 'figure', value: null } }),
    };
}

function projectUsageSubject(scope: ServerAccountScope, period: Period,
    model: ReturnType<typeof useUsageWidgetBodyModel>): HomeWidgetSubject {
    const label = t(getUsagePeriodDefinition(period).translationKey);
    const { slice, shownQuery } = model;
    const accounting = slice?.accounting;
    const cost = accounting && shownQuery && projectUsagePageCost(accounting, shownQuery.query.costBasis);
    const comparison = slice?.comparison;
    const compared = comparison?.accounting && cost?.selection
        ? projectUsagePageCost(comparison.accounting, comparison.query.costBasis, cost.selection) : null;
    const points = cost ? usagePageCostTrend(cost, true) : [];
    const range = shownQuery && resolveUsageShownCalendarRange(shownQuery.query, accounting?.coverage,
        accounting, slice?.accountingObservationRange);
    const accountingSource = slice?.sources.find(source => source.source === 'accounting');
    const asOf = accountingSource?.asOfMs ?? 0;
    const cumulative = period === '30days';
    const line = cumulative ? projectHomeWidgetCumulativeCost(points) : [];
    const prior = cumulative && compared ? projectHomeWidgetCumulativeCost(usagePageCostTrend(compared, true)) : [];
    const hasValues = cumulative ? line.some(point => point.v !== null) : points.some(point => point.cost !== null);
    return {
        kind: 'usage', id: usageId(scope, period), title: `${t('usage.cost')} · ${label}`, subtitle: label, source: '',
        glyph: 'chart.bar', recency: asOf, privacy: 'status_only', sensitive: true,
        state: accountingSource?.status === 'error' ? 'unreachable'
            : model.pending || model.freshness === 'stale' || accountingSource?.status === 'stale' ? 'stale'
                : hasValues ? 'ok' : 'empty',
        unit: { kind: 'currency', code: cost?.selection?.currency ?? 'USD' },
        window: { start: range?.startMs ?? 0, end: range?.endMs ?? 0, label },
        ...(cumulative ? { lineTotals: { value: cost?.amountUsd ?? null, compare: compared?.amountUsd ?? null } } : {}),
        data: cumulative ? {
            template: 'line', shape: 'cumulative', points: line, compare: prior.length ? prior : undefined,
        } : {
            template: 'bars', buckets: points.map(point => ({ t: point.timestamp * 1000, v: point.cost })),
            partial: points.some(point => point.partialCost),
            value: cost?.amountUsd ?? undefined,
            ...(compared?.amountUsd != null ? { compare: { value: compared.amountUsd, label: '' } } : {}),
        },
    };
}

/** Equivalent scoped readers to the Machines account census and admitted Usage bodies. */
export function useHomeWidgetAccountSubjects(pinned: ReadonlySet<string>, localSettings: Readonly<Record<string, unknown>>,
    readRevision: number, active: boolean) {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const { serverId } = useActiveServerSnapshot();
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const exactScope = binding?.isCurrent() ? binding.scope : null;
    const scopes = React.useMemo(() => new Map(exactScope ? [[exactScope.serverId, exactScope]] : []), [exactScope]);
    const readSettings = useExactHomeAccountSettings(scopes, HOME_WIDGET_ACTIVITY_DELIVERY_SETTING_KEYS);
    const accountSettings = readSettings(exactScope?.serverId);
    const delivery = accountSettings ? resolveActivityAttentionDeliveryPlan({
        accountSettings, localSettings, event: 'ready', channel: 'home_widget', surface: 'home_widget', now: new Date(),
    }) : null;
    const scope = delivery && delivery.delivery !== 'suppress' ? exactScope : null;
    const hiddenKinds = accountSettings ? resolveActivitySurfaceHiddenKinds(accountSettings, 'home_widget') : [];
    const workflows = useHomeWidgetWorkflowSubjects(scope && !hiddenKinds.includes('workflow') ? binding : null,
        delivery?.previewBehavior ?? 'status_only', pinned);
    const reviewId = scope && !hiddenKinds.includes('review')
        ? activityItemInstanceKey(scope, JSON.stringify(['reviews', 'queue'])) : null;
    const reviews = useReviewList(reviewQuery, { scope, enabled: reviewId !== null && pinned.has(`reviews:${reviewId}`) });
    const machines = useMachinePresenceMembership(scope?.serverId ?? null, scope ? binding : null);
    const statusSubjects = useHomeWidgetStatusSubjects(scope ? binding : null,
        delivery?.previewBehavior ?? 'status_only', pinned);
    const githubSubjects = useHomeWidgetGithubSubjects(scope ? binding : null,
        delivery?.previewBehavior ?? 'status_only', pinned, readRevision, active);
    const metricSubjects = useHomeWidgetMetricSubjects(scope ? binding : null,
        delivery?.previewBehavior ?? 'status_only', pinned, readRevision, active);
    const plan = React.useMemo(() => {
        if (!scope) return buildUsageWidgetQueryPlan(null, new Map());
        const registrations = new Map<string, Readonly<{ query: ReturnType<typeof normalizeUsageQuery>; key: string }>>();
        for (const period of periods) {
            const id = usageId(scope, period);
            if (!pinned.has(`usage:${id}`)) continue;
            const query = normalizeUsageQuery({
                period: { relative: period }, granularity: getUsagePeriodDefinition(period).granularity,
                metric: 'cost', timeZoneOffsetMinutes: -new Date().getTimezoneOffset(),
                includeSeries: true, includeComparison: true, includeQuota: false, includeQuotaHistory: false,
                includeCoach: false, includeTranscriptEvidence: false, includeSessionEvidence: false, includeWorkEvidence: false,
            });
            registrations.set(period, { query, key: getUsageQueryKey(query) });
        }
        if (pinned.has(`usage:${limitsId(scope)}`)) {
            const query = normalizeUsageQuery({
                period: { relative: 'today' }, granularity: getUsagePeriodDefinition('today').granularity,
                metric: 'cost', includeAccounting: false, includeComparison: false, includeSeries: false,
                includeQuota: true, includeQuotaHistory: true, includeCoach: false,
                includeTranscriptEvidence: false, includeSessionEvidence: false, includeWorkEvidence: false,
            });
            registrations.set('limits', { query, key: getUsageQueryKey(query) });
        }
        return buildUsageWidgetQueryPlan(scope, registrations);
    }, [scope, pinned]);
    const resource = useUsageWidgetResource({ credentials, enabled: scope !== null, plan });
    const today = useUsageWidgetBodyModel(resource, 'today');
    const month = useUsageWidgetBodyModel(resource, '30days');
    const limits = useUsageWidgetBodyModel(resource, 'limits');
    return React.useMemo((): readonly HomeWidgetSubject[] => {
        if (!scope) return [];
        const counts = machines.counts;
        const reviewRows = reviews.items ?? [];
        const attention = reviewRows.find(item => item.needsYou.needsYou);
        return [
            ...workflows,
            ...statusSubjects,
            ...githubSubjects,
            ...metricSubjects,
            projectUsageSubject(scope, 'today', today),
            projectUsageSubject(scope, '30days', month),
            projectLimitsSubject(scope, limits, Date.now()),
            {
                kind: 'status', id: activityItemInstanceKey(scope, JSON.stringify(['status', 'fleet'])),
                title: t('settings.machines'), subtitle: '', source: '', glyph: 'waveform.path.ecg',
                recency: 0, state: counts.online + counts.offline + counts.unknown === 0 ? 'empty' : 'ok',
                privacy: 'status_only', unit: { kind: 'count' }, window: { start: 0, end: 0, label: '' },
                data: projectHomeWidgetFleetData(counts, {
                    online: t('systemStatus.machine.online'), offline: t('systemStatus.machine.offline'), unknown: t('common.unknown'),
                }),
            },
            ...(reviewId ? [{
                kind: 'reviews', id: reviewId, title: t('homeSettings.groups.reviews'), subtitle: '', source: '',
                glyph: 'checkmark.seal', recency: reviewRows[0]?.updatedAt ?? 0, privacy: 'status_only', unit: { kind: 'count' },
                state: reviews.status === 'error' ? 'unreachable' : reviews.stale ? 'stale' : reviewRows.length ? 'ok' : 'empty',
                window: { start: 0, end: 0, label: '' }, needsYou: attention && { since: 0 },
                data: projectHomeWidgetReviewQueueData(reviewRows, reviews.cursor !== null,
                    t('reviewWalkthrough.collection.filteredWithinLoaded'), reviewStateLabel),
            } satisfies HomeWidgetSubject] : []),
        ];
    }, [scope, today.slice, today.shownQuery, today.pending, today.freshness,
        month.slice, month.shownQuery, month.pending, month.freshness, limits.slice, limits.pending, limits.freshness, machines.counts,
        reviewId, reviews.items, reviews.cursor, reviews.stale, reviews.status, workflows, statusSubjects, githubSubjects, metricSubjects]);
}
