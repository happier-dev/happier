import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { deserializeUsageCostUsd } from '@happier-dev/protocol/usage/usageMoney';
import {
    checkWorkSpendingLimitV1,
    resolveWorkSpendingLimitPeriodV1,
    WorkflowScheduleSpendingUsageV1Schema,
    type ScheduledWorkSpendingLimitCheckInputV1,
    type WorkSpendingLimitCheckResultV1,
    type WorkflowScheduleSpendingUsageV1,
} from '@happier-dev/protocol/usage/workSpendingLimitV1';

function openTotal(total: WorkflowScheduleSpendingUsageV1['tokens']) {
    return { amount: total.amount === null ? null : deserializeUsageCostUsd(total.amount), bound: total.bound };
}

export const scheduledWorkSpendingLimitUsageActions = {
    async checkWorkSpendingLimitV1(input: ScheduledWorkSpendingLimitCheckInputV1,
        { signal }: Pick<ActionExecutorContext, 'signal'>): Promise<WorkSpendingLimitCheckResultV1> {
        signal?.throwIfAborted();
        const { limit, requester, nowMs, scheduleClaim } = input;
        const period = resolveWorkSpendingLimitPeriodV1(limit, nowMs);
        if (!period) return { status: 'limit_not_known_here' };
        let response: unknown;
        try {
            response = await scheduleClaim.readUsage(period);
        } catch {
            signal?.throwIfAborted();
            return { status: 'limit_not_known_here' };
        }
        signal?.throwIfAborted();
        const parsed = WorkflowScheduleSpendingUsageV1Schema.safeParse(response);
        if (!parsed.success) return { status: 'limit_not_known_here' };
        const totals = parsed.data;
        return await checkWorkSpendingLimitV1({
            limit, requester, nowMs, omitsOtherAccounts: false,
            members: totals.runIds.map(runId => ({ kind: 'run', runId })),
        }, {
            readRuns: async () => ({
                reportedUsd: openTotal(totals.reportedUsd),
                apiEquivalentUsd: openTotal(totals.apiEquivalentUsd),
                tokens: openTotal(totals.tokens),
            }),
        }, signal);
    },
};
