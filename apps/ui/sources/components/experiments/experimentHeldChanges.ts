import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

import { randomUUID } from '@/platform/randomUUID';
import { readExperimentEditor, writeExperimentAgreement, type ExperimentAgreement } from '@/sync/domains/workflows/experimentUpdates';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';

/** What a person asks of a running experiment, over what stands by then. Null where it already stands. */
export type ExperimentEdit = (now: ExperimentAgreement) => ExperimentAgreement | null;

type Held = Readonly<{
    edits: readonly ExperimentEdit[];
    /** The same change answered again is the same request, so a lost answer never counts it twice. */
    request?: Readonly<{ content: string; requestId: string }>;
}>;

/**
 * While the experiment asks, its Run takes a change only together with the answer. Until then it is kept here by its
 * question, so that it goes along wherever the question is answered, and is still there when the Run refuses it.
 */
const heldChanges = createStore<Readonly<Record<string, Held>>>(() => ({}));

/** The latest question after a try: whether it still waits, and why the change that came with its answer wasn't taken. */
export function readExperimentAsked(experiment: ExperimentRun | null) {
    const attempts = experiment?.attempts ?? [];
    const at = attempts.map((attempt) => attempt.question !== undefined).lastIndexOf(true);
    const question = attempts[at]?.question;
    if (question === undefined) return null;
    return {
        question, key: `${question.address.runId}:${question.address.invocationRecordId}:${question.address.invocationAttempt}`, waiting: question.lifecycle === 'waiting_for_review',
        /** Nothing began since. */
        latest: at === attempts.length - 1, next: at >= attempts.length - 2,
        refused: question.reason?.reviewUpdateRefused === true ? question.reason : null,
    };
}

export function useHeldExperimentEdits(key: string | null): readonly ExperimentEdit[] {
    return useStore(heldChanges, (state) => key === null ? undefined : state[key]?.edits) ?? NONE;
}
const NONE: readonly ExperimentEdit[] = [];

export function holdExperimentEdit(key: string, edit: ExperimentEdit): void {
    heldChanges.setState((state) => ({ [key]: { edits: [...state[key]?.edits ?? [], edit] } }));
}

export function dropHeldExperimentEdits(key: string): void {
    heldChanges.setState(({ [key]: _, ...rest }) => rest, true);
}

export function applyExperimentEdits(now: ExperimentAgreement, edits: readonly ExperimentEdit[]): ExperimentAgreement {
    return edits.reduce((agreement, edit) => edit(agreement) ?? agreement, now);
}

/** What goes along with the answer, over what the Run has now; undefined where nothing was changed. Null where the Run takes no change of this person. */
export async function readHeldExperimentUpdate(runId: string, key: string) {
    const edits = heldChanges.getState()[key]?.edits ?? NONE;
    if (edits.length === 0) return undefined;
    const now = readExperimentEditor((await workflowRunDetailActions.getRun(runId, undefined, { includeEditableSteps: true }, { workflowRunUsageMode: 'summary_only' })).editor);
    if (now.kind !== 'open') return null;
    const definition = writeExperimentAgreement(now, applyExperimentEdits(now, edits));
    if (definition === now.definition) return undefined;
    const content = JSON.stringify([now.revision, definition]);
    const before = heldChanges.getState()[key]?.request;
    const request = before?.content === content ? before : { content, requestId: randomUUID() };
    heldChanges.setState((state) => ({ [key]: { edits: state[key]?.edits ?? edits, request } }));
    return { requestId: request.requestId, expectedRevision: now.revision, definition };
}
