import { randomUUID } from 'node:crypto';

import type { StoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { sessionPlacementRefusal } from '@/cli/actions/flags';
import { executeSessionMcpAction, hasSessionMcpContext } from '@/cli/commands/toolsSessionMcp';

type CliActionExecutor = ReturnType<typeof createCliActionExecutorFromCredentials>;

/** Agent shell workflows use the same endpoint as the compiled Action commands. */
export function readScopedSessionCommandExecutor(placementFlag?: string): Pick<CliActionExecutor, 'execute'> | undefined {
  if (!hasSessionMcpContext()) return undefined;
  return {
    execute: placementFlag
      ? async () => ({ ok: false, errorCode: 'invalid_arguments', error: sessionPlacementRefusal(placementFlag) })
      : executeSessionMcpAction,
  };
}

/**
 * Sends what a person typed after `happier session …`. The Session may run on somebody else's computer, which takes work
 * that uses the person's Account only as a request of their own command, with an id of its own.
 */
export function createSessionCommandExecutor(params: Readonly<{ credentials: StoredCredentials; machineId?: string }>): Pick<CliActionExecutor, 'execute' | 'resolveSessionTarget'> {
  const executor = createCliActionExecutorFromCredentials({ ...params, externalActionClient: true });
  return {
    resolveSessionTarget: executor.resolveSessionTarget,
    execute: (actionId, input, context) => executor.execute(actionId, input, { surface: 'cli', actionRequestId: randomUUID(), ...context }),
  };
}
