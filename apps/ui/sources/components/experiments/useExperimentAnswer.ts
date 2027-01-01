import * as React from 'react';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';

import { readExperimentAsked, readHeldExperimentUpdate } from './experimentHeldChanges';

/** The choices of the starter's own question after a try. */
export type ExperimentAnswer = 'continue' | 'leave_out' | 'finish';

export type ExperimentAnswering = Readonly<{
    /** Missing for somebody who may only read. */
    onAnswer?: (answer: ExperimentAnswer) => void;
    /** On its way, or accepted while the Run goes on. */
    answering: ExperimentAnswer | null;
    problem: string | null;
}>;

/** Answers the question between two tries: the same review of the same step that the Run's Steps offer. What was changed meanwhile goes along. */
export function useExperimentAnswer(input: Readonly<{
    experiment: ExperimentRun | null;
    accountLifetime: ServerAccountScopeLifetime;
    canAnswer: boolean;
}>): ExperimentAnswering {
    const { experiment, accountLifetime, canAnswer } = input;
    const asked = React.useMemo(() => readExperimentAsked(experiment), [experiment]);
    const question = asked?.waiting ? asked.question : undefined;
    const mounted = useMountedRef();
    const key = question && `${question.address.invocationRecordId}:${question.contentRevision}`;
    const [given, setGiven] = React.useState<Readonly<{ key: string; answer: ExperimentAnswer; problem?: string }> | null>(null);
    const current = given !== null && given.key === key ? given : null;
    const answering = current && current.problem === undefined ? current.answer : null;
    const answer = async (choice: ExperimentAnswer) => {
        if (!asked || !question || !key || answering !== null || !accountLifetime.isCurrent()) return;
        setGiven({ key, answer: choice });
        try {
            const { runId, invocationRecordId: recordId } = question.address;
            // An experiment that ends here has no next try to change.
            const update = choice === 'finish' ? undefined : await readHeldExperimentUpdate(runId, asked.key);
            if (update === null) {
                if (mounted.current) setGiven({ key, answer: choice, problem: t('experiments.changes.waiting') });
                return;
            }
            const { run } = await workflowRunDetailActions.completeReview({ runId, invocation: { recordId }, mode: 'use_result', expectedContentRevision: question.contentRevision, value: choice, ...(update ? { update } : {}) });
            if (accountLifetime.isCurrent()) getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], accountLifetime.scope);
        } catch (error) {
            if (mounted.current && accountLifetime.isCurrent()) setGiven({ key, answer: choice, problem: resolveWorkflowProblemPresentation(error).message });
        }
    };
    return { ...(canAnswer && question ? { onAnswer: (choice) => { void answer(choice); } } : {}), answering, problem: current?.problem ?? null };
}
