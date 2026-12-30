import type { SessionInactiveResumePolicy } from '@happier-dev/protocol/account/settings/accountSettings';

import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import {
    hasSessionAgentInputAccess,
    isSessionAccessOwner,
} from '@/sync/engine/sessions/normalizeSessionAccessProjection';

import { isSessionProcessLost, readSessionStopHoldAdmission } from './sessionStopHold';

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
 * "manual" setting, in an archived Session, or while its computer sleeps and messages may not wake it. A stopped
 * Session that is held starts only for its owner's message.
 */
export function nextMessageStartsSession(session: SessionStartAccessFacts & Parameters<typeof readSessionStopHoldAdmission>[0],
    policy: SessionInactiveResumePolicy, canStart = canStartSession(session), machine?: Pick<Machine, 'managedInputRuntime'> | null): boolean {
    const computer = machine?.managedInputRuntime;
    const personMessageAt = isSessionAccessOwner(session.access, session.accessLevel) ? Date.now() : undefined;
    return policy !== 'manual' && canStart && readSessionStopHoldAdmission(session, personMessageAt) === 'eligible'
        && !(computer?.state === 'asleep' && computer.wakeState === null);
}

/**
 * Whether this person's answer to a question also starts the Session: only once its process is lost, where their
 * message would start it and its computer is there to do so. Everywhere else the kept answer waits. A lost process
 * already means that nobody stopped or archived the Session, so a list row can say so before its owner view is loaded.
 */
export function answerStartsSession(session: SessionStartAccessFacts & Parameters<typeof isSessionProcessLost>[0],
    policy: SessionInactiveResumePolicy, machineReachable: boolean): boolean {
    return machineReachable && policy !== 'manual' && canStartSession(session) && isSessionProcessLost(session);
}
