import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '../../plugins/interactions/transientV1.js';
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
    it('preserves picture and page references on the Action question and structured permission input', () => {
        const picture = { artifactId: 'diagram', bodyVersion: 1, description: 'Routes before deployment' };
        const choicePicture = { artifactId: 'preview', bodyVersion: 3, description: 'The shorter route' };
        const page = { artifactId: 'route-picker', bodyVersion: 1, description: 'An interactive map' };
        const input = SessionNeedsYouRaiseInputV1Schema.parse({ ...create, questions: [
            { id: 'notes', type: 'text', prompt: 'What changed?', picture, page },
            { id: 'route', type: 'singleChoice', prompt: 'Which route?', picture, page,
                choices: [{ id: 'short', label: 'Short', picture: choicePicture }, { id: 'long', label: 'Long' }] },
        ] });
        if (!('questions' in input)) throw new Error('Expected a new question');
        expect(toStructuredQuestionPermissionInput({ questions: normalizeInteractionTransientQuestionsV1({ kind: 'questions', questions: input.questions }).questions })).toMatchObject({
            questions: [{ question: 'What changed?', picture, page }, {
                question: 'Which route?', picture, page,
                options: [{ id: 'short', label: 'Short', picture: choicePicture }, { id: 'long', label: 'Long' }],
            }],
        });
    });

    it.each([
        { artifactId: 'diagram', description: 'Diagram without a saved revision' },
        { artifactId: 'diagram', bodyVersion: 1 },
        { artifactId: 'diagram', bodyVersion: 1, description: '  ' },
        { artifactId: 'diagram', bodyVersion: 1, description: 'Two\nlines' },
        { artifactId: 'diagram', description: 'Diagram', bodyVersion: 0 },
        { artifactId: 'diagram', bodyVersion: 1, description: 'Diagram', html: '<html></html>' },
    ])('refuses invalid visual references at the Action boundary', (picture) => {
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: [{ ...create.questions[0], picture }] }).success).toBe(false);
    });

    describe('what a question is about', () => {
        const choices = [{ id: 'add', label: 'The key for the list of products' }, { id: 'later', label: 'Not now' }];
        const about = { ...create, task: { taskId: 'job', ownerAccountId: 'nora' },
            projectSecret: { name: 'PRODUCTS_API_KEY', choiceId: 'add' },
            questions: [{ id: 'key', type: 'singleChoice', prompt: 'I need the key.', choices }] };
        const accepts = (input: unknown) => SessionNeedsYouRaiseInputV1Schema.safeParse(input).success;

        it('names a Task and the one choice that gives the Project a key, and keeps both beside the questions', () => {
            const input = SessionNeedsYouRaiseInputV1Schema.parse(about);
            if (!('questions' in input)) throw new Error('Expected a new question');
            const form = normalizeInteractionTransientQuestionsV1({ kind: 'questions', questions: input.questions });
            expect(toStructuredQuestionPermissionInput({ ...form, task: { taskId: 'job', ownerAccountId: 'nora' }, projectSecret: input.projectSecret }))
                .toMatchObject({ task: about.task, projectSecret: about.projectSecret, questions: [{ id: 'key', selection: 'single' }] });
            expect(toStructuredQuestionPermissionInput(form)).not.toHaveProperty('task');
            expect(accepts({ ...about, task: { taskId: 'job' } })).toBe(true);
            expect(accepts({ ...about, projectSecret: undefined, questions: create.questions })).toBe(true);
        });
        it.each([
            ['no such choice', { projectSecret: { name: 'PRODUCTS_API_KEY', choiceId: 'other' } }],
            ['a name no environment has', { projectSecret: { name: 'products key', choiceId: 'add' } }],
            ['a value beside the name', { projectSecret: { ...about.projectSecret, value: 'x' } }],
            ['a kind an Agent may answer', { questionKind: 'wording' }],
            ['only that choice', { questions: [{ ...about.questions[0], choices: choices.slice(0, 1) }] }],
            ['a second question', { questions: [...about.questions, ...create.questions] }],
            ['several choices at once', { questions: [{ ...about.questions[0], type: 'multipleChoice' }] }],
            ['words of one’s own', { questions: [{ ...about.questions[0], allowCustom: true }] }],
            ['a note', { questions: [{ ...about.questions[0], allowNote: true }] }],
            ['a secret answer', { questions: [{ ...about.questions[0], isSecret: true }] }],
            ['a Task without its id', { task: { ownerAccountId: 'nora' } }],
        ])('refuses %s', (_, change) => {
            expect(accepts({ ...about, ...change })).toBe(false);
        });
    });

    it.each(['draft-7', 'draft-2020-12'] as const)('advertises proposal-only raises in the %s Action contract', (target) => {
        const schema = zodSchemaToJsonSchemaObject(SessionNeedsYouRaiseInputV1Schema, { target });
        const ajv = target === 'draft-7' ? new Ajv({ strict: false }) : new Ajv2020({ strict: false });
        const validate = ajv.compile(schema);
        const withoutQuestions = { mode: 'wait', type: 'decision' };
        expect(validate({ ...withoutQuestions, proposal: {
            sentence: 'Send accepted answers into the support conversation.',
            actionRef: 'happier.channels/actions/conversation/send-answer-v1',
        } })).toBe(true);
        expect(validate(withoutQuestions)).toBe(false);
        expect(validate(create)).toBe(true);
    });

    it('reuses the canonical question identifier and form bounds', () => {
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ mode: 'wait', type: 'decision' }).success).toBe(false);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: [] }).success).toBe(false);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: Array.from({ length: 32 }, (_, i) => ({ ...create.questions[0], id: `q${i}` })) }).success).toBe(true);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: Array.from({ length: 33 }, (_, i) => ({ ...create.questions[0], id: `q${i}` })) }).success).toBe(false);
        expect(SessionNeedsYouRaiseInputV1Schema.safeParse({ ...create, questions: [create.questions[0], create.questions[0]] }).success).toBe(false);
    });
});
