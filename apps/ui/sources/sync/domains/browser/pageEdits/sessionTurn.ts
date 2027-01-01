import type { Message } from '@happier-dev/session-core/messages';

import { readInboxReadySessionMessage } from '@/activity/presentation/buildInboxReadySessionResult';
import { readableMessageText } from '@/components/sessions/transcript/messageDisplayText';
import type { Session } from '@/sync/domains/state/storageTypes';
import { findLast } from '@/utils/findLast';

import { readPageEditorNeedsCode } from './readPageEditorNeedsCode';
import type { PageEditorAgentTurn } from './types';

export type PageEditorSessionTurnSource = Pick<Session, 'id' | 'latestTurnId' | 'latestTurnStatus' | 'sessionTurns'>;

/** Use the pushed lifecycle and the turn's own actor, even after the Session changes agents. */
export function readPageEditorSessionTurn(
    session: PageEditorSessionTurnSource | null,
    messages?: readonly Message[],
): PageEditorAgentTurn | null {
    if (!session?.latestTurnId || !session.latestTurnStatus) return null;
    const turnId = session.latestTurnId;
    const turn = session.sessionTurns?.sessionId === session.id
        ? findLast(session.sessionTurns.turns, candidate => candidate.turnId === turnId) : undefined;
    if (!turn?.agentId) return null;

    const state = {
        in_progress: 'working', waiting: 'working', completed: 'done', failed: 'stopped', cancelled: 'stopped',
    } as const satisfies Record<NonNullable<Session['latestTurnStatus']>, PageEditorAgentTurn['state']>;
    const message = session.latestTurnStatus === 'completed' ? readInboxReadySessionMessage(turn, messages) : null;
    const answer = message?.kind === 'agent-text' ? message.text : null;
    const needsCode = answer !== null && typeof turn.transcriptAnchors?.finalAssistantMessageSeq === 'number'
        ? readPageEditorNeedsCode(answer) : null;
    return {
        sessionId: session.id,
        agentId: turn.agentId,
        turnId,
        state: needsCode ? 'needsCode' : state[session.latestTurnStatus],
        currentStep: null,
        answer: needsCode ? readableMessageText(needsCode.answer) : answer !== null ? readableMessageText(answer) : null,
        ...(needsCode ? { wish: needsCode.wish } : {}),
    };
}
