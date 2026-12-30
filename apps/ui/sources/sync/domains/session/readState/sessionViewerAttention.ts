import { isSessionHeldByPersonStop, isSessionProcessLost } from '@/sync/domains/session/control/sessionStopHold';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import {
    QUIET_SESSION_PERSONAL_ATTENTION_V1,
    resolveSessionPersonalAttentionV1,
    addSessionPersonalAttentionReasonV1,
    isOthersMessageWaitingForOwnerV1,
    isPendingRequestAnswerableV1,
    resolvePendingRequestAttentionReasonV1,
    SessionPersonalAttentionReasonV1Schema,
    type SessionPersonalAttentionProjectionV1,
} from '@happier-dev/protocol/sessions/personal/attention';
import { resolvePersonalFollowOnceAttentionV1, type PersonalFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveFollowDeliveryV1, type FollowEventV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { resolveSessionPersonalFollowEventV1 } from '@happier-dev/protocol/sessions/personal/eventEligibility';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Message } from "@happier-dev/session-core/messages";
import {
    projectUiSessionRuntimeAwareness,
    readSessionRuntimePresentationFreshnessExpirations,
} from '../attention/runtimePresentation';
import { deriveLatestPendingRequestObservedAtFromSession, derivePendingRequestFlagsFromSession, listPendingSessionRequests, type TranscriptRequestStatesCache } from '../pending/listPendingSessionRequests';
import { resolveLastViewedSessionSeq } from '../readCursor/resolveLastViewedSessionSeq';
import { resolveSessionListReadableSeq } from '../listing/sessionListRenderable';
import { readSessionOwnerMetadataView } from '../readSessionOwnerMetadataView';
import { readExternalSessionLink } from '../external/readExternalSessionLink';
import { deriveExternalSessionAttentionHasUnread, readExternalSessionAttention } from '../external/readExternalSessionAttention';
import { isSessionPersonallyTrackedForViewer, readSessionViewerRemainingNativeRequestCount } from './sessionViewer';
import { readSessionContentAvailability } from '../encryptedContentAvailability';
import type { SessionListRenderableSession } from '../listing/sessionListRenderable';
import { createSessionListPresentationSource, readSessionListRenderableOwnerMetadataView, readSessionListPresentationRuntime, readSessionListPresentationOwnerMetadata, readSessionListPresentationOwnerMetadataField,
    readSessionListPresentationPendingFlags, readSessionListPresentationPendingObservedAt,
    listSessionListPresentationPendingRequests, type SessionListPresentationSource } from '../listing/sessionListRenderableSessionProjection';
import type { SessionFollowRuleWitnessV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import type { ViewerReadStateV1 } from '@happier-dev/protocol/sessions/personal/readState';

/** A private match selects the exact Home-projected inception boundary and its own delivery policy. */
export type SessionPersonalRuleMatch = Readonly<{ policy: FollowPolicyV1; rule?: SessionFollowRuleWitnessV1 }>;

type ViewerAttentionSession = Session | SessionListRenderableSession;

export function ownerMetadataForAttention(session: ViewerAttentionSession, source?: SessionListPresentationSource) {
    return source ? readSessionListPresentationOwnerMetadata(source) : 'agentState' in session ? readSessionOwnerMetadataView(session) : readSessionListRenderableOwnerMetadataView(session);
}

/** New content of a conversation the Agent keeps, which has no position on the Home. Null for every other Session. */
function readExternalSessionUnread(session: ViewerAttentionSession, source?: SessionListPresentationSource): boolean | null {
    const metadata = ownerMetadataForAttention(session, source);
    return readExternalSessionLink(metadata)
        ? deriveExternalSessionAttentionHasUnread(source ? {
            externalSessionAttentionV1: readSessionListPresentationOwnerMetadataField(source, 'externalSessionAttentionV1'),
        } : metadata) : null;
}

/** Names the unseen answer of such a conversation, so a view that is already open can mark the next one too. */
export function readUnseenExternalSessionProgress(session: ViewerAttentionSession | null): string | null {
    if (!session || readExternalSessionUnread(session) !== true) return null;
    const attention = readExternalSessionAttention(ownerMetadataForAttention(session));
    return `${attention?.observedProgressToken ?? ''}:${attention?.observedAtMs ?? ''}`;
}

function formatRuleReadStatesSignature(
    ruleReadStates: NonNullable<ViewerAttentionSession['viewer']>['ruleReadStates'] | undefined,
): string {
    if (!ruleReadStates || ruleReadStates.length === 0) return '';
    let out = '';
    for (let index = 0; index < ruleReadStates.length; index += 1) {
        const entry = ruleReadStates[index]!;
        if (index > 0) out += ',';
        const rs = entry.readState;
        out += rs.state === 'tracking'
            ? `${entry.ruleId.length}:${entry.ruleId}:${entry.ruleVersion}:t:${rs.lastViewedSessionSeq}:${rs.unreadSince ?? ''}`
            : `${entry.ruleId.length}:${entry.ruleId}:${entry.ruleVersion}:${rs.state}`;
    }
    return out;
}

type OthersMessageFacts = Readonly<Pick<Session, 'active' | 'pendingBlockedCount' | 'pendingFromOthersCount'
    | 'pendingActivationAuthorization' | 'pendingActivationFailureDetails'>>;

function hasFailedPendingDelivery(facts: OthersMessageFacts): boolean {
    return (facts.pendingBlockedCount ?? 0) > 0 || facts.pendingActivationAuthorization?.status === 'failed';
}

/** The only thing held here is somebody else's message, which goes out once the owner starts or resumes: nothing has failed. */
export function isOnlyOthersMessageWaiting(facts: OthersMessageFacts, archivedAt: Session['archivedAt']): boolean {
    return !hasFailedPendingDelivery(facts) && isOthersMessageWaitingForOwnerV1({
        active: facts.active, archivedAt, pendingFromOthersCount: facts.pendingFromOthersCount,
        pendingActivationStatus: facts.pendingActivationAuthorization?.status,
        pendingStartRefused: facts.pendingActivationFailureDetails != null });
}

/**
 * Home's personal facts with the live count of other people's waiting messages: a push changes the count
 * before the Home's projection is read again. A Home that doesn't count them leaves its facts as they are.
 */
export function withOthersMessageAttention(
    attention: SessionPersonalAttentionProjectionV1, facts: OthersMessageFacts, archivedAt: Session['archivedAt'],
): SessionPersonalAttentionProjectionV1 {
    if (facts.pendingFromOthersCount === undefined) return attention;
    if (isOnlyOthersMessageWaiting(facts, archivedAt)) return addSessionPersonalAttentionReasonV1(attention, 'pending_blocked');
    if (hasFailedPendingDelivery(facts) || !attention.reasons.includes('pending_blocked')) return attention;
    const reasons = attention.reasons.filter(reason => reason !== 'pending_blocked');
    return { ...attention, reasons, needsAttention: reasons.length > 0, primary: reasons[0] ?? null };
}

/** Only consumed admission/attention facts invalidate Activity and Inbox projections. */
export function readSessionViewerAttentionSignature(session: Session | SessionListRenderableSession): string {
    const viewer = session.viewer;
    const once = viewer?.follow.onceDelivery;
    const remaining = viewer?.remainingNativeRequestCountsV1;
    const hasNativeRequests = remaining
        ? remaining.permission + remaining.userAction + remaining.sharedActionConfirmation > 0
        : viewer?.attention.reasons.some(isNativeRequestReason) === true;
    const stopped = session.active === false && hasNativeRequests && isSessionHeldByPersonStop(session);
    return `${stopped ? 1 : 0}|${session.archivedAt ?? ''}|${isSessionPersonallyTrackedForViewer(session) ? 1 : 0}|${viewer?.attention.needsAttention ? 1 : 0}|${viewer?.attention.primary ?? ''}|${viewer?.attention.presentation ?? ''}|${viewer?.attention.reasons.join(',') ?? ''}|${remaining?.permission ?? ''}|${remaining?.userAction ?? ''}|${remaining?.sharedActionConfirmation ?? ''}|${viewer?.latestFailureSeq ?? ''}|${formatRuleReadStatesSignature(viewer?.ruleReadStates)}|${once?.event ?? ''}|${once?.wakeExit ?? ''}|${once?.requestId ?? ''}|${once?.turnId ?? ''}|${once?.agentStateVersion ?? ''}|${session.latestTurnId ?? ''}|${session.latestTurnStatus ?? ''}`;
}

/** Exact accepted occurrence currently represented by the source, never ongoing tracking. */
export function readCurrentPersonalFollowOnceOccurrenceForViewer(
    session: ViewerAttentionSession,
    messages?: readonly Message[],
    source?: SessionListPresentationSource,
    statesCache?: TranscriptRequestStatesCache,
): PersonalFollowOnceOccurrenceV1 | null {
    const delivery = session.viewer?.follow.onceDelivery;
    if (!delivery || session.archivedAt != null) return null;
    if (delivery.event === 'permission_required' || delivery.event === 'user_action_required') {
        // An admitted list summary carries counts, not proof of a current transient request id.
        if (!source && !('agentState' in session)) return null;
        const responsible = session.viewer?.relevance.reasons.includes('responsible_for_me') === true;
        const capabilities = {
            canSubmitAgentInput: session.access?.capabilities.submitAgentInput === true || responsible,
            canApprovePermissions: session.access?.capabilities.approveRuntimePermissions === true || responsible,
        };
        const ids = (source ? listSessionListPresentationPendingRequests(source, messages)
            : 'agentState' in session ? listPendingSessionRequests(session, messages, statesCache) : [])
            .filter(request => isPendingRequestAnswerableV1(request, capabilities)
                && resolvePendingRequestAttentionReasonV1(request) === delivery.event)
            .map(request => request.id);
        return resolvePersonalFollowOnceAttentionV1({ delivery, currentRequestIds: ids }) ? delivery : null;
    }
    const expectedStatus = delivery.event === 'ready' ? 'completed' : delivery.event;
    const lifecycle = source?.lifecycle ?? session;
    return delivery.turnId === lifecycle.latestTurnId && lifecycle.latestTurnStatus === expectedStatus ? delivery : null;
}

const NO_ATTENTION_EXPIRATIONS: readonly number[] = [];

/**
 * The one legacy runtime input. Attention and its clock boundaries are read from
 * the same object so a consumer can never wake on a boundary the decision does
 * not actually use.
 */
function buildPreViewerRuntimeInput(
    session: ViewerAttentionSession,
    nowMs: number,
    messages?: readonly Message[],
    source?: SessionListPresentationSource,
    statesCache?: TranscriptRequestStatesCache,
) {
    if (!source && !('agentState' in session)) source = createSessionListPresentationSource(session);
    if (source) return { ...readSessionListPresentationRuntime(source),
        ...readSessionListPresentationPendingFlags(source, messages),
        pendingRequestObservedAt: readSessionListPresentationPendingObservedAt(source, messages), nowMs };
    const pending = 'agentState' in session ? derivePendingRequestFlagsFromSession(session, messages, statesCache) : session;
    return {
        ...session,
        hasPendingPermissionRequests: pending.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pending.hasPendingUserActionRequests,
        pendingRequestObservedAt: 'agentState' in session
            ? deriveLatestPendingRequestObservedAtFromSession(session, messages, statesCache) : session.pendingRequestObservedAt,
        nowMs,
    };
}

/**
 * When this Session's personal attention would change by the clock alone.
 *
 * Only pre-viewer Homes have such an instant: their pending-request attention is
 * gated on a freshness budget that elapses while nothing arrives, so a mounted
 * surface that never re-projects keeps showing retired attention. A modern
 * viewer row is server-owned and expires nowhere on the client. Both legacy
 * permission and user-action freshness use the existing runtime owner budget.
 */
export function readSessionPersonalAttentionExpirationsForViewer(
    session: ViewerAttentionSession,
    nowMs: number,
    messages?: readonly Message[],
    source?: SessionListPresentationSource,
): readonly number[] {
    if (session.archivedAt != null) return NO_ATTENTION_EXPIRATIONS;
    if (session.viewer !== undefined) return NO_ATTENTION_EXPIRATIONS;
    if (!isSessionPersonallyTrackedForViewer(session)) return NO_ATTENTION_EXPIRATIONS;
    return readSessionRuntimePresentationFreshnessExpirations(
        buildPreViewerRuntimeInput(session, nowMs, messages, source),
        nowMs,
    );
}

function addRuleAttentionForViewer(session: ViewerAttentionSession, existing: SessionPersonalAttentionProjectionV1,
    nowMs: number, messages: readonly Message[] | undefined, policies: readonly FollowPolicyV1[],
    matches: readonly SessionPersonalRuleMatch[], source?: SessionListPresentationSource,
    statesCache?: TranscriptRequestStatesCache): SessionPersonalAttentionProjectionV1 {
    const viewer = session.viewer;
    if (!viewer || policies.length === 0) return existing;
    const metadata = ownerMetadataForAttention(session, source);
    const lifecycle = source?.lifecycle ?? session;
    const runtimeInput = buildPreViewerRuntimeInput(session, nowMs, messages, source, statesCache);
    const runtime = projectUiSessionRuntimeAwareness(runtimeInput);
    const accessible = session.access?.capabilities.readTranscript === true;
    const contentAvailable = (source?.metadataLayoutVersion ?? session.metadataLayoutVersion) !== 1 || metadata != null;
    const readableSeq = resolveSessionListReadableSeq(lifecycle, { latestCommittedMessageSeq: null, latestCommittedMessageCreatedAt: null });
    const project = (readState: ViewerReadStateV1) => resolveSessionPersonalAttentionV1({
        tracked: true, accessible, accountSuspended: false, contentAvailable,
        visibleSessionSeq: readableSeq, readState,
        latestReadyEventSeq: lifecycle.latestReadyEventSeq ?? null,
        latestFailureSeq: viewer.latestFailureSeq ?? null,
        hasPrimarySessionFailure: runtime.operational.reasons.includes('failed'),
        pendingBlockedCount: lifecycle.pendingBlockedCount ?? 0,
        pendingPermissionRequestCount: viewer.remainingNativeRequestCountsV1
            ? viewer.remainingNativeRequestCountsV1.permission + viewer.remainingNativeRequestCountsV1.sharedActionConfirmation
            : runtimeInput.hasPendingPermissionRequests ? 1 : 0,
        pendingUserActionRequestCount: viewer.remainingNativeRequestCountsV1?.userAction
            ?? (runtimeInput.hasPendingUserActionRequests ? 1 : 0),
        capabilities: { canSubmitAgentInput: session.access?.capabilities.submitAgentInput === true,
            canApprovePermissions: session.access?.capabilities.approveRuntimePermissions === true },
        responsible: viewer.relevance.reasons.includes('responsible_for_me'),
        discussion: { hasUnread: false, hasMention: false }, attentionStanding: 'none', reminderDue: false,
    });
    const selected = new Set<SessionPersonalAttentionProjectionV1['reasons'][number]>();
    const select = (projected: SessionPersonalAttentionProjectionV1, readState: ViewerReadStateV1,
        routePolicies: readonly FollowPolicyV1[], defaultUnread = false) => projected.reasons.forEach(reason => {
        let event: FollowEventV1 | null = null;
        if (reason === 'failed' || reason === 'permission_required' || reason === 'user_action_required') event = resolveSessionPersonalFollowEventV1(reason);
        else if (reason === 'pending_blocked') event = { kind: 'needs_you', type: 'blocked' };
        else if (reason === 'ready_after_read') event = resolveSessionPersonalFollowEventV1('ready');
        else if (reason === 'unread') {
            const readyAfterRead = readState.state === 'tracking' && (lifecycle.latestReadyEventSeq ?? 0) > readState.lastViewedSessionSeq;
            // The built-in default carries private unread after opening. Message push and
            // authored-rule delivery still use their own event policy.
            if (defaultUnread && !readyAfterRead) {
                selected.add(reason);
                return;
            }
            event = resolveSessionPersonalFollowEventV1(readyAfterRead ? 'ready' : 'message');
        }
        if (event !== null && resolveFollowDeliveryV1({ policies: routePolicies, event }).person.inbox) selected.add(reason);
    });
    // The Home stamps the private cursor when a readable main-transcript message arrives.
    // Turn finishes and failures already have their own committed anchors.
    const projectOpened = (readState: ViewerReadStateV1) => {
        const attention = project(readState);
        return accessible && readState.state === 'tracking' && readState.unreadSince !== null
            ? addSessionPersonalAttentionReasonV1({ ...attention, presentation: contentAvailable ? 'full' : 'status_only' }, 'unread')
            : attention;
    };
    const defaultPolicies = matches.filter(match => !match.rule).map(match => match.policy);
    const baseline = projectOpened(viewer.readState);
    const baselinePolicies = matches.length ? defaultPolicies : policies;
    if (baselinePolicies.length) select(baseline, viewer.readState, baselinePolicies, defaultPolicies.length > 0);
    if (matches.length) {
        // Live requests retain their incumbent capability checks even when a
        // Home cannot yet provide an original-history boundary for this rule.
        const noCursor = { state: 'not_started' } as const;
        select(project(noCursor), noCursor, policies);
        const ruleReadStates = viewer.ruleReadStates;
        if (ruleReadStates && ruleReadStates.length > 0) {
            const projections = new Map(ruleReadStates.map(rule => [rule.ruleId, rule]));
            for (const match of matches) {
                if (!match.rule) continue;
                const projection = projections.get(match.rule.ruleId);
                if (projection?.ruleVersion === match.rule.ruleVersion) {
                    const ruleReadState = projection.readState;
                    // The inception projection can also carry a date inferred from publication lag.
                    // Only the matching private stamp represents a readable message.
                    const hasReadableUnread = viewer.readState.state === 'tracking' && ruleReadState.state === 'tracking'
                        && viewer.readState.unreadSince !== null && ruleReadState.unreadSince === viewer.readState.unreadSince;
                    select(hasReadableUnread ? projectOpened(ruleReadState) : project(ruleReadState), ruleReadState, [match.policy]);
                }
            }
        }
    }
    if (selected.size === 0) return existing;
    const reasons = SessionPersonalAttentionReasonV1Schema.options.filter(reason => selected.has(reason)
        || existing.needsAttention && existing.reasons.includes(reason));
    if (existing.needsAttention && reasons.length === existing.reasons.length
        && reasons.every((reason, index) => reason === existing.reasons[index])) {
        return existing;
    }
    return { needsAttention: reasons.length > 0, reasons, primary: reasons[0] ?? null,
        presentation: existing.needsAttention ? existing.presentation : baseline.presentation };
}

function isNativeRequestReason(reason: SessionPersonalAttentionProjectionV1['reasons'][number]): boolean {
    return reason === 'permission_required' || reason === 'user_action_required';
}

/** Modern viewer facts plus transient private rule interest; no persisted viewer mutation. */
export function resolveSessionPersonalAttentionForViewer(
    session: ViewerAttentionSession,
    nowMs: number,
    messages?: readonly Message[],
    rulePolicies: readonly FollowPolicyV1[] = [],
    ruleMatches: readonly SessionPersonalRuleMatch[] = [],
    source?: SessionListPresentationSource,
    /** Transcript request states the caller already read (e.g. the Store aggregate); shared by every pending read here. */
    statesCache?: TranscriptRequestStatesCache,
    requestMachineReachability?: SessionMachineReachability,
): SessionPersonalAttentionProjectionV1 {
    if (session.archivedAt != null) {
        return QUIET_SESSION_PERSONAL_ATTENTION_V1;
    }
    if (!source && !('agentState' in session)) source = createSessionListPresentationSource(session);
    // A modern server projection already applied owner-or-Follow tracking and
    // owns the sole due-reminder exception. Do not suppress that exception by
    // re-running the older tracking guard in a consumer.
    if (session.viewer !== undefined) {
        const delivery = session.viewer.follow.onceDelivery;
        const current = delivery?.event === 'permission_required' || delivery?.event === 'user_action_required'
            ? readCurrentPersonalFollowOnceOccurrenceForViewer(session, messages, source, statesCache) : null;
        const remaining = session.viewer.remainingNativeRequestCountsV1;
        let nativeAttention = session.viewer.attention;
        if (remaining) {
            const reasons = nativeAttention.reasons.filter(reason => !isNativeRequestReason(reason));
            nativeAttention = { ...nativeAttention, reasons, needsAttention: reasons.length > 0, primary: reasons[0] ?? null,
                presentation: nativeAttention.needsAttention ? nativeAttention.presentation
                    : readSessionContentAvailability(session) === 'ready' ? 'full' : 'status_only' };
            const tracked = isSessionPersonallyTrackedForViewer(session);
            const permission = readSessionViewerRemainingNativeRequestCount(session, 'permission') ?? 0;
            const sharedConfirmation = readSessionViewerRemainingNativeRequestCount(session, 'sharedActionConfirmation') ?? 0;
            if (permission + sharedConfirmation > 0 && (tracked || current?.event === 'permission_required')) {
                nativeAttention = addSessionPersonalAttentionReasonV1(nativeAttention, 'permission_required');
            }
            if ((readSessionViewerRemainingNativeRequestCount(session, 'userAction') ?? 0) > 0
                && (tracked || current?.event === 'user_action_required')) {
                nativeAttention = addSessionPersonalAttentionReasonV1(nativeAttention, 'user_action_required');
            }
        }
        const homeAttention = withOthersMessageAttention(nativeAttention, source?.lifecycle ?? session, session.archivedAt);
        const attention = session.viewer.readState.state === 'tracking' && readExternalSessionUnread(session, source) === true
            ? addSessionPersonalAttentionReasonV1(homeAttention, 'unread') : homeAttention;
        const active = (source?.lifecycle.active ?? session.active) !== false;
        // After its process was lost only the Home knows whether the Session's question is still open.
        const processLost = !active && isSessionProcessLost(session);
        const useLocalRequestFlags = active || (!processLost
            && (requestMachineReachability === undefined || requestMachineReachability === 'reachable'));
        // The Session's request projection can observe settlement before private viewer attention catches up.
        const permissionCount = source ? source.pending.projected?.permissionCount
            : (session as Session).pendingPermissionRequestCount;
        const checkPermission = permissionCount === 0 && attention.reasons.includes('permission_required');
        const pending = !remaining && useLocalRequestFlags && (checkPermission || attention.reasons.includes('user_action_required'))
            ? source ? readSessionListPresentationPendingFlags(source, messages)
                : derivePendingRequestFlagsFromSession(session as Session, messages, statesCache)
            : null;
        const permissionSettled = checkPermission && pending?.hasPendingPermissionRequests === false;
        const userActionSettled = !remaining && (processLost
            ? (source ? source.pending.projected?.userActionCount : (session as Session).pendingUserActionRequestCount) === 0
            : pending?.hasPendingUserActionRequests === false);
        const reasons = permissionSettled || userActionSettled ? attention.reasons.filter(reason =>
            !(reason === 'permission_required' && permissionSettled)
            && !(reason === 'user_action_required' && userActionSettled)) : attention.reasons;
        const openedAttention = reasons.length === attention.reasons.length ? attention : {
            ...attention, reasons, needsAttention: reasons.length > 0, primary: reasons[0] ?? null,
        };
        const existing = current && !remaining ? addSessionPersonalAttentionReasonV1(openedAttention, current.event === 'permission_required'
            ? 'permission_required' : 'user_action_required') : openedAttention;
        const projected = addRuleAttentionForViewer(session, existing, nowMs, messages, rulePolicies, ruleMatches, source, statesCache);
        if ((source?.lifecycle.active ?? session.active) !== false || !projected.reasons.some(isNativeRequestReason)
            || !isSessionHeldByPersonStop({
                metadata: ownerMetadataForAttention(session, source),
                workerQuestionHandling: source?.metadataFromRow ? source.row.workerQuestionHandling : undefined,
            })) return projected;
        const stoppedReasons = projected.reasons.filter(reason => !isNativeRequestReason(reason));
        return { ...projected, reasons: stoppedReasons, needsAttention: stoppedReasons.length > 0, primary: stoppedReasons[0] ?? null };
    }
    if (!isSessionPersonallyTrackedForViewer(session)) {
        return QUIET_SESSION_PERSONAL_ATTENTION_V1;
    }

    // 0.2.11 owner compatibility: legacy scalar/metadata is read only, never
    // authoritative over a modern viewer row. Remove with pre-viewer Home support.
    const metadata = ownerMetadataForAttention(session, source);
    const lifecycle = source?.lifecycle ?? session;
    const runtime = projectUiSessionRuntimeAwareness(
        buildPreViewerRuntimeInput(session, nowMs, messages, source, statesCache),
    );
    const externalUnread = readExternalSessionUnread(session, source);
    const legacyCursor = source ? source.row.viewer !== undefined ? resolveLastViewedSessionSeq(source.row)
        : source.row.hasUnreadMessages === true ? 0 : source.lifecycle.seq : resolveLastViewedSessionSeq(session);
    return resolveSessionPersonalAttentionV1({
        tracked: true,
        accessible: true,
        accountSuspended: false,
        contentAvailable: (source?.metadataLayoutVersion ?? session.metadataLayoutVersion) !== 1 || metadata != null,
        visibleSessionSeq: resolveSessionListReadableSeq(lifecycle, undefined),
        ...(externalUnread === null ? {} : { externalSessionHasUnread: externalUnread }),
        readState: legacyCursor === undefined
            ? { state: 'not_started' }
            : { state: 'tracking', lastViewedSessionSeq: legacyCursor, unreadSince: null },
        latestReadyEventSeq: lifecycle.latestReadyEventSeq ?? null,
        latestFailureSeq: null,
        hasPrimarySessionFailure: runtime.operational.reasons.includes('failed'),
        pendingBlockedCount: lifecycle.pendingBlockedCount ?? 0,
        pendingPermissionRequestCount: runtime.freshPermissionRequired ? 1 : 0,
        pendingUserActionRequestCount: runtime.freshActionRequired ? 1 : 0,
        capabilities: { canSubmitAgentInput: true, canApprovePermissions: true },
        responsible: false,
        discussion: { hasUnread: false, hasMention: false },
        attentionStanding: 'none',
        reminderDue: false,
    });
}
