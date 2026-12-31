import { resolvePersonalFollowOnceAttentionV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionInboxAttentionV1, type SessionInboxAttentionClassificationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { inboxItemViewV1, type InboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { resolvePendingRequestAttentionReasonV1, type SessionPersonalAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import { readSessionWorkflowStepRunId } from '@/components/sessions/work/readSessionWorkflowStepRunId';
import type { Message } from "@happier-dev/session-core/messages";
import { selectFirstSessionPendingRequest, sortSessionPendingRequests, type PendingOccurrenceOrder } from './rankPendingOccurrences';
import type {
    ActivityOverviewSnapshot,
    SessionActivityAttention,
} from '@/activity/attention/activityAttentionTypes';
import type { SessionBulkActionTarget } from '@/components/sessions/actions/sessionBulkActionTypes';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { isTranscriptPendingRequestAnswerable } from '@/utils/sessions/deriveTranscriptInteraction';
import { listSessionListPresentationPendingRequests } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readExternalSessionAttention } from '@/sync/domains/session/external/readExternalSessionAttention';
import { ownerMetadataForAttention } from '@/sync/domains/session/readState/sessionViewerAttention';
import { readSessionListPresentationOwnerMetadataField } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { listPendingSessionRequests, withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';

export type InboxSessionAttentionEntry = Readonly<{
    appearanceColor?: SessionAppearanceColor | null;
    candidate: SessionActivityAttention;
    pendingPermissions: readonly PendingPermissionRequest[];
    pendingUserActions: readonly PendingPermissionRequest[];
    /** The transient Session already admitted with these requests on their own Home. */
    requestSession?: Session;
    /** Readable current requests can explain attention even when this client cannot answer them. */
    requestDetails?: Readonly<{
        permissions: readonly PendingPermissionRequest[];
        userActions: readonly PendingPermissionRequest[];
    }>;
}>;

export function readInboxSessionTopRequest(
    entry: InboxSessionAttentionEntry, scope?: 'readable',
): PendingPermissionRequest | undefined {
    const details = scope === 'readable' ? entry.requestDetails : undefined;
    const permission = (details?.permissions ?? entry.pendingPermissions)[0];
    const userAction = (details?.userActions ?? entry.pendingUserActions)[0];
    if (!permission || !userAction) return permission ?? userAction;
    // The heads are already ordered within their lanes. A permission is always an approval.
    return selectFirstSessionPendingRequest([permission, userAction]) ?? undefined;
}

export type InboxSessionPresentation = Readonly<{
    sessionsNeedingAttention: readonly InboxSessionAttentionEntry[];
    readySessions: readonly (SessionActivityAttention & Readonly<{ appearanceColor?: SessionAppearanceColor | null }>)[];
    markAllReadTargets: readonly SessionBulkActionTarget[];
    pendingRequestHydrationTargets: readonly SessionAddress[];
}>;

export type InboxSessionCandidateClassification = SessionInboxAttentionClassificationV1 & Readonly<{
    view: InboxItemViewV1 | null;
}>;

function buildInboxSessionRequestDetails(
    entry: Pick<InboxSessionAttentionEntry, 'candidate' | 'appearanceColor' | 'requestSession'>,
    requests: readonly PendingPermissionRequest[],
    reasons: readonly SessionPersonalAttentionReasonV1[],
    interaction: Parameters<typeof isTranscriptPendingRequestAnswerable>[0],
    order?: PendingOccurrenceOrder,
    machineReachability = entry.candidate.requestMachineReachability,
): InboxSessionAttentionEntry {
    const permissions: PendingPermissionRequest[] = [];
    const userActions: PendingPermissionRequest[] = [];
    const pendingPermissions: PendingPermissionRequest[] = [];
    const pendingUserActions: PendingPermissionRequest[] = [];
    for (const request of sortSessionPendingRequests(requests, order)) {
        if (!reasons.includes(resolvePendingRequestAttentionReasonV1(request))) continue;
        // A Session Action approval still uses the Session's user-action answer form.
        const permission = request.kind === 'permission';
        (permission ? permissions : userActions).push(request);
        if (isTranscriptPendingRequestAnswerable(interaction, request, machineReachability)) {
            (permission ? pendingPermissions : pendingUserActions).push(request);
        }
    }
    return { ...entry, requestDetails: { permissions, userActions }, pendingPermissions, pendingUserActions };
}

export function applyInboxPendingRequestRead(entry: InboxSessionAttentionEntry,
    details: Extract<PendingNavigationDetailsResult, { kind: 'available' }>,
    order?: PendingOccurrenceOrder,
): InboxSessionAttentionEntry {
    return buildInboxSessionRequestDetails({ ...entry, requestSession: details.session },
        details.requests, entry.candidate.personalAttention.reasons, details.session, order, details.machineReachability);
}

/**
 * Normalize the existing Activity owner facts for C1 without loading request details.
 */
export function classifyInboxSessionCandidate(
    candidate: SessionActivityAttention,
    questionType?: NonNullable<PendingPermissionRequest['questionV1']>['type'],
): InboxSessionCandidateClassification {
    const delivery = candidate.session.viewer?.follow.onceDelivery;
    const readState = candidate.session.viewer?.readState;
    // A Discussion's news has its own Inbox row, with its own read state; its Session does not repeat it.
    const reasons = candidate.personalAttention.reasons.filter(reason => reason !== 'mentioned' && reason !== 'unread_discussion');
    const classification = resolveSessionInboxAttentionV1({
        personalAttention: { reasons, needsAttention: candidate.hasAttention && reasons.length > 0 },
        hasBlockedPendingDelivery: candidate.reasons.hasBlockedPendingDelivery,
        questionType,
        working: candidate.awareness.operational.reasons.includes('working')
            || candidate.awareness.operational.reasons.includes('background_activity'),
        ready: candidate.attentionState === 'ready' || candidate.awareness.operational.reasons.includes('ready')
            || (Boolean(candidate.followRulePolicies?.length) && reasons.includes('unread')
                && readState?.state === 'tracking' && readState.unreadSince !== null),
        onceDelivery: delivery,
        onceAttentionReason: resolvePersonalFollowOnceAttentionV1({ delivery }),
    });
    const view = classification.type === null ? null
        : reasons.includes('manual') ? 'needs_you' : inboxItemViewV1(classification.type);
    return { ...classification, view };
}

/** What a Workflow step's Session has in the Inbox for its Run: a request that asks the person, or only its unread result. */
export type InboxStepRun = Readonly<{ serverId: string; runId: string; asks: boolean }>;

/** Null for every other Session, and for the unread result of a step the person follows themselves: that is its own news. */
export function readInboxStepRun(
    candidate: SessionActivityAttention,
    serverId: string | null | undefined,
    classification?: InboxSessionCandidateClassification,
): InboxStepRun | null {
    const runId = readSessionWorkflowStepRunId(candidate.session);
    if (!serverId || !runId) return null;
    const { type, section, view } = classification ?? classifyInboxSessionCandidate(candidate);
    if (type === 'approval' || type === 'decision') return { serverId, runId, asks: true };
    const follow = candidate.session.viewer?.follow;
    if (section !== 'ready' || view !== 'updates' || follow?.follows || follow?.once || follow?.onceDelivery) return null;
    return { serverId, runId, asks: false };
}

/** The request-detail demand shared by Inbox's source and its presentation. */
export function inboxSessionCandidateNeedsRequestDetails(
    candidate: SessionActivityAttention,
    classification: InboxSessionCandidateClassification = classifyInboxSessionCandidate(candidate),
): boolean {
    return classification.section === 'needs_attention'
        && isSessionAwarenessContentReadableV1(candidate.awareness.encryption)
        && candidate.personalAttention.reasons.some(reason => reason === 'permission_required' || reason === 'user_action_required');
}

/**
 * Inbox is a presentation of the canonical Activity projection. It chooses a
 * section and builds action targets, but never decides whether attention exists.
 */
export function buildInboxSessionPresentation(params: Readonly<{
    order?: PendingOccurrenceOrder;
    appearanceColorsBySessionKey?: ReadonlyMap<string, SessionAppearanceColor>;
    overview: ActivityOverviewSnapshot;
    resolveMessages?: (candidate: SessionActivityAttention) => readonly Message[] | undefined;
}>): InboxSessionPresentation {
    const sessionsNeedingAttention: InboxSessionAttentionEntry[] = [];
    const readySessions: (SessionActivityAttention & Readonly<{ appearanceColor?: SessionAppearanceColor | null }>)[] = [];
    const markAllReadTargets: SessionBulkActionTarget[] = [];
    const pendingRequestHydrationTargets: SessionAddress[] = [];

    for (const candidate of params.overview.candidates) {
        const classification = classifyInboxSessionCandidate(candidate);
        if (classification.section === null) continue;

        const reasons = candidate.personalAttention.reasons;
        const interaction = { ...candidate.session, active: candidate.presentationSource?.lifecycle.active ?? candidate.session.active };
        const machineAway = candidate.requestMachineReachability === 'unreachable';
        const serverId = candidate.address?.serverId ?? candidate.serverId ?? null;
        const appearanceColor = serverId ? params.appearanceColorsBySessionKey?.get(sessionAddressKey({ serverId, sessionId: candidate.sessionId })) ?? null : null;

        // The Inbox follows the Session list's attention lanes: streaming
        // transcript progress remains a server-owned unread fact, but it is not
        // Inbox work until the existing awareness projection says the turn is
        // ready for review. Concurrent actionable reasons still render below.
        if (classification.section === 'needs_attention') {
            // Notification privacy is not the in-app content-readability authority.
            const mayShowDetails = isSessionAwarenessContentReadableV1(candidate.awareness.encryption);
            // Missing exact-Home data must not fall back to the ambient same-id transcript.
            // Failure/blocked-delivery rows have no request details. Materialize a
            // transcript only for the request lanes that consume it below.
            let requests: readonly PendingPermissionRequest[] = [];
            if (inboxSessionCandidateNeedsRequestDetails(candidate, classification)) {
                const messages = params.resolveMessages?.(candidate) ?? [];
                requests = candidate.presentationSource ? listSessionListPresentationPendingRequests(candidate.presentationSource, messages, machineAway)
                    : 'agentState' in candidate.session ? listPendingSessionRequests(withRequestsHeldByAwayMachine(candidate.session, machineAway), messages) : [];
            }
            const entry = buildInboxSessionRequestDetails({ appearanceColor, candidate }, requests, reasons, interaction, params.order);
            sessionsNeedingAttention.push(entry);
            // A retained row cannot decide request entitlement before its full Session state is acquired.
            const hasRequestState = candidate.presentationSource
                ? candidate.presentationSource.pending.agentState != null
                : 'agentState' in candidate.session && candidate.session.agentState != null;
            if (mayShowDetails && candidate.address && (
                (reasons.includes('permission_required') && entry.pendingPermissions.length === 0
                    && !entry.pendingUserActions.some(request => resolvePendingRequestAttentionReasonV1(request) === 'permission_required'))
                || (reasons.includes('user_action_required')
                    && !entry.pendingUserActions.some(request => resolvePendingRequestAttentionReasonV1(request) === 'user_action_required')
                    && (!hasRequestState || machineAway || isTranscriptPendingRequestAnswerable(interaction, { kind: 'user_action' })))
            )) pendingRequestHydrationTargets.push(candidate.address);
            continue;
        }

        if (classification.section === 'ready') {
            readySessions.push(params.appearanceColorsBySessionKey ? { ...candidate, appearanceColor } : candidate);
            const attention = candidate.presentationSource
                ? readExternalSessionAttention({
                    externalSessionAttentionV1: readSessionListPresentationOwnerMetadataField(candidate.presentationSource, 'externalSessionAttentionV1'),
                })
                : readExternalSessionAttention(ownerMetadataForAttention(candidate.session));
            const token = attention?.observedProgressToken;
            const atMs = attention?.observedAtMs;
            markAllReadTargets.push({
                shownPosition: {
                    sessionSeq: candidate.session.seq,
                    ...(token !== undefined || atMs !== undefined ? { externalProgress: { token, atMs } } : {}),
                },
                key: buildServerScopedSessionKey(candidate.sessionId, serverId),
                sessionId: candidate.sessionId,
                serverId,
                title: candidate.title,
                readState: 'unread',
            });
        }
    }

    return {
        sessionsNeedingAttention,
        readySessions,
        markAllReadTargets,
        pendingRequestHydrationTargets,
    };
}
