import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { ACCOUNT_LIFECYCLE_ACTION_IDS, ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { isLocalServicePresentationActionIdV1 } from '@happier-dev/protocol/local/services/actionIdsV1';

/**
 * Account lifecycle Actions this standalone terminal performs for the person
 * signed in there. Approval decision placement and client execution read this
 * one decision; every other client Action keeps reverse delivery to an app.
 */
export function isCliTerminalAccountLifecycleActionId(actionId: string): boolean {
  return actionId !== ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 && ACCOUNT_LIFECYCLE_ACTION_IDS.some(id => id === actionId);
}

/** Client-placed Actions a present person runs in this terminal; the rest use the fallback port. */
export function createCliTerminalClientActionExecutor(
  fallback?: ActionExecutorDeps['clientActionExecute'],
  ports: Readonly<{ accountLifecycle: boolean }> = { accountLifecycle: false },
): NonNullable<ActionExecutorDeps['clientActionExecute']> {
  return async args => {
    const { context, actionId } = args;
    const presentTerminal = context.surface === 'cli' && context.authority === 'present_user';
    const terminalAccountLifecycle = ports.accountLifecycle && isCliTerminalAccountLifecycleActionId(actionId)
      && !context.externalActionExecutionAuthorization && (!context.actionCaller || context.actionCaller.kind === 'host');
    if (presentTerminal && (isLocalServicePresentationActionIdV1(actionId) || terminalAccountLifecycle)) return await args.execute();
    return fallback ? await fallback(args) : clientActionUnavailable(actionId);
  };
}
