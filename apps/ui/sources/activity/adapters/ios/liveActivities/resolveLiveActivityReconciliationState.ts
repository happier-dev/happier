import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import type { ActivitySurfaceCandidatePrivacyModeResolver } from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { ActivityOverviewSnapshot } from '@/activity/attention/activityAttentionTypes';
import type { SessionPresentationRecord as Session } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { normalizeSessionAddress, type ActivityInstanceAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';

import { buildLiveActivitySnapshots, type LiveActivitySnapshot } from './buildLiveActivitySnapshots';

const LIVE_ACTIVITY_DYNAMIC_PRIMARY_DWELL_MS = 90_000;

export type LiveActivityReconciliationState = Readonly<{
    snapshots: readonly LiveActivitySnapshot[];
    preferredPrimaryAddress: SessionAddress | null;
    primaryAddress: ActivityInstanceAddress | null;
    preferredPrimaryChangedAtMs: number | null;
}>;

export function resolveLiveActivityReconciliationState(params: Readonly<{
    sessions: readonly Session[];
    overview?: ActivityOverviewSnapshot;
    policy: ActivitySurfacePolicy;
    currentPreferredPrimaryAddress?: SessionAddress | null;
    previousPrimaryAddress?: ActivityInstanceAddress | null;
    currentPreferredPrimaryChangedAtMs?: number | null;
    dwellMs?: number;
    staleAfterMs?: number;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    readPendingAction?: Parameters<typeof buildLiveActivitySnapshots>[0]['readPendingAction'];
}>): LiveActivityReconciliationState {
    const nowMs = params.nowMs ?? Date.now();
    const dwellMs = typeof params.dwellMs === 'number' && Number.isFinite(params.dwellMs)
        ? Math.max(0, params.dwellMs)
        : LIVE_ACTIVITY_DYNAMIC_PRIMARY_DWELL_MS;
    const snapshots = buildLiveActivitySnapshots({
        sessions: params.sessions,
        overview: params.overview,
        policy: params.policy,
        preferredPrimaryAddress: params.currentPreferredPrimaryAddress,
        previousPrimaryAddress: params.previousPrimaryAddress,
        previousPrimaryChangedAtMs: params.currentPreferredPrimaryChangedAtMs,
        dwellMs,
        staleAfterMs: params.staleAfterMs,
        nowMs,
        resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
        readPendingAction: params.readPendingAction,
    });
    const primary = snapshots[0];
    const primaryAddress = primary ? { serverId: primary.serverId, sessionId: primary.sessionId } : null;
    const keptPrimary = primaryAddress && params.previousPrimaryAddress
        && primaryAddress.serverId === params.previousPrimaryAddress.serverId
        && primaryAddress.sessionId === params.previousPrimaryAddress.sessionId;

    return {
        snapshots,
        preferredPrimaryAddress: params.policy.liveActivities.strategy === 'pinned_primary' && primary
            ? normalizeSessionAddress(primary.serverId, primary.sessionId)
            : null,
        primaryAddress,
        preferredPrimaryChangedAtMs: primary ? (keptPrimary ? params.currentPreferredPrimaryChangedAtMs ?? nowMs : nowMs) : null,
    };
}
