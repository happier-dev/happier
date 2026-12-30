import { DaemonAgentInstallStartResponseSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { isHomeMadeMachineOfAccount } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { WorkflowMissingAgentsV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import type { WorkflowTargetUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readManagedMachines, type ReadManagedMachinesInput } from '@/machines/managed/readManagedMachine';
import type { MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import type { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';

type Materialization = Omit<Awaited<ReturnType<ReturnType<typeof createCredentialedWorkflowMaterializationHostV1>>>, 'agentStartPolicySnapshot'>;

/** A person's own computer has no record, and an unreadable record is not consent. */
export async function isHomeMadeOwnComputer(input: ReadManagedMachinesInput & Readonly<{
  enrolledMachineId: string; accountId: string;
}>): Promise<boolean> {
  const { accountId, ...read } = input;
  try {
    return (await readManagedMachines(read)).some(machine => isHomeMadeMachineOfAccount(machine, input));
  } catch {
    input.signal?.throwIfAborted();
    return false;
  }
}

/** Installs one Agent through this computer's own installer and waits for the outcome. A stopped caller stops the install. */
export async function installMissingAgent(input: Readonly<{
  agentId: string; transport: MachineActionDirectTargetTransport; signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string }>> {
  const { agentId, transport, signal } = input;
  let response;
  try {
    response = DaemonAgentInstallStartResponseSchema.parse(await transport.invoke(RPC_METHODS.DAEMON_AGENTS_INSTALL_START,
      { agentId, intent: 'install', consent: { vendorRecipe: true }, waitForTerminal: true }, signal ? { signal } : undefined));
  } catch {
    signal?.throwIfAborted();
    return { ok: false, errorCode: 'install_unavailable' };
  }
  signal?.throwIfAborted();
  if (response.ok) return { ok: true };
  const outcome = 'details' in response && 'outcome' in response.details ? response.details.outcome : null;
  return { ok: false, errorCode: outcome?.kind === 'failed' ? outcome.code : response.errorCode };
}

/**
 * What a new Run finds on its computer, whether a schedule, a message or a person starts it.
 *
 * A computer the Home made for a person starts without the Agents the person chose. The person's choice of Agent
 * and cloud computer is the consent, so the start of that person's own Run installs a missing Agent once, then
 * checks this computer again. On every other computer, and for everyone else's Run, the refusal stays.
 * A person without a user on this computer yet starts there without an install: the step's Session start sets the
 * user up and names an Agent that is really missing. A background step sets up nobody, so it keeps its refusal.
 */
export async function observeForRunStart<Host extends Materialization>(input: Readonly<{
  /** Observes the Run's computer. A materialization keeps its first observation, so an install observes again. */
  observe: () => Promise<Host>;
  machineId: string;
  /** This computer's own ingress; null when the Run uses another computer. */
  transport: MachineActionDirectTargetTransport | null;
  /**
   * Whose own Run this is: the Account that reads the Home's record of this computer, or the Home's own word for a
   * first start whose sign-in can't read it. Null for a Run that acts for another person or a Team.
   */
  owner: () => Promise<Omit<Parameters<typeof isHomeMadeOwnComputer>[0], 'enrolledMachineId' | 'signal'> | 'home_delegated' | null>;
  /** A claimed Run is admitted already. A start still to be admitted, or approved, installs through `missingAgents` after that. */
  admitted: boolean;
  signal?: AbortSignal;
}>): Promise<Host & Readonly<{ missingAgents?: WorkflowMissingAgentsV1 }>> {
  const { transport } = input;
  const materialization = await input.observe();
  if (transport?.machineId !== input.machineId) return materialization;
  let mayInstall: Promise<boolean> | undefined;
  const readMayInstall = async () => {
    const owner = await input.owner();
    return owner === 'home_delegated' || owner !== null && await isHomeMadeOwnComputer({ ...owner, enrolledMachineId: input.machineId,
      ...(input.signal ? { signal: input.signal } : {}) });
  };
  type Check = Materialization['effects']['resolveTargetAvailability'];
  // Steps are checked in parallel and often share one Agent.
  const installs = new Map<string, Promise<Materialization | { errorCode: string }>>();
  const installAndCheckAgain = async (missing: WorkflowTargetUnavailableDetailsV1 & { agentId: string },
    leaf: Parameters<Check>[0], context: Parameters<Check>[1], signal: AbortSignal | undefined): ReturnType<Check> => {
    let installing = installs.get(missing.agentId);
    if (!installing) installs.set(missing.agentId, installing = installMissingAgent({ agentId: missing.agentId, transport,
      ...(signal ? { signal } : {}) }).then(async installed => installed.ok ? await input.observe() : { errorCode: installed.errorCode }));
    const installed = await installing;
    if ('errorCode' in installed) return { ...missing, errorCode: installed.errorCode };
    return await installed.effects.resolveTargetAvailability(leaf, context);
  };
  const waiting: { missing: WorkflowTargetUnavailableDetailsV1; check: (signal?: AbortSignal) => ReturnType<Check> }[] = [];
  const resolveTargetAvailability: Check = async (leaf, context) => {
    const checked = await materialization.effects.resolveTargetAvailability(leaf, context);
    const unpreparedAgentId = materialization.readUnpreparedAgent(leaf);
    const availability = unpreparedAgentId === undefined ? checked
      : { code: 'target_unavailable', reason: 'agent_not_installed', agentId: unpreparedAgentId } as const;
    if (typeof availability === 'boolean' || availability.code !== 'target_unavailable'
      || availability.reason !== 'agent_not_installed' || !availability.agentId) return availability;
    if (!await (mayInstall ??= readMayInstall())) return checked;
    const missing = { ...availability, agentId: availability.agentId, blockId: leaf.blockId };
    if (input.admitted) return await installAndCheckAgain(missing, leaf, context, input.signal);
    waiting.push({ missing, check: signal => installAndCheckAgain(missing, leaf, context, signal) });
    return true;
  };
  return { ...materialization, effects: { ...materialization.effects, resolveTargetAvailability },
    ...(input.admitted ? {} : { missingAgents: {
      refusal: () => waiting[0]?.missing ?? null,
      install: async signal => {
        for (const { missing, check } of waiting) {
          const availability = await check(signal);
          if (availability !== true) return availability ? { ...availability, blockId: missing.blockId } : missing;
        }
        return null;
      },
    } satisfies WorkflowMissingAgentsV1 }) };
}
