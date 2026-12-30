import { describe, expect, it } from 'vitest';

import type { Question } from './askUserQuestionContent';
import * as formAnswers from './questionFormAnswers';

describe('readQuestionFormAnswers', () => {
    it('round-trips an option value, structured free text and note, and legacy free text', () => {
        const questions: Question[] = [
            { answerKey: 'canonical', canonical: true, question: 'Choose', header: '', required: true,
                multiSelect: true, selection: 'multiple', minSelections: 1, allowNote: true,
                options: [{ label: 'Option label', answerValue: 'option-value', description: '' }] },
            { answerKey: 'legacy', canonical: false, question: 'Other?', header: '', required: true,
                multiSelect: false, selection: 'single',
                options: [{ label: 'Known option', answerValue: 'known', description: '' }] },
        ];
        const answer = { answers: { canonical: ['option-value'], legacy: ['legacy free text'] },
            answerDetails: { canonical: { freeText: 'more', note: 'because' } } };
        const state = formAnswers.readQuestionFormAnswers(questions, answer);
        expect(state.selections.get(0)).toEqual(new Set([0]));
        expect(state.freeformAnswers.get(1)).toBe('legacy free text');
        expect(formAnswers.buildQuestionFormAnswers(questions, state)).toEqual(answer);
    });
});
