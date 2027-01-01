import { StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { readSessionOwnerMetadataView } from './readSessionOwnerMetadataView';
import { isSessionAccessOwner, isSessionAccessRecipient, type NormalizedSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from './listing/sessionListRenderable';
import { classifySessionTupleApplyCurrentness } from './sessionTupleApplyCurrentness';
import { normalizeSessionAddress } from './sessionAddress';
import { readSessionFullPublicationUpdatedAt, sessionRuntimeObservations } from './sessionRuntimeObservation';
import {
    SESSION_LIST_DOCUMENT_ADMISSION,
    areSessionListDocumentAdmissionsEqual,
    hasCurrentSessionListDisplayMetadata,
    hasNewerObservedSessionMetadata,
    type SessionListDocumentAdmission,
} from './sessionDocumentAdmission';
import {
    readBlockedSessionContentAvailability,
    readSessionContentAvailability,
    type SessionContentAvailability,
} from './encryptedContentAvailability';

type SessionRouteDocumentRequirement = 'current' | 'opened';

function canOpenWhileMetadataReconciles(
    session: Readonly<{
        metadataLayoutVersion?: number;
        metadataVersion?: number;
        [SESSION_LIST_DOCUMENT_ADMISSION]?: SessionListDocumentAdmission;
    }>,
): boolean {
    const admission = session[SESSION_LIST_DOCUMENT_ADMISSION];
    // Owner metadata hints can announce a revision without its documents. A
    // layout change can withdraw fields and still requires a current read.
    return admission !== undefined && admission.metadataAudience === 'owner'
        && admission.metadataLayoutVersion === 1
        && (admission.observedMetadataLayoutVersion ?? admission.metadataLayoutVersion) === 1
        && hasNewerObservedSessionMetadata(session);
}

type SessionRouteDataCandidate = Readonly<{
    metadataLayoutVersion?: number;
    metadataProjection?: Session['metadataProjection'];
    metadata?: unknown;
    ownerMetadataView?: unknown;
    accessLevel?: unknown;
    access?: NormalizedSessionAccessProjection | null;
    encryptionMode?: 'e2ee' | 'plain' | null;
    encryptedContentAvailability?: SessionContentAvailability | null;
    metadataVersion?: number;
    agentStateVersion?: number;
    [SESSION_LIST_DOCUMENT_ADMISSION]?: SessionListDocumentAdmission;
}> | null | undefined;

/** Compare a full publication to the scoped row; route presentation can open while metadata reconciles. */
export function isHydratedSessionCurrentForListState(
    session: Pick<Session, 'id' | 'seq' | 'updatedAt' | 'metadataLayoutVersion' | 'metadataVersion' | 'agentStateVersion' | 'archivedAt' | 'currentStorageState' | typeof SESSION_LIST_DOCUMENT_ADMISSION>,
    getCurrentSessionListRenderable: ((sessionId: string) => SessionListRenderableSession | null | undefined) | undefined,
    sessionPublicationUpdatedAt = session.updatedAt,
    publicationObservation?: Readonly<{ accountId: string; cursor: number | undefined }>,
    documentRequirement: SessionRouteDocumentRequirement = 'current',
): boolean {
    if (!getCurrentSessionListRenderable) return true;
    const currentRenderable = getCurrentSessionListRenderable(session.id);
    if (!currentRenderable) return false;
    const observedAdmission = currentRenderable[SESSION_LIST_DOCUMENT_ADMISSION];
    if (observedAdmission && !areSessionListDocumentAdmissionsEqual(session[SESSION_LIST_DOCUMENT_ADMISSION], observedAdmission)) return false;
    const canOpenBeforeRowObservations = documentRequirement === 'opened' && observedAdmission !== undefined
        && (observedAdmission.observedMetadataLayoutVersion ?? observedAdmission.metadataLayoutVersion) === 1
        && canOpenWhileMetadataReconciles(session);
    if (!canOpenBeforeRowObservations
        && (hasNewerObservedSessionMetadata({ ...session, [SESSION_LIST_DOCUMENT_ADMISSION]: observedAdmission })
            || (observedAdmission?.observedAgentStateVersion ?? currentRenderable.agentStateVersion) > session.agentStateVersion)) return false;
    if (!observedAdmission && currentRenderable.metadataVersion > session.metadataVersion) return false;
    if (currentRenderable.seq > session.seq) return false;
    if (readSessionFullPublicationUpdatedAt({ id: session.id, serverId: currentRenderable.serverId }) > sessionPublicationUpdatedAt) {
        // A completed external snapshot reports the source's recency, which can
        // predate the Session's creation. Compare the exact Home observations
        // for this Account when that timestamp would reject the admitted read.
        if (session.currentStorageState !== 'snapshot_complete' || publicationObservation?.cursor === undefined) return false;
        const address = normalizeSessionAddress(currentRenderable.serverId, session.id);
        if (!address) return false;
        const observed = sessionRuntimeObservations.read(address);
        if (observed?.serverObservationAccountId !== publicationObservation.accountId
            || observed.serverObservationCursor === undefined
            || publicationObservation.cursor < observed.serverObservationCursor) return false;
    }
    const tupleCurrentness = classifySessionTupleApplyCurrentness(currentRenderable, session);
    if (!tupleCurrentness.metadataCurrent || (!tupleCurrentness.agentStateCurrent && !canOpenBeforeRowObservations)) return false;
    return (currentRenderable.archivedAt ?? null) === (session.archivedAt ?? null);
}

/** An opened transcript's inventory must include the latest admitted lifecycle fact. */
export function hasCurrentSessionTurnsProjection(session: Readonly<{
    latestTurnId?: string | null;
    latestTurnStatus?: string | null;
    sessionTurns?: SessionTurnsProjectionV1 | null;
}>): boolean {
    const projection = session.sessionTurns;
    if (!projection) return false;
    if (!session.latestTurnId) return true;
    const latest = projection.turns.find(turn => turn.turnId === session.latestTurnId);
    return latest !== undefined && (session.latestTurnStatus == null || latest.status === session.latestTurnStatus);
}

/**
 * Returns whether a stored Session has the owner-authoritative metadata needed
 * by route consumers. Layout-1 owner list rows intentionally omit the owner
 * view and require exact-session hydration. An exact scoped producer may establish a
 * session-only projection without claiming the full owner view. Shared participants, identified by
 * their access level, are authoritative from the normalized stored shared projection and
 * must never be made to request owner data.
 */
export function hasAuthoritativeSessionRouteData(
    session: SessionRouteDataCandidate,
    options?: Readonly<{ hasSessionEncryption: boolean }>,
): boolean {
    return hasSessionRouteData(session, 'current', options);
}

/** A page can open a complete publication while same-layout document revisions reconcile. */
export function hasOpenedSessionRouteData(
    session: SessionRouteDataCandidate,
    options?: Readonly<{ hasSessionEncryption: boolean }>,
): boolean {
    return hasSessionRouteData(session, 'opened', options);
}

function hasSessionRouteData(
    session: SessionRouteDataCandidate,
    documentRequirement: SessionRouteDocumentRequirement,
    options: Readonly<{ hasSessionEncryption: boolean }> | undefined,
): boolean {
    // A presentation reconstruction has no full documents, even when its source row
    // retained opened-version witnesses or a settled unavailable display answer.
    if (!session || session.metadataProjection === 'displayOnly') return false;
    const metadataLayoutVersion = readSessionMetadataLayoutVersion(session.metadataLayoutVersion);
    if (metadataLayoutVersion !== 0 && metadataLayoutVersion !== 1) return false;
    // A settled locked answer is authoritative on its own; an unsettled one still needs hydration.
    if (readBlockedSessionContentAvailability(readSessionContentAvailability(session)) !== null) return true;
    const admission = session[SESSION_LIST_DOCUMENT_ADMISSION];
    // Markerless values retain the existing internal full-publication contract. Compact
    // and cached display ingress writes list rows; B1 document readers attach custody.
    if (admission) {
        const requireCurrentDocuments = documentRequirement === 'current' || !canOpenWhileMetadataReconciles(session);
        // Display/cache custody proves only opened metadata. Route controls also need the
        // actual Agent-state document, including an explicitly opened null/privacy redaction.
        if (typeof session.metadataVersion !== 'number' || typeof session.agentStateVersion !== 'number'
            || !hasCurrentSessionListDisplayMetadata({ ...session, metadata: session.metadata,
                metadataVersion: session.metadataVersion, encryptionMode: session.encryptionMode ?? undefined })
            || admission.openedAgentStateVersion !== session.agentStateVersion
            || (requireCurrentDocuments && (hasNewerObservedSessionMetadata(session)
                || session.agentStateVersion < (admission.observedAgentStateVersion ?? session.agentStateVersion)))) return false;
    }
    if (options && session.encryptionMode !== 'plain' && !options.hasSessionEncryption) return false;
    if (metadataLayoutVersion === 0) {
        return session.metadata != null;
    }
    if (metadataLayoutVersion !== 1) {
        return false;
    }
    if (session.metadataProjection === 'sessionOnly') {
        return session.access?.capabilities.readTranscript === true
            && StoredSessionSharedMetadataV1Schema.safeParse(session.metadata).success;
    }
    if (isSessionAccessRecipient(session.access, session.accessLevel)) {
        return StoredSessionSharedMetadataV1Schema.safeParse(session.metadata).success;
    }
    if (!isSessionAccessOwner(session.access, session.accessLevel)) {
        return false;
    }
    return readSessionOwnerMetadataView({
        metadataLayoutVersion,
        metadata: session.metadata ?? null,
        ownerMetadataView: session.ownerMetadataView,
    }) != null;
}
