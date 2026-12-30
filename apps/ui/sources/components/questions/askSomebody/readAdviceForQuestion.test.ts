import { describe, expect, it } from 'vitest';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';

import { readAdviceForQuestion, readAdvicePart } from './readAdviceForQuestion';

const question = normalizeAskUserQuestionInput({ questions: [{
    question: 'Where?', header: 'Place', options: [{ label: 'Paris' }, { label: 'Rome' }], multiSelect: false,
}] })!.questions[0]!;

describe('readAdviceForQuestion', () => {
    it('uses the numbered answer for the requested question and resolves an exact label or explicitly named option', () => {
        const advice = '1. Paris\n\n2. Option 2 — it has better flights.';
        expect(readAdviceForQuestion(advice, 1, question)).toEqual({ kind: 'choice', optionIndex: 0 });
        expect(readAdviceForQuestion(advice, 2, question)).toEqual({ kind: 'choice', optionIndex: 1 });
        expect(readAdviceForQuestion(advice, 3, question)).toBeNull();
    });

    it('leaves conflicting and guessed choices out of the draft', () => {
        expect(readAdviceForQuestion('1. Paris or Rome', 1, question)).toBeNull();
        expect(readAdviceForQuestion('1. Option 2 (Paris)', 1, question)).toBeNull();
        expect(readAdviceForQuestion('1. I heard great things about Rome.', 1, question)).toBeNull();
    });

    it('understands how a person says it: the choice first, then the reason', () => {
        expect(readAdviceForQuestion('Rome. The museums are open on Monday.', 1, question)).toEqual({ kind: 'choice', optionIndex: 1 });
        expect(readAdviceForQuestion('1. Paris — it is closer', 1, question)).toEqual({ kind: 'choice', optionIndex: 0 });
        expect(readAdviceForQuestion('Paris. Or Rome, both are fine.', 1, question)).toBeNull();
        expect(readAdviceForQuestion('Rome is closed that week.', 1, question)).toBeNull();
        const similar = { ...question, options: [{ ...question.options[0]!, label: 'Rome' }, { ...question.options[1]!, label: 'Rome - by train' }] };
        expect(readAdviceForQuestion('Rome - by train', 1, similar)).toEqual({ kind: 'choice', optionIndex: 1 });
    });

    it('requires numbered sections for a batch and accepts an explicit option for a single question', () => {
        expect(readAdviceForQuestion('Paris', 1, question, 2)).toBeNull();
        expect(readAdviceForQuestion('Option 2.', 1, question)).toEqual({ kind: 'choice', optionIndex: 1 });
    });

    it('takes a choice named by its number when a single question was asked', () => {
        expect(readAdviceForQuestion('2. Rome', 1, question)).toEqual({ kind: 'choice', optionIndex: 1 });
        expect(readAdviceForQuestion('2. Rome — it is closer', 1, question)).toEqual({ kind: 'choice', optionIndex: 1 });
        expect(readAdviceForQuestion('2. Paris', 1, question)).toBeNull();
        expect(readAdviceForQuestion('2. Rome', 1, question, 2)).toBeNull();
    });

    it('shows each question of a batch its own part and a single question the whole advice', () => {
        const advice = '1. Paris\nIt is closer.\n\n2. Ask Lena first.';
        expect(readAdvicePart(advice, 1, 2)).toBe('Paris\nIt is closer.');
        expect(readAdvicePart(advice, 2, 2)).toBe('Ask Lena first.');
        expect(readAdvicePart(advice, 1, 1)).toBe(advice);
        expect(readAdvicePart('Ask Lena about both.', 2, 2)).toBeNull();
    });

    it('uses only the requested numbered section for a freeform question and refuses secrets', () => {
        const textQuestion = { ...question, selection: 'text' as const };
        expect(readAdviceForQuestion('1. First suggestion\n2. Second suggestion\nSecond line', 2, textQuestion))
            .toEqual({ kind: 'text', text: 'Second suggestion\nSecond line' });
        expect(readAdviceForQuestion('Paris', 1, { ...question, isSecret: true })).toBeNull();
    });
});
