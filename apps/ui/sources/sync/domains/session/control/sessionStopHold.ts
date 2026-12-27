import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type SessionStopHoldView = Parameters<typeof readSessionOwnerMetadataView>[0] & Readonly<{ archivedAt?: unknown }>;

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
export function isSessionHeldByPersonStop(session: SessionStopHoldView): boolean {
  return readSessionStopHoldAdmission(session) === 'held_by_person';
}
