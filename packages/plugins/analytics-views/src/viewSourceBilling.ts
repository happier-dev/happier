import type { DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import type { DatabaseOperationResultV1, DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

function canRetainViewSourceBilling(caller: PluginInvocationCaller | undefined): boolean {
    return caller?.kind === 'automationRun' && caller.cause.kind !== 'manual';
}

/** Carries the mode, pinned Saved Query and exact bound arguments to the Workflow billing owner. */
function projectViewSourceBillingOperand(cost: DatabaseStatementCostV1 | undefined, operand: DatabaseStatementReadSavedQueryInputV1) {
    if (!cost?.billingPending) return {};
    const { pricing: _pricing, ...sourceBillingOperand } = operand;
    return { sourceBillingOperand };
}

export function retainViewSourceBillingOperand(
    caller: PluginInvocationCaller | undefined, cost: DatabaseStatementCostV1 | undefined,
    operand: DatabaseStatementReadSavedQueryInputV1,
) {
    return canRetainViewSourceBilling(caller) ? projectViewSourceBillingOperand(cost, operand) : {};
}

export function projectFailedViewSourceResult(
    result: Extract<DatabaseOperationResultV1, { ok: false }>,
    caller: PluginInvocationCaller | undefined,
    operand: DatabaseStatementReadSavedQueryInputV1,
) {
    if (!('cost' in result)) return projectNativeJsonValueForTransport(result);
    const { cost, ...failure } = result;
    return projectNativeJsonValueForTransport(cost && canRetainViewSourceBilling(caller)
        ? { ...failure, cost, ...projectViewSourceBillingOperand(cost, operand) }
        : failure);
}
