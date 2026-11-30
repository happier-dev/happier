import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import type { ActivitySurfaceCandidatePrivacyModeResolver, ActivitySurfaceItemPrivacyModeResolver } from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { ActivityOverviewSnapshot } from '@/activity/attention/activityAttentionTypes';
import type { SessionPresentationRecord as Session } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { normalizeSessionAddress, type ActivityInstanceAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';

import { buildLiveActivitySnapshots, type LiveActivityPresentationSnapshot } from './buildLiveActivitySnapshots';

const LIVE_ACTIVITY_DYNAMIC_PRIMARY_DWELL_MS = 90_000;

export type LiveActivityReconciliationState = Readonly<{
    snapshots: readonly LiveActivityPresentationSnapshot[];
    preferredPrimaryAddress: SessionAddress | null;
    primaryAddress: ActivityInstanceAddress | null;
    primaryItemKey: string | null;
    preferredPrimaryChangedAtMs: number | null;
}>;

export function resolveLiveActivityReconciliationState(params: Readonly<{
    sessions: readonly Session[];
    overview?: ActivityOverviewSnapshot;
    policy: ActivitySurfacePolicy;
    currentPreferredPrimaryAddress?: SessionAddress | null;
    previousPrimaryAddress?: ActivityInstanceAddress | null;
    previousPrimaryItemKey?: string | null;
    currentPreferredPrimaryChangedAtMs?: number | null;
    dwellMs?: number;
    staleAfterMs?: number;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    resolveItemPrivacyMode?: ActivitySurfaceItemPrivacyModeResolver;
    readPendingAction?: Parameters<typeof buildLiveActivitySnapshots>[0]['readPendingAction'];
}>): LiveActivityReconciliationState {
    const nowMs = params.nowMs ?? Date.now();
    const dwellMs = typeof params.dwellMs === 'number' && Number.isFinite(params.dwellMs)
        ? Math.max(0, params.dwellMs)
        : LIVE_ACTIVITY_DYNAMIC_PRIMARY_DWELL_MS;
    const snapshots = buildLiveActivitySnapshots({
        includeItems: true,
        sessions: params.sessions,
        overview: params.overview,
        policy: params.policy,
        preferredPrimaryAddress: params.currentPreferredPrimaryAddress,
        previousPrimaryAddress: params.previousPrimaryAddress,
        previousPrimaryActivityInstanceKey: params.previousPrimaryItemKey,
        previousPrimaryChangedAtMs: params.currentPreferredPrimaryChangedAtMs,
        dwellMs,
        staleAfterMs: params.staleAfterMs,
        nowMs,
        resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
        resolveItemPrivacyMode: params.resolveItemPrivacyMode,
        readPendingAction: params.readPendingAction,
    });
    const primary = snapshots[0];
    const primaryAddress = primary?.sessionId ? { serverId: primary.serverId, sessionId: primary.sessionId } : null;
    const primaryItemKey = primary?.sessionId === null ? primary.activityInstanceKey : null;
    const keptPrimary = primaryItemKey ? primaryItemKey === params.previousPrimaryItemKey
        : primaryAddress && params.previousPrimaryAddress
        && primaryAddress.serverId === params.previousPrimaryAddress.serverId
        && primaryAddress.sessionId === params.previousPrimaryAddress.sessionId;

    return {
        snapshots,
        preferredPrimaryAddress: params.policy.liveActivities.strategy === 'pinned_primary' && primaryAddress
            ? normalizeSessionAddress(primaryAddress.serverId, primaryAddress.sessionId)
            : null,
        primaryAddress,
        primaryItemKey,
        preferredPrimaryChangedAtMs: primary ? (keptPrimary ? params.currentPreferredPrimaryChangedAtMs ?? nowMs : nowMs) : null,
    };
}
