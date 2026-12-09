import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, projectHappierFocusLiveActivityContent, projectLocalActivityItemContent,
    type LocalActivityItemDescriptor } from '@happier-dev/protocol/activity/live/remoteUpdates';

import { buildActivityOverviewSnapshot } from '@/activity/attention/buildActivityOverviewSnapshot';
import type { ActivityOverviewSnapshot, SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import {
    buildActivitySurfaceViewModel,
    type ActivitySurfaceCandidatePrivacyModeResolver,
    type ActivitySurfaceItemViewModel,
    type ActivitySurfaceItemPrivacyModeResolver,
} from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { LiveActivityPendingAction, LiveActivitySessionFacts } from '@/activity/presentation/buildLiveActivitySessionFacts';
import type { ActivitySurfaceSessionViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import { createLiveActivitySelectionSpec } from '@/activity/selection/activitySurfaceSelectionTypes';
import { buildOtherActivityItemForms, resolveActivitySurfaceSlots } from '@/activity/selection/resolveActivitySurfaceSlots';
import type { SessionPresentationRecord as Session } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { ActivityInstanceAddress, SessionAddress } from '@/sync/domains/session/sessionAddress';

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
    statusLabelKey?: ActivitySurfaceSessionViewModel['statusLabelKey'];
    attentionState: ActivitySurfaceSessionViewModel['attentionState'];
    presentationTemplate: ReturnType<typeof resolveLiveActivityUpdateBudget>['template'];
    apnsPriority: ReturnType<typeof resolveLiveActivityUpdateBudget>['apnsPriority'];
    relevanceScore: number;
    defaultTarget: string;
    sessionTarget: string;
    overflowCount: number | null;
    totalAttentionCount: number | null;
    allowActionButtons: boolean;
    titleKey?: 'liveActivity.state';
}>;

export type LiveActivityItemSnapshot = Omit<LiveActivitySnapshot, 'sessionId'> & Readonly<{
    sessionId: null;
    /** `glyph` names the kind of work the native view draws in the identity slot; it carries no content. */
    item: LocalActivityItemDescriptor & Readonly<{ glyph: ActivitySurfaceItemViewModel['glyph'] }>;
}>;

export type LiveActivityPresentationSnapshot = LiveActivitySnapshot | LiveActivityItemSnapshot;

type BuildLiveActivitySnapshotsParams = Readonly<{
    sessions: readonly Session[];
    overview?: ActivityOverviewSnapshot;
    policy: ActivitySurfacePolicy;
    nowMs?: number;
    staleAfterMs?: number;
    preferredPrimaryAddress?: SessionAddress | null;
    previousPrimaryAddress?: ActivityInstanceAddress | null;
    previousPrimaryActivityInstanceKey?: string | null;
    previousPrimaryChangedAtMs?: number | null;
    dwellMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
    resolveItemPrivacyMode?: ActivitySurfaceItemPrivacyModeResolver;
    readPendingAction?: (candidate: SessionActivityAttention, requestId: string) => LiveActivityPendingAction | null;
}>;

export function buildLiveActivitySnapshots(params: BuildLiveActivitySnapshotsParams & { includeItems: true }): readonly LiveActivityPresentationSnapshot[];
export function buildLiveActivitySnapshots(params: BuildLiveActivitySnapshotsParams): readonly (LiveActivitySnapshot & LiveActivitySessionFacts)[];
export function buildLiveActivitySnapshots(params: BuildLiveActivitySnapshotsParams & { includeItems?: true }): readonly LiveActivityPresentationSnapshot[] {
    const nowMs = params.nowMs ?? Date.now();
    const staleAfterMs = typeof params.staleAfterMs === 'number' && Number.isFinite(params.staleAfterMs)
        ? Math.max(0, params.staleAfterMs)
        : LIVE_ACTIVITY_STALE_AFTER_MS;
    const overview = params.overview ?? buildActivityOverviewSnapshot({
        sessions: params.sessions,
        nowMs,
    });
    const selection = createLiveActivitySelectionSpec(params.policy);
    const slots = resolveActivitySurfaceSlots({
        overview: params.includeItems ? overview : { ...overview, items: undefined },
        selection: selection.selectionReason === 'dynamic_primary'
            ? { ...selection, dwellMs: params.dwellMs, staleAfterMs }
            : selection,
        preferredPrimaryAddress: params.preferredPrimaryAddress,
        previousPrimaryAddress: params.previousPrimaryAddress,
        previousPrimaryActivityInstanceKey: params.previousPrimaryActivityInstanceKey,
        previousPrimaryChangedAtMs: params.previousPrimaryChangedAtMs,
        nowMs,
    });
    return slots.selectedCandidates.flatMap<LiveActivityPresentationSnapshot>((candidate, index) => {
        const otherItems = buildOtherActivityItemForms(slots, candidate);
        if (candidate.kind === 'item') {
            const card = buildActivitySurfaceViewModel({
                candidate,
                privacyMode: params.resolveItemPrivacyMode?.(candidate) ?? params.policy.privacyMode,
                showPreviewText: params.policy.liveActivities.showPreviewText,
            });
            const budget = resolveLiveActivityUpdateBudget({
                attentionState: candidate.attentionState, runtimeVisibility: 'foreground_unlocked',
            });
            const { workflow, review, triage, executionRun } = card;
            const snapshot = projectLocalActivityItemContent({
                version: 1, generatedAt: nowMs, staleAt: nowMs + staleAfterMs,
                activityName: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, activityInstanceKey: card.key,
                serverId: null, sessionId: null,
                previewCeiling: card.previewCeiling,
                ...(otherItems && { otherItems }),
                // The held step's label: the island leads with it as the ask (only present at include_preview).
                ...(card.askHeadline && { askHeadline: card.askHeadline }),
                item: {
                    kind: card.subjectKind, glyph: card.glyph, template: card.template, openTarget: card.interactionTarget,
                    workflow, review, triage, executionRun,
                    ...(candidate.sinceMs !== undefined && { sinceMs: candidate.sinceMs }),
                    ...(candidate.progress && { progress: candidate.progress }),
                },
                title: card.privacyMode === 'status_only' ? '' : card.title,
                subtitle: card.subtitle, previewText: null, statusText: card.workStatus.word,
                attentionState: candidate.attentionState, presentationTemplate: budget.template,
                apnsPriority: budget.apnsPriority, relevanceScore: resolveLiveActivityRelevanceScore(candidate.attentionState),
                work: { bucket: card.workStatus.bucket, tone: card.workStatus.tone },
                defaultTarget: card.interactionTarget, sessionTarget: card.interactionTarget,
                overflowCount: slots.overflowCount, totalAttentionCount: overview.counts.totalAttention, allowActionButtons: false,
            } satisfies LiveActivityItemSnapshot);
            return snapshot ? [snapshot] : [];
        }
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

        const statusText = card.statusLabelKey ? null : candidate.workStatus.word || null;
        const snapshot = projectHappierFocusLiveActivityContent({
            ...card.liveActivity,
            ...(card.executionRun && { executionRun: card.executionRun }),
            ...(otherItems && { otherItems }),
            generatedAt: nowMs,
            staleAt: nowMs + staleAfterMs,
            serverId: identity.serverId,
            sessionId: card.sessionId,
            activityName: identity.activityName,
            activityInstanceKey: buildLiveActivityInstanceKey(identity),
            title: card.title,
            subtitle: card.contextLine ?? card.subtitle,
            previewText: card.previewText,
            statusText,
            statusLabelKey: card.statusLabelKey,
            attentionState: card.attentionState,
            presentationTemplate: budget.template,
            apnsPriority: budget.apnsPriority,
            relevanceScore: resolveLiveActivityRelevanceScore(card.attentionState),
        }, {
            serverId: identity.serverId,
            openInbox: params.policy.tapTarget === 'open_sessions',
            previewCeiling: card.liveActivity.previewCeiling,
            contextSubtitle: card.contextLine,
            statusOnlyWord: statusText ?? undefined,
            overflowCount: slots.overflowCount,
            totalAttentionCount: overview.counts.totalAttention,
            allowActionButtons: card.liveActivity.decisionsAllowed ?? params.policy.liveActivities.allowActionButtons,
        });
        return snapshot ? [snapshot] : [];
    });
}

import { buildStableLiveActivitySnapshotFingerprint as buildStableLiveActivitySnapshotFingerprintImpl } from './liveActivitySnapshotFingerprint';

export function buildStableLiveActivitySnapshotFingerprint(snapshot: LiveActivityPresentationSnapshot): string {
    return buildStableLiveActivitySnapshotFingerprintImpl(snapshot);
}

export function resolveLiveActivitySnapshotFreshness(
    snapshot: Pick<LiveActivitySnapshot, 'staleAt'>,
    nowMs: number = Date.now(),
): LiveActivitySnapshotFreshness {
    return nowMs >= snapshot.staleAt ? 'stale' : 'fresh';
}
