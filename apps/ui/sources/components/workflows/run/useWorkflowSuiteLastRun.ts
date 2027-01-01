import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowSuiteMemberResults, summarizeWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';

import { readRunWindowPage } from '../library/workflowLibraryReads';
import { isRepositoryWorkflowRun, repositoryWorkflowRunWindowId, type RepositoryWorkflowCheckout } from './repositoryWorkflowRuns';
import type { WorkflowSuiteLastRun } from './workflowTestChoice';

/** Enough to look past the Runs that still go on or had nothing to test. */
const RECENT_RUNS = 5;

/**
 * How a suite's tests ended last time, read once while its start is being chosen. A saved suite names its own Runs; one
 * that is a file is looked up in the newest Runs of its computer. `null` until it is known, and for a suite that has not run: "only what failed" is then simply not there.
 */
export function useWorkflowSuiteLastRun(params: Readonly<{
    definition: WorkflowDefinitionV1 | undefined;
    sourceArtifactId: string | null;
    /** The suite's file, for one that isn't saved in the library; the same object for as long as it is the same file. */
    repositoryCheckout: RepositoryWorkflowCheckout | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    enabled: boolean;
}>): WorkflowSuiteLastRun | null {
    const { accountLifetime } = params;
    const source = params.enabled && params.definition?.purpose === 'suite' ? params.sourceArtifactId ?? params.repositoryCheckout : null;
    const [held, setHeld] = React.useState<Readonly<{ source: string | RepositoryWorkflowCheckout; lastRun: WorkflowSuiteLastRun }> | null>(null);
    React.useEffect(() => {
        if (source === null || accountLifetime === null) return;
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            const recent = typeof source === 'string'
                ? (await summarizeWorkflowRuns({ sourceArtifactIds: [source], recent: RECENT_RUNS, signal, accountLifetime }))
                    .summaries.find(summary => summary.sourceArtifactId === source)?.recent ?? []
                : (await readRunWindowPage(repositoryWorkflowRunWindowId(source), undefined, undefined, undefined, signal, accountLifetime))
                    .runs.flatMap(run => isRepositoryWorkflowRun(source, run) ? [{ runId: run.id, state: run.state }] : []);
            const last = recent.find(run => run.state === 'failed' || run.state === 'succeeded' || run.state === 'cancelled');
            if (last === undefined || signal.aborted) return;
            const results = await readWorkflowSuiteMemberResults({ runId: last.runId, signal, accountLifetime });
            if (!signal.aborted) setHeld({ source, lastRun: { runId: last.runId, results } });
        })().catch(() => {
            // The other choices don't need the last Run; opening the start again reads it again.
        });
        return () => controller.abort();
    }, [accountLifetime, source]);
    return held !== null && held.source === source ? held.lastRun : null;
}
