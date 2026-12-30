import type { AgentState } from '@happier-dev/session-core/state';

import { describeRecordedAnswers, normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { DiscardedPendingMessage } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

export type RefusedQuestionAnswer = Readonly<{
    lines: readonly Readonly<{ key: string; question: string; answer: string | null }>[];
    /** Somebody's answer settled the question, so this one came too late. */
    anotherAnswerFirst: boolean;
}>;

/** What a refused answer was about, in the question's own words; null when the Session no longer has the question. */
export function readRefusedQuestionAnswer(
    message: DiscardedPendingMessage,
    agentState: AgentState | null | undefined,
): RefusedQuestionAnswer | null {
    const answer = message.pendingNativeAnswer;
    if (!answer) return null;
    const completed = agentState?.completedRequests?.[answer.id];
    const request = completed ?? agentState?.requests?.[answer.id];
    if (!request || (answer.turnId && request.turnId && answer.turnId !== request.turnId)) return null;
    const input = normalizeAskUserQuestionInput(request.arguments);
    if (!input) return null;
    const answers = describeRecordedAnswers(input.questions, 'answers' in answer ? answer : null);
    if (!answers) return null;
    return {
        lines: input.questions.map((question) => ({
            key: question.answerKey,
            question: question.question,
            answer: question.isSecret ? t('tools.askUserQuestion.secretGiven') : answers[question.answerKey] || null,
        })),
        anotherAnswerFirst: completed?.status === 'approved',
    };
}
