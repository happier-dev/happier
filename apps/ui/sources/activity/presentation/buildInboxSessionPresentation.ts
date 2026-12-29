import { resolvePersonalFollowOnceAttentionV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionInboxAttentionV1, type SessionInboxAttentionClassificationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { inboxItemViewV1, type InboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import type { Message } from "@happier-dev/session-core/messages";
import { comparePendingRequestsByAge } from '@happier-dev/session-core/pending';
import type {
    ActivityOverviewSnapshot,
    SessionActivityAttention,
} from '@/activity/attention/activityAttentionTypes';
import type { SessionBulkActionTarget } from '@/components/sessions/actions/sessionBulkActionTypes';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { isTranscriptPendingRequestAnswerable } from '@/utils/sessions/deriveTranscriptInteraction';
import { listSessionListPresentationPermissionRequests, listSessionListPresentationUserActionRequests } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { PendingNavigationDetailsResult } from '@/sync/ops/sessionPendingNavigationDetails';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readExternalSessionAttention } from '@/sync/domains/session/external/readExternalSessionAttention';
import { ownerMetadataForAttention } from '@/sync/domains/session/readState/sessionViewerAttention';
import { readSessionListPresentationOwnerMetadataField } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import {
    listPendingPermissionRequests,
    listPendingUserActionRequests,
    type PendingPermissionRequest,
} from '@/utils/sessions/sessionUtils';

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
    requests: NonNullable<InboxSessionAttentionEntry['requestDetails']>,
    interaction: Parameters<typeof isTranscriptPendingRequestAnswerable>[0],
): InboxSessionAttentionEntry {
    return { ...entry, requestDetails: requests,
        pendingPermissions: requests.permissions.filter(request => isTranscriptPendingRequestAnswerable(interaction, request)),
        pendingUserActions: requests.userActions.filter(request => isTranscriptPendingRequestAnswerable(interaction, request)) };
}

export function applyInboxPendingRequestRead(entry: InboxSessionAttentionEntry,
    details: Extract<PendingNavigationDetailsResult, { kind: 'available' }>,
): InboxSessionAttentionEntry {
    const reasons = entry.candidate.personalAttention.reasons;
    return buildInboxSessionRequestDetails({ ...entry, requestSession: details.session }, {
        permissions: reasons.includes('permission_required') ? details.requests.filter(request => request.kind === 'permission').sort(comparePendingRequestsByAge) : [],
        userActions: reasons.includes('user_action_required') ? details.requests.filter(request => request.kind === 'user_action').sort(comparePendingRequestsByAge) : [],
    }, details.session);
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
        const interaction = { active: candidate.presentationSource?.lifecycle.active ?? candidate.session.active, access: candidate.session.access };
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
            const messages = inboxSessionCandidateNeedsRequestDetails(candidate, classification)
                ? params.resolveMessages?.(candidate) ?? [] : [];
            const permissions = mayShowDetails && reasons.includes('permission_required')
                ? (candidate.presentationSource ? listSessionListPresentationPermissionRequests(candidate.presentationSource, messages)
                    : 'agentState' in candidate.session ? listPendingPermissionRequests(candidate.session, messages) : []).sort(comparePendingRequestsByAge)
                : [];
            const userActions = mayShowDetails && reasons.includes('user_action_required')
                ? (candidate.presentationSource ? listSessionListPresentationUserActionRequests(candidate.presentationSource, messages)
                    : 'agentState' in candidate.session ? listPendingUserActionRequests(candidate.session, messages) : []).sort(comparePendingRequestsByAge)
                : [];
            const entry = buildInboxSessionRequestDetails({ appearanceColor, candidate },
                { permissions, userActions }, interaction);
            sessionsNeedingAttention.push(entry);
            // A retained row cannot decide request entitlement before its full Session state is acquired.
            const hasRequestState = candidate.presentationSource
                ? candidate.presentationSource.pending.agentState != null
                : 'agentState' in candidate.session && candidate.session.agentState != null;
            if (mayShowDetails && candidate.address && (
                (reasons.includes('permission_required') && entry.pendingPermissions.length === 0)
                || (reasons.includes('user_action_required') && entry.pendingUserActions.length === 0
                    && (!hasRequestState || isTranscriptPendingRequestAnswerable(interaction, { kind: 'user_action' })))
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
