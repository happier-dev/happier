import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunStepsDeviceDraft, writeWorkflowRunStepsDeviceDraft, type WorkflowRunStepsDeviceDraft } from '@/components/workflows/screens/useWorkflowDeviceDraft';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

import { randomUUID } from '@/platform/randomUUID';
import { readExperimentEditor, writeExperimentAgreement, type ExperimentAgreement } from '@/sync/domains/workflows/experimentUpdates';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { workflowRunDetailActions, type WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { putWorkflowRunStepChangeOn, readWorkflowRunStepsBase, type WorkflowRunStepChange } from '@/sync/domains/workflows/workflowRunStepEdits';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';

/** What a person asks of a running experiment, over what stands by then. Null where it already stands. */
export type ExperimentEdit = (now: ExperimentAgreement) => ExperimentAgreement | null;

/** Changed steps of a Run. They go with whichever answer comes first, and only with that one. */
type HeldSteps = WorkflowRunStepsDeviceDraft;

type Held = Readonly<{
    edits?: readonly ExperimentEdit[];
    /** Also on this device, as every Workflow draft. Absent until this window held or dropped some; null once dropped. */
    steps?: HeldSteps | null;
    /** The same change answered again is the same request, so a lost answer never counts it twice. */
    request?: Readonly<{ content: string; requestId: string }>;
}>;

/**
 * While a Run asks, it takes a change only together with the answer. Until then the change is kept here, so that it goes
 * along wherever this App answers, and is still there when the Run refuses it: an experiment's by its question, the
 * changed steps of any Run by the Run.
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

export function holdRunSteps(runId: string, scope: ServerAccountScope, change: WorkflowRunStepChange): void {
    const steps = { change };
    heldChanges.setState({ [workflowRunStoreKey(runId, scope)]: { steps } });
    writeWorkflowRunStepsDeviceDraft(scope, runId, steps);
}

/** What became of held steps at an answer. Somebody who took them back or signed out meanwhile has nothing left on this device. */
function settleQuestion(runId: string, scope: ServerAccountScope, steps: HeldSteps): void {
    heldChanges.setState({ [workflowRunStoreKey(runId, scope)]: { steps } });
    if (readWorkflowRunStepsDeviceDraft(scope, runId) !== null) writeWorkflowRunStepsDeviceDraft(scope, runId, steps);
}

export function readHeldRunSteps(runId: string, scope: ServerAccountScope): HeldSteps | undefined {
    const steps = heldChanges.getState()[workflowRunStoreKey(runId, scope)]?.steps;
    return (steps === undefined ? readWorkflowRunStepsDeviceDraft(scope, runId) : steps) ?? undefined;
}

export function dropHeldRunSteps(runId: string, scope: ServerAccountScope): void {
    heldChanges.setState({ [workflowRunStoreKey(runId, scope)]: { steps: null } });
    writeWorkflowRunStepsDeviceDraft(scope, runId, null);
}

/** Held steps are done with once the Run has all of them, or has ended. */
export function dropSettledRunSteps(detail: WorkflowRunGetResultV1, scope: ServerAccountScope): void {
    const held = readHeldRunSteps(detail.run.id, scope);
    if (held === undefined) return;
    if (isTerminalWorkflowRunState(detail.run.state) || (detail.editor?.kind === 'available'
        && putWorkflowRunStepChangeOn(held.change, readWorkflowRunStepsBase(detail, detail.editor)) === null)) dropHeldRunSteps(detail.run.id, scope);
}

const goesWith = (steps: HeldSteps | null | undefined, key: string) => !!steps && steps.omittedPrivateValues !== true && (steps.question === undefined || steps.question === key);

/** Whether changed steps go along with the answer to this question. */
export function useRunStepsGoAlong(runId: string, scope: ServerAccountScope | null, key: string | null): boolean {
    const { serverId, accountId } = scope ?? {};
    // A reload leaves only what this device kept.
    const recovered = React.useMemo(() => serverId === undefined || accountId === undefined ? null
        : readWorkflowRunStepsDeviceDraft({ serverId, accountId }, runId), [accountId, runId, serverId]);
    return useStore(heldChanges, (state) => {
        if (scope === null || key === null) return false;
        const steps = state[workflowRunStoreKey(runId, scope)]?.steps;
        return goesWith(steps === undefined ? recovered : steps, key);
    });
}

/** What goes along with the answer, over what the Run has now; undefined where nothing was changed. Null where the Run takes no change of this person. */
export async function readHeldRunUpdate(input: Readonly<{
    runId: string;
    /** The question: its Run and invocation, and the attempt where it has more than one. */
    key: string;
    scope: ServerAccountScope;
    /** An experiment that ends here has no next try to change. */
    noNextTry?: boolean;
    actions?: Pick<WorkflowRunDetailActions, 'getRun'>;
}>): Promise<Readonly<{ requestId: string; expectedRevision: number; definition: WorkflowDefinitionV1 }> | null | undefined> {
    const { runId, key, scope, actions = workflowRunDetailActions } = input;
    const edits = input.noNextTry ? NONE : heldChanges.getState()[key]?.edits ?? NONE;
    const held = readHeldRunSteps(runId, scope);
    const steps = goesWith(held, key) ? held : undefined;
    if (edits.length === 0 && steps === undefined) return undefined;
    const detail = await actions.getRun(runId, undefined, { includeEditableSteps: true }, { workflowRunUsageMode: 'summary_only' });
    const { editor } = detail;
    if (editor?.kind !== 'available') return null;
    let { definition } = editor;
    if (edits.length > 0) {
        const now = readExperimentEditor(editor);
        if (now.kind !== 'open') return null;
        definition = writeExperimentAgreement(now, applyExperimentEdits(now, edits));
    }
    if (steps) definition = putWorkflowRunStepChangeOn(steps.change, readWorkflowRunStepsBase(detail, { ...editor, definition }))?.definition ?? definition;
    if (definition === editor.definition) return undefined;
    const content = JSON.stringify([editor.revision, definition]);
    const before = heldChanges.getState()[key]?.request;
    const request = before?.content === content ? before : { content, requestId: randomUUID() };
    heldChanges.setState((state) => ({ [key]: { ...state[key], request } }));
    if (steps) settleQuestion(runId, scope, { ...steps, question: key });
    return { requestId: request.requestId, expectedRevision: editor.revision, definition };
}

/** Why the answer was refused. Steps that the Run can't take stay behind with the person who changed them, so the answer goes without them next time. */
export function readRefusedRunAnswer(runId: string, scope: ServerAccountScope, error: unknown): WorkflowProblemPresentation {
    const code = error instanceof WorkflowActionError ? error.code : null;
    // The steps were changed somewhere else in the same moment. They stay held, and the next answer puts them over what the Run has then.
    const problem = resolveWorkflowProblemPresentation(code === 'stale_revision' ? new WorkflowActionError({ message: code, rawCode: 'currentness_conflict' }) : error);
    const held = readHeldRunSteps(runId, scope);
    if (!held?.question || (code !== 'needs_new_start' && code !== 'unsupported_change' && code !== 'invalid_input')) return problem;
    settleQuestion(runId, scope, { ...held, question: null });
    return code === 'invalid_input' ? problem : { ...problem, message: t('workflows.run.stepsEdit.needsNewStartBody') };
}
