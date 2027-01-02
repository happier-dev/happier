import type { ConnectedServiceQuotaSummary } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { presentConnectedServiceQuotaFreshness } from '@/sync/domains/connectedServices/presentConnectedServiceQuotaFreshness';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { DesktopActivityOverlayQuotaSummarySnapshot } from './desktopActivityOverlaySnapshotTypes';

function formatRemainingSummary(summary: ConnectedServiceQuotaSummary, nowMs: number): string | null {
    const primaryMeter = summary.primaryMeter;
    if (!primaryMeter) {
        return summary.planLabel ? `${summary.planLabel}` : null;
    }

    const remaining = primaryMeter.remainingPct;
    const utilization = primaryMeter.utilizationPct;
    if (remaining == null && utilization == null) {
        return summary.planLabel ? `${summary.planLabel}` : null;
    }

    const meterLabel = primaryMeter.label.trim();
    const remainingLabel = remaining == null ? null : `${remaining}% remaining`;
    const utilizationLabel = utilization == null ? null : `${utilization}% used`;
    const { staleSince } = presentConnectedServiceQuotaFreshness(summary, nowMs);
    const asOf = staleSince === null ? null : t('settingsOverview.asOf', { time: formatAsOfTime(staleSince) });
    const detail = [remainingLabel, utilizationLabel, asOf].filter((value): value is string => Boolean(value)).join(' • ');
    if (meterLabel.length === 0) {
        return detail || null;
    }
    return detail ? `${meterLabel}: ${detail}` : meterLabel;
}

export function buildDesktopActivityOverlayQuotaSummarySnapshots(
    summaries: ReadonlyArray<ConnectedServiceQuotaSummary>,
    nowMs: number,
): readonly DesktopActivityOverlayQuotaSummarySnapshot[] {
    return summaries.slice(0, 3).map((summary) => ({
        id: summary.key,
        title: summary.profileLabel?.trim() || summary.serviceLabel,
        summary: formatRemainingSummary(summary, nowMs),
    }));
}
