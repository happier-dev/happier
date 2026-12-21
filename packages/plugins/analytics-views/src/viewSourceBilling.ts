import type { DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import type { DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';

import { ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';

/** Carries the mode, pinned Saved Query and exact bound arguments to the Workflow billing owner. */
export function retainViewSourceBillingOperand(
    caller: PluginInvocationCaller | undefined, cost: DatabaseStatementCostV1 | undefined,
    operand: DatabaseStatementReadSavedQueryInputV1,
) {
    const retain = caller?.kind === 'automationRun' && caller.cause.kind !== 'manual'
        || caller?.kind === 'plugin' && caller.pluginId === ANALYTICS_VIEWS_PLUGIN_ID
            && caller.contribution.id === ANALYTICS_VIEW_DOCUMENT_ID;
    if (!retain || !cost?.billingPending) return {};
    const { pricing: _pricing, ...sourceBillingOperand } = operand;
    return { sourceBillingOperand };
}
