import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { describeExperimentHeadline, describeExperimentStage } from '@/components/experiments/experimentCopy';
import { ExperimentsPage, type ExperimentsEntry } from '@/components/experiments/ExperimentsPage';
import { useExperimentRunView } from '@/components/experiments/useExperimentRunView';
import { WorkflowRunsReadFailure } from '@/components/workflows/library/WorkflowRunsReadFailure';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { formatWorkflowRunRowTitle } from '@/components/workflows/presentation/workflowRunDisplayName';
import { ExperimentStart, findExperimentStarter } from '@/components/workflows/run/ExperimentStart';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkspaceRefs } from '@/sync/domains/state/storage';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveWorkspaceRefById, resolveWorkspaceRefByScope, sameWorkspaceProject } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

/** Project › Experiments: the Project's own share of the Home's experiment Runs, newest first. */
export const ProjectExperimentsBody = React.memo(function ProjectExperimentsBody(props: Readonly<{ workspaceRef: WorkspaceRefV1 }>) {
    const { workspaceRef } = props;
    const router = useRouter();
    const workspaceRefs = useWorkspaceRefs();
    const runs = useWorkflowRunWindow('experiments');
    const { accountLifetime } = runs;
    const serverId = accountLifetime?.scope.serverId;
    const experiments = React.useMemo(() => runs.rows.flatMap((row) => {
        const where = row.summary?.where;
        if (!row.summary || !where || serverId === undefined) return [];
        const found = where.workspaceRefId ? resolveWorkspaceRefById(workspaceRefs, where.workspaceRefId, serverId)
            : resolveWorkspaceRefByScope(workspaceRefs, { serverId, machineId: where.machineId, rootPath: where.directory });
        return found.kind === 'resolved' && sameWorkspaceProject(found.ref, workspaceRef) ? [{ row, run: row.summary }] : [];
    }), [runs.rows, serverId, workspaceRef, workspaceRefs]);
    const byId = React.useMemo(() => new Map(experiments.map(({ run }) => [run.id as string, run])), [experiments]);
    const entries = React.useMemo(() => experiments.map(({ row, run }): ExperimentsEntry => ({
        id: run.id, title: formatWorkflowRunRowTitle(row), withVisitors: false,
        state: isTerminalWorkflowRunState(run.state) ? 'ended' : run.attentionRequired ? 'waiting' : 'running',
        ...(isTerminalWorkflowRunState(run.state) ? { when: formatCalendarDate(Date.parse(run.updatedAt)) } : {}),
    })), [experiments]);
    const open = (id: string, tryId?: string) => {
        const route = createWorkflowRunRoute(id, serverId);
        router.push((tryId === undefined ? route : `${route}${route.includes('?') ? '&' : '?'}try=${encodeURIComponent(tryId)}`) as never);
    };
    const [starting, setStarting] = React.useState(false);
    const canStart = React.useMemo(() => findExperimentStarter() !== undefined, []);
    return (<>
        <ExperimentsPage onOpen={open} onNew={canStart ? () => setStarting(true) : null}
            entries={runs.status === 'loading' && entries.length === 0 ? null : entries}
            problem={runs.status === 'failed' ? <WorkflowRunsReadFailure runs={runs} testID="experiments-failed" size="section" /> : undefined}
            onMore={runs.hasMore ? () => { void runs.loadMore(); } : undefined} loadingMore={runs.loadingMore}
            readEntry={accountLifetime === null ? undefined : (entry, draw) => {
                const run = byId.get(entry.id);
                return run ? <RunEntry run={run} accountLifetime={accountLifetime} entry={entry} draw={draw} /> : draw(entry);
            }} />
        {starting ? <ExperimentStart serverId={serverId ?? null} onClose={() => setStarting(false)}
            target={isManagedWorkspaceRefV2(workspaceRef) ? undefined : { machineId: workspaceRef.machineId, directory: workspaceRef.rootPath }} /> : null}
    </>);
});

function RunEntry(props: Readonly<{
    run: WorkflowRunSummaryV1; accountLifetime: ServerAccountScopeLifetime; entry: ExperimentsEntry; draw: (entry: ExperimentsEntry) => React.ReactNode;
}>) {
    const { run, accountLifetime, entry, draw } = props;
    const { view } = useExperimentRunView({ run, accountLifetime, title: entry.title, maxTries: null });
    if (view === null) return draw(entry);
    const { sentence, tally } = describeExperimentHeadline(view);
    const now = view.end !== null ? undefined : view.paused ? t('experiments.paused')
        : view.current ? t('experiments.nowTry', { order: view.current.order, of: view.maxTries, stage: describeExperimentStage(view.current) }) : undefined;
    return draw({ ...entry, title: view.title, line: `${sentence}. ${tally}`, view, ...(now ? { now } : {}) });
}
