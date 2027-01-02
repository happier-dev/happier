import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useClaimedTaskGroups, type ClaimedTask } from '@/components/work/status/useClaimedTaskGroups';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retryAccountTaskInventory, useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { t } from '@/text';

import {
    linkAssignmentTasks, projectAssignmentAdmissions, projectAssignmentWork, readAssignmentPeriodStart,
    type AssignmentWorkPeriod,
} from '../library/assignmentRunsToday';
import { useWorkflowAssignmentRunWindows } from '../library/workflowLibraryReads';
import type { WorkflowAssignmentPiece } from './WorkflowAssignmentPiecePane';
import { WorkflowAssignmentWorkView } from './WorkflowAssignmentWorkView';

const NO_CLAIMS: readonly ClaimedTask[] = [];

function useAssignmentWork(
    accountLifetime: ServerAccountScopeLifetime,
    workflowId: string,
    triggerIds: readonly string[],
    period: AssignmentWorkPeriod,
) {
    const start = readAssignmentPeriodStart(period, new Date());
    const { addressedWindows, retryFailed } = useWorkflowAssignmentRunWindows(workflowId, triggerIds, accountLifetime, start);
    const window = React.useMemo(() => accountLifetime.isCurrent()
        && addressedWindows.every(window => window.knownAt != null && !window.hasMore)
        ? projectAssignmentAdmissions(addressedWindows.flatMap(window => window.rows)) : null, [accountLifetime, addressedWindows]);
    const needsTasks = window?.some(row => row.at >= start && row.assignment !== null) === true;
    const inventory = useAccountTaskInventory(needsTasks ? accountLifetime : null);
    const tasks = inventory.status === 'ready' || inventory.status === 'unavailable' ? inventory.inventory : null;
    const serverId = accountLifetime.scope.serverId;
    const links = React.useMemo(() => window && (!needsTasks || tasks)
        ? linkAssignmentTasks(window, tasks, serverId, start) : null, [needsTasks, serverId, start, tasks, window]);
    const liveGroups = useClaimedTaskGroups(serverId, links?.claimedTasks ?? NO_CLAIMS);
    const model = React.useMemo(() => links && projectAssignmentWork(links.linked, serverId, liveGroups),
        [links, liveGroups, serverId]);
    const retry = React.useCallback(() => {
        if (needsTasks) retryAccountTaskInventory(accountLifetime);
        void retryFailed();
    }, [accountLifetime, needsTasks, retryFailed]);
    const runProblem = addressedWindows.find(window => window.problem)?.problem;
    const failed = addressedWindows.some(window => window.status === 'failed' || window.status === 'unsupported' || window.loadMoreFailed);
    const problem = runProblem
        ? { title: runProblem.title, message: runProblem.message, code: runProblem.code ?? undefined }
        : failed || inventory.status === 'unavailable'
            ? { title: t('workflows.loadFailedTitle'), message: t('workflows.loadFailedBody'), code: undefined } : null;
    return { model, retry, problem };
}

export function WorkflowAssignmentToday({ accountLifetime, workflowId, triggerIds, onOpenBeside }: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    workflowId: string;
    triggerIds: readonly string[];
    onOpenBeside?: (piece: WorkflowAssignmentPiece) => void;
}>): React.ReactElement {
    const [period, setPeriod] = React.useState<AssignmentWorkPeriod>('today');
    const { model, problem, retry } = useAssignmentWork(accountLifetime, workflowId, triggerIds, period);
    return <WorkflowAssignmentWorkView work={model} period={period} onPeriod={setPeriod} {...(onOpenBeside ? { onOpenBeside } : {})}
        notice={problem ? <SurfaceStateCard kind="error" title={problem.title} reason={problem.message} size="line"
            diagnosticCode={problem.code ?? null} action={{ label: t('common.retry'), onPress: retry }} />
            : model ? null : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />} />;
}
