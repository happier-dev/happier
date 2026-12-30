import * as React from 'react';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { summarizeQuestion } from '@/activity/presentation/questionSummary';
import { useQuickQuestionAnswer } from '@/hooks/inbox/useQuickQuestionAnswer';
import { QuestionQuickAnswer } from './QuestionQuickAnswer';

/** An Inbox row's question that one short choice answers; every other question keeps its full form. */
export function InboxQuickQuestion(props: Readonly<{ request: SessionPendingRequest; sessionId: string; serverId: string | null; leftToYou?: string | null }>) {
    const { request, sessionId, serverId } = props;
    const summary = React.useMemo(() => summarizeQuestion(request), [request]);
    const { answer, phase, retry, check } = useQuickQuestionAnswer({ serverId, sessionId, request });
    return <QuestionQuickAnswer testID={`inbox.question.${request.id}`} summary={summary} leftToYou={props.leftToYou} phase={phase}
        onAnswer={index => { void answer(index); }} onRetry={() => { void retry(); }} onCheck={() => { void check(); }} />;
}
