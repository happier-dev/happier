import type { MachinePresenceCounts } from '@/utils/sessions/machineUtils';
import type { ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import type { HomeWidgetSubject, HomeWidgetTemplateData } from './homeWidgetData';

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
