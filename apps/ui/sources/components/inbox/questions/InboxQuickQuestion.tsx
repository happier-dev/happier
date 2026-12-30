import * as React from 'react';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { summarizeQuestion } from '@/activity/presentation/questionSummary';
import { useQuickQuestionAnswer } from '@/hooks/inbox/useQuickQuestionAnswer';
import type { Session } from '@/sync/domains/state/storageTypes';
import { QuestionQuickAnswer } from './QuestionQuickAnswer';

/** An Inbox row's question that one short choice answers; every other question keeps its full form. */
export function InboxQuickQuestion(props: Readonly<{ request: SessionPendingRequest; sessionId: string; session: Session; serverId: string | null; helperName?: string | null; leftToYou?: string | null }>) {
    const { request, sessionId, session, serverId } = props;
    const summary = React.useMemo(() => summarizeQuestion(request), [request]);
    const { answer, answersHeld, phase, retry, check } = useQuickQuestionAnswer({ serverId, sessionId, session, request });
    return <QuestionQuickAnswer testID={`inbox.question.${request.id}`} summary={summary} helperName={props.helperName} leftToYou={props.leftToYou} phase={phase} disabled={answersHeld}
        onAnswer={index => { void answer(index); }} onRetry={() => { void retry(); }} onCheck={() => { void check(); }} />;
}
