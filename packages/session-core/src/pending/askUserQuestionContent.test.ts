import { describe, expect, it } from 'vitest';
import { normalizeAskUserQuestionInput } from './askUserQuestionContent.js';

const question = { id: 'key', question: 'I need the key.', selection: 'single', required: true,
    options: [{ id: 'add', label: 'The key' }, { id: 'later', label: 'Not now' }] };
const task = { taskId: 'job', ownerAccountId: 'nora' };
const projectSecret = { name: 'PRODUCTS_API_KEY', choiceId: 'add' };

describe('what a stored question is about', () => {
    it('reads the Task and the key beside the questions', () => {
        expect(normalizeAskUserQuestionInput({ questions: [question], task, projectSecret })).toMatchObject({ task, projectSecret });
    });
    it.each([
        ['a Task without its owner', { task: { taskId: 'job' }, projectSecret }, 'task'],
        ['a Task that is something else', { task: 'job', projectSecret }, 'task'],
        ['a key for a choice that is not there', { task, projectSecret: { ...projectSecret, choiceId: 'gone' } }, 'projectSecret'],
        ['a key without a usable name', { task, projectSecret: { ...projectSecret, name: 'the key' } }, 'projectSecret'],
        ['a key beside a second question', { task, projectSecret, questions: [question, { ...question, id: 'second' }] }, 'projectSecret'],
    ])('leaves out %s and still asks the question', (_, change, left) => {
        const read = normalizeAskUserQuestionInput({ questions: [question], ...change });
        expect(read?.questions[0]?.question).toBe('I need the key.');
        expect(read).not.toHaveProperty(left);
    });
});
