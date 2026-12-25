import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';

/** A computer named beside the input changes nothing when it's this one, or the one the input names already. */
async function isMachineCarriedByInput(machineId: string, input: unknown): Promise<boolean> {
  const named = input as { machineId?: unknown; executionTarget?: { machineId?: unknown } | null } | null | undefined;
  return named?.machineId === machineId || named?.executionTarget?.machineId === machineId || await readActiveMachineId() === machineId;
}

/**
 * Decides who a `happier` command belongs to when its call names no authority.
 * In an Agent's shell the Agent asks: its own Session carries the call, with the
 * settings and the turn's limits that every other call of that Agent has.
 * `null` means the person typed it; the caller goes on with their sign-in.
 */
export async function executeAgentShellAction(
  actionId: string,
  input: unknown,
  context?: Pick<ActionExecutorContext, 'signal' | 'actionRequestId' | 'resumeActionRequest'>,
  /** What only this process holds. The Session can't take it over, and dropping it would change the request. */
  held?: Readonly<{ machineId?: string; privateMaterial?: boolean }>,
): Promise<ActionExecuteResult | null> {
  if (!hasSessionMcpContext()) return null;
  const refuse = (error: string): ActionExecuteResult => ({ ok: false, errorCode: 'invalid_arguments', error });
  if (context?.resumeActionRequest) return refuse("Resuming an earlier request isn't available from an Agent's shell.");
  if (held?.privateMaterial) return refuse("A new API key can't be entered from an Agent's shell. Choose a saved key.");
  if (held?.machineId && !await isMachineCarriedByInput(held.machineId, input)) {
    return refuse("In an Agent's shell the Agent's Session selects the computer. Leave out the computer option.");
  }
  const { executeSessionMcpAction } = await import('@/cli/commands/toolsSessionMcp');
  return await executeSessionMcpAction(actionId, input, context);
}

/** Whether this process belongs to an Agent whose running turn a guest asked for. Asked each time: the next turn can be the owner's. */
export async function isAgentShellGuestTurn(): Promise<boolean> {
  if (!hasSessionMcpContext()) return false;
  const { readSessionGuestTurn } = await import('@/cli/commands/toolsSessionMcp');
  return await readSessionGuestTurn();
}

/**
 * For the commands that open an Agent or its terminal with this computer's stored sign-in.
 * That sign-in is the owner's, so an Agent working for a guest can't use it; the Actions carry the guest's own limits.
 */
export async function assertAgentShellMayOpenAgent(): Promise<void> {
  if (!await isAgentShellGuestTurn()) return;
  throw Object.assign(new Error("A guest asked for this turn, so this command can't open an Agent with the owner's sign-in. "
    + 'Use the Action session.spawn_new to start a Session or session.message.send to write to one.'), { code: 'access_denied' });
}
