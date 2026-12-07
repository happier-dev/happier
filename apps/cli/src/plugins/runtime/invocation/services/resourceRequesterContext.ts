import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import type { PluginResourceRequesterContext } from './resources';

/** Projects the admitted Action caller once for dynamic Resource ownership. */
export function projectPluginResourceRequesterContext(
    context: ActionExecutorContext,
    approvalContext?: ActionExecutorContext,
): PluginResourceRequesterContext {
    return Object.freeze({
        agentCaller: isAgentCaller(context),
        ...(context.authority ? { authority: context.authority } : {}),
        ...(approvalContext ? { approvalContext } : {}),
    });
}
