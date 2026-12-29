import type { Message } from '@happier-dev/session-core/messages';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';
import type { AgentState } from '@happier-dev/session-core/state';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { readAccountNameFromLegacyProfileV1, resolveAccountDisplayLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { readSessionFullPublicationUpdatedAt } from '../sessionRuntimeObservation';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { buildStableJsonSignature } from '@/sync/domains/session/metadata/sessionMetadataStability';
import { readSessionPresentationCompletedRequests } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { readSessionRequestCoverage } from './readSessionRequestCoverage';
import {
    canReuseTranscriptRenderableAggregateRequestStates,
    isTranscriptRenderableAggregate,
} from '@/sync/domains/session/listing/transcriptRenderableAggregateReuse';
import {
    derivePendingRequestFlags,
    deriveLatestPendingRequestObservedAt,
    listPendingRequests,
    listPendingRequestLists,
    listPendingPermissionRequests,
    listPendingUserActionRequests,
    listPendingTranscriptRequests as listCorePendingTranscriptRequests,
    shouldReadTranscriptForPendingRequests,
    shouldReadTranscriptForPendingRequestList,
    readSharedMetadataActionConfirmationState,
    collectTranscriptRequestStates,
    type PendingRequestFacts,
    type PendingRequestFlags,
    type SessionPendingRequest,
    type SessionPendingRequestLists,
    type TranscriptRequestState,
    type TranscriptRequestStatesCache,
} from '@happier-dev/session-core/pending';

export { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';

export {
    collectTranscriptRequestStates,
    mergeTranscriptRequestState,
    derivePendingRequestFlagsFromAgentState,
    deriveLatestPendingAgentStateRequestObservedAt,
    type SessionPendingRequest,
    type SessionPendingRequestLists,
    type TranscriptRequestState,
    type TranscriptRequestStatesCache,
} from '@happier-dev/session-core/pending';

/** An Embed's visitor reaches the Session through the owner's key and still isn't the owner. */
function readPermissionRelationship(session: Omit<Session, 'presence'>): PendingRequestFacts['permissionRelationship'] {
    if (!session.access) return null;
    return session.access.level === 'owner' && !isEmbedWindowContext() ? 'owner' : 'sharedApprover';
}

export function readPendingRequestFactsFromSession(session: Omit<Session, 'presence'>): PendingRequestFacts {
    const permissionOwnerLabel = session.ownerProfile ? resolveAccountDisplayLabelV1({
        name: readAccountNameFromLegacyProfileV1(session.ownerProfile), username: session.ownerProfile.username,
    }) : null;
    return {
        sessionId: session.id,
        active: session.active === true,
        archivedAt: session.archivedAt ?? null,
        sessionTurns: session.sessionTurns ?? null,
        latestTurnId: session.latestTurnId ?? null,
        latestTurnStatus: session.latestTurnStatus ?? null,
        agentState: session.agentState ?? null,
        permissionRelationship: readPermissionRelationship(session),
        ...(permissionOwnerLabel ? { permissionOwnerLabel } : {}),
        requestCoverage: readSessionRequestCoverage(session),
        actionConfirmations: readSharedMetadataActionConfirmationState(session.metadata, session.metadataLayoutVersion),
        presentationCompletedRequests: readSessionPresentationCompletedRequests(session),
        projected: {
            permissionCount: session.pendingPermissionRequestCount ?? null,
            userActionCount: session.pendingUserActionRequestCount ?? null,
            observedAt: readProjectedPendingRequestObservedAt(session),
            referenceAt: Number.isFinite(session.updatedAt) ? Math.trunc(readSessionFullPublicationUpdatedAt(session)) : null,
        },
    };
}

type StoredSessionMessagesForRequestStates = Parameters<typeof readStoredSessionMessagesFromStateLike>[0];

/**
 * Request states of a Session's stored transcript. The messages domain keeps them in the Session's
 * renderable aggregate, updated per changed message on every apply; reading it keeps per-arrival
 * consumers (favicon, attention, observed-at, Session header) O(requests) instead of walking the
 * whole transcript, which grows with the Session. Falls back to one walk when the aggregate is
 * absent or was folded against different completions or coverage. Callers only read the map.
 */
export function readStoredTranscriptRequestStatesCache(
    sessionMessages: StoredSessionMessagesForRequestStates | null | undefined,
    session: Omit<Session, 'presence'>,
): TranscriptRequestStatesCache {
    const completedRequests = readSessionPresentationCompletedRequests(session);
    const requestCoverage = readSessionRequestCoverage(session);
    const aggregate = (sessionMessages as { renderableAggregate?: unknown } | null | undefined)?.renderableAggregate;
    if (
        isTranscriptRenderableAggregate(aggregate)
        && canReuseTranscriptRenderableAggregateRequestStates(aggregate, completedRequests, requestCoverage)
    ) {
        return { states: aggregate.requestStates };
    }
    const states = new Map<string, TranscriptRequestState>();
    collectTranscriptRequestStates(readStoredSessionMessagesFromStateLike(sessionMessages), completedRequests, states, requestCoverage);
    return { states };
}

/** Without caller messages, transcript request states come from the registered Store. */
function readTranscriptRequestStates(
    session: Session,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): TranscriptRequestStatesCache | undefined {
    if (messages || statesCache?.states) return statesCache;
    const sessionId = typeof session.id === 'string' ? session.id.trim() : '';
    const { states } = readStoredTranscriptRequestStatesCache(readRegisteredStorageState()?.sessionMessages?.[sessionId], session);
    if (!statesCache) return { states };
    statesCache.states = states;
    return statesCache;
}

export function shouldReadTranscriptForPendingSessionRequests(session: Session): boolean {
    return shouldReadTranscriptForPendingRequests(readPendingRequestFactsFromSession(session));
}

export function listPendingSessionRequests(
    session: Session,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): SessionPendingRequest[] {
    const facts = readPendingRequestFactsFromSession(session);
    const readTranscript = shouldReadTranscriptForPendingRequestList(facts);
    return listPendingRequests(facts, messages, readTranscript ? readTranscriptRequestStates(session, messages, statesCache) : statesCache);
}

export function listPendingTranscriptRequests(session: Session, messages?: ReadonlyArray<Message>): SessionPendingRequest[] {
    return listCorePendingTranscriptRequests(readPendingRequestFactsFromSession(session), messages, readTranscriptRequestStates(session, messages));
}

export function listPendingPermissionRequestsFromSession(session: Session, messages?: ReadonlyArray<Message>): SessionPendingRequest[] {
    const facts = readPendingRequestFactsFromSession(session);
    return listPendingPermissionRequests(facts, messages, shouldReadTranscriptForPendingRequestList(facts) ? readTranscriptRequestStates(session, messages) : undefined);
}

/**
 * Permission requests a Session still holds while its computer is away. The Session reads as inactive then, which
 * takes its requests off every list that can answer them; they return with the computer.
 */
export function listPermissionRequestsHeldByAwayMachine(session: Session): SessionPendingRequest[] {
    return listPendingPermissionRequestsFromSession({ ...session, active: true });
}

export function listPendingUserActionRequestsFromSession(session: Session, messages?: ReadonlyArray<Message>): SessionPendingRequest[] {
    const facts = readPendingRequestFactsFromSession(session);
    return listPendingUserActionRequests(facts, messages, shouldReadTranscriptForPendingRequestList(facts) ? readTranscriptRequestStates(session, messages) : undefined);
}

export function listPendingRequestListsFromSession(
    session: Session,
    messages?: ReadonlyArray<Message>,
    readScopedTranscript?: () => StoredSessionMessagesForRequestStates | null,
): SessionPendingRequestLists {
    const facts = readPendingRequestFactsFromSession(session);
    const readTranscript = shouldReadTranscriptForPendingRequestList(facts);
    const states = readTranscript && !messages && readScopedTranscript
        ? readStoredTranscriptRequestStatesCache(readScopedTranscript(), session)
        : readTranscript ? readTranscriptRequestStates(session, messages) : undefined;
    return listPendingRequestLists(facts, messages, states);
}

/** Pending prompts published in the owning Session by an exact Execution Run. */
export function groupPendingSessionRequestsByRun(session: Session): ReadonlyMap<string, readonly SessionPendingRequest[]> {
    const byRun = new Map<string, SessionPendingRequest[]>();
    if (!session.agentState?.requests) return byRun;
    // The durable Run prompt is already in AgentState, even before its sidechain is read.
    for (const request of listPendingSessionRequests(session, [])) {
        const identity = readRunScopedExecutionPermissionRequestIdentity(request.id);
        if (!identity) continue;
        const group = byRun.get(identity.runId);
        if (group) group.push(request);
        else byRun.set(identity.runId, [request]);
    }
    return byRun;
}

export function derivePendingRequestFlagsFromSession(
    session: Session,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): PendingRequestFlags {
    return derivePendingRequestFlags(readPendingRequestFactsFromSession(session), messages, session.active ? readTranscriptRequestStates(session, messages, statesCache) : statesCache);
}

export function deriveLatestPendingRequestObservedAtFromSession(
    session: Session,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): number | null {
    return deriveLatestPendingRequestObservedAt(readPendingRequestFactsFromSession(session), messages, session.active ? readTranscriptRequestStates(session, messages, statesCache) : statesCache);
}

export function readPendingRequestSummaryFromSession(
    /** `openApprovalObservedAt`: a request held outside the Session waits as a permission does, as on its list row. */
    session: Session & Readonly<{ openApprovalObservedAt?: number | null }>,
    statesCache?: TranscriptRequestStatesCache,
) {
    const facts = readPendingRequestFactsFromSession(session);
    const requests = session.active ? readTranscriptRequestStates(session, undefined, statesCache) : statesCache;
    const flags = derivePendingRequestFlags(facts, undefined, requests);
    const openApprovalObservedAt = session.archivedAt == null ? session.openApprovalObservedAt ?? null : null;
    return {
        ...flags,
        hasPendingPermissionRequests: flags.hasPendingPermissionRequests || openApprovalObservedAt !== null,
        pendingRequestObservedAt: flags.hasPendingPermissionRequests || flags.hasPendingUserActionRequests
            ? deriveLatestPendingRequestObservedAt(facts, undefined, requests)
            : openApprovalObservedAt,
    };
}

function readProjectedPendingRequestObservedAt(session: Session): number | null {
    const value = session.pendingRequestObservedAt;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.trunc(value)
        : null;
}


function buildProjectedPendingRequestCountSignature(value: unknown): string | number {
    if (typeof value !== 'number') return 'absent';
    return Number.isFinite(value) ? Math.trunc(value) : 'nonfinite';
}


export function readPendingAgentStateRequestSignature(agentState: AgentState | null | undefined): string {
    return buildStableJsonSignature(agentState?.requests ?? null);
}


export function readPendingAgentStateCompletedRequestSignature(agentState: AgentState | null | undefined): string {
    return buildStableJsonSignature(agentState?.completedRequests ?? null);
}


export function buildPendingSessionRequestsSourceSignature(session: Session): string {
    const sharedActionState = readSharedMetadataActionConfirmationState(
        session.metadata,
        session.metadataLayoutVersion,
    );
    const hasTurnBoundQuestion = session.archivedAt == null && Object.values(session.agentState?.requests ?? {}).some(request =>
        request.turnId?.trim() && resolvePendingRequestAttentionReasonV1({
            kind: resolveAgentRequestKind({ toolName: request.tool, requestKind: request.kind }), source: request.source,
        }) === 'user_action_required');
    return buildStableJsonSignature({
        active: session.active === true,
        archivedAt: session.archivedAt ?? null,
        latestTurnId: session.latestTurnId ?? null,
        latestTurnStatus: session.latestTurnStatus ?? null,
        sessionTurns: hasTurnBoundQuestion ? session.sessionTurns?.turns.map(({ turnId, status }) => ({ turnId, status })) ?? null : null,
        requestCoverage: readSessionRequestCoverage(session),
        presentationCompletedRequests: readSessionPresentationCompletedRequests(session),
        agentStateRequests: session.agentState?.requests ?? null,
        permissionRelationship: readPermissionRelationship(session),
        ownerProfile: session.ownerProfile ?? null,
        sharedActionRequests: sharedActionState?.requests ?? null,
        pendingPermissionRequestCount: buildProjectedPendingRequestCountSignature(session.pendingPermissionRequestCount),
        pendingRequestObservedAt: readProjectedPendingRequestObservedAt(session),
        pendingUserActionRequestCount: buildProjectedPendingRequestCountSignature(session.pendingUserActionRequestCount),
        sessionId: session.id,
    });
}
