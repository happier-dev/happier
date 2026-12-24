import type { SessionInactiveResumePolicy } from '@happier-dev/protocol/account/settings/accountSettings';

import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import {
    hasSessionAgentInputAccess,
    isSessionAccessOwner,
} from '@/sync/engine/sessions/normalizeSessionAccessProjection';

import { readSessionStopHoldAdmission } from './sessionStopHold';

type SessionStartAccessFacts = Partial<
    Pick<Session, 'access' | 'accessLevel' | 'historicalContentReadOnly' | 'runtimePlacement'>
>;

/**
 * Whether this person may start or resume a closed Session: the Home's own rule, read by every place that
 * offers it. Its owner may, wherever it runs; a cloud Session on the Home starts for anyone who may send to
 * it. For everybody else a message wakes a Session that Happier put to sleep, and otherwise waits until the
 * owner resumes.
 */
export function canStartSession(session: SessionStartAccessFacts): boolean {
    return hasSessionAgentInputAccess(session)
        && (isSessionAccessOwner(session.access, session.accessLevel) || session.runtimePlacement?.kind === 'home');
}

/**
 * Whether this person's next message starts the stopped Session, so a screen may say so. It doesn't under the
 * "manual" setting, in an archived Session, in one a person stopped, or while its computer sleeps and messages may not
 * wake it.
 */
export function nextMessageStartsSession(session: SessionStartAccessFacts & Parameters<typeof readSessionStopHoldAdmission>[0],
    policy: SessionInactiveResumePolicy, canStart = canStartSession(session), machine?: Pick<Machine, 'managedInputRuntime'> | null): boolean {
    const computer = machine?.managedInputRuntime;
    return policy !== 'manual' && canStart && readSessionStopHoldAdmission(session) === 'eligible'
        && !(computer?.state === 'asleep' && computer.wakeState === null);
}
