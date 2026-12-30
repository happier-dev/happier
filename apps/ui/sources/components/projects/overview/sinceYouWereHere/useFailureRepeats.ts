import * as React from 'react';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { workflowRunPresentedFailureAt, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useAutomationRunNowController } from '@/components/automations/list/useAutomationRunNowController';
import type { InboxFailureRepeat } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { readWaitingForComputer } from '@/components/workflows/run/waitingOccurrence';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { createWorkflowRunAgainRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createWorkflowRunDetailActions, readWorkflowRunFailureSeenInput } from '@/sync/domains/workflows/workflowRunDetailActions';
import { storage, useWorkflowRunRows } from '@/sync/domains/state/storage';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { ProjectSinceYouWereHereRow } from './useProjectSinceYouWereHere';

type FailedRun = Extract<ProjectSinceYouWereHereRow, { kind: 'workflow_run' | 'automation_run' }>;

function readFailedRun(row: ProjectSinceYouWereHereRow): FailedRun | null {
    return 'kind' in row && (row.kind === 'workflow_run' || row.kind === 'automation_run') ? row : null;
}

/** The trigger that started a Run, if one did. */
function triggerOf(run: Pick<WorkflowRunRow, 'summary'> | undefined): string | undefined {
    return run?.summary?.origin.kind === 'automation' ? run.summary.origin.automationId : undefined;
}

/** A Run whose step failed can stay open for a retry; it already has its failure, so it doesn't run. */
function stillRuns(summary: WorkflowRunSummaryV1 | null | undefined): boolean {
    return !!summary && !isTerminalWorkflowRunState(summary.state) && workflowRunPresentedFailureAt(summary) === null;
}

/**
 * Doing a failed thing once more from its row. What a trigger started runs again as it is, through the same Action
 * as the trigger's own "Run now"; a Workflow somebody started by hand opens its Run, where it is reviewed first.
 * While the new try runs, its row stands in for the failure, which then counts as seen. The Home's list of active Runs
 * says so too after a return to the page or a start from elsewhere: a trigger that runs stands once and isn't offered a
 * second start.
 */
export function useFailureRepeats(rows: readonly ProjectSinceYouWereHereRow[], navigate: (route: string) => void, presented: boolean) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const trigger = useAutomationRunNowController(lifetime);
    const [tries, setTries] = React.useState<readonly Readonly<{ failure: FailedRun; runId: string }>[]>([]);
    const triedRuns = useWorkflowRunRows(React.useMemo(() => tries.map(({ runId }) => runId), [tries]), lifetime?.scope ?? null, { retainDemand: true });
    const running = tries.filter(({ runId }) => {
        const { summary, automation } = triedRuns.find(({ id }) => id === runId) ?? {};
        return summary ? stillRuns(summary) : !automation || !isTerminalAutomationRunStateV3(automation.state);
    });
    const active = useWorkflowRunWindow('active', { enabled: rows.some(row => triggerOf(readFailedRun(row)?.row)), demanded: presented, readMode: 'complete', includeFailureDetails: false });
    // A start from here counts at once; the Home's list follows.
    // Queued work on a computer that is off waits for it; the Home names that computer in the same Runs.
    const queued = [...triedRuns, ...active.rows].flatMap(({ summary }) => summary?.state === 'queued' && summary.machineId ? [{ summary, machineId: summary.machineId }] : []);
    const machines = useMachinePresenceSummaries(lifetime?.scope.serverId, queued.map(({ machineId }) => machineId), lifetime);
    const activeTriggers = new Set([...running.map(({ failure }) => failure.row), ...active.rows.filter(({ summary }) => stillRuns(summary))].map(triggerOf));
    const tried = new Set(tries.map(({ failure }) => failure.key));

    const repeatOf = (row: ProjectSinceYouWereHereRow): InboxFailureRepeat | undefined => {
        const failure = readFailedRun(row);
        if (!failure || !lifetime) return undefined;
        const { summary } = failure.row;
        const automationId = triggerOf(failure.row);
        if (summary && summary.ownerAccountId !== lifetime.scope.accountId) return undefined;
        if (!automationId) {
            return failure.kind === 'workflow_run' ? { onPress: () => navigate(createWorkflowRunAgainRoute(failure.runId, lifetime.scope.serverId)) } : undefined;
        }
        if (activeTriggers.has(automationId)) {
            const waiting = queued.findIndex(run => triggerOf(run) === automationId);
            const words = waiting < 0 || !machines[waiting] ? null
                : readWaitingForComputer(queued[waiting]!.summary, machines[waiting]!, Date.parse(queued[waiting]!.summary.createdAt));
            return words ? { running: true, waiting: words } : { running: true };
        }
        const state = trigger.stateFor(automationId);
        return {
            pending: state === 'submitting' || state === 'reconciling',
            onPress: () => fireAndForget(trigger.runNow(automationId, 'newSession').then(async admission => {
                if (!admission || !lifetime.isCurrent()) return;
                setTries(current => [...current, { failure, runId: admission.run.id }]);
                const request = readWorkflowRunFailureSeenInput(summary, lifetime.scope.accountId);
                if (!request) return;
                const receipt = await createWorkflowRunDetailActions({ accountLifetime: lifetime }).markFailureSeen(request);
                if (lifetime.isCurrent()) storage.getState().applyWorkflowRunFailureSeenReceipt(lifetime.scope, request, receipt);
            }), { tag: 'ProjectOverview.repeatFailure' }),
        };
    };
    // A new try is one thing: it stands once, however often its trigger failed before.
    const repeated = new Set<string>();
    return {
        rows: [...running.map(({ failure }) => failure), ...rows.filter(row => !('kind' in row) || !tried.has(row.key))].filter(row => {
            const automationId = triggerOf(readFailedRun(row)?.row);
            if (!automationId || !activeTriggers.has(automationId)) return true;
            return !repeated.has(automationId) && repeated.add(automationId);
        }),
        repeatOf,
    };
}
