import type { LocalActivityPresentationFacts } from '@happier-dev/protocol/activity/live/remoteUpdates';

import { ACTIVITY_SURFACE_TARGETS } from '@/activity/actions/activitySurfaceTargets';
import { resolveActivitySurfaceRoute } from '@/activity/actions/parseActivityInteraction';
import { buildActivityOverviewSnapshot } from '@/activity/attention/buildActivityOverviewSnapshot';
import type { ActivityAttentionItem, ActivityOverviewSnapshot } from '@/activity/attention/activityAttentionTypes';
import { resolveActivitySurfacePolicy, type ActivitySurfacePolicy, type ActivitySurfacePrivacyMode } from '@/activity/attention/resolveActivitySurfacePolicy';
import { buildActivitySurfaceCountsViewModel } from '@/activity/presentation/buildActivitySurfaceCountsViewModel';
import {
    buildActivitySurfaceItemViewModels,
    buildActivitySurfaceViewModel,
    resolvePrimaryActivitySurfaceTarget,
    type ActivitySurfaceCandidatePrivacyModeResolver,
    type ActivitySurfaceItemViewModel,
    type ActivitySurfaceWidgetSessionViewModel,
} from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { ActivitySurfaceCountsViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import { createWidgetSelectionSpec } from '@/activity/selection/activitySurfaceSelectionTypes';
import { buildOtherActivityItemForms, resolveActivitySurfaceSlots } from '@/activity/selection/resolveActivitySurfaceSlots';
import { DEFAULT_ACTIVITY_SURFACE_TIMING } from '@/activity/source/buildActivityOverviewFromSource';
import type { SessionPresentationRecord as Session } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { t } from '@/text';

export type ActivitySurfaceSnapshotLabels = Readonly<{
    focusTitle: string;
    sessionsTitle: string;
    emptyTitle: string;
    emptyLine: string;
    staleLabel: 'liveActivity.stale';
    openLabel: string;
    inboxLabel: string;
    attentionLabel: string;
    runningLabel: string;
    permissionLabel: string;
}>;

export type ActivitySurfaceSnapshot = Pick<LocalActivityPresentationFacts, 'otherItems'> & Readonly<{
    version: 1;
    generatedAt: number;
    staleAt: number;
    counts: ReturnType<typeof buildActivityOverviewSnapshot>['counts'];
    summaryCounts: ActivitySurfaceCountsViewModel;
    primary: ActivitySurfaceWidgetSessionViewModel | null;
    sessions: readonly ActivitySurfaceWidgetSessionViewModel[];
    items?: readonly ActivitySurfaceItemViewModel[];
    primaryItem?: ActivitySurfaceItemViewModel;
    defaultTarget: string;
    defaultRoute: string | null;
    inboxRoute: string | null;
    labels: ActivitySurfaceSnapshotLabels;
}>;

function buildActivitySurfaceSnapshotLabels(policy: ActivitySurfacePolicy): ActivitySurfaceSnapshotLabels {
    const sessionsTitle = (() => {
        switch (policy.widgets.mode) {
            case 'attention':
                return t('settingsNotifications.activitySurfaces.widgets.attentionTitle');
            case 'running':
                return t('settingsNotifications.activitySurfaces.widgets.runningTitle');
            case 'summary':
            default:
                return t('settingsNotifications.activitySurfaces.widgets.summaryTitle');
        }
    })();

    return {
        focusTitle: t('settingsNotifications.activitySurfaces.liveActivities.focusedTitle'),
        sessionsTitle,
        emptyTitle: t('tabs.sessions'),
        emptyLine: t('inbox.work.empty.title'),
        staleLabel: 'liveActivity.stale',
        openLabel: t('common.open'),
        inboxLabel: t('tabs.inbox'),
        attentionLabel: t('settingsNotifications.activitySurfaces.widgets.attentionTitle'),
        runningLabel: t('settingsNotifications.activitySurfaces.widgets.runningTitle'),
        permissionLabel: t('settingsNotifications.badges.permissionRequestsTitle'),
    };
}

export function buildActivitySurfaceSnapshot(params: Readonly<{
    sessions: readonly Session[];
    overview?: ActivityOverviewSnapshot;
    policy?: ActivitySurfacePolicy;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    resolveItemPrivacyMode?: (item: ActivityAttentionItem) => ActivitySurfacePrivacyMode | null;
}>): ActivitySurfaceSnapshot {
    const nowMs = params.nowMs ?? Date.now();
    const policy = params.policy ?? resolveActivitySurfacePolicy({});
    const overview = params.overview ?? buildActivityOverviewSnapshot({
        sessions: params.sessions,
        nowMs,
    });
    const slots = resolveActivitySurfaceSlots({
        overview,
        selection: createWidgetSelectionSpec(policy),
    });
    const sessions = slots.selectedSessions.map((candidate, index) => buildActivitySurfaceViewModel({
        candidate,
        policy,
        showMachinePath: policy.widgets.showMachinePath,
        showPreviewText: policy.widgets.showPreviewText,
        isPrimary: index === 0,
        nowMs,
        resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
        widget: true,
    }));
    const primary = sessions[0] ?? null;
    const staleAfterMs = slots.selectedSessions[0]?.surfaceTiming?.homeWidget.staleAfterMs
        ?? DEFAULT_ACTIVITY_SURFACE_TIMING.homeWidget.staleAfterMs;
    const defaultTarget = resolvePrimaryActivitySurfaceTarget(policy, primary?.sessionId ?? null, primary?.serverId);
    const items = buildActivitySurfaceItemViewModels({ selectedCandidates: slots.selectedCandidates, policy,
        resolveItemPrivacyMode: params.resolveItemPrivacyMode, showPreviewText: policy.widgets.showPreviewText });
    const primaryItem = slots.selectedCandidates[0]?.kind === 'item' ? items[0] : undefined;
    const otherItems = buildOtherActivityItemForms(slots, slots.selectedCandidates[0]);

    return {
        version: 1,
        generatedAt: nowMs,
        staleAt: nowMs + staleAfterMs,
        counts: overview.counts,
        summaryCounts: buildActivitySurfaceCountsViewModel(overview.counts),
        primary,
        sessions,
        ...(items.length ? { items } : {}),
        ...(primaryItem ? { primaryItem } : {}),
        ...(otherItems && { otherItems }),
        defaultTarget,
        defaultRoute: resolveActivitySurfaceRoute(defaultTarget, null),
        inboxRoute: resolveActivitySurfaceRoute(ACTIVITY_SURFACE_TARGETS.openInbox, null),
        labels: buildActivitySurfaceSnapshotLabels(policy),
    };
}
