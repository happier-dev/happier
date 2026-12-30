import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type SessionStopHoldView = Parameters<typeof readSessionOwnerMetadataView>[0] & Readonly<{ archivedAt?: unknown }>;
type SessionStopHoldPresentation = SessionStopHoldView & Readonly<{
  workerQuestionHandling?: Readonly<{ explicitlyStopped: boolean }> | null;
}>;

/** Reuse the automatic wake admission result for a loaded Session owner view, or the one for the owner's own message. */
export function readSessionStopHoldAdmission(session: SessionStopHoldView, personMessageAt?: number) {
  return resolveSessionAutoResumeAdmissionV1({
    metadata: readSessionOwnerMetadataView(session),
    archivedAt: session.archivedAt,
    machineAvailable: true,
    authorityAvailable: true,
    personMessageAt,
  });
}

/**
 * A person's Stop holds this Session: nothing automatic wakes it, and an explicit resume clears the hold.
 * The protocol admission owner decides; this only reads the Session's own facts for it.
 */
export function isSessionHeldByPersonStop(session: SessionStopHoldPresentation): boolean {
  if (session.archivedAt != null) return false;
  return session.workerQuestionHandling?.explicitlyStopped ?? readSessionStopHoldAdmission(session) === 'held_by_person';
}

/** Somebody ended this Session: it isn't merely out of reach, and what its agent asked is closed. */
export function isSessionStoppedOrArchived(session: SessionStopHoldPresentation): boolean {
  return session.archivedAt != null || isSessionHeldByPersonStop(session);
}

/**
 * This Session's process is known to be lost, and nobody ended the Session: its computer reported the loss with the
 * failed Turn. Another failure, or a Session that is only out of reach, isn't this.
 */
export function isSessionProcessLost(session: SessionStopHoldPresentation & Readonly<{
  active?: boolean | null;
  latestTurnStatus?: string | null;
  lastRuntimeIssue?: Readonly<{ code?: string | null }> | null;
}>): boolean {
  return session.active !== true && session.latestTurnStatus === 'failed'
    && session.lastRuntimeIssue?.code === SESSION_HOST_LOST_TURN_ISSUE_CODE
    && !isSessionStoppedOrArchived(session);
}
