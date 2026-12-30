import { isStructuredQuestionSelectionCountValid, type StructuredQuestionAnswerDetailsV1 } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';

import { describeRecordedAnswers, type Question, type QuestionOption } from './askUserQuestionContent';
import type { QuestionFormState } from './useQuestionForm';

export function resolveFreeformAnswer(
    question: Question,
    questionIndex: number,
    freeformAnswers: ReadonlyMap<number, string>,
): { value: string; present: boolean } {
    const hasEditedValue = freeformAnswers.has(questionIndex);
    const rawValue = hasEditedValue
        ? (freeformAnswers.get(questionIndex) ?? '')
        : (question.freeform?.initialValue ?? '');
    return {
        value: question.isSecret || question.freeform?.whitespace === 'preserve' ? rawValue : rawValue.trim(),
        present: hasEditedValue || question.freeform?.initialValue !== undefined,
    };
}

export function buildQuestionFormAnswers(
    questions: readonly Question[],
    { selections, freeformAnswers, notes }: Pick<QuestionFormState, 'selections' | 'freeformAnswers' | 'notes'>,
) {
    const answers: Record<string, readonly string[]> = {};
    const answerDetails: Record<string, StructuredQuestionAnswerDetailsV1[string]> = {};
    questions.forEach((q, qIndex) => {
        const options = Array.isArray(q.options) ? q.options : [];
        const freeform = resolveFreeformAnswer(q, qIndex, freeformAnswers);
        const includeEmptyTextAnswer = q.selection === 'text' && q.required && q.freeform?.allowEmpty === true;
        if (options.length === 0) {
            if (freeform.value.length > 0 || freeform.present || includeEmptyTextAnswer) {
                answers[q.answerKey] = [freeform.value];
            }
            return;
        }

        const selectedAnswerValues = Array.from(selections.get(qIndex) ?? [])
            .map(optIndex => options[optIndex])
            .filter((option): option is QuestionOption => Boolean(option))
            .map(option => option.answerValue);
        if (q.selection === 'multiple') {
            const exactValues = freeform.value.length > 0 && !q.canonical
                ? [...selectedAnswerValues, freeform.value]
                : selectedAnswerValues;
            if (exactValues.length > 0 || freeform.value.length > 0 || (q.required && q.minSelections === 0)) {
                answers[q.answerKey] = exactValues;
            }
            if (q.canonical && freeform.value.length > 0) answerDetails[q.answerKey] = { freeText: freeform.value };
            return;
        }
        if (freeform.value.length > 0) {
            answers[q.answerKey] = q.canonical ? [] : [freeform.value];
            if (q.canonical) answerDetails[q.answerKey] = { freeText: freeform.value };
        } else if (selectedAnswerValues.length > 0) {
            answers[q.answerKey] = selectedAnswerValues;
        }
    });
    questions.forEach((q, qIndex) => {
        const note = q.canonical && q.allowNote ? (notes.get(qIndex) ?? '').trim() : '';
        if (note.length > 0) answerDetails[q.answerKey] = { ...answerDetails[q.answerKey], note };
    });
    return { answers, answerDetails };
}

/** Choosing an option: one answer replaces the other and any typed one; several answers switch on and off. */
export function toggleQuestionOption(form: QuestionFormState, questionIndex: number, optionIndex: number, multiSelect: boolean): QuestionFormState {
    const selections = new Map(form.selections);
    const freeformAnswers = new Map(form.freeformAnswers);
    if (multiSelect) {
        const chosen = new Set(selections.get(questionIndex));
        if (!chosen.delete(optionIndex)) chosen.add(optionIndex);
        selections.set(questionIndex, chosen);
    } else {
        selections.set(questionIndex, new Set([optionIndex]));
        freeformAnswers.delete(questionIndex);
    }
    return { ...form, selections, freeformAnswers };
}

/** "Other" is chosen: its words take the place of the picked answer. */
export function clearQuestionSelection(form: QuestionFormState, questionIndex: number): QuestionFormState {
    const selections = new Map(form.selections);
    return selections.delete(questionIndex) ? { ...form, selections } : form;
}

export function editFreeformAnswer(form: QuestionFormState, question: Question, index: number, text: string): QuestionFormState {
    const selections = new Map(form.selections);
    const freeformAnswers = new Map(form.freeformAnswers).set(index, text);
    if (question.options.length > 0 && !question.multiSelect && resolveFreeformAnswer(question, index, freeformAnswers).value.length > 0) {
        selections.delete(index);
    }
    return { ...form, selections, freeformAnswers };
}

function isQuestionAnswered(question: Question, index: number, { selections, freeformAnswers }: QuestionFormState): boolean {
    const selectionCount = selections.get(index)?.size ?? 0;
    const freeform = resolveFreeformAnswer(question, index, freeformAnswers);
    if (question.selection === 'multiple') {
        if (!question.required && selectionCount === 0 && freeform.value.length === 0) return true;
        if (!isStructuredQuestionSelectionCountValid(question, selectionCount)) return false;
        if (question.minSelections === 0) return true;
    }
    if (!question.required) return true;
    const hasTyped = freeform.value.length > 0 || Boolean(question.freeform?.allowEmpty);
    if (question.options.length === 0) return hasTyped;
    return selectionCount > 0 || Boolean(question.freeform && hasTyped);
}

export function areAllQuestionsAnswered(questions: readonly Question[], form: QuestionFormState): boolean {
    return questions.every((question, index) => isQuestionAnswered(question, index, form));
}

export function describeQuestionDraft(questions: readonly Question[], form: QuestionFormState) {
    const payload = buildQuestionFormAnswers(questions, form);
    const recorded = describeRecordedAnswers(questions, payload);
    return {
        answered: questions.filter((question, index) => isQuestionAnswered(question, index, form)).length,
        total: questions.length,
        words: questions.map(({ answerKey }) => Object.hasOwn(payload.answers, answerKey) || Object.hasOwn(payload.answerDetails, answerKey)
            ? recorded?.[answerKey] ?? '' : ''),
    };
}

export function readTypedQuestionDraft(questions: readonly Question[], form: QuestionFormState): readonly string[] {
    return questions.flatMap((_, index) => [form.freeformAnswers.get(index), form.notes.get(index)]
        .filter((text): text is string => text !== undefined && text.length > 0));
}
