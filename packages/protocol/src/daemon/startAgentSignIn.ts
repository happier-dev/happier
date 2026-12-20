import { AgentSignInPrepareResponseSchema, isSharedAgentSignInScope, machineAgentSignInTerminalKey, type AgentSignInPrepareRequest, type AgentSignInScope, type MachinesAgentsSignInStartOutput, type MachinesAgentsSignInCancelInput, type MachinesAgentsSignInRestartInput, type MachinesAgentsSignInCancelOutput } from './agentSignIn.js';
import type { ConnectedAccountAttemptResponse, ConnectedAccountDaemonCommand } from '../connect/connectedAccountDaemonRpcV1.js';
import type { DaemonTerminalEnsureRequest, DaemonTerminalEnsureResponse, DaemonTerminalCloseResponse, DaemonTerminalListResponseV1 } from './terminal.js';

/** What the daemon prepared for a native sign-in, handed to the host's person before anything launches. */
export type AgentSignInNativeLaunchReview = Readonly<{
  signInScope?: AgentSignInScope;
  /** Decided here once: a login in a shared OS user starts only after its person confirms it. */
  confirmationRequired: boolean;
}>;

/**
 * One sequence; the existing terminal and Connected Account owners retain execution. A host with its person
 * present (the app's own press) supplies `reviewNativeSignInLaunch`; every other surface reaches this only after
 * the Action's own approval policy (Ask by default for this `danger` Action, or the person's saved setting).
 */
export async function startMachineAgentSignIn(
  input: AgentSignInPrepareRequest & { machineId: string },
  operations: Readonly<{
    prepare(request: AgentSignInPrepareRequest): Promise<unknown>;
    beginConnect(command: ConnectedAccountDaemonCommand): Promise<ConnectedAccountAttemptResponse>;
    ensureTerminal(request: DaemonTerminalEnsureRequest): Promise<DaemonTerminalEnsureResponse>;
    closeTerminal(terminalId: string): Promise<DaemonTerminalCloseResponse>;
    /** Host-local review of this exact prepared launch; false stops before any native launch. */
    reviewNativeSignInLaunch?(review: AgentSignInNativeLaunchReview): Promise<boolean>;
    signal?: AbortSignal;
  }>,
): Promise<MachinesAgentsSignInStartOutput> {
  const { machineId, ...request } = input;
  const cancelled = { ok: false as const, errorCode: 'sign_in_cancelled', error: 'Sign-in cancelled' };
  if (operations.signal?.aborted) return cancelled;
  const prepared = AgentSignInPrepareResponseSchema.parse(await operations.prepare(request));
  if ('ok' in prepared) return prepared;
  if (operations.signal?.aborted) return cancelled;
  if (prepared.method === 'connected') return await operations.beginConnect(prepared.command);
  if (operations.reviewNativeSignInLaunch) {
    const confirmed = await operations.reviewNativeSignInLaunch({
      ...(prepared.signInScope ? { signInScope: prepared.signInScope } : {}),
      confirmationRequired: isSharedAgentSignInScope(prepared.signInScope),
    });
    if (operations.signal?.aborted) return cancelled;
    if (!confirmed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
  }
  const terminalKey = machineAgentSignInTerminalKey(machineId, request.agentId, request.definitionId);
  // Acquisition must retain its response even after cancellation: only that
  // response identifies the process that needs closing. The daemon owns reuse
  // and initial dimensions; visual attachment is not launch admission.
  let ensured = await operations.ensureTerminal({ terminalKey, launch: prepared.launch });
  // One terminal serves every way into this agent's sign-in, so the daemon hands back whichever is still open. A launch
  // asked for by name has to be the one that runs: the person's other, unfinished sign-in gives way to it.
  if (ensured.ok && ensured.reused && request.launchId && !operations.signal?.aborted) {
    const closed = await operations.closeTerminal(ensured.terminalId);
    if (!closed.ok) return closed;
    ensured = await operations.ensureTerminal({ terminalKey, launch: prepared.launch });
  }
  if (!ensured.ok) return ensured;
  if (operations.signal?.aborted) {
    const closed = await operations.closeTerminal(ensured.terminalId);
    return closed.ok ? cancelled : closed;
  }
  return { terminalKey, terminalId: ensured.terminalId };
}

/** Close only the process acquired by this sign-in, never a newer terminal with the same key. */
export async function cancelMachineAgentSignIn(
  input: MachinesAgentsSignInCancelInput,
  operations: Readonly<{
    listTerminals(): Promise<DaemonTerminalListResponseV1 | null>;
    closeTerminal(terminalId: string): Promise<DaemonTerminalCloseResponse>;
    signal?: AbortSignal;
  }>,
): Promise<MachinesAgentsSignInCancelOutput> {
  operations.signal?.throwIfAborted();
  const listed = await operations.listTerminals();
  operations.signal?.throwIfAborted();
  if (!listed) return { ok: false, errorCode: 'sign_in_unavailable', error: 'Terminal listing is unavailable.' };
  if (!listed.ok) return listed;
  const key = machineAgentSignInTerminalKey(input.machineId, input.agentId, input.definitionId);
  if (!listed.terminals.some((terminal) => terminal.terminalId === input.terminalId && terminal.terminalKey === key)) {
    return { ok: false, errorCode: 'sign_in_terminal_changed', error: 'The acquired sign-in terminal is no longer current.' };
  }
  return await operations.closeTerminal(input.terminalId);
}

export async function restartMachineAgentSignIn(
  input: MachinesAgentsSignInRestartInput,
  operations: Parameters<typeof startMachineAgentSignIn>[1] & Parameters<typeof cancelMachineAgentSignIn>[1],
): Promise<MachinesAgentsSignInStartOutput> {
  const closed = await cancelMachineAgentSignIn(input, operations);
  if (!closed.ok) return closed;
  return await startMachineAgentSignIn({ machineId: input.machineId, agentId: input.agentId, method: 'native',
    ...(input.definitionId === undefined ? {} : { definitionId: input.definitionId }),
    ...(input.launchId ? { launchId: input.launchId } : {}) }, operations);
}
