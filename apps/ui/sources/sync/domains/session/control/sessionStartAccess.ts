import type { Session } from '@/sync/domains/state/storageTypes';
import {
    hasSessionAgentInputAccess,
    isSessionAccessOwner,
} from '@/sync/engine/sessions/normalizeSessionAccessProjection';

type SessionStartAccessFacts = Partial<
    Pick<Session, 'access' | 'accessLevel' | 'historicalContentReadOnly' | 'runtimePlacement'>
>;

/**
 * Whether this person may start or resume a closed Session: the Home's own rule, read by every place that
 * offers it. Its owner may, wherever it runs; a cloud Session on the Home starts for anyone who may send to
 * it. For everybody else a message waits until the owner resumes.
 */
export function canStartSession(session: SessionStartAccessFacts): boolean {
    return hasSessionAgentInputAccess(session)
        && (isSessionAccessOwner(session.access, session.accessLevel) || session.runtimePlacement?.kind === 'home');
}
