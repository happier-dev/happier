import { describe, expect, it } from 'vitest';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { summarizeQuestion } from './questionSummary';

const first = {
    id: 'tax', selection: 'single', question: 'Where should tax be calculated?', required: true,
    options: [
        { id: 'server', label: 'Server', description: 'Keeps totals consistent.' },
        { id: 'browser', label: 'Browser', description: 'Shows changes immediately.' },
    ],
} as const;
const request: SessionPendingRequest = {
    id: 'question', turnId: 'turn', createdAt: 12, kind: 'user_action', tool: 'AskUserQuestion',
    arguments: { questions: [first] },
};

describe('summarizeQuestion', () => {
    it('uses the form’s choice indexes, labels and effects and marks the supplied recommendation', () => {
        expect(summarizeQuestion({
            ...request, questionV1: { mode: 'wait', lasting: false, recommendation: 'server', reason: 'Totals disagree' },
        })).toEqual({
            requestId: 'question', turnId: 'turn', createdAt: 12, prompt: first.question, questionCount: 1,
            state: { kind: 'waiting' }, reason: 'Totals disagree',
            recommendation: { kind: 'choice', questionIndex: 0, optionIndex: 0 },
            quickChoices: [
                { optionIndex: 0, label: 'Server', effect: 'Keeps totals consistent.', recommended: true },
                { optionIndex: 1, label: 'Browser', effect: 'Shows changes immediately.', recommended: false },
            ],
        });
    });

    it('keeps native questions usable without guessing what their agent is doing', () => {
        expect(summarizeQuestion(request)).toMatchObject({
            prompt: first.question, state: { kind: 'unknown' }, reason: null, recommendation: null,
        });
    });

    it.each([
        { questions: [first, { ...first, id: 'currency' }] },
        { questions: [{ ...first, allowNote: true }] },
        { questions: [{ ...first, allowCustom: true }] },
        { questions: [{ ...first, isSecret: true }] },
        { questions: [first], projectSecret: { name: 'SHOP_KEY', choiceId: 'server' } },
        { questions: [{ ...first, selection: 'multiple' }] },
        { questions: [{ ...first, options: [...first.options, { id: 'both', label: 'Both', description: 'Uses both.' }] }] },
        { questions: [{ ...first, options: [{ ...first.options[0], description: ' ' }] }] },
    ])('leaves choices requiring the full form on that form (%j)', args => {
        expect(summarizeQuestion({ ...request, arguments: args }).quickChoices).toBeNull();
    });
});
