import { AutomationV3RunMutationResponseSchema, type AutomationV3RunListItem } from '@happier-dev/protocol/automations/automationApiV3';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import type { MetricCheckIdentity } from './monitoringMetricChecks';

type CheckNowRun = Pick<AutomationV3RunListItem, 'id' | 'state' | 'errorCode' | 'finishedAt'>;

export type MonitoringCheckNowResult =
    | Readonly<{ kind: 'accepted'; run: CheckNowRun }>
    | Readonly<{ kind: 'refused'; error: WorkflowActionError }>;

export async function checkMonitoringMetricNow(
    check: MetricCheckIdentity, accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal,
): Promise<MonitoringCheckNowResult> {
    try {
        const { run } = await callWorkflowAction({
            actionId: 'workflow.trigger.run_now',
            input: { automationId: check.automationId, checkTriggerId: check.triggerId },
            parseResult: value => AutomationV3RunMutationResponseSchema.parse(value),
            accountLifetime,
            signal,
        });
        return { kind: 'accepted', run: projectCheckNowRun(run) };
    } catch (error) {
        if (error instanceof WorkflowActionError) return { kind: 'refused', error };
        throw error;
    }
}

/** Read the admitted look on its Run wake, including an outcome before any reading could be kept. */
export async function readMonitoringCheckNowRun(
    check: MetricCheckIdentity, runId: string, accountLifetime: ServerAccountScopeLifetime,
): Promise<CheckNowRun> {
    const { sync } = await import('@/sync/sync');
    const { detail } = await sync.getAutomationRunDetailInspection(check.automationId, runId, { accountLifetime, eventOnly: true });
    return projectCheckNowRun(detail);
}

function projectCheckNowRun({ id, state, errorCode, finishedAt }: CheckNowRun): CheckNowRun {
    return { id, state, errorCode, finishedAt };
}
