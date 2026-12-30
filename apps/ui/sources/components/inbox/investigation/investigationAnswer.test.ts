import { describe, expect, it } from 'vitest';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionAnswers';

import { readInvestigationAnswer } from './investigationAnswer';

const options = [{ id: 'teal', label: 'Teal' }, { id: 'red', label: 'Red' }];
const single = { id: 'color', question: 'Which color?', selection: 'single', required: true, options };
const text = (id: string) => ({ id, question: id, selection: 'text', required: true });

function answer(questions: readonly unknown[], words: string) {
    const parsed = normalizeAskUserQuestionInput({ questions });
    if (!parsed) throw new Error('Expected valid questions');
    const read = readInvestigationAnswer(parsed.questions, words);
    return 'refusal' in read ? read.refusal : buildQuestionFormAnswers(parsed.questions, read.form);
}

describe('readInvestigationAnswer', () => {
    it.each([
        { name: 'one choice', questions: [single], words: '**Teal**.', expected: { answers: { color: ['teal'] }, answerDetails: {} } },
        { name: 'a condition where the question takes other words', questions: [{ ...single, allowCustom: true }], words: 'Teal. But wait.',
            expected: { answers: { color: [] }, answerDetails: { color: { freeText: 'Teal. But wait.' } } } },
        { name: 'a condition beside one of several choices', questions: [{ ...single, selection: 'multiple', allowCustom: true }], words: 'Teal. But wait.',
            expected: { answers: { color: ['teal'] }, answerDetails: { color: { freeText: 'Teal. But wait.' } } } },
        { name: 'a second choice on a later line', questions: [{ ...single, selection: 'multiple' }], words: 'Teal\nRed', expected: 'incomplete_question_answer' },
        { name: 'a number that names no choice', questions: [single], words: '1. Paint it', expected: 'incomplete_question_answer' },
        { name: 'every part of a set, with the words above them', questions: [text('day'), text('place')], words: 'Both are fixed.\n1. Monday\n2. Rome\nor Turin',
            expected: { answers: { day: ['Both are fixed.\nMonday'], place: ['Rome\nor Turin'] }, answerDetails: {} } },
        { name: 'words above a choice that takes none', questions: [single, text('place')], words: 'Only this week.\n1. Teal\n2. Rome', expected: 'incomplete_question_answer' },
        { name: 'a set without its numbers', questions: [text('day'), text('place')], words: 'Monday in Rome', expected: 'unnumbered_question_answer' },
        { name: 'a skipped question with prefilled words', questions: [text('day'), { ...text('place'), required: false, presentation: { initialValue: 'Paris' } }],
            words: '1. Monday', expected: 'unnumbered_question_answer' },
        { name: 'a skipped question that may stay empty', questions: [text('day'), { ...text('place'), presentation: { allowEmpty: true } }],
            words: '1. Monday', expected: 'unnumbered_question_answer' },
        { name: 'a set with a part nobody asked for', questions: [text('day'), text('place')], words: '1. Monday\n2. Rome\n3. Bring tea', expected: 'unnumbered_question_answer' },
    ])('loses no word: $name', ({ questions, words, expected }) => {
        expect(answer(questions, words)).toEqual(expected);
    });
});
