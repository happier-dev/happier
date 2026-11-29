import { buildActivityOverviewSnapshot } from '@/activity/attention/buildActivityOverviewSnapshot';
import type { ActivityOverviewSnapshot, SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { ACTIVITY_SURFACE_TARGETS, createActivitySurfaceSessionTarget } from '@/activity/actions/activitySurfaceTargets';
import {
    buildActivitySurfaceViewModel,
    type ActivitySurfaceCandidatePrivacyModeResolver,
} from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { LiveActivityPendingAction, LiveActivitySessionFacts } from '@/activity/presentation/buildLiveActivitySessionFacts';
import type { ActivitySurfaceSessionViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import { createLiveActivitySelectionSpec } from '@/activity/selection/activitySurfaceSelectionTypes';
import { resolveActivitySurfaceSlots } from '@/activity/selection/resolveActivitySurfaceSlots';
import type { SessionPresentationRecord as Session } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import {
    buildHappierFocusLiveActivityIdentity,
    buildLiveActivityInstanceKey,
    type LiveActivityIdentity,
} from './liveActivityIdentity';
import { resolveLiveActivityRelevanceScore, resolveLiveActivityUpdateBudget } from './resolveLiveActivityUpdateBudget';

const LIVE_ACTIVITY_STALE_AFTER_MS = 30 * 60_000;

export type LiveActivitySnapshotFreshness = 'fresh' | 'stale';

export type LiveActivitySnapshot = Partial<LiveActivitySessionFacts> & Readonly<{
    version: 1;
    generatedAt: number;
    staleAt: number;
    serverId: LiveActivityIdentity['serverId'];
    sessionId: string;
    activityName: LiveActivityIdentity['activityName'];
    activityInstanceKey: string;
    title: string;
    subtitle: string | null;
    previewText: string | null;
    statusText: string | null;
    attentionState: ActivitySurfaceSessionViewModel['attentionState'];
    presentationTemplate: ReturnType<typeof resolveLiveActivityUpdateBudget>['template'];
    apnsPriority: ReturnType<typeof resolveLiveActivityUpdateBudget>['apnsPriority'];
    relevanceScore: number;
    defaultTarget: string;
    sessionTarget: string;
    overflowCount: number;
    totalAttentionCount: number;
    allowActionButtons: boolean;
    labels: Readonly<{
        title: string;
        openLabel: string;
        inboxLabel: string;
        attentionLabel: string;
        replyLabel?: string;
        sendingLabel?: string;
        doneLabel?: string;
        failedLabel?: string;
    }>;
}>;

export function buildLiveActivitySnapshots(params: Readonly<{
    sessions: readonly Session[];
    overview?: ActivityOverviewSnapshot;
    policy: ActivitySurfacePolicy;
    nowMs?: number;
    staleAfterMs?: number;
    preferredPrimaryAddress?: SessionAddress | null;
    preferredPrimaryActivityInstanceKey?: string | null;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    readPendingAction?: (candidate: SessionActivityAttention, requestId: string) => LiveActivityPendingAction | null;
}>): readonly (LiveActivitySnapshot & LiveActivitySessionFacts)[] {
    const nowMs = params.nowMs ?? Date.now();
    const staleAfterMs = typeof params.staleAfterMs === 'number' && Number.isFinite(params.staleAfterMs)
        ? Math.max(0, params.staleAfterMs)
        : LIVE_ACTIVITY_STALE_AFTER_MS;
    const overview = params.overview ?? buildActivityOverviewSnapshot({
        sessions: params.sessions,
        nowMs,
    });
    const slots = resolveActivitySurfaceSlots({
        overview,
        selection: createLiveActivitySelectionSpec(params.policy),
        preferredPrimaryAddress: params.preferredPrimaryAddress ?? null,
    });
    const selectedSessions = resolvePreferredPrimaryActivityInstances({
        selectedSessions: slots.selectedSessions,
        eligibleSessions: slots.eligibleSessions,
        preferredPrimaryActivityInstanceKey: params.preferredPrimaryActivityInstanceKey ?? null,
    });
    return selectedSessions.map((candidate, index) => {
        const card = buildActivitySurfaceViewModel({
            candidate,
            policy: params.policy,
            showMachinePath: true,
            showPreviewText: params.policy.liveActivities.showPreviewText,
            nowMs,
            isPrimary: index === 0,
            resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
            liveActivity: { readPendingAction: params.readPendingAction
                ? requestId => params.readPendingAction?.(candidate, requestId) ?? null : undefined },
        });
        const identity = buildHappierFocusLiveActivityIdentity({
            serverId: card.serverId,
            sessionId: card.sessionId,
        });
        const budget = resolveLiveActivityUpdateBudget({
            attentionState: card.attentionState,
            runtimeVisibility: 'foreground_unlocked',
        });

        return {
            ...card.liveActivity,
            version: 1,
            generatedAt: nowMs,
            staleAt: nowMs + staleAfterMs,
            serverId: identity.serverId,
            sessionId: card.sessionId,
            activityName: identity.activityName,
            activityInstanceKey: buildLiveActivityInstanceKey(identity),
            title: card.title,
            subtitle: card.contextLine ?? card.subtitle,
            previewText: card.previewText,
            statusText: card.statusText,
            attentionState: card.attentionState,
            presentationTemplate: budget.template,
            apnsPriority: budget.apnsPriority,
            relevanceScore: resolveLiveActivityRelevanceScore(card.attentionState),
            defaultTarget: resolveLiveActivityDefaultTarget(params.policy, identity),
            sessionTarget: createActivitySurfaceSessionTarget(card.sessionId, identity.serverId),
            overflowCount: slots.overflowCount,
            totalAttentionCount: overview.counts.totalAttention,
            allowActionButtons: params.policy.liveActivities.allowActionButtons,
            labels: {
                title: 'Happier',
                openLabel: t('common.open'),
                inboxLabel: t('tabs.inbox'),
                attentionLabel: t('settingsNotifications.activitySurfaces.widgets.attentionTitle'),
                replyLabel: t('notifications.actions.questionReply'),
                sendingLabel: t('planOutput.sending'),
                doneLabel: t('common.done'),
                failedLabel: t('inbox.failed'),
            },
        };
    });
}

function resolveLiveActivityDefaultTarget(
    policy: ActivitySurfacePolicy,
    identity: LiveActivityIdentity,
): string {
    if (policy.tapTarget === 'open_sessions') {
        return ACTIVITY_SURFACE_TARGETS.openInbox;
    }

    return createActivitySurfaceSessionTarget(identity.sessionId, identity.serverId);
}

function buildSelectedCandidateActivityInstanceKey(candidate: Readonly<{
    session: Session;
    sessionId: string;
    serverId?: string | null;
}>): string {
    return buildLiveActivityInstanceKey(buildHappierFocusLiveActivityIdentity({
        serverId: candidate.serverId ?? candidate.session.serverId ?? null,
        sessionId: candidate.sessionId,
    }));
}

function resolvePreferredPrimaryActivityInstances(params: Readonly<{
    selectedSessions: readonly SessionActivityAttention[];
    eligibleSessions: readonly SessionActivityAttention[];
    preferredPrimaryActivityInstanceKey: string | null;
}>): readonly SessionActivityAttention[] {
    if (!params.preferredPrimaryActivityInstanceKey || params.selectedSessions.length === 0) {
        return params.selectedSessions;
    }

    const selectedIndex = params.selectedSessions.findIndex((candidate) =>
        buildSelectedCandidateActivityInstanceKey(candidate) === params.preferredPrimaryActivityInstanceKey
    );
    if (selectedIndex === 0) {
        return params.selectedSessions;
    }

    const preferred = selectedIndex > 0
        ? params.selectedSessions[selectedIndex]
        : params.eligibleSessions.find((candidate) =>
            buildSelectedCandidateActivityInstanceKey(candidate) === params.preferredPrimaryActivityInstanceKey
        );
    if (!preferred) return params.selectedSessions;
    return [
        preferred,
        ...params.selectedSessions.filter((candidate) =>
            buildSelectedCandidateActivityInstanceKey(candidate) !== params.preferredPrimaryActivityInstanceKey
        ),
    ].slice(0, params.selectedSessions.length);
}

export function buildStableLiveActivitySnapshotFingerprint(snapshot: LiveActivitySnapshot): string {
    const { generatedAt: _generatedAt, staleAt: _staleAt, ...stableSnapshot } = snapshot;
    return JSON.stringify(stableSnapshot);
}

export function resolveLiveActivitySnapshotFreshness(
    snapshot: Pick<LiveActivitySnapshot, 'staleAt'>,
    nowMs: number = Date.now(),
): LiveActivitySnapshotFreshness {
    return nowMs >= snapshot.staleAt ? 'stale' : 'fresh';
}
