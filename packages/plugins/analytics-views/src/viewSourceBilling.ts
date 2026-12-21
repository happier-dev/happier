import type { DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import type { DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';

export function canRetainViewSourceBilling(caller: PluginInvocationCaller | undefined): boolean {
    return caller?.kind === 'automationRun' && caller.cause.kind !== 'manual';
}

/** Carries the mode, pinned Saved Query and exact bound arguments to the Workflow billing owner. */
export function retainViewSourceBillingOperand(
    caller: PluginInvocationCaller | undefined, cost: DatabaseStatementCostV1 | undefined,
    operand: DatabaseStatementReadSavedQueryInputV1,
) {
    if (!canRetainViewSourceBilling(caller) || !cost?.billingPending) return {};
    const { pricing: _pricing, ...sourceBillingOperand } = operand;
    return { sourceBillingOperand };
}
