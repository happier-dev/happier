import type { ReactNode } from 'react';

import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { readKeptAnswerWait } from '@/sync/domains/session/control/sessionStopHold';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

/**
 * What a kept answer waits for, in words, where its Session isn't open: in the Inbox and in an investigation. Only the
 * Session's own details say that it must be resumed, so they are read here.
 */
export function KeptAnswerWait({ address: { serverId, sessionId } }: Readonly<{ address: SessionAddress }>): ReactNode {
    useHydrateSession(sessionId, 'keptAnswer.wait', { serverId, hydrateMessages: false, includeTurnsProjection: false });
    const wait = useSessionSelector(sessionId, serverId, session => session ? readKeptAnswerWait(session) : 'computer');
    return t(wait === 'computer' ? 'answerTogether.waiting' : wait === 'resuming' ? 'session.resuming' : 'session.pendingMessages.answerWaitsForResume');
}
