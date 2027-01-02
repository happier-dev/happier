import * as React from 'react';
import type { ScmLogEntry } from '@happier-dev/protocol/scm';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { describeExperimentConfirmation, describeExperimentHeadline, describeExperimentPause, describeExperimentStage, describeExperimentVisitorRound } from '@/components/experiments/experimentCopy';
import type { ExperimentVersion } from '@/components/experiments/experimentStartDraft';
import { readKeptExperimentVersion } from '@/components/experiments/experimentViewFromRun';
import { createExperimentRoute } from '@/components/experiments/experimentRoute';
import { ExperimentsPage, type ExperimentsEntry } from '@/components/experiments/ExperimentsPage';
import { projectOpenedExperimentRun, useExperimentRunView } from '@/components/experiments/useExperimentRunView';
import { buildDeploymentInsightsHref, deploymentInsightsPath } from '@/components/projects/deployments/deploymentInsightsNavigation';
import { useDeploymentPresentationDemand } from '@/components/projects/deployments/useDeploymentPresentationDemand';
import { deploymentTestEntries } from '@/components/projects/deployments/versions/DeploymentTestsView';
import { versionNow } from '@/components/projects/deployments/versions/testNow';
import { useDeploymentChanges } from '@/components/projects/deployments/versions/useDeploymentVersions';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { WorkflowRunsReadFailure } from '@/components/workflows/library/WorkflowRunsReadFailure';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { formatWorkflowRunRowTitle } from '@/components/workflows/presentation/workflowRunDisplayName';
import { findExperimentStarter } from '@/components/experiments/experimentStarter';
import { WorkflowAccountLifetimeProvider } from '@/components/workflows/workflowAccountScope';
import { ExperimentStart } from '@/components/workflows/run/ExperimentStart';
import { useWorkspaceScmCommitHistory } from '@/hooks/workspaces/scm/useWorkspaceScmCommitHistory';
import { formatScmHistoryTimestamp } from '@/scm/history/historyPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useWorkspaceRefs } from '@/sync/domains/state/storage';
import { getStorage } from '@/sync/domains/state/storageStore';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveWorkspaceRefById, resolveWorkspaceRefByScope, sameWorkspaceProject } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

import { visitorTestEntry } from './visitorTestEntry';

/** Project › Experiments: the Project's Workflow runs and the Environment owner's visitor tests. */
export const ProjectExperimentsBody = React.memo(function ProjectExperimentsBody(props: Readonly<{ workspaceRef: WorkspaceRefV1; isFocused: boolean }>) {
    const { workspaceRef, isFocused } = props;
    const router = useRouter();
    const workspaceRefs = useWorkspaceRefs();
    const { binding, resolution } = useServerCredentialAccountScopeBinding(workspaceRef.serverId);
    const demand = useDeploymentPresentationDemand(isFocused);
    const runs = useWorkflowRunWindow('experiments', { accountLifetime: binding, demanded: demand.focused });
    const { accountLifetime } = runs;
    const serverId = accountLifetime?.scope.serverId;
    const projectSourceId = workspaceRef.source?.sourceId ?? null;
    const visitorTests = useDeploymentChanges(binding, { projectSourceId }, demand);
    const experiments = React.useMemo(() => runs.rows.flatMap((row) => {
        const where = row.summary?.where;
        if (!row.summary || !where || serverId === undefined) return [];
        const found = where.workspaceRefId ? resolveWorkspaceRefById(workspaceRefs, where.workspaceRefId, serverId)
            : resolveWorkspaceRefByScope(workspaceRefs, { serverId, machineId: where.machineId, rootPath: where.directory });
        return found.kind === 'resolved' && sameWorkspaceProject(found.ref, workspaceRef) ? [{ row, run: row.summary }] : [];
    }), [runs.rows, serverId, workspaceRef, workspaceRefs]);
    const byId = React.useMemo(() => new Map(experiments.map(({ run }) => [run.id as string, run])), [experiments]);
    const visitorEntries = React.useMemo(() => {
        if (!binding || !projectSourceId) return [];
        const now = Date.now();
        const tests = deploymentTestEntries(visitorTests.items.map(change => ({
            ...change, environments: change.environments.map(version => versionNow(version, now)),
        })));
        const severalPlaces = new Set(tests.map(({ version }) => version.environmentId)).size > 1;
        return tests.map((test): ExperimentsEntry => {
            const { change, version } = test;
            const environment = { id: version.environmentId, projectSourceId };
            const id = buildDeploymentInsightsHref({ serverId: binding.scope.serverId, projectSourceId, environmentId: environment.id },
                deploymentInsightsPath(environment, 'tests', change.key));
            return visitorTestEntry(test, { id, nowMs: now, ...(severalPlaces ? { place: version.environmentName } : {}) });
        });
    }, [binding, projectSourceId, visitorTests.items]);
    const entries = React.useMemo(() => [...experiments.map(({ row, run }): ExperimentsEntry => ({
        id: run.id, title: formatWorkflowRunRowTitle(row),
        state: isTerminalWorkflowRunState(run.state) ? 'ended' : run.attentionRequired ? 'waiting' : 'running',
        ...(isTerminalWorkflowRunState(run.state) ? { when: formatCalendarDate(Date.parse(run.updatedAt)) } : {}),
    })), ...visitorEntries], [experiments, visitorEntries]);
    const open = (id: string, tryId?: string) => {
        const visitor = visitorEntries.find(entry => entry.id === id);
        router.push((visitor ? visitor.id : createExperimentRoute(id, serverId, tryId)) as never);
    };
    const deploymentProblem = visitorTests.status === 'denied' || visitorTests.status === 'unavailable'
        ? <SurfaceStateCard kind={visitorTests.status} title={t('projects.deployments.allLoadErrorTitle')}
            diagnosticCode={visitorTests.code ?? undefined}
            action={visitorTests.failure?.retryable ? { label: t('common.retry'), onPress: visitorTests.retry } : undefined} /> : null;
    const homeProblem = !binding && resolution.kind !== 'resolving' && resolution.kind !== 'bound'
        ? <UnboundSessionHomeScopeCard resolution={resolution} serverId={workspaceRef.serverId} testIDPrefix="project-experiments" /> : null;
    const problem = runs.status === 'failed' || homeProblem || deploymentProblem
        ? <>{homeProblem}{runs.status === 'failed' ? <WorkflowRunsReadFailure runs={runs} testID="experiments-failed" size="pane" /> : null}{deploymentProblem}</> : undefined;
    const loading = resolution.kind === 'resolving' || runs.status === 'loading'
        || (projectSourceId !== null && binding !== null && visitorTests.status === 'loading');
    const [starting, setStarting] = React.useState(false);
    const hasStarter = React.useMemo(() => findExperimentStarter() !== undefined, []);
    const canStart = binding !== null && hasStarter;
    return (<>
        <ExperimentsPage onOpen={open} onNew={canStart ? () => setStarting(true) : null}
            entries={entries.length === 0 && (loading || problem) ? null : entries}
            problem={problem}
            onMore={runs.hasMore ? () => { void runs.loadMore(); } : undefined} loadingMore={runs.loadingMore}
            readEntry={accountLifetime === null ? undefined : (entry, draw) => {
                const run = byId.get(entry.id);
                return run ? <RunEntry run={run} accountLifetime={accountLifetime} entry={entry} draw={draw} /> : draw(entry);
            }} />
        {starting && binding ? <ProjectExperimentStart workspaceRef={workspaceRef} accountLifetime={binding}
            runs={byId} onClose={() => setStarting(false)} /> : null}
    </>);
});

/** New: the window opens at once. What can be compared joins it when the computer has answered; without an answer it stays as it is. */
function ProjectExperimentStart({ workspaceRef, accountLifetime, runs, onClose }: Readonly<{
    workspaceRef: WorkspaceRefV1;
    accountLifetime: ServerAccountScopeLifetime;
    runs: ReadonlyMap<string, WorkflowRunSummaryV1>;
    onClose: () => void;
}>) {
    // A managed checkout is no folder an experiment can start in, so its versions aren't there either.
    const target = isManagedWorkspaceRefV2(workspaceRef) ? undefined : { machineId: workspaceRef.machineId, directory: workspaceRef.rootPath };
    const { historyEntries, loadCommitHistory } = useWorkspaceScmCommitHistory({
        ...workspaceScopeFromProject(workspaceRef, workspaceRef.rootPath), readLogEnabled: target !== undefined,
    });
    const [readOnOpen] = React.useState(() => loadCommitHistory);
    React.useEffect(() => { void readOnOpen({ reset: true }); }, [readOnOpen]);
    const today = historyEntries[0]?.sha;
    const versions = React.useMemo(() => today === undefined ? [] : readProjectExperimentVersions(historyEntries, today, accountLifetime, runs),
        [accountLifetime, historyEntries, runs, today]);
    return <WorkflowAccountLifetimeProvider value={accountLifetime}>
        <ExperimentStart serverId={accountLifetime.scope.serverId} onClose={onClose} target={target}
            offeredVersions={target && today !== undefined ? { ...target, today, versions } : undefined} />
    </WorkflowAccountLifetimeProvider>;
}

/** What earlier experiments kept, with its number, then the commits, the latest first. */
function readProjectExperimentVersions(
    entries: readonly ScmLogEntry[],
    today: string,
    accountLifetime: ServerAccountScopeLifetime,
    runs: ReadonlyMap<string, WorkflowRunSummaryV1>,
): readonly ExperimentVersion[] {
    const line = (...facts: readonly (string | undefined)[]) => facts.filter(Boolean).join(' · ');
    const isToday = (revision: string) => revision === today ? t('experiments.compareToday') : undefined;
    const commits = new Map(entries.map((entry) => [entry.sha, entry]));
    const measured = new Map<string, ExperimentVersion>();
    const { workflowRunInvocationsByRunId } = getStorage().getState();
    for (const [runId, summary] of runs) {
        const experiment = projectOpenedExperimentRun(summary, workflowRunInvocationsByRunId[workflowRunStoreKey(runId, accountLifetime.scope)]);
        const kept = experiment && readKeptExperimentVersion(experiment);
        if (!kept || measured.has(kept.revision)) continue;
        const commit = commits.get(kept.revision);
        const shortSha = commit?.shortSha ?? kept.revision.slice(0, 7);
        const name = kept.name ?? (commit?.subject.trim() || shortSha);
        const confirmation = kept.confirmationStatus && kept.confirmationStatus !== 'held' ? describeExperimentConfirmation(kept.confirmationStatus, false) : undefined;
        measured.set(kept.revision, { id: kept.revision, name, detail: line(isToday(kept.revision), kept.value, shortSha, confirmation), invocations: kept.invocations });
    }
    return [...measured.values(), ...entries.filter(({ sha }) => !measured.has(sha)).map(({ sha, shortSha, subject, timestamp }) => ({
        // Two commits can have the same words: the Run's own name says which one it was.
        id: sha, name: line(subject.trim(), shortSha), title: subject.trim() || shortSha, detail: line(isToday(sha), shortSha, formatScmHistoryTimestamp(timestamp)),
    }))];
}

function RunEntry(props: Readonly<{
    run: WorkflowRunSummaryV1; accountLifetime: ServerAccountScopeLifetime; entry: ExperimentsEntry; draw: (entry: ExperimentsEntry) => React.ReactNode;
}>) {
    const { run, accountLifetime, entry, draw } = props;
    const { view, withVisitors, resumesInSteps } = useExperimentRunView({ run, accountLifetime, title: entry.title, maxTries: null });
    if (run.state === 'interrupted' && !run.availability.resumeBoundary && !resumesInSteps) {
        return draw({ ...entry, now: t('workflows.runState.interrupted') });
    }
    if (view === null) return draw(entry);
    const { sentence, tally } = describeExperimentHeadline(view);
    const now = view.end !== null ? undefined : view.asksAfterId ? t('experiments.rounds.waits') : describeExperimentPause(view) ?? describeExperimentVisitorRound(view) ?? (view.current ? t('experiments.nowTry', { order: view.current.order, of: view.maxTries, stage: describeExperimentStage(view.current) }) : view.collectsIdeas ? t('experiments.sideBySide.collecting') : undefined);
    return draw({ ...entry, title: view.title, line: [sentence, tally].filter(Boolean).join(' ') || undefined, view, ...(withVisitors === undefined ? {} : { withVisitors }), ...(now ? { now } : {}) });
}
