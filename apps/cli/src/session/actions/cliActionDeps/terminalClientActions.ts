import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { SERVERS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_LIFECYCLE_ACTION_IDS, ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isLocalServicePresentationActionIdV1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { configuration } from '@/configuration';

export function isOriginalCliActionContext(context: ActionExecutorContext): boolean {
  return (context.surface === undefined || context.surface === 'cli')
    && (!context.actionCaller || context.actionCaller.kind === 'host')
    && !context.externalActionCredential && !context.externalActionExecutionAuthorization
    && !context.rpcSessionAuthorization && !context.causalPermissionAuthority;
}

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
    const terminalServerInventory = actionId === SERVERS_LIST_ACTION_ID_V1
      && !configuration.isDaemonProcess && isOriginalCliActionContext(context)
      && !context.externalActionTarget && readRecord(args.input).clientId === undefined;
    if (presentTerminal && (isLocalServicePresentationActionIdV1(actionId) || terminalAccountLifecycle || terminalServerInventory)) {
      return await args.execute();
    }
    return fallback ? await fallback(args) : clientActionUnavailable(actionId);
  };
}
