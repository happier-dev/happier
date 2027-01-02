import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import * as React from 'react';

import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import type { ExperimentVisitorWait } from '@/sync/domains/workflows/experimentVisitorRows';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

import { readHeldRunUpdate, readRefusedRunAnswer, useRunStepsGoAlong } from './experimentHeldChanges';
import type { ExperimentVisitorAnswering } from './ExperimentVisitorQuestion';
import type { ExperimentVisitorAnswer } from './experimentVisitorView';

/** Each question takes its own answers. One that doesn’t fit it is never turned into another. */
function writeAnswer(blockId: ExperimentVisitorWait['blockId'], choice: ExperimentVisitorAnswer, versionId: string | undefined): JsonValue | undefined {
    if (blockId === 'visitor-answer-next') return choice === 'not_now' || choice === 'show' ? choice : undefined;
    if (choice === 'leave_out') return { choice: 'go_back' };
    return (choice === 'keep' || choice === 'keep_and_show') && versionId !== undefined ? { choice, versionId } : undefined;
}

/** Sends the visitor question through the same wait-answer owner as every Workflow review. */
export function useExperimentVisitorAnswer(input: Readonly<{
    experiment: ExperimentRun | null;
    accountLifetime: ServerAccountScopeLifetime;
    canAnswer: boolean;
}>): ExperimentVisitorAnswering {
    const { experiment, accountLifetime, canAnswer } = input;
    const question = experiment?.visitorAnswer;
    const held = question ? `${question.address.runId}:${question.address.invocationRecordId}` : null;
    const withSteps = useRunStepsGoAlong(question?.address.runId ?? '', accountLifetime.scope, held);
    const mounted = useMountedRef();
    const key = question && `${question.address.invocationRecordId}:${question.contentRevision}`;
    const [given, setGiven] = React.useState<Readonly<{ key: string; answer: ExperimentVisitorAnswer; problem?: string }> | null>(null);
    const recordId = question?.address.invocationRecordId;
    const [chosen, setChosen] = React.useState<Readonly<{ recordId: string; versionId: string }> | null>(null);
    const current = given !== null && given.key === key ? given : null;
    const answering = current && current.problem === undefined ? current.answer : null;
    const answer = async (choice: ExperimentVisitorAnswer, versionId?: string) => {
        if (!question || !key || !held || answering !== null || !accountLifetime.isCurrent()) return;
        const value = writeAnswer(question.blockId, choice, versionId);
        if (value === undefined) return;
        setGiven({ key, answer: choice });
        try {
            const { runId, invocationRecordId: recordId } = question.address;
            const update = await readHeldRunUpdate({ runId, key: held, scope: accountLifetime.scope });
            const { run } = await workflowRunDetailActions.completeReview({ runId, invocation: { recordId }, mode: 'use_result', expectedContentRevision: question.contentRevision, value, ...(update ? { update } : {}) });
            if (accountLifetime.isCurrent()) getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], accountLifetime.scope);
        } catch (error) {
            if (mounted.current && accountLifetime.isCurrent()) setGiven({ key, answer: choice, problem: readRefusedRunAnswer(question.address.runId, accountLifetime.scope, error).message });
        }
    };
    return {
        onAnswer: canAnswer && question ? (choice, versionId) => { void answer(choice, versionId); } : null,
        answering,
        problem: current?.problem ?? null,
        withSteps,
        chosenId: chosen !== null && chosen.recordId === recordId ? chosen.versionId : null,
        onChoose: (versionId) => { if (recordId !== undefined) setChosen({ recordId, versionId }); },
    };
}
