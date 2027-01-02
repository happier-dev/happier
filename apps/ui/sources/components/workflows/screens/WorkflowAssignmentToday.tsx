import * as React from 'react';

import { readAssignmentIssueTitles, type AssignmentIssueTitleRequest } from '@/components/automations/assignment/assignmentWindowSources';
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

function useAssignmentIssueTitles(
    accountLifetime: ServerAccountScopeLifetime,
    workflowId: string,
    machineId: string | undefined,
    requests: readonly AssignmentIssueTitleRequest[],
    retry: number,
) {
    const requestKey = JSON.stringify(requests);
    const [read, setRead] = React.useState<{
        lifetime: ServerAccountScopeLifetime; key: string; machineId: string | undefined; workflowId: string;
        titles: Awaited<ReturnType<typeof readAssignmentIssueTitles>>;
    }>();
    const currentRequests = React.useEffectEvent(() => requests);
    React.useEffect(() => {
        const pending = currentRequests();
        if (!pending.length || !accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        void readAssignmentIssueTitles(accountLifetime, workflowId, pending, controller.signal, machineId).then(titles => {
            if (!controller.signal.aborted && accountLifetime.isCurrent()) {
                setRead({ lifetime: accountLifetime, key: requestKey, machineId, workflowId, titles });
            }
        }, () => {
            if (!controller.signal.aborted) setRead(undefined);
        });
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [accountLifetime, machineId, requestKey, retry, workflowId]);
    return read?.lifetime === accountLifetime && read.key === requestKey && read.machineId === machineId
        && read.workflowId === workflowId && accountLifetime.isCurrent() ? read.titles : undefined;
}

function useAssignmentWork(
    accountLifetime: ServerAccountScopeLifetime,
    workflowId: string,
    triggerIds: readonly string[],
    period: AssignmentWorkPeriod,
    machineId?: string,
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
    const issueRequests = React.useMemo(() => (links?.linked ?? []).flatMap(({ run, task }) => {
        const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
        return !task && run.assignmentEntry && cause?.kind === 'trigger'
            ? [{ runId: run.id, triggerId: cause.triggerId, entry: run.assignmentEntry }] : [];
    }), [links]);
    const [issueRetry, retryIssueTitles] = React.useReducer((revision: number) => revision + 1, 0);
    const issueTitles = useAssignmentIssueTitles(accountLifetime, workflowId, machineId, issueRequests, issueRetry);
    const model = React.useMemo(() => links && projectAssignmentWork(links.linked, serverId, liveGroups, issueTitles),
        [issueTitles, links, liveGroups, serverId]);
    const retry = React.useCallback(() => {
        if (needsTasks) retryAccountTaskInventory(accountLifetime);
        retryIssueTitles();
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

export function WorkflowAssignmentToday({ accountLifetime, workflowId, triggerIds, machineId, onOpenBeside }: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    workflowId: string;
    triggerIds: readonly string[];
    machineId?: string;
    onOpenBeside?: (piece: WorkflowAssignmentPiece) => void;
}>): React.ReactElement {
    const [period, setPeriod] = React.useState<AssignmentWorkPeriod>('today');
    const { model, problem, retry } = useAssignmentWork(accountLifetime, workflowId, triggerIds, period, machineId);
    return <WorkflowAssignmentWorkView work={model} period={period} onPeriod={setPeriod} {...(onOpenBeside ? { onOpenBeside } : {})}
        notice={problem ? <SurfaceStateCard kind="error" title={problem.title} reason={problem.message} size="line"
            diagnosticCode={problem.code ?? null} action={{ label: t('common.retry'), onPress: retry }} />
            : model ? null : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />} />;
}
