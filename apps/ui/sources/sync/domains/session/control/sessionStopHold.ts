import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { SessionOwnWorkEnd } from '@happier-dev/session-core/transcript';

import { readSessionRuntimeLostSinceMs } from '@/sync/domains/session/attention/runtimePresentation';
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

/** This Session's process ended in an orderly way, such as with its computer's shutdown: only a resume starts another. */
export function isSessionProcessClosed(session: SessionStopHoldView & Readonly<{ active?: boolean | null }>): boolean {
  return session.active !== true && readSessionOwnerMetadataView(session)?.lifecycleState === 'stopped';
}

/** What an answer its Home keeps waits for: the Session's computer, or a resume, which may have begun. */
export function readKeptAnswerWait(
  session: Parameters<typeof isSessionProcessLost>[0] & Readonly<{ resumingAt?: number | null }>,
): 'computer' | 'resume' | 'resuming' {
  const ended = isSessionProcessLost(session) || isSessionProcessClosed(session)
    || (session.active !== true && isSessionHeldByPersonStop(session));
  return !ended ? 'computer' : session.resumingAt != null ? 'resuming' : 'resume';
}

function readPreviousOwnWorkEndedAtMs(ownerMetadata: ReturnType<typeof readSessionOwnerMetadataView>): number | undefined {
  const cutoff = ownerMetadata?.previousOwnWorkEndedAtMs;
  return typeof cutoff === 'number' && Number.isFinite(cutoff) ? cutoff : undefined;
}

/** Carry the cutoff only from owner metadata of a Session Happier runs. */
export function projectSessionOwnWorkEndCutoff(ownerMetadata: ReturnType<typeof readSessionOwnerMetadataView>): number | undefined {
  const cutoff = readPreviousOwnWorkEndedAtMs(ownerMetadata);
  return cutoff !== undefined && !isExternalSessionTakeoverRequiredV1(ownerMetadata) ? cutoff : undefined;
}

const OWN_WORK_STOPPED: SessionOwnWorkEnd = { status: 'cancelled' };
const OWN_WORK_OUT_OF_REACH: SessionOwnWorkEnd = { status: 'unknown' };

/**
 * Whether the work inside this Session's own process, its Agent's subagents, has ended with it; `null` while it may go on.
 * Nobody but that process could report their end, so a stopped, archived or lost Session ends them at once, and one out
 * of reach leaves current work unknown. After Resume, only work started after the previous process ended can still
 * be active. A caller presenting confirmed ends alone can omit the reachability observation time.
 */
export function readSessionOwnWorkEnd(
  session: Parameters<typeof isSessionProcessLost>[0] & Parameters<typeof readSessionRuntimeLostSinceMs>[0]
    & Readonly<{ previousOwnWorkEndedAtMs?: number }>,
  nowMs?: number,
): SessionOwnWorkEnd | null {
  const lostSinceMs = nowMs === undefined ? null : readSessionRuntimeLostSinceMs(session, nowMs);
  const projectedCutoff = session.previousOwnWorkEndedAtMs;
  const ownerMetadata = projectedCutoff === undefined ? readSessionOwnerMetadataView(session) : null;
  // The compact projection already classified its owner metadata before discarding private fields.
  // Happier doesn't run this one: its transcript can go on while we last saw it long ago.
  if (projectedCutoff === undefined && isExternalSessionTakeoverRequiredV1(ownerMetadata)) {
    return lostSinceMs === null ? null : { status: 'unknown', unlessObservedAfterMs: lostSinceMs };
  }
  if (session.archivedAt != null || (session.active !== true && isSessionStoppedOrArchived(session))
    || isSessionProcessClosed(session) || isSessionProcessLost(session)) return OWN_WORK_STOPPED;
  const cutoff = projectedCutoff ?? readPreviousOwnWorkEndedAtMs(ownerMetadata);
  if (cutoff === undefined) return lostSinceMs === null ? null : OWN_WORK_OUT_OF_REACH;
  return { status: 'cancelled', unlessObservedAfterMs: cutoff, ...(lostSinceMs === null ? {} : { statusAfterCutoff: 'unknown' }) };
}
