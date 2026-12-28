import type { MachinePresenceCounts } from '@/utils/sessions/machineUtils';
import type { ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import type { UsagePlanWindow } from '@/components/settings/usage/widgets/plans/usagePlansModel';
import type { usagePageCostTrend } from '@/components/settings/usage/usageCostPresentation';
import type { ServiceCheckDay, ServiceCheckStatus } from '@/components/projects/deployments/serviceCheckPresentation';

import type { HomeWidgetSubject, HomeWidgetTemplateData } from './homeWidgetData';

export function projectHomeWidgetQuota(window: Readonly<Pick<UsagePlanWindow, 'resetAtMs' | 'windowDurationMs'> & {
    remainingFraction: number;
    pace: Pick<NonNullable<UsagePlanWindow['pace']>, 'projectedUsedFraction'> | null;
}>)
    : Pick<HomeWidgetSubject, 'data' | 'pace'> & { data: Extract<HomeWidgetTemplateData, { template: 'meter' }> } {
    const end = window.resetAtMs ?? 0;
    return {
        data: { template: 'meter', meter: {
            used: (1 - window.remainingFraction) * 100, limit: 100,
            start: end && window.windowDurationMs !== null ? end - window.windowDurationMs : 0, resetAt: end,
        } },
        pace: window.pace === null ? null : window.pace.projectedUsedFraction * 100,
    };
}

type CostPoint = ReturnType<typeof usagePageCostTrend>[number];

export function projectHomeWidgetCumulativeCost(points: readonly Readonly<Pick<CostPoint, 'timestamp' | 'cost'>
    & Partial<Pick<CostPoint, 'partialCost'>>>[]): readonly Readonly<{ t: number; v: number | null }>[] {
    let cumulative: number | null = 0;
    return points.map(({ timestamp, cost, partialCost }) => {
        cumulative = cumulative === null || cost === null || partialCost ? null : cumulative + cost;
        return { t: timestamp * 1000, v: cumulative };
    });
}

export function projectHomeWidgetStatus(status: ServiceCheckStatus, since: number,
    days?: readonly Pick<ServiceCheckDay, 'dayStartAt' | 'tone'>[]): Extract<HomeWidgetTemplateData, { template: 'status' }> {
    return {
        template: 'status', status: status === 'up' ? 'ok' : status === 'down' || status === 'degraded' ? 'failed' : 'unknown',
        detail: '', since,
        ...(days ? { history: days.map(({ dayStartAt, tone }) => ({
            t: dayStartAt, state: tone === 'up' ? 'ok' : tone === 'down' || tone === 'degraded' ? 'failed' : 'none',
        })) } : {}),
    };
}

export function projectHomeWidgetWorkflowTitle(privacy: HomeWidgetSubject['privacy'], title: string | undefined, fallback: string): string {
    return privacy === 'status_only' ? fallback : title ?? fallback;
}

export function projectHomeWidgetFleetData(
    counts: MachinePresenceCounts,
    labels: Readonly<Record<keyof MachinePresenceCounts, string>>,
): HomeWidgetTemplateData {
    const classes = ['online', 'offline', 'unknown'] as const;
    return {
        template: 'list',
        count: { exact: counts.online + counts.offline + counts.unknown },
        reachable: counts.online,
        rows: classes.filter(presence => counts[presence] > 0).map(presence => ({
            state: presence === 'online' ? 'ok' : 'unknown',
            title: `${counts[presence]} ${labels[presence]}`,
            since: 0,
        })),
    };
}

type ReviewRow = Pick<ReviewListResponseV1['items'][number], 'state' | 'updatedAt'>
    & { needsYou: Pick<ReviewListResponseV1['items'][number]['needsYou'], 'needsYou'> };

export function projectHomeWidgetReviewQueueData(
    items: readonly ReviewRow[],
    partial: boolean,
    coverage: string,
    label: (state: ReviewRow['state']) => string,
): Extract<HomeWidgetTemplateData, { template: 'list' }> {
    return {
        template: 'list',
        count: partial ? { atLeast: items.length, coverage } : { exact: items.length },
        rows: items.map(item => ({
            state: item.needsYou.needsYou ? 'waiting' : item.state === 'running' ? 'running'
                : item.state === 'failed' ? 'failed' : item.state === 'completed' ? 'ok' : 'unknown',
            title: label(item.state), since: item.updatedAt, needsYou: item.needsYou.needsYou,
        })),
    };
}
