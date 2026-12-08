import * as React from 'react';

import { useActivityAttentionSource, type MountedActivityAttentionSource } from '@/activity/source/useActivityAttentionSource';
import { useActivitySurfaceItemSource } from '@/activity/source/useActivitySurfaceItemSource';
import { useOpenWorkflowActivityRuns } from '@/activity/source/openWorkflowActivityRuns';
import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ConnectedServiceQuotaSummary } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { useActivityFollowCandidatesDemand } from '@/activity/source/activityPersonalSessionMembership';

export type DesktopActivityOverlaySource = ActivityAttentionSource & Readonly<{
    quotaSummaries: ReadonlyArray<ConnectedServiceQuotaSummary>;
}>;

const EMPTY_QUOTA_SUMMARIES: readonly ConnectedServiceQuotaSummary[] = [];

export function useDesktopActivityOverlaySource(options?: Readonly<{
    detailDemanded?: boolean;
    detailAddresses?: readonly SessionAddress[];
    quotaSummaries?: readonly ConnectedServiceQuotaSummary[];
}>): DesktopActivityOverlaySource & MountedActivityAttentionSource {
    useActivityFollowCandidatesDemand(options?.detailDemanded === true);
    const source = useActivityAttentionSource({
        includeSessionMessages: options?.detailDemanded === true,
        detailAddresses: options?.detailAddresses,
    });
    const summaries = options?.detailDemanded ? options.quotaSummaries ?? EMPTY_QUOTA_SUMMARIES : EMPTY_QUOTA_SUMMARIES;
    const nonSession = useActivitySurfaceItemSource(true);
    const openedWork = useOpenWorkflowActivityRuns(true);

    return React.useMemo(() => ({
        ...source,
        nonSession,
        openedWork,
        quotaSummaries: summaries,
    }), [source, summaries, nonSession, openedWork]);
}
