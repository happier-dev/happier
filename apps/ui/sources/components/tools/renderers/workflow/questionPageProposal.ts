import type { PluginUiProposeAnswerRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { isStructuredQuestionSelectionCountValid } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';

import { retainShallow } from '@/sync/domains/state/structuralSharing';

import type { Question } from './askUserQuestionContent';
import type { QuestionFormState } from './useQuestionForm';

export type QuestionPageProposal = PluginUiProposeAnswerRequestV1;
export type QuestionPageProposalField = 'values' | 'freeText' | 'note';

const EMPTY_MAP: ReadonlyMap<number, never> = new Map<number, never>();

type AnswerChanges = {
    values?: readonly number[];
    freeText?: string;
    note?: string;
};

function orderedSelectionsEqual(current: ReadonlySet<number> | undefined, values: readonly number[]): boolean {
    if ((current?.size ?? 0) !== values.length) return false;
    let index = 0;
    for (const value of current ?? []) {
        if (value !== values[index++]) return false;
    }
    return true;
}

/** Resolve choice ids and validate the whole proposal before touching the form. */
function resolveChanges(
    form: QuestionFormState,
    question: Question,
    questionIndex: number,
    proposal: QuestionPageProposal,
): AnswerChanges | null {
    if (proposal.freeText !== undefined && !question.freeform) return null;
    if (proposal.note !== undefined && !question.allowNote) return null;
    let values: number[] | undefined;
    let freeText = proposal.freeText;
    if (proposal.values !== undefined) {
        if (question.selection === 'text'
            || (question.selection === 'single' && proposal.values.length !== 1)
            || !isStructuredQuestionSelectionCountValid(question, proposal.values.length)) return null;
        values = proposal.values.map(id => question.options.findIndex(option => option.answerValue === id));
        if (values.includes(-1) || new Set(values).size !== values.length) return null;
    }
    if (question.selection === 'single') {
        // The form treats a choice and a non-empty custom answer as alternatives.
        const hasFreeText = freeText !== undefined && (question.freeform?.whitespace === 'trim' ? freeText.trim() : freeText).length > 0;
        if (values !== undefined && hasFreeText) return null;
        if (hasFreeText) values = [];
        if (proposal.values !== undefined && question.freeform) freeText = '';
    }
    const currentText = form.freeformAnswers.get(questionIndex) ?? question.freeform?.initialValue ?? '';
    return {
        values: values !== undefined && !orderedSelectionsEqual(form.selections.get(questionIndex), values) ? values : undefined,
        freeText: freeText !== currentText ? freeText : undefined,
        note: proposal.note !== (form.notes.get(questionIndex) ?? '') ? proposal.note : undefined,
    };
}

function updateEntry<T>(
    map: ReadonlyMap<number, T>,
    index: number,
    value: T | undefined,
): ReadonlyMap<number, T> {
    if (map.get(index) === value) return map;
    const updated = new Map(map);
    if (value === undefined) updated.delete(index);
    else updated.set(index, value);
    return updated;
}

function applyChanges(form: QuestionFormState, question: Question, index: number, changes: AnswerChanges): QuestionFormState {
    const selections = changes.values === undefined ? form.selections
        : updateEntry(form.selections, index, changes.values.length > 0 ? new Set(changes.values) : undefined);
    const freeformAnswers = changes.freeText === undefined ? form.freeformAnswers
        : updateEntry(form.freeformAnswers, index, changes.freeText === (question.freeform?.initialValue ?? '') ? undefined : changes.freeText);
    const notes = changes.note === undefined ? form.notes
        : updateEntry(form.notes, index, changes.note === '' ? undefined : changes.note);
    if (selections === form.selections && freeformAnswers === form.freeformAnswers && notes === form.notes) return form;
    return { ...form, selections, freeformAnswers, notes };
}

export function markPersonEdit(form: QuestionFormState, index: number, field: QuestionPageProposalField): QuestionFormState {
    const existing = form.personEdits?.get(index);
    if (existing?.has(field)) return form;
    return { ...form, personEdits: updateEntry(form.personEdits ?? EMPTY_MAP, index, new Set([...(existing ?? []), field])) };
}

function hasFields(proposal: QuestionPageProposal): boolean {
    return proposal.values !== undefined || proposal.freeText !== undefined || proposal.note !== undefined;
}

/** Apply a proposal to the editable fields. Keep differing suggestions for manually edited fields until explicitly taken. */
export function applyPageProposal(
    form: QuestionFormState,
    question: Question,
    index: number,
    proposal: QuestionPageProposal,
): QuestionFormState | null {
    const changes = resolveChanges(form, question, index, proposal);
    if (!changes) return null;
    const edits = form.personEdits?.get(index);
    let holdValues = changes.values !== undefined && edits?.has('values') === true;
    let holdFreeText = changes.freeText !== undefined && edits?.has('freeText') === true;
    const holdNote = changes.note !== undefined && edits?.has('note') === true;
    const singleAnswerProposed = question.selection === 'single' && (proposal.values !== undefined || proposal.freeText !== undefined);
    // Taking either alternative must authorize its implicit clear as well.
    if (singleAnswerProposed && (holdValues || holdFreeText)) holdValues = holdFreeText = true;
    const next = applyChanges(form, question, index, {
        values: holdValues ? undefined : changes.values,
        freeText: holdFreeText ? undefined : changes.freeText,
        note: holdNote ? undefined : changes.note,
    });

    const previous = form.heldProposal?.get(index);
    const heldValues = holdValues ? (proposal.values && retainShallow(previous?.values, proposal.values))
        : singleAnswerProposed || proposal.values !== undefined ? undefined : previous?.values;
    const heldText = holdFreeText ? proposal.freeText
        : singleAnswerProposed || proposal.freeText !== undefined ? undefined : previous?.freeText;
    const heldNote = holdNote ? proposal.note : proposal.note === undefined ? previous?.note : undefined;
    if (heldValues === previous?.values && heldText === previous?.freeText && heldNote === previous?.note) return next;
    const held: QuestionPageProposal = {
        ...(heldValues !== undefined ? { values: heldValues } : {}),
        ...(heldText !== undefined ? { freeText: heldText } : {}),
        ...(heldNote !== undefined ? { note: heldNote } : {}),
    };
    return { ...next, heldProposal: updateEntry(form.heldProposal ?? EMPTY_MAP, index, hasFields(held) ? held : undefined) };
}

export function takeHeldProposal(form: QuestionFormState, question: Question, index: number): QuestionFormState | null {
    const held = form.heldProposal?.get(index);
    if (!held) return null;
    const changes = resolveChanges(form, question, index, held);
    if (!changes) return null;

    const remaining = new Set(form.personEdits?.get(index));
    if (held.values !== undefined || changes.values !== undefined) remaining.delete('values');
    if (held.freeText !== undefined || changes.freeText !== undefined) remaining.delete('freeText');
    if (held.note !== undefined) remaining.delete('note');
    return {
        ...applyChanges(form, question, index, changes),
        heldProposal: updateEntry(form.heldProposal ?? EMPTY_MAP, index, undefined),
        personEdits: updateEntry(form.personEdits ?? EMPTY_MAP, index, remaining.size > 0 ? remaining : undefined),
    };
}
