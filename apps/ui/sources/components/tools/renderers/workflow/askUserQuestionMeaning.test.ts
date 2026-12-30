import { describe, expect, it } from 'vitest';

import { describeChosenMeaning, normalizeAskUserQuestionInput, readRecordedChoiceValues } from './askUserQuestionContent';

const question = normalizeAskUserQuestionInput({ questions: [{
    id: 'who', question: 'Do existing customers get the discount too?', header: 'Discount', multiSelect: true,
    options: [
        { label: 'Yes, everybody', description: 'About 1,900 customers pay less from January.' },
        { label: 'Only new customers', description: 'Existing prices stay as they are.' },
        { label: 'Ask me later', description: '' },
    ],
}] })!.questions[0]!;
const [everybody, onlyNew, later] = question.options.map((option) => option.answerValue);

describe('the title over a question', () => {
    const ask = (title: string) => normalizeAskUserQuestionInput({ title, questions: [{ question: 'Where should we put the offer?', options: [] }] });

    it('is left out when it only repeats the question', () => {
        expect(ask(' Where should we put the offer? ')?.title).toBeUndefined();
        expect(ask('Loyalty page')?.title).toBe('Loyalty page');
    });
});

describe('what a recorded choice means', () => {
    it('says the chosen choice’s own meaning, also after a reload', () => {
        const values = readRecordedChoiceValues(question, { answers: { [question.answerKey]: onlyNew } });
        expect(describeChosenMeaning(question, values)).toBe('Existing prices stay as they are.');
    });

    it('names each choice when several were chosen', () => {
        const values = readRecordedChoiceValues(question, { answers: { [question.answerKey]: [everybody, onlyNew] } });
        expect(describeChosenMeaning(question, values)).toBe(
            'Yes, everybody: About 1,900 customers pay less from January.\nOnly new customers: Existing prices stay as they are.');
    });

    it('adds nothing for the person’s own words or a choice without a meaning', () => {
        expect(describeChosenMeaning(question, readRecordedChoiceValues(question, { answers: { [question.answerKey]: 'Only in May' } }))).toBeNull();
        expect(describeChosenMeaning(question, [later!])).toBeNull();
        expect(describeChosenMeaning(question, readRecordedChoiceValues(question, null))).toBeNull();
    });
});
