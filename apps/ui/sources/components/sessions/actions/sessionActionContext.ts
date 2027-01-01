import { readSessionAnswersWorkerQuestionsV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionExplicitStopRefusal } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { resolveSessionReadStateAction } from '@/sync/domains/session/readState/sessionReadState';
import { canStartSession } from '@/sync/domains/session/control/sessionStartAccess';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { isSessionTerminalPermanentlyAbsent } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { readSessionOwnerMetadataView, readSessionOwnerMetadataViewPreferences } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    canContinueSessionWithFreshSpawn,
    canResumeSessionWithOptions,
    type ResumeCapabilityOptions,
} from '@/agents/runtime/resumeCapabilities';
import { readBlockedSessionContentAvailability, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';

import type { SessionActionSession, SessionActionTarget, SessionAttentionStandingAction } from './sessionActionTypes';

/**
 * Standing is a placement floor, so it only means something while there is an attention band to
 * hold the session in; `enabled` carries that decision from the surface. A view-only participant
 * cannot write session organization, so they are offered neither direction.
 */
export function resolveSessionAttentionStandingAction(params: Readonly<{
    session: SessionActionSession;
    enabled: boolean;
    standing: boolean;
}>): SessionAttentionStandingAction {
    if (!params.enabled) {
        return { kind: 'none', visible: false };
    }
    if (params.session.access?.capabilities.editSessionRecords !== true) {
        return { kind: 'none', visible: false };
    }
    return params.standing
        ? { kind: 'clear-standing', visible: true, targetStanding: false }
        : { kind: 'set-standing', visible: true, targetStanding: true };
}

/**
 * The target's Action decisions without its row: equal for row writes (a streamed seq, activity or
 * thinking change) that change no offered Action, so a closed menu can subscribe to this instead.
 */
export function describeSessionActionTargetDecisions(target: SessionActionTarget): string {
    const { session: _session, ...decisions } = target;
    return JSON.stringify(decisions);
}

function readSessionActionOwnerMetadata(session: SessionActionSession) {
    return 'agentState' in session
        ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session) ?? null;
}

export function readSessionCanStop(
    session: SessionActionSession,
    ownerMetadata = readSessionActionOwnerMetadata(session),
): boolean {
    return session.access?.capabilities.stopSession === true && readSessionExplicitStopRefusal(ownerMetadata) === null;
}

export function readSessionCanArchive(session: SessionActionSession): boolean {
    return session.access?.capabilities.archiveSession === true && session.archivedAt == null
        && (session.active !== true || session.access.capabilities.stopSession === true);
}

export function createSessionActionTarget(params: Readonly<{
    session: SessionActionSession;
    /** Exact same-Home Session whose owner metadata is not carried by a lightweight row. */
    ownerSession?: Session;
    serverId?: string | null;
    currentUserId?: string | null;
    isConnected?: boolean;
    hasTemporaryComputerAccess?: boolean;
    isPinned?: boolean;
    isRailPinned?: boolean;
    attentionStandingEnabled?: boolean;
    attentionStanding?: boolean;
    followEnabled?: boolean;
    resumeCapabilityOptions?: ResumeCapabilityOptions;
}>): SessionActionTarget {
    const session = params.session;
    const serverId = typeof params.serverId === 'string' && params.serverId.trim()
        ? params.serverId.trim()
        : null;
    const isOwnedByCurrentUser = session.access?.role === 'owner';
    const canUnarchive = session.access?.capabilities.archiveSession === true;
    const isActive = session.active === true;
    const isArchived = session.archivedAt != null;
    const ownerSession = params.ownerSession ?? ('agentState' in session ? session : null);
    const ownerMetadata = ownerSession ? readSessionOwnerMetadataView(ownerSession) : null;
    const viewPreferences = readSessionOwnerMetadataViewPreferences(ownerMetadata);
    const terminalControlServiceability = ownerSession
        ? ownerMetadata?.terminal?.controlServiceabilityV1
        : (session.metadata as SessionListRenderableSession['metadata'])?.terminalControlServiceabilityV1;
    const hasRecoverableTerminalHost = (
        terminalControlServiceability?.v === 1
        && terminalControlServiceability.state === 'recoverable_unservable'
    );
    const compactOwnerMetadata = 'agentState' in session ? undefined : readSessionListRenderableOwnerMetadataView(session);
    const deleteOwnerMetadata = ownerSession ? ownerMetadata : compactOwnerMetadata ?? null;
    const authoredStatus = readSessionAuthoredDisplayV1(deleteOwnerMetadata?.work, ownerSession?.agentState);
    const hasReadableOwnerMetadataWithoutTerminalLifecycle = deleteOwnerMetadata !== null
        && terminalControlServiceability == null;
    const contentAvailability = readSessionContentAvailability(session);
    const hasSettledUnavailableEncryptedContent = readBlockedSessionContentAvailability(contentAvailability) !== null;
    const canRetireRunner = session.access?.capabilities.stopSession === true;
    const canStop = readSessionCanStop(session, deleteOwnerMetadata);
    const canArchive = readSessionCanArchive(session);
    const canResume = !isActive
        && canStartSession(session)
        && (
            canResumeSessionWithOptions(ownerMetadata, params.resumeCapabilityOptions)
            || canContinueSessionWithFreshSpawn(ownerMetadata, params.resumeCapabilityOptions)
        );
    const canUsePersonalReminder = serverId !== null
        && session.access?.capabilities.readTranscript === true;

    return {
        session,
        sessionId: session.id,
        serverId,
        isActive,
        isArchived,
        isConnected: params.isConnected ?? isActive,
        hasRecoverableTerminalHost,
        isPinned: params.isPinned === true,
        isRailPinned: params.isRailPinned === true,
        isOwnedByCurrentUser,
        canUnarchive,
        canStop,
        canStopAfterPresenceExpiry: canStop && params.hasTemporaryComputerAccess === true,
        followEnabled: params.followEnabled === true,
        canArchive,
        canRename: session.access?.capabilities.renameSession === true,
        canWriteOwnerMetadata: isOwnedByCurrentUser && serverId !== null && ownerMetadata !== null
            && session.access?.capabilities.renameSession === true,
        canClearStatus: isOwnedByCurrentUser && serverId !== null && !isArchived
            && contentAvailability === 'ready'
            && session.access?.capabilities.renameSession === true
            && Boolean(authoredStatus?.statusReason || authoredStatus?.statusProgress),
        answersWorkerQuestions: ('workerQuestionHandling' in session
            ? session.workerQuestionHandling?.answersWorkerQuestions
            : undefined) ?? readSessionAnswersWorkerQuestionsV1(ownerMetadata),
        toolCallsOverride: viewPreferences?.toolCalls ?? null,
        canResume,
        canStopAndDelete: serverId !== null
            && session.access?.capabilities.deleteSession === true
            && canRetireRunner
            && (isActive || (params.isConnected ?? isActive) || hasRecoverableTerminalHost),
        canDelete:
            session.access?.capabilities.deleteSession === true
            && !isActive
            && params.isConnected !== true
            // A stopped Session needs no archive step first: the Home-owned Delete
            // Action decides. Explicit non-retired terminal evidence still fails closed.
            && (hasReadableOwnerMetadataWithoutTerminalLifecycle || hasSettledUnavailableEncryptedContent
                || isSessionTerminalPermanentlyAbsent(terminalControlServiceability)),
        readStateAction: isArchived
            ? { kind: 'none', visible: false }
            : resolveSessionReadStateAction(session, compactOwnerMetadata),
        attentionStandingAction: isArchived
            ? { kind: 'none', visible: false }
            : resolveSessionAttentionStandingAction({
                session,
                enabled: params.attentionStandingEnabled === true,
                standing: params.attentionStanding === true,
            }),
        reminderAction: {
            canSchedule: canUsePersonalReminder && !isArchived,
            canClear: canUsePersonalReminder,
        },
    };
}
