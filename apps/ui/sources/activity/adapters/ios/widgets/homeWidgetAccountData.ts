import type { MachinePresenceCounts } from '@/utils/sessions/machineUtils';

import type { HomeWidgetTemplateData } from './homeWidgetData';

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
