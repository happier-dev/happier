import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import { hasInstalledRuntimeAccountCustody, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';

import { projectContributedChildContext } from './actionCaller';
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

/** What a caller knows about for whom a Resource is read. `null`: for somebody, and nobody knows for whom. */
export type PluginResourceRequester = Readonly<{ context?: ActionExecutorContext; accountId?: string | null }>;

/**
 * This computer's owner joins the shared snapshot of a global or session Resource; nobody else does.
 * Work that names nobody is the owner's. Where nobody is signed in there is no owner to compare a name with.
 */
export function isResourceReadByAnotherPerson(
    { context, accountId }: PluginResourceRequester,
    installedAccountId: string | null,
): boolean {
    if (accountId === null || isUnapprovedWorkForAnotherPersonV1(context)
        || !hasInstalledRuntimeAccountCustody(context?.machineAdmission, context?.externalActionExecutionAuthorization)) return true;
    return installedAccountId !== null && [accountId, readAdmittedActionRequesterAccountId(context)]
        .some(named => named !== undefined && named !== installedAccountId);
}

/** Another person still reads the plugin's shared state there; only the Actions the Resource calls run as that person. */
export function projectGuestResourceRequesterContext(
    context: ActionExecutorContext,
    approvalContext: ActionExecutorContext,
): PluginResourceRequesterContext {
    return Object.freeze({ ...projectPluginResourceRequesterContext(context, approvalContext), sharedAccountStorage: true as const });
}

/** The same for plugin code that reads from inside admitted work. A name without a context is enough to run as that person. */
export function projectGuestServiceRequesterContext({ context = {}, accountId }: PluginResourceRequester): PluginResourceRequesterContext {
    const child = projectContributedChildContext(context);
    return projectGuestResourceRequesterContext(context, accountId && readAdmittedActionRequesterAccountId(context) === undefined
        ? { ...child, runtimeAccountId: accountId } : child);
}
