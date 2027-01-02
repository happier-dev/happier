import * as React from 'react';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { isWorkflowInvocationInAttentionV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { formatWorkflowUsageLabel } from '@/components/workflows/presentation/workflowUsagePresentation';
import { classifyWorkflowInvocationCoverage } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeWorkflowStepStop } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { useWorkflowRunInvocationHistory } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { readWorkflowRunResumption } from '@/components/workflows/run/workflowRunResumption';
import { projectWorkflowInvocationRecovery } from '@/components/workflows/run/workflowRunDetailPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { projectExperimentRun, type ExperimentAttempt, type ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import type { ExperimentVisitorStop } from '@/sync/domains/workflows/experimentVisitorRows';
import { workflowProducerReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { resolveVisibleWorkflowInvocations, selectWorkflowInvocationCurrentOpened, selectWorkflowInvocationRecoveryAvailability, selectWorkflowRunWindowInvocations, workflowRunStoreKey, type WorkflowRunInvocations } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';

import { EXPERIMENT_VISITOR_WORDS, describeExperimentMeasurementChanged, describeExperimentMeasurementUnverified } from './experimentCopy';
import { describeExperimentReadingProblem } from './experimentReadingProblem';
import type { ExperimentView } from './experimentView';
import { readExperimentView } from './experimentViewFromRun';
import { readExperimentVisitorView } from './experimentVisitorRun';

const describeUsage = (attempt: ExperimentAttempt): string | null => attempt.usage === undefined ? null
    : formatWorkflowUsageLabel(attempt.usage, { tokens: t('usage.tokens'), input: t('usage.tokenMix.input'), output: t('usage.tokenMix.output') });

export function projectOpenedExperimentRun(run: WorkflowRunSummaryV1, known: WorkflowRunInvocations | undefined, stop?: ExperimentVisitorStop): ExperimentRun | null {
    if (known?.history.loaded !== true) return null;
    return projectExperimentRun(run, selectWorkflowRunWindowInvocations(known, 'history').map((index) => {
        const progress = selectWorkflowInvocationCurrentOpened(known, index.id)?.progress;
        return { index, ...(progress ? { progress } : {}) };
    }), stop);
}

function goesOnFromStep(run: WorkflowRunSummaryV1, known: WorkflowRunInvocations | undefined): boolean {
    const invocations = new Set([
        ...selectWorkflowRunWindowInvocations(known, 'attention'),
        ...selectWorkflowRunWindowInvocations(known, 'history'),
    ]);
    for (const invocation of invocations) {
        if (!isWorkflowInvocationInAttentionV1(invocation)) continue;
        const opened = selectWorkflowInvocationCurrentOpened(known, invocation.id);
        const recoveryAvailability = selectWorkflowInvocationRecoveryAvailability(known, invocation.id, run);
        if (opened === undefined || recoveryAvailability === undefined
            || classifyWorkflowInvocationCoverage(opened.progress.blockKind) !== 'executable') continue;
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress: opened.progress, recoveryAvailability, machineHomeDirectory: null });
        if (recovery.canRetrySameConversation || recovery.canRetryFreshAgent || recovery.canRetry) return true;
    }
    return false;
}

/** An experiment as its page and the list draw it, over the Run's retained rows; every row's result comes with the index, in one request. */
export function useExperimentRunView(input: Readonly<{
    run: WorkflowRunSummaryV1;
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    maxTries: number | null;
    spending?: string;
    originalCommittedRevision?: string | undefined;
    /** What Stop was told about the visitors. */
    stop?: ExperimentVisitorStop;
    /** The Run's Workflow, whose steps carry the names a stopped one is told by. */
    definition?: WorkflowDefinitionV1 | null;
    canResumeSteps?: boolean;
    checkingStepRecovery?: boolean;
    /** The step whose Resume was pressed and isn't answered yet. */
    pendingRetryInvocationId?: string | null;
}>): Readonly<{ view: ExperimentView | null; experiment: ExperimentRun | null; withVisitors: boolean | undefined; failure: unknown;
    /** It waits in its steps for the person, who goes on with each of them there. */
    resumesInSteps: boolean }> {
    const { run, accountLifetime, title, maxTries, spending, originalCommittedRevision, stop, definition } = input;
    const { failure, pending: readingHistory } = useWorkflowRunInvocationHistory(run.id, accountLifetime, { includeContent: true });
    const storeKey = workflowRunStoreKey(run.id, accountLifetime.scope);
    const known = useStorage((state) => state.workflowRunInvocationsByRunId[storeKey], { workflowRunInvocationsByRunId: [storeKey] });
    const experiment = React.useMemo(() => projectOpenedExperimentRun(run, known, stop), [known, run, stop]);
    const resumesInSteps = React.useMemo(() => input.canResumeSteps !== false && run.state === 'interrupted' && !run.availability.resumeBoundary
        ? goesOnFromStep(run, known) : false, [input.canResumeSteps, known, run]);
    const pendingRetryInvocationId = input.pendingRetryInvocationId;
    // The same decision as the head of the Run's own page, which stands over its steps.
    const { resuming, parked, resumedInvocationIds } = React.useMemo(() => readWorkflowRunResumption({ run, invocations: resolveVisibleWorkflowInvocations(known), pendingRetryInvocationId,
        coverageOf: (id) => {
            const progress = selectWorkflowInvocationCurrentOpened(known, id)?.progress;
            return classifyWorkflowInvocationCoverage(progress?.blockKind, progress?.frame !== undefined);
        } }), [known, pendingRetryInvocationId, run]);
    const paused = resuming || parked || run.state === 'paused' || run.state === 'pause_requested'
        || (run.state === 'interrupted' && (run.availability.resumeBoundary || resumesInSteps || input.checkingStepRecovery === true
            || (input.canResumeSteps === true && readingHistory && (known === undefined || !known.history.loaded || known.history.nextCursor !== null))));
    const tried = React.useMemo(() => experiment === null ? null : readExperimentView(experiment, {
        title, maxTries, paused, resuming, resumedInvocationIds, ...(spending ? { spending } : {}),
        tryName: (count) => t('experiments.tryNumber', { count }), versionName: (count, revision) => [t('experiments.versionNumber', { count }), revision?.slice(0, 7)].filter(Boolean).join(' · '),
        unanswered: t('experiments.endNotKnown'), endedUnmeasured: t('experiments.endedUnmeasured'), endedUnjudged: t('experiments.endedUnjudged'), brokeName: (name) => t('experiments.brokeName', { name }), notGoodEnough: (target) => t('experiments.notGoodEnough', { target }), unresolvedName: (name) => t('experiments.rounds.unresolvedName', { name }), target: (comparator, value) => `${t(`experiments.comparators.${comparator}`)} ${value}`,
        measurementChanged: describeExperimentMeasurementChanged(),
        measurementUnverified: describeExperimentMeasurementUnverified(),
        describeUsage, describeUnmeasured: ({ reason }, blockId) => {
            if (reason === undefined) return undefined;
            if (!definition || blockId === undefined) return describeWorkflowStepStop(reason, null);
            const block = findWorkflowBlock(definition, blockId);
            return describeWorkflowStepStop(reason, workflowProducerReferenceLabel(definition, blockId), block?.kind === 'action' ? block.actionId : undefined);
        },
        describeReadingProblem: describeExperimentReadingProblem, nothingToCompare: t('experiments.nothingToCompare'),
    }, originalCommittedRevision), [definition, experiment, maxTries, originalCommittedRevision, paused, resumedInvocationIds, resuming, spending, title]);
    const recorded = experiment?.visitors;
    const { name: place } = useEnvironmentName(accountLifetime.scope.serverId, recorded?.unnamedPlaceId ?? null);
    const visitors = React.useMemo(() => recorded === undefined || place === null ? recorded : { ...recorded, place }, [place, recorded]);
    const view = React.useMemo(() => tried === null || visitors === undefined ? tried : readExperimentVisitorView(tried, visitors, EXPERIMENT_VISITOR_WORDS), [tried, visitors]);
    // A cached history index can exist before any opened steps establish how the Run decides.
    const hasMeasurementSteps = experiment !== null && (experiment.rule !== undefined || experiment.baseline !== undefined || experiment.attempts.length > 0);
    const withVisitors = visitors !== undefined ? true : hasMeasurementSteps ? false : undefined;
    return { view, experiment, withVisitors, failure, resumesInSteps };
}
