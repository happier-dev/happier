import * as React from 'react';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';

import { useAutomationRunNowController } from '@/components/automations/list/useAutomationRunNowController';
import type { InboxFailureRepeat } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { createWorkflowRunAgainRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createWorkflowRunDetailActions, readWorkflowRunFailureSeenInput } from '@/sync/domains/workflows/workflowRunDetailActions';
import { storage, useWorkflowRunRows } from '@/sync/domains/state/storage';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { ProjectSinceYouWereHereRow } from './useProjectSinceYouWereHere';

type FailedRun = Extract<ProjectSinceYouWereHereRow, { kind: 'workflow_run' | 'automation_run' }>;

/**
 * Doing a failed thing once more from its row. What a trigger started runs again as it is, through the same Action
 * as the trigger's own "Run now"; a Workflow somebody started by hand opens its Run, where it is reviewed first.
 * While the new try runs, its row stands in for the failure, which then counts as seen.
 */
export function useFailureRepeats(rows: readonly ProjectSinceYouWereHereRow[], navigate: (route: string) => void) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const trigger = useAutomationRunNowController(lifetime);
    const [tries, setTries] = React.useState<readonly Readonly<{ failure: FailedRun; runId: string }>[]>([]);
    const triedRuns = useWorkflowRunRows(React.useMemo(() => tries.map(({ runId }) => runId), [tries]), lifetime?.scope ?? null, { retainDemand: true });
    const running = tries.filter(({ runId }) => {
        const { summary, automation } = triedRuns.find(({ id }) => id === runId) ?? {};
        return summary ? !isTerminalWorkflowRunState(summary.state) : !automation || !isTerminalAutomationRunStateV3(automation.state);
    });
    const tried = new Set(tries.map(({ failure }) => failure.key));

    const repeatOf = (row: ProjectSinceYouWereHereRow): InboxFailureRepeat | undefined => {
        if (!('kind' in row) || (row.kind !== 'workflow_run' && row.kind !== 'automation_run') || !lifetime) return undefined;
        if (running.some(({ failure }) => failure.key === row.key)) return { running: true };
        const { summary, automation } = row.row;
        const automationId = summary?.origin.kind === 'automation' ? summary.origin.automationId : automation?.automationId;
        if (summary && summary.ownerAccountId !== lifetime.scope.accountId) return undefined;
        if (!automationId) {
            return row.kind === 'workflow_run' ? { onPress: () => navigate(createWorkflowRunAgainRoute(row.runId, lifetime.scope.serverId)) } : undefined;
        }
        const state = trigger.stateFor(automationId);
        return {
            pending: state === 'submitting' || state === 'reconciling',
            onPress: () => fireAndForget(trigger.runNow(automationId, 'newSession').then(async admission => {
                if (!admission || !lifetime.isCurrent()) return;
                setTries(current => [...current, { failure: row, runId: admission.run.id }]);
                const request = readWorkflowRunFailureSeenInput(summary, lifetime.scope.accountId);
                if (!request) return;
                const receipt = await createWorkflowRunDetailActions({ accountLifetime: lifetime }).markFailureSeen(request);
                if (lifetime.isCurrent()) storage.getState().applyWorkflowRunFailureSeenReceipt(lifetime.scope, request, receipt);
            }), { tag: 'ProjectOverview.repeatFailure' }),
        };
    };
    return {
        rows: [...running.map(({ failure }) => failure), ...rows.filter(row => !('kind' in row) || !tried.has(row.key))],
        repeatOf,
    };
}
