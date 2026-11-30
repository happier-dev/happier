import * as React from 'react';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { resolveActivityAttentionDeliveryPlan } from '@/activity/delivery/resolveActivityAttentionDeliveryPlan';
import { useExactHomeAccountSettings } from '@/activity/delivery/useExactHomeAccountSettings';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { resolveActivitySurfaceHiddenKinds } from '@/activity/attention/resolveActivitySurfacePolicy';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { useReviewList } from '@/components/reviews/useReviewList';
import { usagePageCostTrend } from '@/components/settings/usage/usageCostPresentation';
import { useUsageWidgetBodyModel, useUsageWidgetResource } from '@/components/settings/usage/useUsageWidgetResource';
import { buildUsageWidgetQueryPlan } from '@/components/settings/usage/widgets/usageWidgetBatch';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getUsagePeriodDefinition } from '@/sync/api/account/usagePeriods';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveUsageShownCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';

import { projectHomeWidgetFleetData, projectHomeWidgetReviewQueueData } from './homeWidgetAccountData';
import { homeWidgetListRowLimit, type HomeWidgetSubject } from './homeWidgetData';
import { useHomeWidgetWorkflowSubjects } from './useHomeWidgetWorkflowSubjects';

const periods = ['today', '30days'] as const;
type Period = typeof periods[number];
const reviewQuery = { limit: homeWidgetListRowLimit };

function usageId(scope: ServerAccountScope, period: Period): string {
    return activityItemInstanceKey(scope, JSON.stringify(['usage', 'spend', period]));
}

function projectUsageSubject(scope: ServerAccountScope, period: Period,
    model: ReturnType<typeof useUsageWidgetBodyModel>): HomeWidgetSubject {
    const label = t(getUsagePeriodDefinition(period).translationKey);
    const { slice, shownQuery } = model;
    const accounting = slice?.accounting;
    const cost = accounting && shownQuery && projectUsagePageCost(accounting, shownQuery.query.costBasis);
    const comparison = slice?.comparison;
    const compared = comparison?.accounting && cost?.selection
        ? projectUsagePageCost(comparison.accounting, comparison.query.costBasis, cost.selection).amountUsd : null;
    const points = cost ? usagePageCostTrend(cost, true) : [];
    const range = shownQuery && resolveUsageShownCalendarRange(shownQuery.query, accounting?.coverage,
        accounting, slice?.accountingObservationRange);
    const accountingSource = slice?.sources.find(source => source.source === 'accounting');
    const asOf = accountingSource?.asOfMs ?? 0;
    return {
        kind: 'usage', id: usageId(scope, period), title: `${t('usage.cost')} · ${label}`, subtitle: label, source: '',
        glyph: 'chart.bar', recency: asOf, privacy: 'status_only', sensitive: true,
        state: accountingSource?.status === 'error' ? 'unreachable'
            : model.pending || model.freshness === 'stale' || accountingSource?.status === 'stale' ? 'stale'
                : !points.some(point => point.cost !== null) ? 'empty' : 'ok',
        unit: { kind: 'currency', code: cost?.selection?.currency ?? 'USD' },
        window: { start: range?.startMs ?? 0, end: range?.endMs ?? 0, label },
        data: {
            template: 'bars', buckets: points.map(point => ({ t: point.timestamp * 1000, v: point.cost })),
            partial: points.some(point => point.partialCost),
            value: cost?.amountUsd ?? undefined,
            ...(compared !== null ? { compare: { value: compared, label: '' } } : {}),
        },
    };
}

/** Equivalent scoped readers to the Machines account census and admitted Usage bodies. */
export function useHomeWidgetAccountSubjects(pinned: ReadonlySet<string>, localSettings: Readonly<Record<string, unknown>>) {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const { serverId } = useActiveServerSnapshot();
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const exactScope = binding?.isCurrent() ? binding.scope : null;
    const scopes = React.useMemo(() => new Map(exactScope ? [[exactScope.serverId, exactScope]] : []), [exactScope]);
    const readSettings = useExactHomeAccountSettings(scopes);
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
    const plan = React.useMemo(() => buildUsageWidgetQueryPlan(scope, new Map(scope ? periods.flatMap(period => {
        const id = usageId(scope, period);
        if (!pinned.has(`usage:${id}`)) return [];
        const query = normalizeUsageQuery({
            period: { relative: period }, granularity: getUsagePeriodDefinition(period).granularity,
            metric: 'cost', timeZoneOffsetMinutes: -new Date().getTimezoneOffset(),
            includeSeries: true, includeQuota: false, includeQuotaHistory: false, includeCoach: false,
            includeTranscriptEvidence: false, includeSessionEvidence: false, includeWorkEvidence: false,
        });
        return [[period, { query, key: getUsageQueryKey(query) }] as const];
    }) : [])), [scope, pinned]);
    const resource = useUsageWidgetResource({ credentials, enabled: scope !== null, plan });
    const today = useUsageWidgetBodyModel(resource, 'today');
    const month = useUsageWidgetBodyModel(resource, '30days');
    return React.useMemo((): readonly HomeWidgetSubject[] => {
        if (!scope) return [];
        const counts = machines.counts;
        const reviewRows = reviews.items ?? [];
        const attention = reviewRows.find(item => item.needsYou.needsYou);
        return [
            ...workflows,
            projectUsageSubject(scope, 'today', today),
            projectUsageSubject(scope, '30days', month),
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
        month.slice, month.shownQuery, month.pending, month.freshness, machines.counts,
        reviewId, reviews.items, reviews.cursor, reviews.stale, reviews.status, workflows]);
}
