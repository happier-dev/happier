import { afterEach, describe, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

import type { QuestionPresentation } from './useQuestionForm';
import type { QuestionPageProposal } from './questionPageProposal';
import type { Question } from './askUserQuestionContent';
import { createQuestionPageRequestController } from './questionPageRequestController';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useQuestionForm } = await import('./useQuestionForm');
afterEach(standardCleanup);

const colors: Question = {
    canonical: true,
    answerKey: 'colors',
    question: 'Which colors, in order?',
    options: [
        { answerValue: 'red', label: 'Red', description: '' },
        { answerValue: 'green', label: 'Green', description: '' },
        { answerValue: 'blue', label: 'Blue', description: '' },
    ],
    selection: 'multiple',
    multiSelect: true,
    required: true,
    minSelections: 1,
    maxSelections: 2,
    freeform: { inputMode: 'singleLine', whitespace: 'trim', allowEmpty: false },
    allowNote: true,
};

let nextRequestId = 0;
function occurrence() {
    return {
        scope: { serverId: 'home', accountId: 'alice' },
        sessionId: 'asking-session',
        request: { id: `approval-${++nextRequestId}`, turnId: 'first-turn', createdAt: 1 },
        eligible: true,
        presentation: 'tray' as QuestionPresentation,
    };
}

function useForm(props: ReturnType<typeof occurrence>) {
    return useQuestionForm(props.scope, props.sessionId, props.request, props.eligible, props.presentation);
}

function propose(form: ReturnType<typeof useQuestionForm>, proposal: QuestionPageProposal, question = colors) {
    act(() => expect(form.applyPageProposal(question, 0, proposal)).toBe(true));
}

describe('question page proposals', () => {
    it('sets only valid fields, retaining the order of choice ids', async () => {
        const hook = await renderHook(useForm, { initialProps: occurrence() });
        propose(hook.getCurrent(), { values: ['red', 'green'], note: 'original note' });
        propose(hook.getCurrent(), { values: ['green', 'red'], freeText: 'original text' });
        expect([...(hook.getCurrent().state.selections.get(0) ?? [])]).toEqual([1, 0]);
        expect(hook.getCurrent().state.freeformAnswers.get(0)).toBe('original text');
        expect(hook.getCurrent().state.notes.get(0)).toBe('original note');

        const before = hook.getCurrent().state;
        for (const [question, proposal] of [
            [colors, { values: ['another-questions-choice'], note: 'must not be applied' }],
            [colors, { values: ['red', 'red'] }],
            [colors, { values: ['red', 'green', 'blue'] }],
            [colors, { values: [] }],
            [{ ...colors, selection: 'single', multiSelect: false }, { values: ['red', 'green'] }],
            [{ ...colors, freeform: undefined }, { freeText: 'unsupported' }],
            [{ ...colors, allowNote: false }, { note: 'unsupported' }],
        ] satisfies [Question, QuestionPageProposal][]) {
            expect(hook.getCurrent().applyPageProposal(question, 0, proposal)).toBe(false);
        }
        expect(hook.getCurrent().state).toBe(before);
    });

    it('holds only manual fields, keeps the newest proposal through reopening and releases those fields when taken', async () => {
        const initialProps = occurrence();
        const hook = await renderHook(useForm, { initialProps });
        propose(hook.getCurrent(), { values: ['red'], freeText: 'from page', note: 'original' });
        act(() => {
            const form = hook.getCurrent();
            form.markPersonEdit(0, 'values');
            form.markPersonEdit(0, 'freeText');
            form.update(current => ({
                ...current,
                selections: new Map(current.selections).set(0, new Set([1])),
                freeformAnswers: new Map(current.freeformAnswers).set(0, 'from person'),
            }));
        });
        propose(hook.getCurrent(), { values: ['blue'], freeText: 'old proposal', note: 'new note' });
        propose(hook.getCurrent(), { freeText: 'newest proposal' });
        expect(hook.getCurrent().state.selections.get(0)).toEqual(new Set([1]));
        expect(hook.getCurrent().state.freeformAnswers.get(0)).toBe('from person');
        expect(hook.getCurrent().state.notes.get(0)).toBe('new note');
        expect(hook.getCurrent().state.heldProposal?.get(0)).toEqual({ values: ['blue'], freeText: 'newest proposal' });

        const before = hook.getCurrent().state;
        propose(hook.getCurrent(), { values: ['blue'], freeText: 'newest proposal' });
        expect(hook.getCurrent().state).toBe(before);
        const left = hook.getCurrent().applyPageProposal;
        await hook.unmount();
        expect(left(colors, 0, { freeText: 'after leaving' })).toBe(false);

        const reopened = await renderHook(useForm, { initialProps });
        expect(reopened.getCurrent().state.freeformAnswers.get(0)).toBe('from person');
        expect(reopened.getCurrent().state.heldProposal?.get(0)?.freeText).toBe('newest proposal');
        act(() => expect(reopened.getCurrent().takeHeldProposal(colors, 0)).toBe(true));
        expect(reopened.getCurrent().state.selections.get(0)).toEqual(new Set([2]));
        expect(reopened.getCurrent().state.freeformAnswers.get(0)).toBe('newest proposal');
        expect(reopened.getCurrent().state.heldProposal?.get(0)).toBeUndefined();
        propose(reopened.getCurrent(), { freeText: 'after taking it' });
        expect(reopened.getCurrent().state.freeformAnswers.get(0)).toBe('after taking it');

        act(() => {
            const form = reopened.getCurrent();
            form.markPersonEdit(0, 'note');
            form.update(current => ({ ...current, notes: new Map(current.notes).set(0, 'personal note') }));
        });
        propose(reopened.getCurrent(), { values: ['green'], note: 'suggested note' });
        expect(reopened.getCurrent().state.selections.get(0)).toEqual(new Set([1]));
        expect(reopened.getCurrent().state.notes.get(0)).toBe('personal note');
        expect(reopened.getCurrent().state.heldProposal?.get(0)).toEqual({ note: 'suggested note' });
    });

    it('cannot switch a custom single answer from a manual choice to text until the person takes the held text', async () => {
        const hook = await renderHook(useForm, { initialProps: occurrence() });
        const single: Question = { ...colors, selection: 'single', multiSelect: false };
        const form = hook.getCurrent();
        act(() => {
            form.markPersonEdit(0, 'values');
            form.update(current => ({ ...current, selections: new Map(current.selections).set(0, new Set([1])) }));
        });
        propose(hook.getCurrent(), { freeText: 'custom color' }, single);
        expect(hook.getCurrent().state.selections.get(0)).toEqual(new Set([1]));
        expect(hook.getCurrent().state.freeformAnswers.has(0)).toBe(false);
        act(() => expect(hook.getCurrent().takeHeldProposal(single, 0)).toBe(true));
        expect(hook.getCurrent().state.selections.has(0)).toBe(false);
        expect(hook.getCurrent().state.freeformAnswers.get(0)).toBe('custom color');
        propose(hook.getCurrent(), { values: ['blue'] }, single);
        expect(hook.getCurrent().state.freeformAnswers.has(0)).toBe(false);
        expect(hook.getCurrent().state.selections.get(0)).toEqual(new Set([2]));
    });

    it('refuses a still-mounted page after the same request ID is asked in a later occurrence', async () => {
        const initialProps = occurrence();
        const hook = await renderHook(useForm, { initialProps });
        const oldForm = hook.getCurrent();
        const oldPage = createQuestionPageRequestController(proposal => oldForm.applyPageProposal(colors, 0, proposal));
        const message = (requestId: string, freeText: string) => ({
            requestId, method: 'proposeAnswer' as const, payload: { freeText },
        });
        act(() => expect(oldPage.handleRequest(message('before-reask', 'old page draft'))).toBeNull());
        await hook.rerender({ ...initialProps, request: { ...initialProps.request, turnId: 'later-turn', createdAt: 2 } });
        propose(hook.getCurrent(), { freeText: 'new question draft' });
        act(() => expect(oldPage.handleRequest(message('after-reask', 'stale page draft'))).toMatchObject({ code: 'denied' }));
        expect(hook.getCurrent().state.freeformAnswers.get(0)).toBe('new question draft');
    });

    it('refuses late callbacks after the same id is reasked or the scoped Home, Account, or Session changes', async () => {
        const initialProps = occurrence();
        const hook = await renderHook(useForm, { initialProps });
        const { scope, request } = initialProps;
        const changes = [
            { ...initialProps, request: { ...request, turnId: 'second-turn' } },
            { ...initialProps, request: { ...request, turnId: 'second-turn', createdAt: 2 } },
            { ...initialProps, sessionId: 'another-session' },
            { ...initialProps, scope: { ...scope, accountId: 'bob' } },
            { ...initialProps, scope: { ...scope, serverId: 'other-home' } },
        ];
        for (const next of changes) {
            propose(hook.getCurrent(), { freeText: 'proposal for the old occurrence' });
            const old = hook.getCurrent().applyPageProposal;
            await hook.rerender(next);
            expect(old(colors, 0, { freeText: 'late proposal' })).toBe(false);
            expect(hook.getCurrent().state.freeformAnswers.has(0)).toBe(false);
        }
    });

    it('refuses a second copy, an ineligible editor, a send in flight, and a settled answer', async () => {
        const initialProps = occurrence();
        const hook = await renderHook(useForm, { initialProps });
        propose(hook.getCurrent(), { freeText: 'draft' });
        const previousEditor = hook.getCurrent().applyPageProposal;
        const activeEditor = await renderHook(useForm, { initialProps: { ...initialProps, presentation: 'surface' } });
        expect(previousEditor(colors, 0, { freeText: 'old editor' })).toBe(false);
        const editor = activeEditor.getCurrent();

        // The guest may still hold the callback from before submission began.
        act(() => editor.update(current => ({ ...current, busy: true })));
        expect(editor.applyPageProposal(colors, 0, { freeText: 'during send' })).toBe(false);
        act(() => editor.update(current => ({ ...current, busy: false, outcome: 'answered' })));
        expect(editor.applyPageProposal(colors, 0, { freeText: 'after answer' })).toBe(false);
        expect(activeEditor.getCurrent().state.freeformAnswers.get(0)).toBe('draft');

        await activeEditor.rerender({ ...initialProps, request: { ...initialProps.request, createdAt: 2 } });
        const noLongerEligible = activeEditor.getCurrent().applyPageProposal;
        await activeEditor.rerender({ ...initialProps, request: { ...initialProps.request, createdAt: 2 }, eligible: false });
        expect(noLongerEligible(colors, 0, { freeText: 'after eligibility ended' })).toBe(false);
    });
});
