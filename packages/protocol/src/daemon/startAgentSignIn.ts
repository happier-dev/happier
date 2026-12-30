import { AgentSignInPrepareResponseSchema, isSharedAgentSignInScope, machineAgentSignInTerminalKey, type AgentSignInPrepareRequest, type AgentSignInScope, type MachinesAgentsSignInStartOutput, type MachinesAgentsSignInCancelInput, type MachinesAgentsSignInRestartInput, type MachinesAgentsSignInCancelOutput } from './agentSignIn.js';
import type { ConnectedAccountAttemptResponse, ConnectedAccountDaemonCommand } from '../connect/connectedAccountDaemonRpcV1.js';
import type { DaemonTerminalEnsureRequest, DaemonTerminalEnsureResponse, DaemonTerminalCloseResponse, DaemonTerminalListResponseV1 } from './terminal.js';

/** What the daemon prepared for a native sign-in, handed to the host's person before anything launches. */
export type AgentSignInNativeLaunchReview = Readonly<{
  signInScope?: AgentSignInScope;
  /** Decided here once: a login in a shared OS user starts only after its person confirms it. */
  confirmationRequired: boolean;
}>;

type SignInStartOperations = Readonly<{
  prepare(request: AgentSignInPrepareRequest): Promise<unknown>;
  beginConnect(command: ConnectedAccountDaemonCommand): Promise<ConnectedAccountAttemptResponse>;
  ensureTerminal(request: DaemonTerminalEnsureRequest): Promise<DaemonTerminalEnsureResponse>;
  closeTerminal(terminalId: string): Promise<DaemonTerminalCloseResponse>;
  /** Host-local review of this exact prepared launch; false stops before any native launch. */
  reviewNativeSignInLaunch?(review: AgentSignInNativeLaunchReview): Promise<boolean>;
  signal?: AbortSignal;
}>;

/**
 * One sequence; the existing terminal and Connected Account owners retain execution. A host with its person
 * present (the app's own press) supplies `reviewNativeSignInLaunch`; every other surface reaches this only after
 * the Action's own approval policy (Ask by default for this `danger` Action, or the person's saved setting).
 */
export async function startMachineAgentSignIn(
  input: AgentSignInPrepareRequest & { machineId: string },
  operations: SignInStartOperations,
): Promise<MachinesAgentsSignInStartOutput> {
  return await runMachineAgentSignIn(input, operations);
}

type SignInTerminalOperations = Readonly<{
  listTerminals(): Promise<DaemonTerminalListResponseV1 | null>;
  closeTerminal(terminalId: string): Promise<DaemonTerminalCloseResponse>;
  signal?: AbortSignal;
}>;

async function runMachineAgentSignIn(
  input: AgentSignInPrepareRequest & { machineId: string },
  operations: SignInStartOperations,
  replacement?: Pick<MachinesAgentsSignInRestartInput, 'terminalId'> & Pick<SignInTerminalOperations, 'listTerminals'>,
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
  if (replacement) {
    const current = await verifySignInTerminal(terminalKey, replacement.terminalId, replacement.listTerminals, operations.signal);
    if (!current.ok) return current;
  }
  // Acquisition must retain its response even after cancellation: only that
  // response identifies the process that needs closing. The daemon owns reuse
  // and initial dimensions; visual attachment is not launch admission.
  let ensured = await operations.ensureTerminal({ terminalKey, launch: prepared.launch });
  // One live PTY owns this key. Resolve the requested launch through Ensure before releasing it.
  // A named Start joins a matching PTY. Restart replaces the exact acquired PTY even when its launch matches.
  if (ensured.ok && ensured.reused && !operations.signal?.aborted
    && (replacement || request.launchId && ensured.agentLoginLaunchMatched !== true)) {
    if (replacement && ensured.terminalId !== replacement.terminalId) return signInTerminalChanged;
    const closed = await operations.closeTerminal(ensured.terminalId);
    if (!closed.ok) return closed;
    ensured = await operations.ensureTerminal({ terminalKey, launch: prepared.launch });
  }
  if (!ensured.ok) return ensured;
  if (operations.signal?.aborted) {
    // A joined sign-in belongs to the device that started it.
    if (ensured.reused) return cancelled;
    const closed = await operations.closeTerminal(ensured.terminalId);
    return closed.ok ? cancelled : closed;
  }
  return { terminalKey, terminalId: ensured.terminalId };
}

const signInTerminalChanged = {
  ok: false as const, errorCode: 'sign_in_terminal_changed', error: 'The acquired sign-in terminal is no longer current.',
};

async function verifySignInTerminal(
  key: string, terminalId: string, listTerminals: SignInTerminalOperations['listTerminals'], signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const listed = await listTerminals();
  signal?.throwIfAborted();
  if (!listed) return { ok: false as const, errorCode: 'sign_in_unavailable', error: 'Terminal listing is unavailable.' };
  if (!listed.ok) return listed;
  return listed.terminals.some((terminal) => terminal.terminalId === terminalId && terminal.terminalKey === key)
    ? { ok: true as const }
    : signInTerminalChanged;
}

/** Close only the process acquired by this sign-in, never a newer terminal with the same key. */
export async function cancelMachineAgentSignIn(
  input: MachinesAgentsSignInCancelInput,
  operations: SignInTerminalOperations,
): Promise<MachinesAgentsSignInCancelOutput> {
  const key = machineAgentSignInTerminalKey(input.machineId, input.agentId, input.definitionId);
  const current = await verifySignInTerminal(key, input.terminalId, operations.listTerminals, operations.signal);
  return current.ok ? await operations.closeTerminal(input.terminalId) : current;
}

export async function restartMachineAgentSignIn(
  { terminalId, ...input }: MachinesAgentsSignInRestartInput,
  operations: SignInStartOperations & SignInTerminalOperations,
): Promise<MachinesAgentsSignInStartOutput> {
  return await runMachineAgentSignIn({ ...input, method: 'native' }, operations, { terminalId, listTerminals: operations.listTerminals });
}
