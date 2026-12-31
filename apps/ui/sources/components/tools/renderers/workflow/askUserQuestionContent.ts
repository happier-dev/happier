import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isAskUserQuestionToolName } from '@happier-dev/protocol/activity/agentRequestSummary';
import {
    describeRecordedAnswers,
    isRecord,
    normalizeAskUserQuestionInput,
    readAskUserQuestionResult,
    type Question,
} from '@happier-dev/session-core/pending';
import type { ToolViewProps } from '../core/_registry';

export {
    describeChosenMeaning,
    describeRecordedAnswers,
    isRecord,
    normalizeAskUserQuestionInput,
    readAskUserQuestionResult,
    readRecordedAnswerDetails,
    readRecordedChoiceValues,
    type AskUserQuestionInput,
    type Question,
    type QuestionArtifactReference,
    type QuestionOption,
} from '@happier-dev/session-core/pending';

export function isDismissedQuestion(
    tool: ToolViewProps['tool'],
    result = tool.state === 'completed' ? readAskUserQuestionResult(tool.result) : null,
): boolean {
    return tool.permission?.status === 'denied'
        || (result?.status === 'declined');
}

/** A question the agent raised through Happier belongs to the conversation; it is not a call of its own tool. */
export function isRaisedQuestion(tool: ToolViewProps['tool']): boolean {
    return tool.permission?.source === SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 && isAskUserQuestionToolName(tool.name);
}

/** Whether the question's own body says that it ended without an answer, beside what was asked. */
export function questionBodySaysItEnded(tool: ToolViewProps['tool'], normalizedToolName: string): boolean {
    return normalizedToolName === 'AskUserQuestion'
        && (tool.permission?.status === 'canceled' || tool.permission?.status === 'denied')
        && Boolean(normalizeAskUserQuestionInput(tool.input)?.questions.length);
}

/** A sentence that still says later what was asked and answered; a secret question stays out. */
export function describeAnswersWithQuestions(questions: readonly Question[], answers: Readonly<Record<string, string>> | null | undefined): string {
    return questions.filter(question => !question.isSecret)
        .map(question => `${question.question} ${answers?.[question.answerKey] ?? ''}`.trim()).join(' · ');
}

/** What a kept answer chose, in the choices' own words, by question. */
export function resolveRecordedAskUserQuestionSubtitle(tool: ToolViewProps['tool']): string | null {
    if (tool.state !== 'completed') return null;
    const result = readAskUserQuestionResult(tool.result);
    if (isDismissedQuestion(tool, result)) return null;
    const recorded = tool.permission?.questionAnswer ?? result;
    if (!recorded) return null;
    const input = normalizeAskUserQuestionInput(tool.input);
    if (!input) return null;
    const answers = describeRecordedAnswers(input.questions, recorded);
    return input.questions.map(question => answers?.[question.answerKey]).filter(Boolean).join('; ') || null;
}

export type AskUserQuestionRecommendation =
  | Readonly<{ kind: 'choice'; questionIndex: number; optionIndex: number }>
  | Readonly<{ kind: 'note'; text: string }>;

/**
 * Where the agent's recommendation shows: beside the one choice it names (by label or id), or, when it names no single
 * choice, as its own words on one quiet line. It marks a choice; it never chooses for the person.
 */
export function resolveAskUserQuestionRecommendation(
  input: Readonly<{
    recommendation: string | undefined;
    questions: ReadonlyArray<Readonly<{ options: ReadonlyArray<Readonly<{ label: string; answerValue: string }>> }>>;
  }>,
): AskUserQuestionRecommendation | null {
  const text = input.recommendation?.trim();
  if (!text) return null;
  const wanted = text.toLocaleLowerCase();
  const matches = input.questions.flatMap((question, questionIndex) => question.options.flatMap((option, optionIndex) => (
    option.label.trim().toLocaleLowerCase() === wanted || option.answerValue.trim().toLocaleLowerCase() === wanted
      ? [{ questionIndex, optionIndex }] : [])));
  return matches.length === 1 ? { kind: 'choice', ...matches[0]! } : { kind: 'note', text };
}
