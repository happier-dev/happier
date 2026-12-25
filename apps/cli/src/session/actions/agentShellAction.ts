import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';
import type { StoredCredentials } from '@/persistence';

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

/**
 * Why a command in an Agent's shell can't use this computer's stored sign-in, or `null` when it can.
 * Asked each time: the next turn can be somebody else's. A Session that doesn't answer never makes the caller the person.
 */
export async function readAgentShellSignInRefusal(credentials?: Pick<StoredCredentials, 'token'>): Promise<string | null> {
  if (!hasSessionMcpContext()) return null;
  const { readSessionAsker } = await import('@/cli/commands/toolsSessionMcp');
  const asker = await readSessionAsker();
  if (!asker) return "This runs in an Agent's shell, but the Agent's Session doesn't answer, so Happier can't tell who asked for it. If you typed it yourself, use a new terminal.";
  if (asker.guestTurn) return "A guest asked for this turn, so this can't act with the owner's sign-in.";
  const [{ configuration }, { readStoredCredentials }] = await Promise.all([import('@/configuration'), import('@/persistence')]);
  // The Session of another Home says nothing about the sign-in this command uses.
  if (asker.account?.serverId !== configuration.activeServerId) return null;
  const token = (credentials ?? await readStoredCredentials())?.token;
  const signedIn = token ? readAccountIdFromToken(token) : null;
  return signedIn && signedIn !== asker.account.accountId
    ? "This Session belongs to another person, so this can't act with the sign-in stored on this computer." : null;
}

/** For the commands that open an Agent or its terminal with this computer's stored sign-in. The Actions carry the asker's own limits. */
export async function assertAgentShellMayOpenAgent(): Promise<void> {
  const refusal = await readAgentShellSignInRefusal();
  if (!refusal) return;
  throw Object.assign(new Error(`${refusal} `
    + 'An Agent can use the Action session.spawn_new to start a Session or session.message.send to write to one.'), { code: 'access_denied' });
}
