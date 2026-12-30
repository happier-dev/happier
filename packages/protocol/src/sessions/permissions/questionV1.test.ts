import { describe, expect, it } from 'vitest';
import { SessionNeedsYouRaiseInputV1Schema, SessionQuestionContextV1Schema, SessionQuestionDelegationFactsV1Schema } from './questionV1.js';

const create = { mode: 'wait', type: 'decision', questions: [{ id: 'choice', type: 'text', prompt: 'Which revision?' }] };

describe('Session needs-you question input', () => {
    it('records an asker-provided kind and reads a future kind as unknown', () => {
        expect(SessionNeedsYouRaiseInputV1Schema.parse({ ...create, questionKind: 'wording' }))
            .toMatchObject({ questionKind: 'wording' });
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questionKind: 'future_kind' }).success).toBe(false);
        expect(SessionQuestionDelegationFactsV1Schema.parse({ lasting: false, questionKind: 'future_kind' }).questionKind)
            .toBeUndefined();
    });
    it('retains the optional explanatory reason on the input and stored question context', () => {
        const reason = 'The API versions disagree';
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, reason })).toMatchObject({ success: true, data: { reason } });
        expect(SessionQuestionContextV1Schema.safeParse({ mode: 'wait', lasting: false, type: 'decision', reason }))
            .toMatchObject({ success: true, data: { reason } });
    });
    it('accepts a wait question, continue with an assumption, and reasoned withdrawal on the same boundary', () => {
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse(create).success).toBe(true);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, mode: 'continue', assumption: 'Use revision 3', lasting: true }).success).toBe(true);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ requestId: 'request', withdraw: 'No longer needed' }).success).toBe(true);
    });
    it('accepts an optional non-empty recommendation on wait decisions and rejects blank recommendations', () => {
        const recommendation = 'Prefer revision 3 to match the production schema';
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, recommendation })).toMatchObject({
            success: true,
            data: { mode: 'wait', type: 'decision', recommendation },
        });
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, recommendation: '' }).success).toBe(false);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, recommendation: '   ' }).success).toBe(false);
    });
    it('rejects empty assumptions, approval requests, and fields that impersonate host routing', () => {
        for (const input of [{ ...create, mode: 'continue' }, { ...create, mode: 'continue', assumption: '' },
            { ...create, type: 'approval' }, { ...create, currentHandler: { kind: 'person' } },
            { requestId: 'request', withdraw: '' }]) {
            expect(SessionNeedsYouRaiseInputV1Schema.safeParse(input).success).toBe(false);
        }
    });
    it('reuses the canonical question identifier and form bounds', () => {
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: Array.from({ length: 32 }, (_, i) => ({ ...create.questions[0], id: `q${i}` })) }).success).toBe(true);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: Array.from({ length: 33 }, (_, i) => ({ ...create.questions[0], id: `q${i}` })) }).success).toBe(false);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: [create.questions[0], create.questions[0]] }).success).toBe(false);
    });
});
