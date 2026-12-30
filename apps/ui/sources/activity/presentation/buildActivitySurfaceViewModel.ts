import { projectActivityItemPreview, projectLocalActivityAskFacts, projectLocalActivityItemForm,
    type LocalActivityItemForm, type LocalActivityPresentationFacts } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { restrictAttentionPreviewBehavior } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { readLockedSessionName } from '@/utils/sessions/sessionUtils';
import { activityItemInteractionTarget } from '@/activity/actions/resolveActivityItemOpenRoute';

import type { ActivityAttentionItem, ActivitySurfaceCandidate, SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import { t } from '@/text';
import { normalizeActivityPreviewText } from '@/activity/attention/buildActivityPreviewText';
import type { ActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import {
    ACTIVITY_SURFACE_TARGETS,
    createActivitySurfaceSessionRoute,
    createActivitySurfaceSessionTarget,
} from '@/activity/actions/activitySurfaceTargets';
import type { ActivitySurfaceSessionViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import {
    buildLiveActivitySessionFacts,
    readActivityRequestSemanticSummary,
    readSystemActivitySessionFacts,
    type LiveActivityPendingAction,
    type LiveActivitySessionFacts,
} from './buildLiveActivitySessionFacts';
import { resolveSessionContextLine } from '@/sync/domains/session/presentation/sessionContextPresentation';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import { readSessionListPresentationDisplay } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';

function resolveViewModelTitle(params: Readonly<{
    candidate: SessionActivityAttention;
    mayShowPrivateContent: boolean;
    /** The device opened the content, so the candidate's title is the real in-app name. */
    candidateNamesContent: boolean;
    statusText: string;
    privacyMode: ActivitySurfacePolicy['privacyMode'];
}>): string {
    // An off-app surface also honours the Home's notification ceiling, so it never falls back to
    // the in-app name of content this device opened; an unread candidate's title is already safe.
    if (!params.mayShowPrivateContent) {
        return params.candidateNamesContent ? readLockedSessionName() : params.candidate.title;
    }
    if (params.privacyMode === 'status_only') {
        return params.statusText;
    }

    return params.candidate.title;
}

function resolveViewModelSubtitle(params: Readonly<{
    candidate: SessionActivityAttention;
    mayShowWorkspace: boolean;
}>): string | null {
    if (!params.mayShowWorkspace) return null;
    const subtitle = params.candidate.subtitle.trim();
    return subtitle.length > 0 ? subtitle : null;
}

function resolveViewModelStatusText(params: Readonly<{
    statusText: string;
    privacyMode: ActivitySurfacePolicy['privacyMode'];
}>): string | null {
    if (params.privacyMode === 'status_only') {
        return null;
    }
    const trimmed = params.statusText.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function resolveViewModelPreviewText(params: Readonly<{
    candidate: SessionActivityAttention;
    mayShowPrivateContent: boolean;
    privacyMode: ActivitySurfacePolicy['privacyMode'];
    showPreviewText: boolean;
}>): string | null {
    if (!params.mayShowPrivateContent) return null;
    if (params.privacyMode !== 'include_preview') {
        return null;
    }
    if (!params.showPreviewText) {
        return null;
    }

    const previewText = readSessionDisplayTitleField(params.candidate.presentationSource
        ? readSessionListPresentationDisplay(params.candidate.presentationSource) : params.candidate.session).value;
    if (!previewText) return null;

    const normalizedPreviewText = normalizeActivityPreviewText(previewText);
    return normalizedPreviewText.length > 0 ? normalizedPreviewText : null;
}

export function resolvePrimaryActivitySurfaceTarget(
    policy: ActivitySurfacePolicy,
    sessionId: string | null,
    serverId?: string | null,
): string {
    if (policy.tapTarget === 'open_sessions' || !sessionId) {
        return ACTIVITY_SURFACE_TARGETS.openInbox;
    }

    return createActivitySurfaceSessionTarget(sessionId, serverId);
}

/**
 * Privacy for one candidate. Surfaces that resolved the candidate's own Home
 * delivery plan supply it here; the policy value remains the fallback for
 * callers with no Home-qualified plan.
 */
export type ActivitySurfaceItemPrivacyModeResolver =
    (item: ActivityAttentionItem) => ActivitySurfacePolicy['privacyMode'] | null | undefined;

export type ActivitySurfaceCandidatePrivacyModeResolver =
    (candidate: SessionActivityAttention) => ActivitySurfacePolicy['privacyMode'] | null | undefined;

type BuildActivitySurfaceViewModelParams = Readonly<{
    candidate: SessionActivityAttention;
    policy: ActivitySurfacePolicy;
    showMachinePath: boolean;
    showPreviewText: boolean;
    /** False drops the Home from the context line, for a surface whose rows all share one Home. */
    showHome?: boolean;
    isPrimary: boolean;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
}>;

type LiveActivityPresentation = Readonly<{
    readPendingAction?: (requestId: string) => LiveActivityPendingAction | null;
}>;

export type ProjectedActivitySurfaceSessionViewModel = ActivitySurfaceSessionViewModel
    & Readonly<{ mayShowWorkspace: boolean }>;

export type ActivitySurfaceWidgetSessionViewModel = ProjectedActivitySurfaceSessionViewModel
    & Pick<LiveActivitySessionFacts, 'work' | 'identity'>
    & LocalActivityPresentationFacts
    & Readonly<{ sinceMs: number | null; previewCeiling: ActivitySurfacePolicy['privacyMode'] }>;

export type ActivitySurfaceItemViewModel = LocalActivityItemForm & Readonly<{
    key: string;
    interactionTarget: string;
    subjectKind: ActivityAttentionItem['subject']['kind'];
    privacyMode: ActivitySurfacePolicy['privacyMode'];
    previewCeiling: ActivitySurfacePolicy['privacyMode'];
    glyph: ActivityAttentionItem['glyph'];
    template: ActivityAttentionItem['template'];
    workStatus: ActivityAttentionItem['workStatus'];
    title: string;
    subtitle: string | null;
    progress?: ActivityAttentionItem['progress'];
    /** "Step 3 of 5": present exactly when `progress` is (the native widget draws its rail only beside it). */
    progressLabel?: string;
    /** The one primary action's words on a needs-you item ("Review step"). */
    openLabel?: string;
    /** The ask in plain words while the item waits on you; only where previews show. */
    askHeadline?: string;
    /** When the owning Run or notice began (a hold has none: its Run's age is not a wait). */
    sinceMs?: number;
    openTarget?: ActivityAttentionItem['openTarget'];
    /**
     * How many of the surface's selected Sessions read before this item, so a renderer can draw Sessions and
     * items as one list in the selection's order. Set by `buildActivitySurfaceItemViewModels`.
     */
    sessionsBefore?: number;
}>;

/** The step the run is on, counted from one and never past the last. */
function formatActivityItemStep(progress: NonNullable<ActivityAttentionItem['progress']>): string {
    return t('settingsNotifications.activitySurfaces.items.stepProgress', {
        current: Math.min(progress.completed + 1, progress.total),
        total: progress.total,
    });
}

function resolveActivityItemOpenLabel(glyph: ActivityAttentionItem['glyph']): string {
    switch (glyph) {
        case 'workflow': return t('settingsNotifications.activitySurfaces.items.reviewStep');
        case 'review': return t('settingsNotifications.activitySurfaces.items.openReview');
        case 'triage': return t('settingsNotifications.activitySurfaces.items.openIssue');
    }
}

type BuildActivitySurfaceItemViewModelParams = Readonly<{
    candidate: ActivityAttentionItem;
    privacyMode: ActivitySurfacePolicy['privacyMode'];
    showPreviewText?: boolean;
}>;

export function buildActivitySurfaceViewModel(params: BuildActivitySurfaceItemViewModelParams): ActivitySurfaceItemViewModel;
export function buildActivitySurfaceViewModel(params: BuildActivitySurfaceViewModelParams & {
    liveActivity: LiveActivityPresentation;
}): ProjectedActivitySurfaceSessionViewModel & { liveActivity: LiveActivitySessionFacts };
export function buildActivitySurfaceViewModel(params: BuildActivitySurfaceViewModelParams & {
    widget: true;
}): ActivitySurfaceWidgetSessionViewModel;
export function buildActivitySurfaceViewModel(params: BuildActivitySurfaceViewModelParams): ProjectedActivitySurfaceSessionViewModel;
export function buildActivitySurfaceViewModel(params: BuildActivitySurfaceItemViewModelParams | (BuildActivitySurfaceViewModelParams & {
    liveActivity?: LiveActivityPresentation;
    widget?: true;
})): ActivitySurfaceItemViewModel | (ProjectedActivitySurfaceSessionViewModel & { liveActivity?: LiveActivitySessionFacts }) {
    if ('privacyMode' in params) {
        const { candidate, privacyMode, showPreviewText } = params;
        const effective = restrictAttentionPreviewBehavior(privacyMode, showPreviewText === false ? 'title_only' : 'include_preview');
        const display = projectActivityItemPreview(candidate, effective);
        const includesDetails = effective === 'include_preview';
        const key = candidate.activityInstanceKey;
        const template = includesDetails ? candidate.template : 'status';
        return {
            key,
            interactionTarget: activityItemInteractionTarget(candidate),
            subjectKind: candidate.subject.kind,
            glyph: candidate.glyph,
            template,
            workStatus: candidate.workStatus,
            privacyMode: effective,
            previewCeiling: effective,
            title: display.title ?? candidate.workStatus.word,
            subtitle: display.subtitle,
            ...projectLocalActivityItemForm(candidate, effective),
            ...(candidate.progress && { progress: candidate.progress }),
            ...(template === 'progress' && candidate.progress ? {
                progressLabel: formatActivityItemStep(candidate.progress),
            } : {}),
            ...(template === 'needs_you' ? { openLabel: resolveActivityItemOpenLabel(candidate.glyph) } : {}),
            ...(includesDetails && candidate.askHeadline ? { askHeadline: candidate.askHeadline } : {}),
            ...(candidate.sinceMs !== undefined ? { sinceMs: candidate.sinceMs } : {}),
            ...(effective === 'status_only' ? {} : { openTarget: candidate.openTarget }),
        };
    }
    const privacyMode = params.resolveCandidatePrivacyMode?.(params.candidate) ?? params.policy.privacyMode;
    const isStatusOnly = params.candidate.session.viewer?.attention.presentation === 'status_only';
    const contentReadable = isSessionAwarenessContentReadableV1(params.candidate.awareness.encryption);
    const mayShowPrivateContent = !isStatusOnly && contentReadable;
    const mayShowWorkspace = params.showMachinePath && mayShowPrivateContent && privacyMode === 'include_preview';
    const statusText = params.candidate.workStatus.word;
    const systemStatusOnly = (params.widget || params.liveActivity !== undefined) && (privacyMode === 'status_only' || isStatusOnly);
    const showIdentity = mayShowPrivateContent && !systemStatusOnly;
    const systemPreviewCeiling = restrictAttentionPreviewBehavior(
        systemStatusOnly || !contentReadable ? 'status_only' : privacyMode,
        params.showPreviewText ? 'include_preview' : 'title_only',
    );
    const widgetFacts = params.widget ? readSystemActivitySessionFacts(params.candidate, showIdentity) : null;
    const widgetAsk = widgetFacts?.request;
    const canExecuteDirectActions = params.candidate.directActionCapability?.canExecute === true;
    const contextLine = resolveSessionContextLine(params.candidate.context, {
        showWorkspace: mayShowWorkspace,
        showHome: params.showHome,
    });

    return {
        serverId: params.candidate.serverId ?? params.candidate.session.serverId ?? null,
        serverUrl: params.candidate.serverUrl ?? null,
        serverName: params.candidate.serverName ?? null,
        sessionId: params.candidate.sessionId,
        contextLine,
        mayShowWorkspace,
        title: systemStatusOnly ? statusText : resolveViewModelTitle({
            candidate: params.candidate,
            mayShowPrivateContent,
            candidateNamesContent: contentReadable,
            statusText,
            privacyMode,
        }),
        subtitle: resolveViewModelSubtitle({
            candidate: params.candidate,
            mayShowWorkspace,
        }),
        previewText: resolveViewModelPreviewText({
            candidate: params.candidate,
            mayShowPrivateContent,
            privacyMode,
            showPreviewText: params.showPreviewText,
        }),
        statusText: systemStatusOnly ? null : resolveViewModelStatusText({
            statusText,
            privacyMode,
        }),
        ...(params.candidate.statusLabelKey && { statusLabelKey: params.candidate.statusLabelKey }),
        attentionState: params.candidate.attentionState,
        ...projectLocalActivityItemForm({ executionRun: params.candidate.executionRun }, systemPreviewCeiling),
        route: params.candidate.route ?? createActivitySurfaceSessionRoute(
            params.candidate.sessionId,
            params.candidate.address?.serverId ?? params.candidate.serverId,
        ),
        target: params.candidate.target ?? createActivitySurfaceSessionTarget(
            params.candidate.sessionId,
            params.candidate.address?.serverId ?? params.candidate.serverId,
        ),
        defaultTarget: params.candidate.target ?? createActivitySurfaceSessionTarget(
            params.candidate.sessionId,
            params.candidate.address?.serverId ?? params.candidate.serverId,
        ),
        activityName: params.candidate.activityName ?? null,
        activityInstanceKey: params.candidate.activityInstanceKey ?? null,
        canExecuteDirectActions,
        updatedAt: params.candidate.presentationSource?.lifecycle.updatedAt ?? params.candidate.session.updatedAt,
        isPrimary: params.isPrimary,
        ...(widgetFacts ? {
            work: widgetFacts.work,
            identity: widgetFacts.identity,
            previewCeiling: systemPreviewCeiling,
            sinceMs: (systemPreviewCeiling === 'status_only' ? null : widgetFacts.request?.createdAt)
                ?? widgetFacts.turnStartedAtMs,
            ...(widgetAsk && projectLocalActivityAskFacts({
                sinceMs: widgetAsk.createdAt,
                semanticSummary: systemPreviewCeiling === 'include_preview' ? readActivityRequestSemanticSummary(widgetAsk) : undefined,
            }, systemPreviewCeiling, canExecuteDirectActions)),
        } : {}),
        ...(params.liveActivity ? { liveActivity: buildLiveActivitySessionFacts({
            candidate: params.candidate,
            previewCeiling: systemPreviewCeiling,
            showIdentity,
            allowActions: params.policy.liveActivities.allowActionButtons && canExecuteDirectActions,
            readPendingAction: params.liveActivity.readPendingAction,
        }) } : {}),
    };
}

export function buildActivitySurfaceViewModels(params: Readonly<{
    candidates: readonly SessionActivityAttention[];
    policy: ActivitySurfacePolicy;
    showMachinePath: boolean;
    showPreviewText: boolean;
    showHome?: boolean;
    nowMs?: number;
    resolveCandidatePrivacyMode?: ActivitySurfaceCandidatePrivacyModeResolver;
}>): readonly ProjectedActivitySurfaceSessionViewModel[] {
    return params.candidates.map((candidate, index) =>
        buildActivitySurfaceViewModel({
            candidate,
            policy: params.policy,
            showMachinePath: params.showMachinePath,
            showPreviewText: params.showPreviewText,
            showHome: params.showHome,
            isPrimary: index === 0,
            nowMs: params.nowMs,
            resolveCandidatePrivacyMode: params.resolveCandidatePrivacyMode,
        }),
    );
}

/**
 * The selected items in the selection's order, each knowing how many selected Sessions read before it,
 * so Sessions and items sort as one list on every surface that draws both.
 */
export function buildActivitySurfaceItemViewModels(params: Readonly<{
    selectedCandidates: readonly ActivitySurfaceCandidate[];
    policy: ActivitySurfacePolicy;
    resolveItemPrivacyMode?: ActivitySurfaceItemPrivacyModeResolver;
    showPreviewText?: boolean;
}>): readonly ActivitySurfaceItemViewModel[] {
    let sessionsBefore = 0;
    return params.selectedCandidates.flatMap((candidate) => {
        if (candidate.kind !== 'item') {
            sessionsBefore += 1;
            return [];
        }
        return [{
            ...buildActivitySurfaceViewModel({ candidate,
                privacyMode: params.resolveItemPrivacyMode?.(candidate) ?? params.policy.privacyMode,
                showPreviewText: params.showPreviewText }),
            sessionsBefore,
        }];
    });
}
