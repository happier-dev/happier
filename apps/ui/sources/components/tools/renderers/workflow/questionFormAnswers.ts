export {
    areAllQuestionsAnswered,
    buildQuestionFormAnswers,
    editFreeformAnswer,
    resolveFreeformAnswer,
    toggleQuestionOption,
} from './questionAnswers';
import { StructuredQuestionAnswerDetailsV1Schema } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';

import { isRecord, type Question } from './askUserQuestionContent';
import type { QuestionFormState } from './useQuestionForm';


export function readQuestionFormAnswers(
    questions: readonly Question[],
    answer: Readonly<{ answers?: unknown; answerDetails?: unknown }> | null | undefined,
): QuestionFormState {
    const selections = new Map<number, Set<number>>();
    const freeformAnswers = new Map<number, string>();
    const notes = new Map<number, string>();
    const answers = isRecord(answer?.answers) ? answer.answers : undefined;
    const details = StructuredQuestionAnswerDetailsV1Schema.safeParse(answer?.answerDetails).data;
    questions.forEach((question, index) => {
        const recorded = answers?.[question.answerKey];
        const values = Array.isArray(recorded) ? recorded : [recorded];
        const selected = new Set<number>();
        for (const value of values) {
            if (typeof value !== 'string') continue;
            const option = question.options.findIndex(candidate => candidate.answerValue === value);
            if (option >= 0) selected.add(option);
            else if (!freeformAnswers.has(index)) freeformAnswers.set(index, value);
        }
        if (selected.size > 0) selections.set(index, selected);
        const detail = details?.[question.answerKey];
        if (detail?.freeText !== undefined) freeformAnswers.set(index, detail.freeText);
        if (detail?.note !== undefined) notes.set(index, detail.note);
    });
    return { selections, freeformAnswers, notes, busy: false, outcome: null };
}
