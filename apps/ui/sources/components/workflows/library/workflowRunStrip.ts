import type { WorkflowRunSourceSummariesResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { inboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { isWorkflowRunReviewWait, readWorkflowRunWorkStatusFacts, type WorkflowRunWorkStatusSummary } from '@/components/work/status/workflowWorkStatusFacts';
import { describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeWorkflowTestOutcome } from '@/components/workflows/run/workflowSuiteResult';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';

import type { RepositoryWorkflowTestSummary, WorkflowTestRunStop } from './useWorkflowLibrarySummaries';

/**
 * How many recent runs a library row's strip shows: the lab `nav-N1` reference's strip, passed to
 * `workflow.run.summaries` as `recent`. A presentation value (07 S2), not a server bound.
 */
export const WORKFLOW_RUN_STRIP_LENGTH = 8;

export type WorkflowRunStripCellKind = 'none' | 'ok' | 'failed' | 'needsYou';

export type WorkflowRunStrip = Readonly<{
    /** Oldest to newest, always {@link WORKFLOW_RUN_STRIP_LENGTH} cells so the row never reflows. */
    cells: readonly Readonly<{ kind: WorkflowRunStripCellKind; runId: string | null }>[];
    accessibilityLabel: string;
}>;

type SummaryInput = Pick<WorkflowRunSourceSummariesResultV1['summaries'][number], 'needsYouCount' | 'needsYouRunId'>
    & Readonly<{ recent: readonly (WorkflowRunWorkStatusSummary & Readonly<{ runId: string }>)[] }>;

/** Running membership reads lifecycle; a concurrent actionable hold retains its separate Needs-you view. */
export function hasWorkingWorkflowLibraryRun(summary: Pick<SummaryInput, 'recent'> | undefined): boolean {
    return readWorkflowLibraryActiveRunState(summary) !== null;
}

/** A Run doing work takes priority over one that waits for a start or review. */
export function readWorkflowLibraryActiveRunState(summary: Pick<SummaryInput, 'recent'> | undefined): 'queued' | 'running' | 'waiting' | null {
    let queued = false;
    let waiting = false;
    for (const run of summary?.recent ?? []) {
        if (run.state === 'queued') queued = true;
        else if (isWorkflowRunReviewWait(run)) waiting = true;
        else if (resolveWorkStatusTone({
            kind: 'workflow_run', facts: { state: run.state, workflowCustodyState: run.workflowCustodyState, word: '' },
        }).bucket === 'working') return 'running';
    }
    return queued ? 'queued' : waiting ? 'waiting' : null;
}

/** A repository Workflow keeps only its newest settled Run, so its strip has that one bar (or none yet). */
export function projectRepositoryWorkflowRunStrip({ lastRun }: Pick<RepositoryWorkflowTestSummary, 'lastRun'>): WorkflowRunStrip {
    return projectWorkflowRunStrip({ recent: lastRun ? [{ runId: lastRun.runId, state: lastRun.state, errorCode: lastRun.errorCode }] : [], needsYouCount: 0, needsYouRunId: null });
}

/**
 * What the newest settled Run of a test or a suite says when it did not pass, in the Run view's own words:
 * the step it stopped at ("It stopped at Pay the order."), or "Failed" and "Not set up" without a named step. Null while it passed, still runs, or its reason is not known.
 */
export function describeWorkflowLastTestStop(recent: readonly (Pick<WorkflowRunWorkStatusSummary, 'state'> & Pick<WorkflowTestRunStop, 'failedStepTitle'> & Readonly<{ errorCode?: string | null }>)[]): string | null {
    const run = recent.find(({ state }) => isTerminalWorkflowRunState(state));
    const stoppedStep = run?.failedStepTitle ?? null;
    const outcome = run?.state === 'failed' ? describeWorkflowTestOutcome({ run, stoppedStep }) : null;
    // The step says more than the word, and a row has room for one of them.
    return outcome && (stoppedStep !== null && outcome.sentence || outcome.word);
}

/**
 * One saved workflow's run strip from its summary. Healthy runs, and a stop you chose, stay neutral;
 * only a failed run and the run that needs you take tone (07 §2.3 item 27), each from the shared
 * status owner, never from a local reading of the state.
 */
export function projectWorkflowRunStrip(summary: SummaryInput): WorkflowRunStrip {
    const recent = summary.recent.slice(0, WORKFLOW_RUN_STRIP_LENGTH);
    let completed = 0;
    let failed = 0;
    let notSetUp = 0;
    const mixedCompletionWords: string[] = [];
    const runCells = recent.map((run) => {
        const facts = readWorkflowRunWorkStatusFacts(run);
        if (facts.outcome === 'completed_with_failures') mixedCompletionWords.push(facts.word);
        else if (run.state === 'succeeded') completed += 1;
        // Acknowledgement clears emphasis; the accessible history still names the failed outcome.
        if (describeWorkflowRunState({ state: run.state, errorCode: run.errorCode }).variant === 'danger') failed += 1;
        if (facts.outcome === 'not_set_up') notSetUp += 1;
        const status = resolveWorkStatusTone({ kind: 'workflow_run', facts });
        if (status.tone === 'danger') {
            return { kind: 'failed' as const, runId: run.runId };
        }
        if (status.bucket === 'needs_you' && status.attentionType !== null && inboxItemViewV1(status.attentionType) === 'needs_you') {
            return { kind: 'needsYou' as const, runId: run.runId };
        }
        return { kind: 'ok' as const, runId: run.runId };
    }).reverse();
    const padding = Array.from({ length: WORKFLOW_RUN_STRIP_LENGTH - runCells.length }, () => ({ kind: 'none' as const, runId: null }));
    const parts = [
        completed > 0 ? t('workflows.destination.strip.completed', { count: completed }) : null,
        failed > 0 ? t('workflows.destination.strip.failed', { count: failed }) : null,
        ...mixedCompletionWords,
        notSetUp > 0 ? t('workflowSuites.counts.countNotSetUp', { count: notSetUp }) : null,
        summary.needsYouCount > 0 ? t('workflows.destination.strip.needsYou', { count: summary.needsYouCount }) : null,
    ].filter((part): part is string => part !== null);
    return {
        cells: [...padding, ...runCells],
        accessibilityLabel: parts.length === 0
            ? t('workflows.destination.strip.labelPlain', { count: recent.length })
            : t('workflows.destination.strip.label', { count: recent.length, parts: parts.join(t('workflows.destination.strip.separator')) }),
    };
}
