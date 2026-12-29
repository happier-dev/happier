import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowSuiteMemberResults, summarizeWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';

import type { WorkflowSuiteLastRun } from './workflowTestChoice';

/** Enough to look past the Runs that still go on or had nothing to test. */
const RECENT_RUNS = 5;

/**
 * How a saved suite's tests ended last time, read once while its start is being chosen. `null` until it is known, and
 * for a suite that has not run: "only what failed" is then simply not there.
 */
export function useWorkflowSuiteLastRun(params: Readonly<{
    definition: WorkflowDefinitionV1 | undefined;
    sourceArtifactId: string | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    enabled: boolean;
}>): WorkflowSuiteLastRun | null {
    const { accountLifetime } = params;
    const sourceArtifactId = params.enabled && params.definition?.purpose === 'suite' ? params.sourceArtifactId : null;
    const [held, setHeld] = React.useState<Readonly<{ sourceArtifactId: string; lastRun: WorkflowSuiteLastRun }> | null>(null);
    React.useEffect(() => {
        if (sourceArtifactId === null || accountLifetime === null) return;
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            const { summaries } = await summarizeWorkflowRuns({ sourceArtifactIds: [sourceArtifactId], recent: RECENT_RUNS, signal, accountLifetime });
            const last = summaries.find(summary => summary.sourceArtifactId === sourceArtifactId)?.recent
                .find(run => run.state === 'failed' || run.state === 'succeeded' || run.state === 'cancelled');
            if (last === undefined || signal.aborted) return;
            const results = await readWorkflowSuiteMemberResults({ runId: last.runId, signal, accountLifetime });
            if (!signal.aborted) setHeld({ sourceArtifactId, lastRun: { runId: last.runId, results } });
        })().catch(() => {
            // The other choices don't need the last Run; opening the start again reads it again.
        });
        return () => controller.abort();
    }, [accountLifetime, sourceArtifactId]);
    return held !== null && held.sourceArtifactId === sourceArtifactId ? held.lastRun : null;
}
